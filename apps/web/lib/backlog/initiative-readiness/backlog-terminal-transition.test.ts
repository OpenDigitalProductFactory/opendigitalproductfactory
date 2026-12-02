import { describe, expect, it, vi } from "vitest";

vi.mock("./canonical-artifact-discovery", () => ({ prepareCurrentDesignObservation: vi.fn(async () => ({
  evidence: { state: "not-applicable" }, admissionGuard: async () => ({ state: "not-applicable" }),
})) }));

import type { InitiativeReadinessDecision } from "./types";
import { completeBacklogItemTransition } from "./backlog-terminal-transition";
import { readinessRequirement } from "@/lib/backlog/initiative-readiness/readiness-guidance";

function projected(verdict: "allowed" | "input-required") {
  const decision: InitiativeReadinessDecision = {
    decisionId: "unpersisted",
    policyVersion: "initiative-readiness.v1",
    subject: { kind: "backlog-item", id: "BI-1" },
    transitionObject: { kind: "backlog-item", id: "row-1", expectedVersion: "in-progress", targetState: "done" },
    profile: "feature",
    target: "completion",
    verdict,
    satisfied: [],
    unmet: verdict === "allowed" ? [] : [readinessRequirement({
      code: "OBJECTIVE_RECONCILIATION_REQUIRED",
      state: "missing",
      accountableRole: "acceptance-reviewer",
    })],
    blockers: [],
    evaluatedAt: "2026-08-22T08:00:00.000Z",
  };
  return { governed: true, baselineId: "BASE-1", inheritedFrom: null, artifactHints: { hasSpec: true, hasPlan: true }, planArtifact: null, decision };
}

function fakeDb(casCount = 1, workType = "feature", itemOverrides: Record<string, unknown> = {}, scopeClaims: unknown = null) {
  const creates: unknown[] = [];
  const updateMany = vi.fn(async () => ({ count: casCount }));
  const item = {
    id: "row-1", itemId: "BI-1", status: "in-progress", workType,
    type: "portfolio", source: "user-request", scopeKind: "platform",
    archetypeCategories: [], archetypeIds: [], organizationId: "org-1", epicId: null,
    claimedAt: new Date("2026-08-22T07:00:00.000Z"), createdAt: new Date("2026-08-22T06:00:00.000Z"),
    digitalProductId: null, activeBuild: null, productObjectiveWork: [],
    ...itemOverrides,
  };
  const tx = {
    $queryRawUnsafe: vi.fn(async () => []),
    backlogItem: {
      findFirst: vi.fn(async () => item),
      findUnique: vi.fn(async (query?: { where: { itemId?: string } }) =>
        query?.where.itemId === "BI-HARDEN"
          ? { ...item, id: "row-harden", itemId: "BI-HARDEN", status: "open", workType: "feature", body: "Prevents BI-1" }
          : item),
      updateMany,
    },
    backlogItemActivity: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      create: vi.fn(async (args: unknown) => { creates.push(args); return args; }),
    },
    authorizationDecisionLog: { create: vi.fn(async (args: unknown) => args) },
    ...(scopeClaims ? { workroom: { findFirst: vi.fn(async () => ({ scopeClaims })) } } : {}),
  };
  return {
    creates,
    updateMany,
    db: { $transaction: async <T>(work: (client: typeof tx) => Promise<T>) => work(tx) },
  };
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

