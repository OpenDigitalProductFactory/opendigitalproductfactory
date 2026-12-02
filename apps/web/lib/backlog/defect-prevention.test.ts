import { beforeEach, describe, expect, it, vi } from "vitest";

const { readCommit, implementationChange } = vi.hoisted(() => ({
  readCommit: vi.fn(), implementationChange: vi.fn(),
}));
vi.mock("./initiative-readiness/merge-delivery-signal", () => ({
  mergeSignalRoots: () => ["/fixture"], readTrunkPullRequestCommit: readCommit,
}));
vi.mock("./implementation-change", () => ({ readImplementationChange: implementationChange }));

import { readPreventionReference, resolveDefectPrevention, resolveLandedPrevention } from "./defect-prevention";

const date = new Date("2026-10-29T00:00:00Z");
const why = "The affected hardware cannot be changed.";
const choice = "no-prevention-possible";
const item = {
  id: "defect-row", itemId: "BI-DEFECT", scopeKind: "common", organizationId: "org-1", createdAt: date,
  body: `## Prevention\n\nNo prevention: DI-1234567890AB — ${why}`,
};
const acceptedDecision = {
  gateKey: "org-business", gateFallbackUsed: false, escalationRoute: "decided", recommendedOptionId: choice,
  profile: { ownerOrganizationId: "org-1" }, agentId: "AGT-PROPOSER",
  outcomePayload: { decisionOrganizationId: "org-1" }, escalationCapture: null,
  humanOutcome: { type: "kernel-consult-resolution", chosenOptionId: choice, recorder: { kind: "agent", id: "AGT-REVIEWER" } },
};

