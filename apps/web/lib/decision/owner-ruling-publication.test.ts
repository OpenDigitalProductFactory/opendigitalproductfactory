import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const prisma = {
    decisionInteraction: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    escalationCapture: { create: vi.fn() },
    organization: { findFirst: vi.fn(), findUnique: vi.fn() },
    decisionPerspectiveProfile: { findMany: vi.fn(async () => [{ profileId: "profile-1" }]) },
    user: { findUnique: vi.fn() },
    principal: { findFirst: vi.fn() },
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
  clusterDecisionReviewRowsSemantic: vi.fn(async (rows: Array<{ id: string }>) => ({ clusters: [{ members: rows }] })),
}));
vi.mock("@/lib/decision-perspective/stance-promotion", () => ({
  promoteStanceMaterial: vi.fn().mockResolvedValue({ ok: true }),
}));

import { captureOrgDecisionOutcome } from "@/lib/actions/org-decision-capture";
import { resolveDefectPrevention } from "@/lib/backlog/defect-prevention";
import { issueReviewDisclosure } from "@/lib/decision/review-disclosure";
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

afterEach(() => vi.unstubAllEnvs());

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

describe("direct owner capture as defect prevention evidence", () => {
  it.each(["owner", "owner-with-disclosure", "agent-as-owner", "automation", "other-human"] as const)(
    "counts only the direct owner session as prevention evidence (%s)", async (actor) => {
      const direct = actor === "owner" || actor === "owner-with-disclosure";
      const reason = "The affected hardware cannot be changed.";
      const question = `Prevention exception for BI-DEFECT: ${reason}`;
      const choice = "no-prevention-possible";
      const row = { id: "decision-1", interactionId: INTERACTION, buildId: null, taskRunId: null,
        routeContext: "/coworker-business", humanOutcome: null,
        outcomeType: "recommend", escalationRoute: "human", profileId: "profile-1", question,
        domainClass: "risk-assessment", gateKey: "org-business", gateFallbackUsed: false,
        recommendedOptionId: "keep-open", outcomePayload: { decisionOrganizationId: "fixture-org" },
        profile: { ownerOrganizationId: "fixture-org" }, scoredOptions: [{ id: choice }],
      };
      mocks.prisma.decisionInteraction.findUnique.mockResolvedValue(row);
      mocks.prisma.organization.findUnique.mockResolvedValue({ topAccountablePrincipalId: "owner-principal" });
      mocks.prisma.user.findUnique.mockResolvedValue({
        email: actor === "automation" ? "automation@dpf.local" : "owner@example.test", isActive: true,
      });
      mocks.prisma.principal.findFirst.mockResolvedValue({ id: actor === "other-human" ? "other-principal" : "owner-principal" });
      let disclosure: string | undefined;
      if (actor === "owner-with-disclosure") {
        vi.stubEnv("DPF_DECISION_DISCLOSURE_SECRET", "fixture-disclosure-signing-key");
        const sibling = { ...row, id: "sibling-row", interactionId: "DI-111122223333" };
        disclosure = issueReviewDisclosure({ actor: "fixture-owner", selected: INTERACTION, shown: [sibling] })!;
        mocks.prisma.decisionInteraction.findMany.mockResolvedValueOnce([sibling]);
      }
      const answer = { interactionId: INTERACTION, answer: reason, chosenOptionId: choice, makeStanding: false, ...(disclosure ? { disclosure } : {}) };
      if (actor === "agent-as-owner") {
        await ownerRulingPack.handlers.record_owner_ruling(answer, "fixture-owner", { agentId: "AGT-PROPOSER" });
      } else {
        await captureOrgDecisionOutcome(answer);
      }
      expect(mocks.prisma.escalationCapture.create).toHaveBeenCalledOnce();
      const capture = mocks.prisma.escalationCapture.create.mock.calls[0]![0].data;
      expect(mocks.prisma.decisionInteraction.updateMany).toHaveBeenCalledTimes(actor === "owner-with-disclosure" ? 2 : 1);
      const persisted = mocks.prisma.decisionInteraction.updateMany.mock.calls[0]![0].data;
      if (actor === "owner-with-disclosure") {
        const siblingWrite = mocks.prisma.decisionInteraction.updateMany.mock.calls[1]![0];
        expect(siblingWrite.where.AND).toContainEqual({ id: "sibling-row" });
        expect(siblingWrite.data.humanOutcome).toMatchObject({ type: "clustered-owner-answer", chosenOptionId: null });
        expect(siblingWrite.data.humanOutcome).not.toHaveProperty("directOwnerPrincipalId");
      }
      expect(capture.resolverUserId).toBe("fixture-owner");
      expect(capture.resolverPrincipalId).toBe(direct ? "owner-principal" : undefined);
      const db = {
        backlogItemActivity: { findFirst: async () => null },
        decisionInteraction: { findFirst: async () => ({ ...row, ...persisted, escalationCapture: capture }) },
      };
      const result = await resolveDefectPrevention({ db: db as never, item: {
        id: "DEFECT", itemId: "BI-DEFECT", organizationId: "fixture-org", scopeKind: "common", createdAt: new Date(),
        body: `## Prevention\n\nNo prevention: ${INTERACTION} — ${reason}`,
      } });
      if (direct) expect(result).toMatchObject({ kind: "exception" });
      else expect(result).toBeNull();
    },
  );
});