describe("completeBacklogItemTransition", () => {
  it.each([" refactor ", "future-kind", ""])("refuses malformed workType %j without a terminal mutation", async (workType) => {
    const fake = fakeDb(1, workType, { activeBuild: { kind: "feature" } });
    const result = await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Attempted completion with an invalid persisted classification.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({
          kind: "evaluated",
          item: { id: "row-1", itemId: "BI-1", status: "in-progress", workType },
          verdict: { allowed: true, noOp: false, normalizedManifest: null, blockers: [], nextAction: null },
        }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "signal-unavailable",
      },
    });

    expect(result).toMatchObject({ ok: false, code: "CLASSIFICATION_REQUIRED" });
    expect(fake.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a refactor completion with missing governed evidence instead of passing as doc-only", async () => {
    const fake = fakeDb(1, "refactor");
    const result = await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Refactored the governed boundary.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({
          kind: "evaluated",
          item: { id: "row-1", itemId: "BI-1", status: "in-progress", workType: "refactor" },
          verdict: {
            allowed: true,
            noOp: false,
            normalizedManifest: {
              workClass: "implementation",
              evidenceActivityIds: ["E-1"],
              useActiveBuildEvidence: false,
            },
            blockers: [],
            nextAction: null,
          },
        }),
        reconcileObjectives: () => ({
          state: "missing",
          baselineId: null,
          evidenceRefs: [],
          requiredStatementIds: [],
        }),
        // Never let a unit test reach the real clone or the network.
        resolveMergeDelivery: async () => "signal-unavailable",
      },
    });

    expect(result).toMatchObject({ ok: false, decision: { profile: "feature" } });
    expect(fake.updateMany).not.toHaveBeenCalled();
  });

  it("does not mutate when server-derived objective reconciliation is incomplete", async () => {
    const fake = fakeDb();
    const result = await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Implemented the governed change.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "evaluated", item: { id: "row-1", itemId: "BI-1", status: "in-progress", workType: "feature" }, verdict: { allowed: true, noOp: false, normalizedManifest: null, blockers: [], nextAction: null } }),
        reconcileObjectives: () => ({ state: "missing", baselineId: "BASE-1", evidenceRefs: [], requiredStatementIds: ["OBJ-1"] }),
        resolveMergeDelivery: async () => "not-merged" as const,
        projectReadiness: () => projected("input-required"),
      },
    });

    expect(result).toMatchObject({ ok: false, code: "OBJECTIVE_RECONCILIATION_REQUIRED" });
    expect(fake.updateMany).not.toHaveBeenCalled();
  });

  it("accepts cited substantive evidence for doc-only completion without inventing objective reconciliation", async () => {
    const fake = fakeDb(1, "doc");
    const seen: Array<{ completion: { acceptanceEvidence: string; objectiveReconciliation: string; evidenceRefs: Record<string, string[]> } }> = [];
    const result = await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Updated and manually accepted the documentation.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({
          kind: "evaluated",
          item: { id: "row-1", itemId: "BI-1", status: "in-progress", workType: "doc" },
          verdict: {
            allowed: true,
            noOp: false,
            normalizedManifest: {
              workClass: "documentation",
              evidenceActivityIds: ["E-DOC", "E-ACCEPT"],
              useActiveBuildEvidence: false,
            },
            acceptanceEvidenceRefs: ["E-ACCEPT"],
            blockers: [],
            nextAction: null,
          },
        }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "not-merged" as const,
        projectReadiness: ((input: { completion: { acceptanceEvidence: string; objectiveReconciliation: string; evidenceRefs: Record<string, string[]> } }) => {
          seen.push(input);
          return projected("allowed");
        }) as never,
      },
    });

    expect(result.ok).toBe(true);
    expect(seen[0]?.completion.acceptanceEvidence).toBe("pass");
    expect(seen[0]?.completion.objectiveReconciliation).toBe("missing");
    expect(seen[0]?.completion.evidenceRefs.ACCEPTANCE_EVIDENCE_REQUIRED).toEqual(["E-ACCEPT"]);
  });

  it("does not let manual evidence bypass objective reconciliation for implementation completion", async () => {
    const fake = fakeDb(1, "feature");
    const seen: Array<{ completion: { acceptanceEvidence: string } }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Implemented the feature.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({
          kind: "evaluated",
          item: { id: "row-1", itemId: "BI-1", status: "in-progress", workType: "feature" },
          verdict: {
            allowed: true,
            noOp: false,
            normalizedManifest: {
              workClass: "implementation",
              evidenceActivityIds: ["E-SOURCE", "E-TEST", "E-BUILD", "E-MANUAL"],
              useActiveBuildEvidence: false,
            },
            acceptanceEvidenceRefs: ["E-MANUAL"],
            blockers: [],
            nextAction: null,
          },
        }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "not-merged" as const,
        projectReadiness: ((input: { completion: { acceptanceEvidence: string } }) => {
          seen.push(input);
          return projected("input-required");
        }) as never,
      },
    });

    expect(seen[0]?.completion.acceptanceEvidence).toBe("missing");
    expect(fake.updateMany).not.toHaveBeenCalled();
  });

  it("BI-05F8860A: a small-shape item is accepted by cited manual evidence, without objective reconciliation", async () => {
    const fake = fakeDb(1, "bug", { body: "## Prevention\n\nBacklog: BI-HARDEN" },
      [{ workShape: "delivery-small@1.0.0", recordedAt: "2026-09-07T00:43:51.594Z" }]);
    const seen: Array<{ completion: { acceptanceEvidence: string; objectiveReconciliation: string; evidenceRefs: Record<string, string[]> } }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Fixed and merged.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({
          kind: "evaluated",
          item: { id: "row-1", itemId: "BI-1", status: "in-progress", workType: "bug" },
          verdict: {
            allowed: true,
            noOp: false,
            normalizedManifest: {
              workClass: "implementation",
              evidenceActivityIds: ["E-SOURCE", "E-TEST", "E-BUILD", "E-ACCEPT"],
              useActiveBuildEvidence: false,
            },
            acceptanceEvidenceRefs: ["E-ACCEPT"],
            blockers: [],
            nextAction: null,
          },
        }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "not-merged" as const,
        projectReadiness: ((input: { completion: { acceptanceEvidence: string; objectiveReconciliation: string; evidenceRefs: Record<string, string[]> } }) => {
          seen.push(input);
          return projected("allowed");
        }) as never,
      },
    });

    expect(seen[0]?.completion.acceptanceEvidence).toBe("pass");
    expect(seen[0]?.completion.objectiveReconciliation).toBe("pass");
    expect(seen[0]?.completion.evidenceRefs.ACCEPTANCE_EVIDENCE_REQUIRED).toEqual(["E-ACCEPT"]);
    expect(fake.updateMany).toHaveBeenCalled();
  });

  it("BI-05F8860A: an UNSHAPED implementation item still needs objective reconciliation (v2 unchanged)", async () => {
    const fake = fakeDb(1, "bug");
    const seen: Array<{ completion: { acceptanceEvidence: string } }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Fixed.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({
          kind: "evaluated",
          item: { id: "row-1", itemId: "BI-1", status: "in-progress", workType: "bug" },
          verdict: {
            allowed: true,
            noOp: false,
            normalizedManifest: { workClass: "implementation", evidenceActivityIds: ["E-ACCEPT"], useActiveBuildEvidence: false },
            acceptanceEvidenceRefs: ["E-ACCEPT"],
            blockers: [],
            nextAction: null,
          },
        }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "not-merged" as const,
        projectReadiness: ((input: { completion: { acceptanceEvidence: string } }) => { seen.push(input); return projected("input-required"); }) as never,
      },
    });
    expect(seen[0]?.completion.acceptanceEvidence).toBe("missing");
  });

  it("uses an exact status compare-and-set and records the status change after allowed readiness", async () => {
    const fake = fakeDb();
    const result = await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Implemented the governed change.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "evaluated", item: { id: "row-1", itemId: "BI-1", status: "in-progress", workType: "feature" }, verdict: { allowed: true, noOp: false, normalizedManifest: { workClass: "implementation", evidenceActivityIds: ["E-1"], useActiveBuildEvidence: false }, blockers: [], nextAction: null } }),
        reconcileObjectives: () => ({ state: "pass", baselineId: "BASE-1", evidenceRefs: ["E-1"], requiredStatementIds: ["OBJ-1"] }),
        resolveMergeDelivery: async () => "not-merged" as const,
        projectReadiness: () => projected("allowed"),
      },
    });

    expect(result.ok).toBe(true);
    expect(fake.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "row-1", status: "in-progress" },
      data: expect.objectContaining({ status: "done", claimStatus: "released" }),
    }));
    expect(fake.creates).toEqual(expect.arrayContaining([
      expect.objectContaining({ data: expect.objectContaining({ kind: "status_change" }) }),
    ]));
  });

  it("reconciles evidence for an already-done item without rewriting its completion timestamp or status history", async () => {
    const completedAt = new Date("2026-08-22T07:30:00.000Z");
    const fake = fakeDb(1, "feature", { status: "done", completedAt });
    const result = await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "done",
      resolution: "Reconciled governed delivery evidence.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "evaluated", item: { id: "row-1", itemId: "BI-1", status: "done", workType: "feature" }, verdict: { allowed: true, noOp: false, normalizedManifest: { workClass: "implementation", evidenceActivityIds: ["E-1"], useActiveBuildEvidence: false }, blockers: [], nextAction: null } }),
        reconcileObjectives: () => ({ state: "pass", baselineId: "BASE-1", evidenceRefs: ["E-1"], requiredStatementIds: ["OBJ-1"] }),
        resolveMergeDelivery: async () => "not-merged" as const,
        projectReadiness: () => projected("allowed"),
      },
    });

    expect(result.ok).toBe(true);
    const update = (fake.updateMany.mock.calls as unknown as Array<[
      { data: Record<string, unknown> },
    ]>)[0]?.[0];
    expect(update.data).not.toHaveProperty("completedAt");
    expect(fake.creates).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ data: expect.objectContaining({ kind: "status_change" }) }),
    ]));
  });

  it("BI-B04A0203: a merge through CI + the merge queue satisfies delivery even with a missing manifest", async () => {
    const fake = fakeDb();
    const seen: Array<{ deliveryEvidence: string; requirementReasons?: Record<string, string[]> }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Landed direct through the merge queue.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        // No hand-built manifest — delivery would otherwise read `missing`.
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        reconcileObjectives: () => ({ state: "pass", baselineId: "BASE-1", evidenceRefs: ["E-1"], requiredStatementIds: ["OBJ-1"] }),
        resolveMergeDelivery: async () => "merged" as const,
        projectReadiness: ((input: { completion: { deliveryEvidence: string; requirementReasons?: Record<string, string[]> } }) => { seen.push(input.completion); return projected("allowed"); }) as never,
      },
    });
    expect(seen[0]?.deliveryEvidence).toBe("pass");
    // The stale "missing production-build" reason is cleared, not carried.
    expect(seen[0]?.requirementReasons?.DELIVERY_EVIDENCE_REQUIRED ?? []).toEqual([]);
  });

  it("BI-B04A0203: the merge signal is asked with the item's work type, so an attested doc PR closes only a doc item", async () => {
    const fake = fakeDb();
    const asked: Array<{ itemRowId: string; itemId: string; workType?: string | null }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Landed through the merge queue.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async (args) => { asked.push(args); return "merged" as const; },
        projectReadiness: (() => projected("allowed")) as never,
      },
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.workType).toBe("feature");
    expect(asked[0]?.itemId).toBe("BI-1");
  });

  it("BI-B04A0203: an UNMERGED branch falls back to the recorded delivery manifest", async () => {
    const fake = fakeDb();
    const seen: Array<{ deliveryEvidence: string }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Not yet merged.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        reconcileObjectives: () => ({ state: "missing", baselineId: "BASE-1", evidenceRefs: [], requiredStatementIds: ["OBJ-1"] }),
        resolveMergeDelivery: async () => "not-merged" as const,
        projectReadiness: ((input: { completion: { deliveryEvidence: string } }) => { seen.push(input.completion); return projected("input-required"); }) as never,
      },
    });
    expect(seen[0]?.deliveryEvidence).toBe("missing");
  });

  it("EP-4614F35E: RECOGNIZES direct-merge platform work merged through the gates (relaxes design + acceptance)", async () => {
    // platform scope, no build, no product, no objective, merged, spec present.
    const fake = fakeDb(1, "feature", { scopeKind: "platform", digitalProductId: null, activeBuild: null, productObjectiveWork: [] });
    const seen: Array<{ recognizeMergeThroughGates?: boolean; completion: { deliveryEvidence: string; acceptanceEvidence: string; objectiveReconciliation: string } }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Direct-merge platform work landed through the merge queue.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        // No objective baseline to reconcile (the whole point — merged platform work).
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "merged" as const,
        resolveHasDesignSpec: async () => true,
        projectReadiness: ((input: { recognizeMergeThroughGates?: boolean; completion: { deliveryEvidence: string; acceptanceEvidence: string; objectiveReconciliation: string } }) => { seen.push(input); return projected("allowed"); }) as never,
      },
    });
    expect(seen[0]?.recognizeMergeThroughGates).toBe(true);
    expect(seen[0]?.completion.deliveryEvidence).toBe("pass");
    expect(seen[0]?.completion.acceptanceEvidence).toBe("pass");
    expect(seen[0]?.completion.objectiveReconciliation).toBe("pass");
  });

  it("BI-B1B44777: does NOT recognize contractual work even when merged", async () => {
    const fake = fakeDb(1, "feature", { scopeKind: "platform", digitalProductId: "DP-1", lifecycleTags: ["contractual"] });
    const seen: Array<{ recognizeMergeThroughGates?: boolean; completion: { acceptanceEvidence: string } }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Contractual feature — separate acceptance required.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "merged" as const,
        resolveHasDesignSpec: async () => true,
        projectReadiness: ((input: { recognizeMergeThroughGates?: boolean; completion: { acceptanceEvidence: string } }) => { seen.push(input); return projected("input-required"); }) as never,
      },
    });
    expect(seen[0]?.recognizeMergeThroughGates).toBe(false);
    // Acceptance is NOT waved through for contractual work with no reconciliation.
    expect(seen[0]?.completion.acceptanceEvidence).toBe("missing");
  });
});