describe("a qualified prevention reference", () => {
  beforeEach(() => vi.resetAllMocks());

  it("rejects multiple Prevention sections even when one could qualify", () => {
    expect(readPreventionReference("## Prevention\n\nBacklog: BI-A\n\n## Prevention\n\nBacklog: BI-B")).toBeNull();
  });

  it("bounds the recorded exception reason to 1000 characters", () => {
    const reference = (length: number) => readPreventionReference(
      `## Prevention\n\nNo prevention: DI-1234567890AB — ${"x".repeat(length)}`,
    );
    expect(reference(1000)).toMatchObject({ kind: "exception" });
    expect(reference(1001)).toBeNull();
  });

  it("only accepts an implementation change on trunk after recurrence with the exact prevention declaration", async () => {
    const input = { itemId: "BI-DEFECT", pullRequest: 12, after: date };
    const commit = { sha: "a".repeat(40), committedAt: new Date(date.getTime() + 1000), body: "Prevents BI-DEFECT" };
    readCommit.mockResolvedValueOnce({ ...commit, body: "Prevents BI-OTHER" })
      .mockResolvedValueOnce({ ...commit, committedAt: date })
      .mockResolvedValue(commit);
    implementationChange.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(resolveLandedPrevention(input)).resolves.toBeNull();
    await expect(resolveLandedPrevention(input)).resolves.toBeNull();
    await expect(resolveLandedPrevention(input)).resolves.toBeNull();
    await expect(resolveLandedPrevention(input)).resolves.toBe(commit.sha);
    expect(implementationChange).toHaveBeenCalledTimes(2);
  });

  function exceptionDb(row: unknown, recurrence: Date | null = null) {
    return {
      backlogItemActivity: { findFirst: vi.fn(async () => recurrence ? { recordedAt: recurrence } : null) },
      decisionInteraction: { findFirst: vi.fn(async (_query: unknown) => row) },
      agent: { findMany: vi.fn(async () => [{ agentId: "AGT-REVIEWER" }]) },
    };
  }

  it.each([
    { gateFallbackUsed: true },
    { recommendedOptionId: "keep-open" },
    { gateKey: "kernel-consult" },
    { profile: { ownerOrganizationId: "other-org" } },
    { outcomePayload: { decisionOrganizationId: "other-org" } },
    { humanOutcome: { ...acceptedDecision.humanOutcome, recorder: [] } },
    { humanOutcome: { ...acceptedDecision.humanOutcome, type: "defect-prevention-independent-review" } },
  ])("refuses an independently recorded exception with non-owning or unsettled evidence: %j", async (override) => {
    const db = exceptionDb({ ...acceptedDecision, ...override });
    await expect(resolveDefectPrevention({ db: db as never, item })).resolves.toBeNull();
  });

  it("does not accept a scoped organization's profile for a platform exception", async () => {
    const row = { ...acceptedDecision, gateKey: "kernel-consult" };
    const platformItem = { ...item, scopeKind: "platform" };
    await expect(resolveDefectPrevention({ db: exceptionDb(row) as never, item: platformItem })).resolves.toBeNull();
    const db = exceptionDb({ ...row, profile: { ownerOrganizationId: null } });
    await expect(resolveDefectPrevention({ db: db as never, item: platformItem })).resolves.toMatchObject({ kind: "exception" });
  });

  it("refuses a proposer recording its own kernel recommendation even if someone else closes", async () => {
    const db = exceptionDb({ ...acceptedDecision, agentId: "AGT-REVIEWER" });
    await expect(resolveDefectPrevention({ db: db as never, item, closingActor: {
      actorType: "human", actorRef: "different-human", humanContextRef: "different-human", agentContextRef: null,
    } })).resolves.toBeNull();
  });

  it("refuses a closing human recording the recommendation of an independent proposer", async () => {
    const db = exceptionDb({ ...acceptedDecision, humanOutcome: {
      ...acceptedDecision.humanOutcome, recorder: { kind: "human", id: "closer" },
    } });
    await expect(resolveDefectPrevention({ db: db as never, item })).resolves.toMatchObject({ kind: "exception" });
    await expect(resolveDefectPrevention({ db: db as never, item, closingActor: {
      actorType: "human", actorRef: "closer", humanContextRef: "closer", agentContextRef: null,
    } })).resolves.toBeNull();
  });

  const ownerOutcome = { type: "escalation", clearsGate: true, chosenOptionId: choice,
    resolverUserId: "owner", directOwnerPrincipalId: "owner-principal" };
  const ownerDecision = { ...acceptedDecision, escalationRoute: "human", recommendedOptionId: "keep-open",
    humanOutcome: ownerOutcome, escalationCapture: { resolverUserId: "owner", resolverPrincipalId: "owner-principal" } };

  it("honors a direct owner ruling even when the recommendation differs", async () => {
    const db = exceptionDb(ownerDecision);
    await expect(resolveDefectPrevention({ db: db as never, item })).resolves.toMatchObject({ kind: "exception" });
  });

  it.each([
    { escalationRoute: "independent_review" },
    { escalationCapture: { ...ownerDecision.escalationCapture, resolverUserId: "different-user" } },
    { escalationCapture: { ...ownerDecision.escalationCapture, resolverPrincipalId: "different-principal" } },
    { escalationCapture: { resolverUserId: "owner", resolverPrincipalId: null },
      humanOutcome: { ...ownerOutcome, directOwnerPrincipalId: undefined } },
  ])("refuses an owner exception without direct capture on the exact human route: %j", async (override) => {
    const db = exceptionDb({ ...ownerDecision, ...override });
    await expect(resolveDefectPrevention({ db: db as never, item })).resolves.toBeNull();
  });

  it("accepts an independent outcome but refuses when its recorder is the closing agent", async () => {
    const db = exceptionDb(acceptedDecision);
    await expect(resolveDefectPrevention({ db: db as never, item })).resolves.toMatchObject({ kind: "exception" });
    await expect(resolveDefectPrevention({ db: db as never, item, closingActor: {
      actorType: "agent", actorRef: "AGT-REVIEWER", agentContextRef: "AGT-REVIEWER", humanContextRef: "fixture-user",
    } })).resolves.toBeNull();
  });

  it("queries for a newer exact same-defect exception after recurrence", async () => {
    const db = exceptionDb(null, date);
    await expect(resolveDefectPrevention({ db: db as never, item })).resolves.toBeNull();
    expect(db.decisionInteraction.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        question: `Prevention exception for BI-DEFECT: ${why}`, chosenOptionId: choice, createdAt: { gt: date },
      }),
    }));
  });

  it("will not reclose on the same active prevention reopened by recurrence", async () => {
    const target = {
      id: "target", itemId: "BI-HARDEN", scopeKind: "common", organizationId: "org-1",
      body: "Prevents BI-DEFECT", status: "open", createdAt: new Date(date.getTime() - 1000), completedAt: null,
    };
    const db = { ...exceptionDb(null, date), backlogItem: { findUnique: vi.fn(async () => target) } };
    await expect(resolveDefectPrevention({ db: db as never,
      item: { ...item, body: "## Prevention\n\nBacklog: BI-HARDEN" } })).resolves.toBeNull();
  });
});
