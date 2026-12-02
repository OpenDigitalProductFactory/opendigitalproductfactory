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
import { issueReviewDisclosure } from "@/lib/decision/review-disclosure";

/** What the review card signed for this person on this question: the listed rows, as worded on screen. */
function shown(rows: Array<{ interactionId: string; question: string }>, actor = "user-1", selected = "DI-ORG-1"): string {
  return issueReviewDisclosure({ actor, selected, shown: rows.map(({ interactionId, question }) => ({ interactionId, question })) })!;
}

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
/** The rows the page showed: findMany returns those whose interactionId was submitted, as the database would. */
function display(rows: Array<{ interactionId: string }>) {
  mockPrisma.decisionInteraction.findMany.mockImplementation(async (args: { where?: { AND?: Array<Record<string, unknown>> } }) => {
    const wanted = (args.where?.AND?.find((clause) => "interactionId" in clause) as { interactionId?: { in?: string[] } } | undefined)?.interactionId?.in;
    return wanted ? rows.filter((candidate) => wanted.includes(candidate.interactionId)) : rows;
  });
}

/** The row ids the conditional writes targeted, in order (primary first). */
function writtenIds(): string[] {
  return mockPrisma.decisionInteraction.updateMany.mock.calls.map(([args]) =>
    ((args as { where: { AND: Array<Record<string, unknown>> } }).where.AND.find((clause) => "id" in clause) as { id: string }).id);
}

function sibling(id: string, question: string, overrides: Record<string, unknown> = {}) {
  return {
    id, interactionId: `DI-${id}`, profileId: "org-profile", domainClass: "risk-assessment", question,
    outcomeType: "escalate", escalationRoute: null, buildId: null, taskRunId: null, gateKey: null,
    routeContext: "/coworker-business", humanOutcome: null, outcomePayload: {}, ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DPF_DECISION_DISCLOSURE_SECRET", "");
  vi.stubEnv("AUTH_SECRET", "fixture-session-secret");
  mockRequireCapability.mockResolvedValue({ userId: "user-1" });
  mockPrisma.organization.findFirst.mockResolvedValue({ id: "org-1" });
  mockPrisma.decisionPerspectiveProfile.findMany.mockResolvedValue([{ profileId: "org-profile" }]);
  mockPrisma.$transaction.mockImplementation(async (cb: (tx: typeof mockPrisma) => unknown) => cb(mockPrisma));
  mockPrisma.escalationCapture.create.mockResolvedValue({});
  mockPrisma.decisionInteraction.update.mockResolvedValue({});
  // Each conditional write reports what it changed; by default it finds its row.
  mockPrisma.decisionInteraction.updateMany.mockResolvedValue({ count: 1 });
  display([sibling("row-1", "Refund this customer?")]);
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
    expect(mockPrisma.decisionInteraction.updateMany).not.toHaveBeenCalled();
  });

  it("closes exact matching unresolved review occurrences with the selected ruling", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({
      profileId: "org-profile",
      question: "Sign this contract?",
    }));
    display([
      sibling("row-1", "Sign this contract?"),
      sibling("row-2", "  SIGN this contract?  "),
      sibling("row-3", "Renew this contract?"),
    ]);

    const res = await captureOrgDecisionOutcome({
      interactionId: "DI-ORG-1",
      answer: "Do not sign until the risk review is complete.",
      makeStanding: false,
      disclosure: shown([sibling("row-2", "  SIGN this contract?  "), sibling("row-3", "Renew this contract?")]),
    });

    expect(res).toMatchObject({ ok: true, status: "captured", resolvedCount: 2, notClosedCount: 1 });
    expect(writtenIds()).toEqual(["row-1", "row-2"]);
    expect(mockPrisma.decisionInteraction.updateMany.mock.calls[1]![0]).toMatchObject({
      data: { humanOutcome: expect.objectContaining({ type: "clustered-owner-answer", sourceInteractionId: "DI-ORG-1" }) },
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
    expect(writtenIds()[0]).toBe("row-1");
    expect(mockPrisma.decisionInteraction.updateMany.mock.calls[0]![0]).toMatchObject({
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
    const call = mockPrisma.decisionInteraction.updateMany.mock.calls[0]![0] as { data: Record<string, unknown> };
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
    display([
      sibling("row-1", "Sign this contract?"),
      sibling("row-2", "Sign this contract?"),
      sibling("row-4", "Sign this contract?", overrides),
    ]);

    const res = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Do not sign until the risk review is complete.", makeStanding: false, disclosure: shown([sibling("row-2", "Sign this contract?"), sibling("row-4", "Sign this contract?")]) });

    expect(res).toMatchObject({ ok: true, resolvedCount: 2, notClosedCount: 1 });
    expect(writtenIds()).toEqual(["row-1", "row-2"]);
  });
});