describe("merge signal unavailability is reported, never disguised as a negative (BI-043946C5)", () => {
  it("does NOT recognize direct-merge work when the signal could not run, and says so on every requirement it would have satisfied", async () => {
    // Identical to the recognition case above in EVERY term except the signal:
    // platform scope, no build, no product, no objective, design spec present.
    // The only difference is that no runtime could answer whether it merged.
    const fake = fakeDb(1, "feature", { scopeKind: "platform", digitalProductId: null, activeBuild: null, productObjectiveWork: [] });
    const seen: Array<{
      recognizeMergeThroughGates?: boolean;
      completion: { requirementReasons?: Partial<Record<string, string[]>> };
    }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Landed through the merge queue, but this runtime has no checkout to prove it.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "signal-unavailable" as const,
        resolveHasDesignSpec: async () => true,
        projectReadiness: ((input: {
          recognizeMergeThroughGates?: boolean;
          completion: { requirementReasons?: Partial<Record<string, string[]>> };
        }) => { seen.push(input); return projected("input-required"); }) as never,
      },
    });
    // Governance still fails safe: unknown is never treated as merged.
    expect(seen[0]?.recognizeMergeThroughGates).toBe(false);
    const reasons = seen[0]?.completion.requirementReasons;
    for (const code of ["DELIVERY_EVIDENCE_REQUIRED", "ACCEPTANCE_EVIDENCE_REQUIRED", "OBJECTIVE_RECONCILIATION_REQUIRED"]) {
      const text = (reasons?.[code] ?? []).join(" ");
      expect(text, `${code} must carry the unavailability reason`).toContain("could not run on this runtime");
      expect(text, `${code} must not be reported as a negative verdict`).toContain("UNKNOWN");
      expect(text).toContain("DPF_MERGE_SIGNAL_ROOT");
    }
  });

  it("stays silent about the signal when the item could never qualify anyway", async () => {
    // Contractual work keeps its acceptance step regardless of the signal
    // (BI-B1B44777), so naming an unavailable merge probe would be noise
    // pointing at a lever that would change nothing.
    const fake = fakeDb(1, "feature", { scopeKind: "platform", digitalProductId: "DP-1", lifecycleTags: ["contractual"] });
    const seen: Array<{ completion: { requirementReasons?: Partial<Record<string, string[]>> } }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Product feature.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "signal-unavailable" as const,
        resolveHasDesignSpec: async () => true,
        projectReadiness: ((input: { completion: { requirementReasons?: Partial<Record<string, string[]>> } }) => { seen.push(input); return projected("input-required"); }) as never,
      },
    });
    const reasons = seen[0]?.completion.requirementReasons;
    expect((reasons?.ACCEPTANCE_EVIDENCE_REQUIRED ?? []).join(" ")).not.toContain("could not run");
    expect((reasons?.OBJECTIVE_RECONCILIATION_REQUIRED ?? []).join(" ")).not.toContain("could not run");
  });

  it("a measured negative carries no unavailability text", async () => {
    const fake = fakeDb(1, "feature", { scopeKind: "platform", digitalProductId: null, activeBuild: null, productObjectiveWork: [] });
    const seen: Array<{ completion: { requirementReasons?: Partial<Record<string, string[]>> } }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Not merged.",
      completionEvidence: {},
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "not-merged" as const,
        resolveHasDesignSpec: async () => true,
        projectReadiness: ((input: { completion: { requirementReasons?: Partial<Record<string, string[]>> } }) => { seen.push(input); return projected("input-required"); }) as never,
      },
    });
    const reasons = seen[0]?.completion.requirementReasons;
    expect((reasons?.DELIVERY_EVIDENCE_REQUIRED ?? []).join(" ")).not.toContain("could not run");
  });
});

