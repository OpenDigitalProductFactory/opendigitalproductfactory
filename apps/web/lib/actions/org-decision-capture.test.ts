import { beforeEach, describe, expect, it, vi } from "vitest";

// BI-6DCF772F: the org-business capture action's server-side option-id
// validation + chosenOptionId persistence. (No prior test existed for this
// action; the pure helpers are covered in lib/wiki/org-decision-capture.test.ts.)

const { mockPrisma, mockRequireCapability } = vi.hoisted(() => ({
  mockRequireCapability: vi.fn(),
  mockPrisma: {
    decisionInteraction: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    organization: { findFirst: vi.fn() },
    decisionPerspectiveProfile: { findMany: vi.fn() },
    escalationCapture: { create: vi.fn() },
    deferralCapture: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@dpf/db", () => ({ prisma: mockPrisma, Prisma: { DbNull: Symbol("DbNull") } }));
vi.mock("@dpf/db/wiki-store", () => ({ upsertWikiPage: vi.fn(), appendRevision: vi.fn() }));
vi.mock("@/lib/actions/shared/guards", () => ({ requireCapability: mockRequireCapability }));
vi.mock("@/lib/decision-perspective/stance-promotion", () => ({ promoteStanceMaterial: vi.fn() }));
vi.mock("@/lib/wiki/embeddings", () => ({ storeWikiPage: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/wiki/page-links", () => ({ syncWikiPageLinks: vi.fn(async () => ({ error: null })) }));

import { captureOrgDecisionOutcome } from "./org-decision-capture";
import { upsertWikiPage } from "@dpf/db/wiki-store";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "row-1",
    interactionId: "DI-ORG-1",
    outcomeType: "escalate",
    question: "Refund this customer?",
    profileId: "org-profile",
    domainClass: "risk-assessment",
    buildId: null,
    taskRunId: null,
    gateKey: null,
    routeContext: "/coworker-business",
    outcomePayload: {},
    humanOutcome: null,
    escalationCapture: null,
    deferralCapture: null,
    scoredOptions: [
      { id: "full-refund", description: "Full refund", features: {} },
      { id: "store-credit", description: "Store credit", features: {} },
    ],
    ...overrides,
  };
}

/** A cluster candidate carrying every field the owner queue's rule reads. */
function sibling(id: string, question: string, overrides: Record<string, unknown> = {}) {
  return {
    id, interactionId: `DI-${id}`, profileId: "org-profile", domainClass: "risk-assessment", question,
    outcomeType: "escalate", escalationRoute: null, buildId: null, taskRunId: null, gateKey: null,
    routeContext: "/coworker-business", humanOutcome: null, outcomePayload: {}, ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCapability.mockResolvedValue({ userId: "user-1" });
  mockPrisma.organization.findFirst.mockResolvedValue({ id: "org-1" });
  mockPrisma.decisionPerspectiveProfile.findMany.mockResolvedValue([{ profileId: "org-profile" }]);
  mockPrisma.$transaction.mockImplementation(async (cb: (tx: typeof mockPrisma) => unknown) => cb(mockPrisma));
  mockPrisma.escalationCapture.create.mockResolvedValue({});
  mockPrisma.decisionInteraction.update.mockResolvedValue({});
  mockPrisma.decisionInteraction.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.decisionInteraction.findMany.mockResolvedValue([sibling("row-1", "Refund this customer?")]);
});

describe("captureOrgDecisionOutcome — chosenOptionId (BI-6DCF772F)", () => {
  it("captures a human-routed recommendation using escalation capture", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ outcomeType: "recommend", escalationRoute: "human" }));
    const result = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Approve with the recorded limits", makeStanding: false });
    expect(result.ok).toBe(true);
    expect(mockPrisma.escalationCapture.create).toHaveBeenCalledOnce();
    expect(mockPrisma.deferralCapture.create).not.toHaveBeenCalled();
  });

  it.each(["independent_review", "decided"])("rejects owner capture for %s", async (escalationRoute) => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ escalationRoute }));
    const result = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Proceed within the recorded limits", makeStanding: false });
    expect(result.ok).toBe(false);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
  it("rejects a chosen option that isn't one of the row's scored options, writing nothing", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row());

    const res = await captureOrgDecisionOutcome({
      interactionId: "DI-ORG-1",
      answer: "Give them a partial refund instead.",
      makeStanding: false,
      chosenOptionId: "not-an-option",
    });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/not one of this decision's options/);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.decisionInteraction.update).not.toHaveBeenCalled();
  });

  it("closes exact matching unresolved review occurrences with the selected ruling", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({
      profileId: "org-profile",
      question: "Sign this contract?",
    }));
    mockPrisma.decisionInteraction.findMany.mockResolvedValue([
      sibling("row-1", "Sign this contract?"),
      sibling("row-2", "  SIGN this contract?  "),
      sibling("row-3", "Renew this contract?"),
    ]);

    const res = await captureOrgDecisionOutcome({
      interactionId: "DI-ORG-1",
      answer: "Do not sign until the risk review is complete.",
      makeStanding: false,
    });

    expect(res).toMatchObject({ ok: true, status: "captured", resolvedCount: 2 });
    expect(mockPrisma.decisionInteraction.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["row-2"] }, humanOutcome: { equals: expect.anything() } },
      data: {
        humanOutcome: expect.objectContaining({
          type: "clustered-owner-answer",
          sourceInteractionId: "DI-ORG-1",
        }),
      },
    });
  });

  it("reports standing-doctrine failure as a warning after the ruling has committed", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row());
    vi.mocked(upsertWikiPage).mockRejectedValueOnce(new Error("embedding store unavailable"));

    const res = await captureOrgDecisionOutcome({
      interactionId: "DI-ORG-1",
      answer: "Issue store credit per policy.",
      makeStanding: true,
    });

    expect(res).toMatchObject({
      ok: true,
      status: "captured",
      resolvedCount: 1,
      warning: expect.stringContaining("answer was recorded"),
    });
  });

  it("persists a valid chosen option on the column and in humanOutcome", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row());

    const res = await captureOrgDecisionOutcome({
      interactionId: "DI-ORG-1",
      answer: "Issue store credit per policy.",
      makeStanding: false,
      chosenOptionId: "store-credit",
    });

    expect(res.ok).toBe(true);
    expect(mockPrisma.decisionInteraction.update).toHaveBeenCalledWith({
      where: { id: "row-1" },
      data: expect.objectContaining({
        chosenOptionId: "store-credit",
        humanOutcome: expect.objectContaining({ chosenOptionId: "store-credit" }),
      }),
    });
  });

  it("leaves chosenOptionId null when the owner picks nothing (free-text only)", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ scoredOptions: null }));

    const res = await captureOrgDecisionOutcome({
      interactionId: "DI-ORG-1",
      answer: "Handle this case-by-case for now.",
      makeStanding: false,
    });

    expect(res.ok).toBe(true);
    const call = mockPrisma.decisionInteraction.update.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(call.data.chosenOptionId).toBeNull();
  });
});