// BI-713DF34D third review, M3: eligibility is enforced by the write itself,
// and the receipt counts what the database reports it changed.
describe("captureOrgDecisionOutcome — conditional writes and counted receipts", () => {
  const where = (call: number) => mockPrisma.decisionInteraction.updateMany.mock.calls[call]![0] as {
    where: { AND: Array<Record<string, unknown>> };
  };

  it("writes the primary row only while it is still open and its payload is unchanged", async () => {
    const payload = { approvalBrief: null, topContributors: [] };
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ outcomePayload: payload }));
    await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Issue store credit per policy.", makeStanding: false });
    const clauses = where(0).where.AND;
    expect(clauses).toContainEqual({ id: "row-1" });
    expect(clauses).toContainEqual({ outcomePayload: { equals: payload } });
    expect(JSON.stringify(clauses)).toContain("org-profile");
    expect(JSON.stringify(clauses)).toContain("taskRunId");
  });

  it("reports a primary row that lost a race (withdrawn or answered between read and write) and records nothing", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row());
    mockPrisma.decisionInteraction.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Issue store credit per policy.", makeStanding: true });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/already answered or withdrawn/);
    expect(mockPrisma.escalationCapture.create).not.toHaveBeenCalled();
    expect(mockPrisma.decisionInteraction.updateMany).toHaveBeenCalledTimes(1);
    expect(upsertWikiPage).not.toHaveBeenCalled();
  });

  it("does not count a sibling withdrawn between the read and the write", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ question: "Sign this contract?" }));
    const siblingPayload = { topContributors: [] };
    display([
      sibling("row-1", "Sign this contract?"),
      sibling("row-2", "Sign this contract?", { outcomePayload: siblingPayload }),
      sibling("row-3", "Sign this contract?"),
    ]);
    // row-2 is withdrawn after it was read: its payload no longer matches, so the write finds nothing.
    mockPrisma.decisionInteraction.updateMany.mockImplementation(async (args: { where: { AND: Array<Record<string, unknown>> } }) =>
      ({ count: args.where.AND.some((clause) => (clause as { id?: string }).id === "row-2") ? 0 : 1 }));

    const res = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Do not sign until the risk review is complete.", makeStanding: false, disclosure: shown([sibling("row-2", "Sign this contract?"), sibling("row-3", "Sign this contract?")]) });

    expect(res).toMatchObject({ ok: true, resolvedCount: 2, notClosedCount: 1 });
    expect(writtenIds()).toEqual(["row-1", "row-2", "row-3"]);
    expect(where(1).where.AND).toContainEqual({ outcomePayload: { equals: siblingPayload } });
  });

  it("counts nothing for siblings whose writes change no rows", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ question: "Sign this contract?" }));
    display([
      sibling("row-1", "Sign this contract?"), sibling("row-2", "Sign this contract?"),
    ]);
    mockPrisma.decisionInteraction.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const res = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Do not sign until the risk review is complete.", makeStanding: false, disclosure: shown([sibling("row-2", "Sign this contract?")]) });
    expect(res).toMatchObject({ ok: true, resolvedCount: 1, notClosedCount: 1 });
  });
});

// BI-713DF34D fifth review: closure is bound to what the owner was shown.
describe("captureOrgDecisionOutcome — closes only what the page showed", () => {
  it("closes no matching question when the page listed none", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ question: "Sign this contract?" }));
    display([sibling("row-1", "Sign this contract?"), sibling("row-2", "Sign this contract?")]);
    const res = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Do not sign until the risk review is complete.", makeStanding: false });
    expect(res).toMatchObject({ ok: true, resolvedCount: 1, notClosedCount: 0 });
    expect(writtenIds()).toEqual(["row-1"]);
    expect(mockPrisma.decisionInteraction.findMany).not.toHaveBeenCalled();
  });

  it("ignores a client-supplied id list", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ question: "Sign this contract?" }));
    display([sibling("row-1", "Sign this contract?"), sibling("row-2", "Sign this contract?")]);
    const res = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Do not sign until the risk review is complete.", makeStanding: false, alsoCloses: ["DI-row-2"] } as never);
    expect(res).toMatchObject({ ok: true, resolvedCount: 1, notClosedCount: 0 });
    expect(mockPrisma.decisionInteraction.findMany).not.toHaveBeenCalled();
  });

  it("closes only the selected question when the list was signed for someone else, and says why", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ question: "Sign this contract?" }));
    display([sibling("row-1", "Sign this contract?"), sibling("row-2", "Sign this contract?")]);
    const res = await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Do not sign until the risk review is complete.", makeStanding: false, disclosure: shown([sibling("row-2", "Sign this contract?")], "user-2") });
    expect(res).toMatchObject({ ok: true, resolvedCount: 1, disclosureRefused: "actor" });
    expect(writtenIds()).toEqual(["row-1"]);
  });

  it("looks up only the listed ids, within the owner queue and the selected row's profile", async () => {
    mockPrisma.decisionInteraction.findUnique.mockResolvedValue(row({ question: "Sign this contract?" }));
    display([sibling("row-2", "Sign this contract?")]);
    await captureOrgDecisionOutcome({ interactionId: "DI-ORG-1", answer: "Do not sign until the risk review is complete.", makeStanding: false, disclosure: shown([sibling("row-2", "Sign this contract?"), sibling("ORG-1", "Sign this contract?")]) });
    const where = JSON.stringify(mockPrisma.decisionInteraction.findMany.mock.calls[0]![0]);
    expect(where).toContain('"interactionId":{"in":["DI-row-2"]}');
    expect(where).toContain('"profileId":"org-profile"');
    expect(where).toContain("taskRunId");
    expect(where).not.toContain('"take"');
  });
});
