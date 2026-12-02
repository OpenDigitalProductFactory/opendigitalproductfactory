// BI-42399593: a done transition records the delivered work's outcome
// observation in its own transaction, isolated by a savepoint so that a
// recording failure never blocks or reverses the delivery.
import { describe, expect, it, vi } from "vitest";

vi.mock("./canonical-artifact-discovery", () => ({ prepareCurrentDesignObservation: vi.fn(async () => ({
  evidence: { state: "not-applicable" }, admissionGuard: async () => ({ state: "not-applicable" }),
})) }));

import type { InitiativeReadinessDecision } from "./types";
import { completeBacklogItemTransition } from "./backlog-terminal-transition";

const allowed: InitiativeReadinessDecision = {
  decisionId: "unpersisted",
  policyVersion: "initiative-readiness.v1",
  subject: { kind: "backlog-item", id: "BI-1" },
  transitionObject: { kind: "backlog-item", id: "row-1", expectedVersion: "in-progress", targetState: "done" },
  profile: "feature",
  target: "completion",
  verdict: "allowed",
  satisfied: [],
  unmet: [],
  blockers: [],
  evaluatedAt: "2026-10-28T08:00:00.000Z",
};

function fakeDb(casCount = 1, overrides: Record<string, unknown> = {}, target: unknown = null) {
  const statements: string[] = [];
  const item = {
    id: "row-1", itemId: "BI-1", status: "in-progress", workType: "feature",
    type: "portfolio", source: "user-request", scopeKind: "platform",
    archetypeCategories: [], archetypeIds: [], organizationId: null, epicId: null,
    claimedAt: new Date("2026-10-28T07:00:00.000Z"), createdAt: new Date("2026-10-28T06:00:00.000Z"),
    digitalProductId: null, activeBuild: null, productObjectiveWork: [],
    ...overrides,
  };
  const tx = {
    $queryRawUnsafe: vi.fn(async () => []),
    $executeRawUnsafe: vi.fn(async (query: string) => { statements.push(query); return 0; }),
    backlogItem: {
      findFirst: vi.fn(async () => item),
      findUnique: vi.fn(async (args: { where: { itemId?: string } }) => args.where.itemId ? target : item),
      updateMany: vi.fn(async () => ({ count: casCount })),
    },
    backlogItemActivity: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn<() => Promise<{ recordedAt: Date } | null>>().mockResolvedValue(null),
      create: vi.fn(async (args: unknown) => args),
    },
    decisionInteraction: { findFirst: vi.fn<(args: unknown) => Promise<Record<string, unknown> | null>>().mockResolvedValue(null) },
    agent: { findMany: vi.fn(async () => [{ agentId: "AGT-1" }]) },
    workroom: { findFirst: vi.fn<() => Promise<{ scopeClaims: unknown } | null>>().mockResolvedValue(null) },
    authorizationDecisionLog: { create: vi.fn(async (args: unknown) => args) },
  };
  return { tx, statements, db: { $transaction: async <T>(work: (client: typeof tx) => Promise<T>) => work(tx) } };
}

const actor = { actorType: "agent" as const, actorRef: "AGT-1", humanContextRef: "user-1", agentContextRef: "AGT-1" };
const authority = {
  organizationId: "org-1",
  actionKey: "complete_backlog_item",
  objectRef: "BI-1",
  rationale: { capability: "manage_backlog" },
  authoritySnapshot: {
    decision: "allow" as const,
    effectiveHumanCapability: "manage_backlog",
    effectiveAgentGrant: "initiative_completion",
    tokenScope: "organization",
    organizationId: "org-1",
    actionKey: "complete_backlog_item",
    policyVersion: "coworker-authority.v1",
  },
};