// BI-713DF34D review, MEDIUM 3: the write enforces the owner queue's own rule,
// so a stale page or a coworker proposal cannot answer a withdrawn,
// task-bound or foreign decision.
describe("captureOrgDecisionOutcome — owner-queue hold on write (BI-713DF34D)", () => {
  it.each([
    ["withdrawn by the supersession sweep", { outcomePayload: { retraction: { retractedAt: "2026-12-01T00:00:00.000Z", reason: "superseded", supersededByTool: "x" } } }],
    ["bound to a task run", { taskRunId: "task-1" }],
    ["owned by a profile that is not the organization's", { profileId: "platform-profile" }],
    ["a kernel consult", { domainClass: "kernel-consult" }],
  ])("refuses a decision %s and writes nothing", async (_label, overrides) => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row(overrides));
    const result = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Proceed within the recorded limits", makeStanding: true });
    expect(result.ok).toBe(false);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(upsertWikiPage).not.toHaveBeenCalled();
  });
});

describe("captureOrgDecisionOutcome — a withdrawn sibling is never closed (BI-713DF34D re-check M3)", () => {
  it.each([
    ["withdrawn", { outcomePayload: { retraction: { retractedAt: "2026-12-01T00:00:00.000Z", reason: "superseded", supersededByTool: "x" } } }],
    ["task-bound", { taskRunId: "TR-1" }],
    ["another profile's", { profileId: "platform-profile" }],
  ])("leaves a %s matching question open", async (_label, overrides) => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ question: "Sign this contract?" }));
    mockPrisma.decisionInteraction.findMany.mockResolvedValue([
      sibling("row-1", "Sign this contract?"),
      sibling("row-2", "Sign this contract?"),
      sibling("row-4", "Sign this contract?", overrides),
    ]);

    const res = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Do not sign until the risk review is complete.", makeStanding: false });

    expect(res).toMatchObject({ ok: true, resolvedCount: 2 });
    const closed = mockPrisma.decisionInteraction.updateMany.mock.calls.flatMap(([args]) => (args as { where: { id: { in: string[] } } }).where.id.in);
    expect(closed).toEqual(["row-2"]);
  });
});