describe("a failed completion manifest names itself, and is never disguised as a missing reviewer (BI-9D327C32)", () => {
  // Measured on BI-1F69D3F8: the manifest declared `ux: verified` but cited no
  // `ux_verified` row, so `validateApplicability` failed it. Because the change
  // had merged through branch protection the DELIVERY dimension passed anyway,
  // the manifest's blockers were dropped, and the author was told to dispatch an
  // independent acceptance reviewer — with `reviewerRoutes: []`. Two refusals,
  // cleared by adding one evidence row and changing nothing else.
  const failedManifest = {
    kind: "evaluated" as const,
    item: { id: "row-1", itemId: "BI-1", status: "in-progress", workType: "feature" },
    verdict: {
      allowed: false,
      noOp: false,
      normalizedManifest: { workClass: "implementation" as const, evidenceActivityIds: ["act-1"] },
      acceptanceEvidenceRefs: [],
      blockers: [{ code: "missing-dimension", message: "Completion evidence is missing ux", dimension: "ux" }],
      nextAction: "Record fresh evidence for ux with record_execution_evidence, then retry with those activity IDs.",
    },
  };

  it("carries the manifest's own blockers onto acceptance when a merge has already excused delivery", async () => {
    const fake = fakeDb(1, "feature", { scopeKind: "platform", digitalProductId: null, activeBuild: null, productObjectiveWork: [] });
    const seen: Array<{ completion: { requirementReasons?: Partial<Record<string, string[]>> } }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Merged through the queue; the manifest promises a ux row it never cites.",
      completionEvidence: { workClass: "implementation", evidenceActivityIds: ["act-1"], ux: { disposition: "verified" }, migration: { disposition: "not-applicable", reason: "no schema change" } },
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => failedManifest as never,
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "merged" as const,
        resolveHasDesignSpec: async () => true,
        projectReadiness: ((input: { completion: { requirementReasons?: Partial<Record<string, string[]>> } }) => { seen.push(input); return projected("input-required"); }) as never,
      },
    });

    const acceptance = (seen[0]?.completion.requirementReasons?.ACCEPTANCE_EVIDENCE_REQUIRED ?? []).join(" ");
    expect(acceptance, "acceptance must say the manifest is what failed").toContain("completion manifest did not pass");
    expect(acceptance, "acceptance must name the missing dimension").toContain("missing ux");
    expect(acceptance, "acceptance must point at the author, not a reviewer").toContain("author's to correct");
  });

  it("says nothing extra once the manifest passes", async () => {
    const fake = fakeDb(1, "feature", { scopeKind: "platform", digitalProductId: null, activeBuild: null, productObjectiveWork: [] });
    const seen: Array<{ completion: { requirementReasons?: Partial<Record<string, string[]>> } }> = [];
    await completeBacklogItemTransition({
      db: fake.db,
      itemId: "BI-1",
      expectedStatus: "in-progress",
      resolution: "Merged through the queue with a manifest that cites every promised dimension.",
      completionEvidence: { workClass: "implementation", evidenceActivityIds: ["act-1"] },
      actor,
      authority,
      dependencies: {
        resolveDeploymentClosure: async () => ({ kind: "unavailable", reason: "isolated legacy fixture" }),
        resolveCompletionEvidence: async () => ({ ...failedManifest, verdict: { ...failedManifest.verdict, allowed: true, blockers: [], nextAction: null } }) as never,
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "merged" as const,
        resolveHasDesignSpec: async () => true,
        projectReadiness: ((input: { completion: { requirementReasons?: Partial<Record<string, string[]>> } }) => { seen.push(input); return projected("input-required"); }) as never,
      },
    });

    const acceptance = (seen[0]?.completion.requirementReasons?.ACCEPTANCE_EVIDENCE_REQUIRED ?? []).join(" ");
    expect(acceptance).not.toContain("completion manifest did not pass");
  });
});

