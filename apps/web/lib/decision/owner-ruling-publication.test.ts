import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const prisma = {
    decisionInteraction: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    escalationCapture: { create: vi.fn() },
    organization: { findFirst: vi.fn() },
    decisionPerspectiveProfile: { findMany: vi.fn(async () => [{ profileId: "profile-1" }]) },
    wikiPage: { findMany: vi.fn() },
    $transaction: vi.fn(),
  };
  return {
    prisma,
    upsertPage: vi.fn(),
    appendRevision: vi.fn(),
    embed: vi.fn(),
    upsertVectors: vi.fn(),
    searchSimilar: vi.fn(),
  };
});
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@dpf/db", () => ({
  prisma: mocks.prisma,
  Prisma: { DbNull: null },
  VECTOR_COLLECTIONS: { WIKI_PAGES: "wiki-pages" },
  upsertVectors: mocks.upsertVectors,
  searchSimilar: mocks.searchSimilar,
}));
vi.mock("@dpf/db/wiki-store", () => ({
  upsertWikiPage: mocks.upsertPage,
  appendRevision: mocks.appendRevision,
}));
vi.mock("@/lib/actions/shared/guards", () => ({
  requireCapability: vi.fn().mockResolvedValue({ userId: "fixture-owner" }),
}));
vi.mock("@/lib/inference/embedding", () => ({ generateEmbedding: mocks.embed }));
vi.mock("@/lib/wiki/page-links", () => ({ syncWikiPageLinks: vi.fn() }));
vi.mock("@/lib/decision/review-clustering", () => ({
  clusterDecisionReviewRowsSemantic: vi.fn().mockResolvedValue({ clusters: [] }),
}));
vi.mock("@/lib/decision-perspective/stance-promotion", () => ({
  promoteStanceMaterial: vi.fn().mockResolvedValue({ ok: true }),
}));

import { captureOrgDecisionOutcome } from "@/lib/actions/org-decision-capture";
import { ownerRulingPack } from "@/lib/mcp/packs/owner-ruling-pack";
import { wikiPack } from "@/lib/mcp/packs/wiki-pack";

const INTERACTION = "DI-F1F2F3F4F5F6";
const SLUG = "stances/ruling-di-f1f2f3f4f5f6";
const ANSWER = "Appoint a coordinator for an unstaffed practice room on the sandbox installation.";
const SEMANTIC_QUERY = "Who can name a lead when the training workspace has no owner?";
const input = { interactionId: INTERACTION, answer: ANSWER, makeStanding: true };
const captureThrough = {
  portal: () => captureOrgDecisionOutcome(input),
  proposal: () => ownerRulingPack.handlers.record_owner_ruling(input, "fixture-owner"),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.decisionInteraction.findUnique.mockResolvedValue({
    id: "decision-1", interactionId: INTERACTION, buildId: null, taskRunId: null, gateKey: null,
    routeContext: "/coworker-business", outcomePayload: {}, humanOutcome: null,
    outcomeType: "escalate", escalationRoute: "human", profileId: "profile-1",
    domainClass: "professional-practice",
    question: "Who staffs a practice room? ".repeat(25),
  });
  mocks.prisma.decisionInteraction.findMany.mockResolvedValue([]);
  mocks.prisma.decisionInteraction.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.decisionPerspectiveProfile.findMany.mockResolvedValue([{ profileId: "profile-1" }]);
  mocks.prisma.organization.findFirst.mockResolvedValue({ id: "fixture-org" });
  mocks.prisma.$transaction.mockImplementation((run) => run(mocks.prisma));
  mocks.upsertPage.mockImplementation(async (_db, page) => ({ ...page, id: "published-page" }));
  mocks.prisma.wikiPage.findMany.mockImplementation(async ({ where }) => {
    const page = await mocks.upsertPage.mock.results[0]?.value;
    if (!page || where.status !== page.status) return [];
    const candidates = where.OR ?? [where];
    if (!candidates.some((clause: { organizationId?: string }) => clause.organizationId === page.organizationId)) return [];
    return [page];
  });
  // A deterministic stand-in for embedding I/O. This exercises the real
  // publication/vector/lexical wiring, not a claim about model ranking quality.
  mocks.embed.mockImplementation(async (text: string) =>
    text === SEMANTIC_QUERY || text.startsWith(ANSWER) ? [1, 0] : null);
  mocks.searchSimilar.mockImplementation(async (_collection, vector, filter) => {
    const points = mocks.upsertVectors.mock.calls[0]?.[1] ?? [];
    return points
      .filter((point: { vector: number[]; payload: Record<string, unknown> }) =>
        point.vector[0] === vector[0] && filter.must.every(
          (condition: { key: string; match: { value: unknown } }) =>
            point.payload[condition.key] === condition.match.value))
      .map((point: { payload: Record<string, unknown> }) => ({ payload: point.payload, score: 1 }));
  });
});

describe("approved organization ruling publication and retrieval", () => {
  it.each(["portal", "proposal"] as const)("finds the published %s ruling by keyword and meaning", async (path) => {
    await captureThrough[path]();

    expect(mocks.upsertPage).toHaveBeenCalledOnce();
    expect(mocks.appendRevision).toHaveBeenCalledOnce();
    expect(mocks.upsertVectors).toHaveBeenCalledOnce();

    for (const [retrievalMode, query] of [
      ["lexical", "sandbox installation"], ["vector", SEMANTIC_QUERY],
    ] as const) {
      const read = await wikiPack.handlers.wiki_query({
        query, retrievalMode, pageKind: "stance", includeProfessionCorpus: false,
      }, "fixture-owner");
      expect(read.data).toMatchObject({
        retrievalMode,
        results: [{ slug: SLUG, standingAnswer: ANSWER, organizationId: "fixture-org" }],
      });
    }
  });
});