const dependencies = {
  resolveDeploymentClosure: async () => ({ kind: "unavailable" as const, reason: "isolated fixture" }),
  resolveCompletionEvidence: async () => ({ kind: "not-found" as const, itemId: "BI-1" }),
  reconcileObjectives: () => ({ state: "missing" as const, baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
  resolveMergeDelivery: async () => "merged" as const,
  resolveHasDesignSpec: async () => false,
  projectReadiness: () => ({ governed: true, baselineId: null, inheritedFrom: null,
    artifactHints: { hasSpec: false, hasPlan: false }, planArtifact: null, decision: allowed }) as never,
};

function complete(
  fake: ReturnType<typeof fakeDb>,
  recordDeliveredOutcome: (tx: unknown, input: { backlogItemRowId: string; observedAt: Date }) => Promise<unknown>,
  resolvePreventionPr?: (input: { itemId: string; pullRequest: number; after: Date | null }) => Promise<string | null>,
  additionalData?: Record<string, unknown>,
) {
  return completeBacklogItemTransition({
    db: fake.db as never,
    itemId: "BI-1",
    expectedStatus: "in-progress",
    resolution: "Merged through the queue.",
    completionEvidence: {},
    actor,
    authority,
    evaluatedAt: "2026-10-28T08:00:00.000Z",
    ...(additionalData ? { additionalData } : {}),
    dependencies: { ...dependencies, ...(resolvePreventionPr ? { resolvePreventionPr } : {}) },
    recordDeliveredOutcome,
  });
}

describe("delivered outcome recording on the done transition", () => {
  it("refuses a merged defect with no prevention before changing status or recording delivery", async () => {
    const fake = fakeDb(1, { workType: "bug" });
    const recorder = vi.fn(async () => ({ recorded: true }));

    const result = await complete(fake, recorder);

    expect(result).toMatchObject({ ok: false, code: "PREVENTION_EVIDENCE_REQUIRED" });
    expect(fake.tx.backlogItem.updateMany).not.toHaveBeenCalled();
    expect(recorder).not.toHaveBeenCalled();
  });

  it("still refuses after a human-filed defect was reclassified in a separate write", async () => {
    const beforeEdit = { workType: "bug", source: "user-request", defectTracked: true };
    const fake = fakeDb(1, { ...beforeEdit, workType: "feature" });
    expect(await complete(fake, vi.fn())).toMatchObject({ ok: false, code: "PREVENTION_EVIDENCE_REQUIRED" });
    expect(fake.tx.backlogItem.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["an unrelated open item", { body: null }],
    ["a defect as prevention", { workType: "bug" }],
    ["an item previously tracked as a defect", { defectTracked: true }],
    ["a mutually linked prevention item", { body: "Prevents BI-1\n\n## Prevention\n\nBacklog: BI-1" }],
    ["an indirect prevention chain", { body: "Prevents BI-1\n\n## Prevention\n\nBacklog: BI-OTHER" }],
    ["an item that was done before the defect existed", { status: "done", completedAt: new Date("2026-10-27T06:00:00Z") }],
    ["a mirror owned by another installation", { body: "Prevents BI-1\n\n[origin:federatedWork:inst_cccccccccccccccccccccccccccccccc:BI-HARDEN]" }],
    ["a different planning scope", { scopeKind: "common" }],
    ["a different organization in the same planning scope", { organizationId: "other-org" }],
    ["a retired prevention item with the correct declaration", { status: "retired" }],
    ["itself", { id: "row-1", itemId: "BI-1" }],
  ] as const)("refuses %s as linked prevention", async (_description, overrides) => {
    const fake = fakeDb(1, { workType: "bug", createdAt: new Date("2026-10-28T06:00:00Z"),
      body: "## Prevention\n\nBacklog: BI-HARDEN" }, {
      id: "row-2", itemId: "BI-HARDEN", workType: "feature", scopeKind: "platform", organizationId: null,
      body: "Prevents BI-1", status: "open", completedAt: null, ...overrides,
    });
    expect(await complete(fake, vi.fn())).toMatchObject({ ok: false, code: "PREVENTION_EVIDENCE_REQUIRED" });
  });

  it.each([
    { activeBuild: { kind: "fix", verificationOut: null, uxVerificationStatus: null } },
    { source: "functional-test-failure" },
  ])("requires prevention from an authoritative defect trigger: %j", async (fields) => {
    expect(await complete(fakeDb(1, fields), vi.fn())).toMatchObject({ ok: false, code: "PREVENTION_EVIDENCE_REQUIRED" });
  });

  it("accepts and records an owned linked prevention before recording the outcome", async () => {
    const fake = fakeDb(1, { workType: "bug", body: "## Prevention\n\nBacklog: BI-HARDEN" }, {
      id: "row-2", itemId: "BI-HARDEN", body: "Prevents BI-1", organizationId: null, scopeKind: "platform", status: "open",
    });
    const recorder = vi.fn(async () => undefined);
    expect((await complete(fake, recorder)).ok).toBe(true);
    expect(fake.tx.backlogItemActivity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: "status_change", payload: expect.objectContaining({
        prevention: { kind: "backlog", itemId: "BI-HARDEN" },
      }) }),
    });
    expect(recorder).toHaveBeenCalledTimes(1);
  });

  it("checks the proposed classification and proposed prevention when an editor closes in the same write", async () => {
    const target = { id: "row-2", itemId: "BI-HARDEN", body: "Prevents BI-1", organizationId: null, scopeKind: "platform", status: "open" };
    const fake = fakeDb(1, {}, target);
    const record = vi.fn();
    expect(await complete(fake, record, undefined, { workType: "bug" })).toMatchObject({
      ok: false, code: "PREVENTION_EVIDENCE_REQUIRED",
    });
    expect(record).not.toHaveBeenCalled();
    expect(await complete(fake, record, undefined, { source: "functional-test-failure" })).toMatchObject({
      ok: false, code: "PREVENTION_EVIDENCE_REQUIRED",
    });
    expect(record).not.toHaveBeenCalled();
    expect((await complete(fake, record, undefined, { workType: "bug", body: "## Prevention\n\nBacklog: BI-HARDEN" })).ok).toBe(true);
  });

  it("requires prevention even on a declared break-fix filed as a non-bug", async () => {
    const fake = fakeDb();
    fake.tx.backlogItemActivity.findMany.mockResolvedValue([{ kind: "break_fix_declared" }] as never);
    expect(await complete(fake, vi.fn())).toMatchObject({ ok: false, code: "PREVENTION_EVIDENCE_REQUIRED" });
  });

  it("requires prevention for a bound break-fix shape without a declaration activity", async () => {
    const fake = fakeDb();
    fake.tx.workroom.findFirst.mockResolvedValue({ scopeClaims: [{ workShape: "delivery-break-fix@1.0.0" }] });
    const result = await complete(fake, vi.fn());
    expect(result.decision.unmet.map(entry => entry.code)).toContain("PREVENTION_EVIDENCE_REQUIRED");
  });

  it("rejects a retired or foreign prevention item even when its ID resolves", async () => {
    const item = { workType: "bug", body: "## Prevention\n\nBacklog: BI-HARDEN" };
    const related = { id: "row-2", itemId: "BI-HARDEN", body: null, organizationId: null, scopeKind: "platform", status: "open" };
    for (const target of [{ ...related, status: "retired" }, { ...related, organizationId: "other-org" }]) {
      const fake = fakeDb(1, item, target);
      expect(await complete(fake, vi.fn())).toMatchObject({ ok: false, code: "PREVENTION_EVIDENCE_REQUIRED" });
      expect(fake.tx.backlogItem.updateMany).not.toHaveBeenCalled();
    }
  });

  it("accepts a landed prevention PR and records the immutable squash SHA", async () => {
    const fake = fakeDb(1, { workType: "bug", body: "## Prevention\n\nMerged PR: #123" });
    const sha = "a".repeat(40);
    const read = vi.fn(async () => sha);
    expect((await complete(fake, vi.fn(), read)).ok).toBe(true);
    expect(read).toHaveBeenCalledWith({ itemId: "BI-1", pullRequest: 123, after: null });
    expect(fake.tx.backlogItemActivity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: "status_change", payload: expect.objectContaining({
        prevention: { kind: "pull-request", pullRequest: 123, commitSha: sha },
      }) }),
    });
  });

  it("refuses if the named PR did not land prevention for the current attempt", async () => {
    const fake = fakeDb(1, { workType: "bug", body: "## Prevention\n\nMerged PR: #123" });
    const after = new Date("2026-10-27T08:00:00.000Z");
    fake.tx.backlogItemActivity.findFirst.mockResolvedValue({ recordedAt: after });
    const read = vi.fn(async () => null);
    expect(await complete(fake, vi.fn(), read)).toMatchObject({ ok: false, code: "PREVENTION_EVIDENCE_REQUIRED" });
    expect(read).toHaveBeenCalledWith({ itemId: "BI-1", pullRequest: 123, after });
  });

  it("accepts no-prevention only with a recorded decision for the same item, scope and reason", async () => {
    const fake = fakeDb(1, { workType: "bug", body: "## Prevention\n\nNo prevention: DI-1234567890AB — Vendor contract precludes changes." });
    const recorder = vi.fn(async () => undefined);
    expect(await complete(fake, recorder)).toMatchObject({ ok: false, code: "PREVENTION_EVIDENCE_REQUIRED" });
    expect(recorder).not.toHaveBeenCalled();
    fake.tx.decisionInteraction.findFirst.mockResolvedValue({
      gateKey: "kernel-consult", escalationRoute: "decided", gateFallbackUsed: false,
      recommendedOptionId: "no-prevention-possible", profile: { ownerOrganizationId: null }, agentId: "AGT-1",
      humanOutcome: { type: "kernel-consult-resolution", chosenOptionId: "no-prevention-possible",
        recorder: { kind: "agent", id: "AGT-INDEPENDENT" } },
    });
    expect((await complete(fake, recorder)).ok).toBe(true);
    expect(fake.tx.decisionInteraction.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        interactionId: "DI-1234567890AB", chosenOptionId: "no-prevention-possible",
        question: "Prevention exception for BI-1: Vendor contract precludes changes.",
      }),
    }));
  });

  it("refuses a no-prevention decision recorded by the same authenticated agent closing the defect", async () => {
    const fake = fakeDb(1, { workType: "bug", body: "## Prevention\n\nNo prevention: DI-1234567890AB — Vendor contract precludes changes." });
    fake.tx.decisionInteraction.findFirst.mockResolvedValue({
      id: "decision-row", gateKey: "kernel-consult", escalationRoute: "decided", agentId: "AGT-1",
      gateFallbackUsed: false, profile: { ownerOrganizationId: null }, recommendedOptionId: "no-prevention-possible",
      humanOutcome: { type: "kernel-consult-resolution", chosenOptionId: "no-prevention-possible",
        recorder: { kind: "agent", id: "AGT-1" } },
    } as never);
    expect(await complete(fake, vi.fn())).toMatchObject({ ok: false, code: "PREVENTION_EVIDENCE_REQUIRED" });
  });

  it("records the delivered item's outcome inside the transition, behind a savepoint", async () => {
    const fake = fakeDb();
    const recorder = vi.fn(async () => ({ recorded: true }));

    const result = await complete(fake, recorder);

    expect(result.ok).toBe(true);
    expect(recorder).toHaveBeenCalledWith(fake.tx, {
      backlogItemRowId: "row-1",
      observedAt: new Date("2026-10-28T08:00:00.000Z"),
    });
    expect(fake.statements).toEqual([
      expect.stringMatching(/^SAVEPOINT /),
      expect.stringMatching(/^RELEASE SAVEPOINT /),
    ]);
  });

  it("keeps the delivery when recording fails, rolling back only the recording", async () => {
    const fake = fakeDb();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await complete(fake, async () => { throw new Error("objective store unavailable"); });

    expect(result.ok).toBe(true);
    expect(fake.tx.backlogItem.updateMany).toHaveBeenCalledTimes(1);
    expect(fake.statements).toEqual([
      expect.stringMatching(/^SAVEPOINT /),
      expect.stringMatching(/^ROLLBACK TO SAVEPOINT /),
      expect.stringMatching(/^RELEASE SAVEPOINT /),
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("BI-1"), expect.any(Error));
    warn.mockRestore();
  });

  it("records nothing when the compare-and-set did not move the item", async () => {
    const fake = fakeDb(0);
    const recorder = vi.fn(async () => ({ recorded: true }));

    await complete(fake, recorder).catch(() => undefined);

    expect(recorder).not.toHaveBeenCalled();
  });
});