describe("pullRequestNumbersFromActivities (BI-AFE8BB73)", () => {
  it("reads distinct PR numbers from evidence links and ignores everything else", async () => {
    const { pullRequestNumbersFromActivities } = await import("./backlog-terminal-transition");
    expect(pullRequestNumbersFromActivities([
      { kind: "evidence", payload: { url: "https://github.com/o/r/pull/5119" } },
      { kind: "evidence", payload: { url: "https://github.com/o/r/pull/5119/files" } },
      { kind: "evidence", payload: { url: "https://github.com/o/r/pull/5124?x=1" } },
      { kind: "evidence", payload: { url: "https://github.com/o/r/issues/12" } },
      { kind: "initiative_gate_receipt", payload: { url: "https://github.com/o/r/pull/7" } },
      { kind: "evidence", payload: null },
    ])).toEqual([5119, 5124]);
  });
});

describe("deployment closure without acceptance fabrication", () => {
  const proof = { kind: "deployed" as const, runId: "SUR-1", repositoryFullName: "owner/repo", pullRequestNumber: 42,
    headSha: "a".repeat(40), mergeCommitSha: "b".repeat(40), targetSha: "c".repeat(40), servedSha: "d".repeat(40), completedAt: "2026-10-03T20:00:00.000Z" };
  it("closes delivery while preserving missing acceptance in the durable activity", async () => {
    const fake = fakeDb(1, "feature", { body: "## Acceptance\n- Shipped behavior" }, [{ workShape: "delivery-medium@1.0.0" }]);
    const result = await completeBacklogItemTransition({ db: fake.db, itemId: "BI-1", expectedStatus: "in-progress",
      resolution: "Deployed", completionEvidence: {}, actor, authority,
      dependencies: {
        resolveDeploymentClosure: async () => proof,
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "signal-unavailable",
      },
    });
    expect(result.ok).toBe(true);
    expect(result.decision.satisfied).toContainEqual(expect.objectContaining({ code: "ACCEPTANCE_EVIDENCE_REQUIRED", state: "not-applicable" }));
    expect(fake.creates).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ kind: "status_change",
      payload: expect.objectContaining({ closureBasis: "canonical-deployment", deployment: proof, acceptanceState: "missing" }) }) }));
  });
  it.each([{ lifecycleTags: ["contractual"] }, { scopeKind: "archetype-leaf", lifecycleTags: ["contractual"] }])("retains the acceptance contract for %j", async (overrides) => {
    const fake = fakeDb(1, "feature", overrides);
    const result = await completeBacklogItemTransition({ db: fake.db, itemId: "BI-1", expectedStatus: "in-progress",
      resolution: "Deployed", completionEvidence: {}, actor, authority, dependencies: {
        resolveDeploymentClosure: async () => proof,
        resolveCompletionEvidence: async () => ({ kind: "not-found", itemId: "BI-1" }),
        reconcileObjectives: () => ({ state: "missing", baselineId: null, evidenceRefs: [], requiredStatementIds: [] }),
        resolveMergeDelivery: async () => "signal-unavailable", projectReadiness: () => projected("input-required"),
      } });
    expect(result.ok).toBe(false);
    expect(fake.updateMany).not.toHaveBeenCalled();
  });
});
