import { beforeEach, describe, expect, it, vi } from "vitest";

const findUniqueMock = vi.fn();
const queueBuildReviewVerificationMock = vi.fn();
const dispatchIdeateMock = vi.fn();
const dispatchDesignFixMock = vi.fn();
const dispatchPlanMock = vi.fn();
const executeToolMock = vi.fn();
const txFindUniqueMock = vi.fn();
const txUpdateMock = vi.fn();
const txActivityCreateMock = vi.fn();
const platformDevConfigFindUniqueMock = vi.fn();
const autoResolveDecomposeMock = vi.fn();
const buildActivityFindManyMock = vi.fn();
const backlogItemActivityFindFirstMock = vi.fn();
const buildActivityCreateMock = vi.fn();
const buildActivityFindFirstMock = vi.fn();
const transactionMock = vi.fn();
const claimFindFirstMock = vi.fn();
const buildActivityDeleteMock = vi.fn();
const decideRegenerationMock = vi.fn();
vi.mock("@/lib/build/plan-traceability-regeneration", () => ({
  PLAN_TRACEABILITY_REGENERATION_TOOL: "plan-coverage:regenerated",
  decidePlanTraceabilityRegeneration: (...args: unknown[]) => decideRegenerationMock(...args),
}));

vi.mock("@dpf/db", () => ({
  prisma: {
    featureBuild: { findUnique: (...args: unknown[]) => findUniqueMock(...args) },
    platformDevConfig: { findUnique: (...args: unknown[]) => platformDevConfigFindUniqueMock(...args) },
    buildActivity: {
      findMany: (...args: unknown[]) => buildActivityFindManyMock(...args),
      create: (...args: unknown[]) => buildActivityCreateMock(...args),
      findFirst: (...args: unknown[]) => buildActivityFindFirstMock(...args),
      delete: (...args: unknown[]) => buildActivityDeleteMock(...args),
    },
    backlogItemActivity: { findFirst: (...args: unknown[]) => backlogItemActivityFindFirstMock(...args) },
    // abandonStrandedPreBuild wraps its work in a $transaction; run the callback
    // immediately with a tx exposing the row re-check + mutation methods.
    // BI-D95E97B1: the plan-traceability claim also runs in a transaction; its
    // create routes to buildActivityCreateMock and its lookup to claimFindFirstMock.
    $transaction: (fn: (tx: unknown) => unknown) =>
      transactionMock.getMockImplementation() ? transactionMock(fn) : fn({
        $executeRaw: async () => 1,
        featureBuild: {
          findUnique: (...args: unknown[]) => txFindUniqueMock(...args),
          update: (...args: unknown[]) => txUpdateMock(...args),
        },
        buildActivity: {
          create: (args: { data?: { tool?: string } }) => args?.data?.tool === "plan-coverage:regenerated"
            ? buildActivityCreateMock(args) : txActivityCreateMock(args),
          findFirst: (...args: unknown[]) => claimFindFirstMock(...args),
        },
      }),
  },
}));
vi.mock("@/lib/build/auto-resolve-decompose-gate", () => ({
  autoResolveDecomposeRequiredGate: (...args: unknown[]) => autoResolveDecomposeMock(...args),
}));
vi.mock("@/lib/build-review-verification-trigger", () => ({
  queueBuildReviewVerification: (...args: unknown[]) => queueBuildReviewVerificationMock(...args),
}));
vi.mock("@/lib/build/ideate-on-approval", () => ({
  dispatchIdeateForApprovedBuild: (...args: unknown[]) => dispatchIdeateMock(...args),
  dispatchDesignReviewFixLoop: (...args: unknown[]) => dispatchDesignFixMock(...args),
}));
vi.mock("@/lib/build/plan-on-approval", () => ({
  dispatchPlanForApprovedBuild: (...args: unknown[]) => dispatchPlanMock(...args),
}));
vi.mock("@/lib/mcp-tools", () => ({
  executeTool: (...args: unknown[]) => executeToolMock(...args),
}));
const performPlanToBuildTransitionMock = vi.fn();
const enforceReadinessMock = vi.fn();
const healShapeMock = vi.fn();
const reconcileReviewShapeMock = vi.fn();
vi.mock("@/lib/build/heal-build-workroom-shape", () => ({
  healBuildWorkroomShape: (...args: unknown[]) => healShapeMock(...args),
  reconcileReviewBuildWorkroomShape: (...args: unknown[]) => reconcileReviewShapeMock(...args),
}));
vi.mock("@/lib/build/build-entry-gate", () => ({
  enforceBuildInitiativeReadiness: (...args: unknown[]) => enforceReadinessMock(...args),
}));
vi.mock("@/lib/build/plan-to-build-transition", () => ({
  performPlanToBuildTransition: (...args: unknown[]) => performPlanToBuildTransitionMock(...args),
}));
const attestIdeateResearchMock = vi.fn();
vi.mock("@/lib/build/record-ideate-research-receipt", () => ({
  attestIdeateResearch: (...args: unknown[]) => attestIdeateResearchMock(...args),
}));

import {
  resumePreBuildPhase,
  isStrandedPreBuildAbandonable,
  abandonStrandedPreBuild,
  STRANDED_ABANDON_MS,
  reviewIncompleteBackoff,
  countReviewIncompleteStreak,
  countPlanReviewIncompleteStreak,
  REVIEW_INCOMPLETE_BACKOFF_BASE_MS,
  REVIEW_INCOMPLETE_BACKOFF_MAX_MS,
  countUnchangedRefusalStreak,
  unchangedRefusalBackoff,
  UNCHANGED_REFUSAL_BACKOFF_BASE_MS,
  UNCHANGED_REFUSAL_BACKOFF_MAX_MS,
} from "./resume-pre-build-phase";

describe("resumePreBuildPhase (BI-9257CF19)", () => {
  // BI-8925E227: an incomplete plan review is a reviewer outage, not a verdict.
  // Keep the plan, back off, then re-run the review — never skip it forever.
  const incompletePlan = {
    designDoc: { x: 1 },
    buildPlan: { tasks: [{ title: "Implement callback" }] },
    planReview: { decision: "fail", reviewIncomplete: true, issues: [] },
  };
  const incompleteRow = (minutesAgo: number) => ({
    summary: "Plan review: fail. Review incomplete: 0 of 2 reviewers returned a usable verdict. Retry the review; do not revise the document for a reviewer outage.",
    createdAt: new Date(Date.now() - minutesAgo * 60_000),
  });

  it("does not resume a build parked on an owner answer (BI-B6894001)", async () => {
    findUniqueMock.mockResolvedValue({ ...incompletePlan, waitingOnOwnerSince: new Date("2026-11-14T00:00:00Z") });
    buildActivityFindManyMock.mockResolvedValue([incompleteRow(31)]);
    const result = await resumePreBuildPhase({ buildId: "FB-PARKED", phase: "plan", userId: "u" });
    expect(result).toMatchObject({ kind: "skipped", reason: "waiting on an owner answer" });
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(dispatchPlanMock).not.toHaveBeenCalled();
  });

  it("backs off after an incomplete plan review, preserving the plan", async () => {
    findUniqueMock.mockResolvedValue(incompletePlan);
    buildActivityFindManyMock.mockResolvedValue([incompleteRow(5)]);
    const result = await resumePreBuildPhase({ buildId: "FB-INCOMPLETE", phase: "plan", userId: "u" });
    expect(result).toMatchObject({ kind: "skipped" });
    expect((result as { reason: string }).reason).toMatch(/could not be completed 1x.*next retry/);
    expect(dispatchPlanMock).not.toHaveBeenCalled();
    expect(performPlanToBuildTransitionMock).not.toHaveBeenCalled();
    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it("re-runs the review of the saved plan once the backoff is due, without regenerating it", async () => {
    findUniqueMock.mockResolvedValue(incompletePlan);
    buildActivityFindManyMock.mockResolvedValue([incompleteRow(31)]);
    const result = await resumePreBuildPhase({ buildId: "FB-INCOMPLETE", phase: "plan", userId: "u" });
    expect(executeToolMock).toHaveBeenCalledWith("reviewBuildPlan", { buildId: "FB-INCOMPLETE" }, "u", { featureBuildId: "FB-INCOMPLETE" });
    expect(dispatchPlanMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ kind: "resumed", via: "executeTool:reviewBuildPlan" });
  });

  it("counts only consecutive incomplete plan reviews", () => {
    const now = new Date();
    expect(countPlanReviewIncompleteStreak([
      { summary: incompleteRow(0).summary, createdAt: now },
      { summary: incompleteRow(0).summary, createdAt: new Date(now.getTime() - 1) },
      { summary: "Plan review: pass. ok", createdAt: new Date(now.getTime() - 2) },
      { summary: incompleteRow(0).summary, createdAt: new Date(now.getTime() - 3) },
    ])).toEqual({ streak: 2, lastAt: now });
    expect(countPlanReviewIncompleteStreak([])).toEqual({ streak: 0, lastAt: null });
  });

  beforeEach(() => {
    findUniqueMock.mockReset();
    queueBuildReviewVerificationMock.mockReset().mockResolvedValue(undefined);
    dispatchIdeateMock.mockReset().mockResolvedValue({ kind: "dispatched-success" });
    healShapeMock.mockReset().mockResolvedValue({ healed: false, detail: "delivery shape already bound" });
    reconcileReviewShapeMock.mockReset().mockResolvedValue({ kind: "ready", healed: false, detail: "delivery shape already bound" });
    enforceReadinessMock.mockReset().mockResolvedValue({ allowed: true, message: "plan readiness allowed." });
    dispatchDesignFixMock.mockReset().mockResolvedValue({ kind: "repaired", rounds: 1 });
    dispatchPlanMock.mockReset().mockResolvedValue({ kind: "dispatched-success" });
    executeToolMock.mockReset().mockResolvedValue({ success: true, message: "Plan review: pass." });
    // Default to a non-governed install so the existing park-guard tests exercise
    // the operator-driven behavior; governed autopilot tests override this.
    platformDevConfigFindUniqueMock.mockReset().mockResolvedValue({ governedBacklogEnabled: false });
    autoResolveDecomposeMock.mockReset().mockResolvedValue({ action: "park" });
    performPlanToBuildTransitionMock.mockReset().mockResolvedValue({ kind: "advanced" });
    attestIdeateResearchMock.mockReset().mockResolvedValue({ recorded: true, reason: "research receipt recorded" });
    buildActivityFindManyMock.mockReset().mockResolvedValue([]);
    buildActivityCreateMock.mockReset().mockResolvedValue({ id: "claim-1" });
    buildActivityFindFirstMock.mockReset().mockResolvedValue({ id: "claim-1" });
    transactionMock.mockReset();
    claimFindFirstMock.mockReset().mockResolvedValue(null);
    buildActivityDeleteMock.mockReset().mockResolvedValue({});
    decideRegenerationMock.mockReset().mockResolvedValue({ due: false, reason: "plan-lanes-not-owed" });
  });

  // BI-6F2872FC: a legacy plan names no acceptance ids, so it can never be
  // covered. When only the plan lanes refuse, it is regenerated once.
  it("regenerates an untraceable plan once when only the plan lanes refuse the build", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "pass" },
      originatingBacklogItemId: "item-row",
    });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "gate-blocked", reason: "plan lanes" });
    decideRegenerationMock.mockResolvedValue({ due: true });
    const out = await resumePreBuildPhase({ buildId: "FB-TRACE", phase: "plan", userId: "uT" });
    expect(decideRegenerationMock).toHaveBeenCalledWith({ buildId: "FB-TRACE", originatorRowId: "item-row", buildPlan: { tasks: [{ title: "t" }] } });
    expect(buildActivityCreateMock).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ buildId: "FB-TRACE", tool: "plan-coverage:regenerated" }) }));
    expect(dispatchPlanMock).toHaveBeenCalledWith({ buildId: "FB-TRACE", userId: "uT", forceRegenerate: true });
    expect(out).toMatchObject({ kind: "resumed", via: "dispatchPlanForApprovedBuild:traceability" });
  });

  it("releases the traceability claim only on a proven whole-operation hold (BI-D95E97B1)", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "pass" },
      originatingBacklogItemId: "item-row",
    });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "gate-blocked", reason: "plan lanes" });
    decideRegenerationMock.mockResolvedValue({ due: true });
    dispatchPlanMock.mockResolvedValueOnce({ kind: "routing-blocked", reason: "synthetic hold",
      eligibility: { sensitivity: "development", residencyPolicy: "local_only", excludedCount: 1, exclusions: [] }, durationMs: 1 });
    const out = await resumePreBuildPhase({ buildId: "FB-TRACE-HOLD", phase: "plan", userId: "uT" });
    expect(buildActivityCreateMock).toHaveBeenCalledTimes(1);
    expect(buildActivityDeleteMock).toHaveBeenCalledWith({ where: { id: "claim-1" } });
    expect(out).toMatchObject({ kind: "skipped", reason: expect.stringContaining("held before any provider call") });
  });

  it("keeps the claim on an uncertain or failed dispatch", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "pass" },
      originatingBacklogItemId: "item-row",
    });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "gate-blocked", reason: "plan lanes" });
    decideRegenerationMock.mockResolvedValue({ due: true });
    dispatchPlanMock.mockResolvedValueOnce({ kind: "dispatched-failure", error: "provider failed", durationMs: 1 });
    await resumePreBuildPhase({ buildId: "FB-TRACE-FAIL", phase: "plan", userId: "uT" });
    expect(buildActivityDeleteMock).not.toHaveBeenCalled();
  });

  it("lets exactly one of two overlapping resumes claim and dispatch", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "pass" },
      originatingBacklogItemId: "item-row",
    });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "gate-blocked", reason: "plan lanes" });
    decideRegenerationMock.mockResolvedValue({ due: true });
    // Model the per-build advisory lock: transactions on one build run one at a time.
    const claims: string[] = [];
    let lock = Promise.resolve();
    transactionMock.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const run = lock.then(() => fn({
        $executeRaw: vi.fn(async () => 1),
        buildActivity: {
          findFirst: vi.fn(async () => (claims.length ? { id: claims[0] } : null)),
          create: vi.fn(async () => { await new Promise((r) => setTimeout(r, 5)); claims.push(`claim-${claims.length + 1}`); return { id: claims.at(-1) }; }),
        },
      }));
      lock = run.then(() => undefined, () => undefined);
      return run;
    });
    const [a, b] = await Promise.all([
      resumePreBuildPhase({ buildId: "FB-TRACE-RACE", phase: "plan", userId: "uT" }),
      resumePreBuildPhase({ buildId: "FB-TRACE-RACE", phase: "plan", userId: "uT" }),
    ]);
    expect(claims).toEqual(["claim-1"]);
    expect(dispatchPlanMock).toHaveBeenCalledTimes(1);
    expect([a, b]).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "skipped", reason: expect.stringContaining("another resume") })]));
  });

  it("surfaces a claim that could not be released instead of failing silently", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "pass" },
      originatingBacklogItemId: "item-row",
    });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "gate-blocked", reason: "plan lanes" });
    decideRegenerationMock.mockResolvedValue({ due: true });
    dispatchPlanMock.mockResolvedValueOnce({ kind: "routing-blocked", reason: "synthetic hold",
      eligibility: { sensitivity: "development", residencyPolicy: "local_only", excludedCount: 1, exclusions: [] }, durationMs: 1 });
    buildActivityDeleteMock.mockRejectedValueOnce(new Error("synthetic write failure"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await resumePreBuildPhase({ buildId: "FB-TRACE-STUCK", phase: "plan", userId: "uT" });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    expect(out).toMatchObject({ kind: "skipped", reason: expect.stringContaining("could not be released") });
  });

  it("reports a held plan repair as held (BI-D95E97B1)", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "fail" } });
    dispatchPlanMock.mockResolvedValueOnce({ kind: "routing-blocked", reason: "synthetic hold",
      eligibility: { sensitivity: "development", residencyPolicy: "local_only", excludedCount: 1, exclusions: [] }, durationMs: 1 });
    const out = await resumePreBuildPhase({ buildId: "FB-REPAIR-HOLD", phase: "plan", userId: "uR" });
    expect(dispatchPlanMock).toHaveBeenCalledWith({ buildId: "FB-REPAIR-HOLD", userId: "uR", forceRegenerate: true });
    expect(out).toMatchObject({ kind: "skipped", reason: expect.stringContaining("held before any provider call") });
  });

  it("keeps the plan when regeneration cannot move the build", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "pass" } });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "gate-blocked", reason: "design lanes" });
    const out = await resumePreBuildPhase({ buildId: "FB-KEEP", phase: "plan", userId: "uK" });
    expect(dispatchPlanMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "skipped" });
  });

  // BI-00588B51: builds reviewed while the room refused the research receipt
  // carry a reviewed design and no receipt. The resume re-attests from that
  // design and retries once; any other gate block is still a skip.
  it("re-attests the research receipt from the reviewed design when that is the only plan→build block, then advances", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p", reusabilityAnalysis: "r" },
      buildPlan: { tasks: [{ title: "t" }] },
      planReview: { decision: "pass" },
    });
    performPlanToBuildTransitionMock
      .mockResolvedValueOnce({ kind: "gate-blocked", reason: "This cannot move into build yet because the research behind this design has not been recorded (the design author)." })
      .mockResolvedValueOnce({ kind: "advanced" });
    const out = await resumePreBuildPhase({ buildId: "FB-RR", phase: "plan", userId: "uRR" });
    expect(attestIdeateResearchMock).toHaveBeenCalledWith("FB-RR", { problemStatement: "p", reusabilityAnalysis: "r" }, "uRR", null);
    expect(performPlanToBuildTransitionMock).toHaveBeenCalledTimes(2);
    expect(out).toMatchObject({ kind: "resumed", via: "performPlanToBuildTransition" });
    expect((out as { detail: string }).detail).toContain("re-attested");
  });

  it("does not re-attest for a gate block that is not about the research receipt", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 },
      buildPlan: { tasks: [{ title: "t" }] },
      planReview: { decision: "pass" },
    });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "gate-blocked", reason: "Waiting on: Thread Backbone Truck." });
    const out = await resumePreBuildPhase({ buildId: "FB-DEP", phase: "plan", userId: "uDEP" });
    expect(attestIdeateResearchMock).not.toHaveBeenCalled();
    expect(performPlanToBuildTransitionMock).toHaveBeenCalledOnce();
    expect(out.kind).toBe("skipped");
  });

  it("holds a denied research writer without claiming re-attestation or retrying the transition", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "pass" } });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "gate-blocked", reason: "RESEARCH_REQUIRED" });
    attestIdeateResearchMock.mockResolvedValue({ recorded: false, disposition: "held", reason: "authority_denied: writer grant revoked" });
    const out = await resumePreBuildPhase({ buildId: "FB-DENIED", phase: "plan", userId: "u1" });
    expect(performPlanToBuildTransitionMock).toHaveBeenCalledOnce();
    expect(out).toMatchObject({ kind: "skipped" });
    expect((out as { reason: string }).reason).toContain("authority_denied");
    expect((out as { reason: string }).reason).not.toContain("after re-attesting");
  });

  it("skips honestly when the receipt still does not satisfy the gate after re-attesting", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 },
      buildPlan: { tasks: [{ title: "t" }] },
      planReview: { decision: "pass" },
    });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "gate-blocked", reason: "RESEARCH_REQUIRED (design-author)" });
    const out = await resumePreBuildPhase({ buildId: "FB-RR2", phase: "plan", userId: "uRR2" });
    expect(attestIdeateResearchMock).toHaveBeenCalledOnce();
    expect(performPlanToBuildTransitionMock).toHaveBeenCalledTimes(2);
    expect(out.kind).toBe("skipped");
    expect((out as { reason: string }).reason).toContain("after re-attesting");
  });

  it("re-queues review verification for a stranded review-phase build", async () => {
    const out = await resumePreBuildPhase({ buildId: "FB-1", phase: "review", userId: "u1" });
    expect(queueBuildReviewVerificationMock).toHaveBeenCalledWith("FB-1");
    expect(findUniqueMock).not.toHaveBeenCalled(); // review path doesn't need the row
    expect(out.kind).toBe("resumed");
    expect(reconcileReviewShapeMock).toHaveBeenCalledWith({ buildId: "FB-1" });
    expect(healShapeMock).not.toHaveBeenCalled();
    expect(reconcileReviewShapeMock.mock.invocationCallOrder[0]).toBeLessThan(queueBuildReviewVerificationMock.mock.invocationCallOrder[0]!);
  });

  it("does not queue review while its existing native room metadata remains held", async () => {
    reconcileReviewShapeMock.mockResolvedValue({ kind: "held", detail: "native room ownership is ambiguous" });
    const out = await resumePreBuildPhase({ buildId: "FB-HELD", phase: "review", userId: "u1" });
    expect(out).toMatchObject({ kind: "skipped", phase: "review", reason: "native room ownership is ambiguous" });
    expect(queueBuildReviewVerificationMock).not.toHaveBeenCalled();
    expect(healShapeMock).not.toHaveBeenCalled();
  });

  it("re-dispatches plan generation when no plan exists yet", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: { x: 1 }, buildPlan: null });
    const out = await resumePreBuildPhase({ buildId: "FB-2", phase: "plan", userId: "u2" });
    expect(dispatchPlanMock).toHaveBeenCalledWith({ buildId: "FB-2", userId: "u2" });
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "resumed", via: "dispatchPlanForApprovedBuild" });
  });

  it("reports a typed routing hold as held, not as progress (BI-D95E97B1)", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: { x: 1 }, buildPlan: null });
    dispatchPlanMock.mockResolvedValueOnce({ kind: "routing-blocked", reason: "synthetic hold",
      eligibility: { sensitivity: "development", residencyPolicy: "local_only", excludedCount: 1, exclusions: [] }, durationMs: 1 });
    const out = await resumePreBuildPhase({ buildId: "FB-HOLD", phase: "plan", userId: "u2" });
    expect(out).toMatchObject({ kind: "skipped", phase: "plan", reason: expect.stringContaining("held before any provider call") });
  });

  it("re-runs the canonical plan review when a plan already exists (refreshes a stale failed review)", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] } });
    const out = await resumePreBuildPhase({ buildId: "FB-3", phase: "plan", userId: "u3" });
    expect(executeToolMock).toHaveBeenCalledWith("reviewBuildPlan", { buildId: "FB-3" }, "u3", { featureBuildId: "FB-3" });
    expect(dispatchPlanMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "resumed", via: "executeTool:reviewBuildPlan" });
  });

  it("REGENERATES via the fix loop when the existing plan's last review FAILED (does not re-review the bad plan)", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 },
      buildPlan: { tasks: [{ title: "t" }] },
      planReview: { decision: "fail", issues: [{ severity: "critical", description: "points at files that do not exist" }] },
    });
    const out = await resumePreBuildPhase({ buildId: "FB-3F", phase: "plan", userId: "u3" });
    expect(dispatchPlanMock).toHaveBeenCalledWith({ buildId: "FB-3F", userId: "u3", forceRegenerate: true });
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "resumed", via: "dispatchPlanForApprovedBuild:repair" });
  });

  // ── Plan→build reconciler (BI-05208DE5) ──────────────────────────────────
  // A build with a COMPLETE plan whose review already PASSED is stranded only
  // because the transition side-effect (startBuildBranch) failed — the WWMD
  // decision already recommends. Resume must perform the transition DIRECTLY,
  // NOT re-run the expensive reviewBuildPlan (which re-mints a deliberation that
  // stalls and floods).
  it("reconciles a complete + passed plan straight to build without re-running reviewBuildPlan", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 },
      buildPlan: { tasks: [{ title: "t" }] },
      planReview: { decision: "pass" },
    });
    const out = await resumePreBuildPhase({ buildId: "FB-RC", phase: "plan", userId: "uRC" });
    expect(performPlanToBuildTransitionMock).toHaveBeenCalledWith({ buildId: "FB-RC", userId: "uRC" });
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(dispatchPlanMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "resumed", via: "performPlanToBuildTransition" });
  });

  it("returns skipped (auto-resume paused) once the plan→build transition has escalated", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 },
      buildPlan: { tasks: [{ title: "t" }] },
      planReview: { decision: "pass" },
      parentEpicId: "cmr-epic",
    });
    performPlanToBuildTransitionMock.mockResolvedValue({ kind: "escalated", failures: 3, reason: "startBuildBranch failed" });
    const out = await resumePreBuildPhase({ buildId: "FB-ESC", phase: "plan", userId: "uESC" });
    expect(performPlanToBuildTransitionMock).toHaveBeenCalledOnce();
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(out.kind).toBe("skipped");
    expect((out as { reason: string }).reason).toContain("escalated");
  });

  it("stops re-queuing when the plan→build transition abandons a dependency-deadlocked build (BI-7B6D7661)", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 },
      buildPlan: { tasks: [{ title: "t" }] },
      planReview: { decision: "pass" },
      parentEpicId: "cmr-epic",
    });
    performPlanToBuildTransitionMock.mockResolvedValue({
      kind: "dependency-unsatisfiable",
      reason: "Blocked permanently: sibling build(s) Partner team truck were abandoned/failed …",
      deadDependencyBuildIds: ["FB-DEAD"],
    });
    const out = await resumePreBuildPhase({ buildId: "FB-DEADLOCK", phase: "plan", userId: "uD" });
    expect(performPlanToBuildTransitionMock).toHaveBeenCalledOnce();
    // The transition already abandoned it; resume does not re-run review and
    // reports a terminal action (resumed), not a re-queuing skip.
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "resumed", via: "performPlanToBuildTransition" });
    expect((out as { detail: string }).detail).toContain("FB-DEAD");
  });

  it("still runs the canonical plan review (not the reconciler) when no review verdict exists yet", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] } });
    const out = await resumePreBuildPhase({ buildId: "FB-NOREV", phase: "plan", userId: "uNR" });
    expect(performPlanToBuildTransitionMock).not.toHaveBeenCalled();
    expect(executeToolMock).toHaveBeenCalledWith("reviewBuildPlan", { buildId: "FB-NOREV" }, "uNR", { featureBuildId: "FB-NOREV" });
    expect(out).toMatchObject({ kind: "resumed", via: "executeTool:reviewBuildPlan" });
  });

  it("re-dispatches ideate research when no design doc exists yet", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: null, buildPlan: null });
    const out = await resumePreBuildPhase({ buildId: "FB-4", phase: "ideate", userId: "u4" });
    expect(dispatchIdeateMock).toHaveBeenCalledWith({ buildId: "FB-4", userId: "u4" });
    expect(out).toMatchObject({ kind: "resumed", via: "dispatchIdeateForApprovedBuild" });
  });

  it("re-runs the canonical design review when a design doc already exists", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: { problemStatement: "p" }, buildPlan: null });
    const out = await resumePreBuildPhase({ buildId: "FB-5", phase: "ideate", userId: "u5" });
    expect(executeToolMock).toHaveBeenCalledWith("reviewDesignDoc", { buildId: "FB-5" }, "u5", { featureBuildId: "FB-5" });
    expect(dispatchIdeateMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "resumed", via: "executeTool:reviewDesignDoc" });
  });

  // ── Decompose-gate park guard (BI-BD4F2D0D) ───────────────────────────────
  // A design that passed review but is sized `decompose-required` is parked at
  // the Phase-4b gate, not stranded. Resuming it MUST NOT re-dispatch the
  // ~847s ideate research nor re-run reviewDesignDoc (both just re-fire the
  // gate forever, burning cloud AI quota) — it proposes candidates once and parks.
  it("does NOT re-ideate a decompose-required build that passed review — proposes candidates once and parks", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: { decision: "pass", sizeAssessment: { decision: "decompose-required" } },
    });
    executeToolMock.mockResolvedValue({ success: true, message: "Proposed 3 candidate decomposition(s) for FB-DR." });
    const out = await resumePreBuildPhase({ buildId: "FB-DR", phase: "ideate", userId: "uDR" });

    // The expensive pre-build paths are NOT taken.
    expect(dispatchIdeateMock).not.toHaveBeenCalled();
    expect(dispatchDesignFixMock).not.toHaveBeenCalled();
    // It proposes decomposition (the productive alternative), NOT reviewDesignDoc.
    expect(executeToolMock).toHaveBeenCalledWith(
      "propose_build_decomposition",
      { buildId: "FB-DR" },
      "uDR",
      { featureBuildId: "FB-DR" },
    );
    expect(executeToolMock).not.toHaveBeenCalledWith(
      "reviewDesignDoc",
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(out.kind).toBe("skipped");
    expect((out as { reason: string }).reason).toContain("decompose-required");
  });

  it("does NOT re-propose (or re-ideate) when a parked decompose-required build already has candidates", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: {
        decision: "pass",
        sizeAssessment: { decision: "decompose-required" },
        decompositionCandidates: { latest: [{ candidateId: "candidate-1", childScopes: [] }] },
      },
    });
    const out = await resumePreBuildPhase({ buildId: "FB-DR2", phase: "ideate", userId: "uDR2" });

    // Pure park: no LLM-bearing work at all (no propose, no review, no ideate).
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(dispatchIdeateMock).not.toHaveBeenCalled();
    expect(dispatchDesignFixMock).not.toHaveBeenCalled();
    expect(out.kind).toBe("skipped");
    expect((out as { reason: string }).reason).toContain("candidates already exist");
  });

  // ── Governed-backlog autopilot (BI-C4F828B7) ─────────────────────────────
  // On a governed install an auto-promoted parked build is resolved
  // autonomously here (the reviewDesignDoc gate never sees an ALREADY-parked
  // build — it is short-circuited on every resume), instead of parking forever.
  it("auto-decomposes a parked governed-autopilot build instead of parking it", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: {
        decision: "pass",
        sizeAssessment: { decision: "decompose-required" },
        decompositionCandidates: { latest: [{ candidateId: "candidate-1", childScopes: [] }] },
      },
      originatingBacklogItemId: "bi-1",
      parentEpicId: null,
    });
    platformDevConfigFindUniqueMock.mockResolvedValue({ governedBacklogEnabled: true });
    autoResolveDecomposeMock.mockResolvedValue({
      action: "decomposed",
      epicId: "EP-XYZ",
      childBuildIds: ["FB-C1", "FB-C2"],
      candidateId: "candidate-1",
    });
    const out = await resumePreBuildPhase({ buildId: "FB-AP", phase: "ideate", userId: "uAP" });

    expect(autoResolveDecomposeMock).toHaveBeenCalledOnce();
    // Did NOT fall back to the propose-and-park path.
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(dispatchIdeateMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "resumed", via: "autoResolveDecomposeRequiredGate" });
  });

  // BI-1D0CA7A0 — the duplicate-promotion strand. Live symptom: two builds off
  // the same BacklogItem (the tee-up re-promoted it after the first was
  // superseded into an Epic) meant every restart/swap re-attempted decomposition
  // and logged `prisma:error ... Unique constraint failed on the fields:
  // (originatingBacklogItemId)`. Resume must report it and stop, NOT re-attempt
  // and NOT fall through to ideate re-dispatch or a review re-run.
  it("stops without re-attempting when the backlog item is already decomposed", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: {
        decision: "pass",
        sizeAssessment: { decision: "decompose-required" },
        decompositionCandidates: { latest: [{ candidateId: "candidate-1", childScopes: [] }] },
      },
      originatingBacklogItemId: "bi-1",
      parentEpicId: null,
    });
    platformDevConfigFindUniqueMock.mockResolvedValue({ governedBacklogEnabled: true });
    autoResolveDecomposeMock.mockResolvedValue({
      action: "already-decomposed",
      existingEpicId: "EP-5F45F138",
      detail: "Backlog item BI-C47A568C is already decomposed into Epic EP-5F45F138.",
    });

    const first = await resumePreBuildPhase({ buildId: "FB-DUP", phase: "ideate", userId: "uD" });
    const second = await resumePreBuildPhase({ buildId: "FB-DUP", phase: "ideate", userId: "uD" });

    for (const out of [first, second]) {
      expect(out.kind).toBe("skipped");
      expect(out).toMatchObject({
        reason: expect.stringContaining("EP-5F45F138"),
      });
    }
    // No expensive re-work on either pass: no ideate re-dispatch, no review
    // re-run, no propose_build_decomposition.
    expect(dispatchIdeateMock).not.toHaveBeenCalled();
    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it("advances a parked governed-autopilot build after an auto-override (re-runs review, does not park)", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: {
        decision: "pass",
        sizeAssessment: { decision: "decompose-required" },
      },
      originatingBacklogItemId: "bi-1",
      parentEpicId: null,
    });
    platformDevConfigFindUniqueMock.mockResolvedValue({ governedBacklogEnabled: true });
    autoResolveDecomposeMock.mockResolvedValue({
      action: "overridden",
      rationale: "no candidates",
      reason: "no-candidates",
    });
    const out = await resumePreBuildPhase({ buildId: "FB-AO", phase: "ideate", userId: "uAO" });

    // Override recorded → falls through to re-run reviewDesignDoc so it advances.
    expect(executeToolMock).toHaveBeenCalledWith("reviewDesignDoc", { buildId: "FB-AO" }, "uAO", { featureBuildId: "FB-AO" });
    expect(out).toMatchObject({ kind: "resumed", via: "executeTool:reviewDesignDoc" });
  });

  it("does NOT park a decompose-required build once an operator override is recorded — re-runs review so it can advance", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: {
        decision: "pass",
        sizeAssessment: { decision: "decompose-required" },
        decompositionOverride: { justification: "ship monolithically", at: "2026-06-20" },
      },
    });
    const out = await resumePreBuildPhase({ buildId: "FB-OV", phase: "ideate", userId: "uOV" });
    expect(executeToolMock).toHaveBeenCalledWith("reviewDesignDoc", { buildId: "FB-OV" }, "uOV", { featureBuildId: "FB-OV" });
    expect(executeToolMock).not.toHaveBeenCalledWith("propose_build_decomposition", expect.anything(), expect.anything(), expect.anything());
    expect(out).toMatchObject({ kind: "resumed", via: "executeTool:reviewDesignDoc" });
  });

  it("does NOT park a decompose-RECOMMENDED build — it is not gate-blocking, so review re-runs and advances", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: { decision: "pass", sizeAssessment: { decision: "decompose-recommended" } },
    });
    const out = await resumePreBuildPhase({ buildId: "FB-REC", phase: "ideate", userId: "uREC" });
    expect(executeToolMock).toHaveBeenCalledWith("reviewDesignDoc", { buildId: "FB-REC" }, "uREC", { featureBuildId: "FB-REC" });
    expect(executeToolMock).not.toHaveBeenCalledWith("propose_build_decomposition", expect.anything(), expect.anything(), expect.anything());
    expect(out).toMatchObject({ kind: "resumed", via: "executeTool:reviewDesignDoc" });
  });

  it("runs the design-review fix loop when an existing designDoc's last review FAILED", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: { decision: "fail", issues: [{ severity: "critical", description: "fails to address security" }] },
    });
    const out = await resumePreBuildPhase({ buildId: "FB-5F", phase: "ideate", userId: "u5" });
    expect(dispatchDesignFixMock).toHaveBeenCalledWith({ buildId: "FB-5F", userId: "u5" });
    expect(executeToolMock).not.toHaveBeenCalled(); // does NOT just re-review the rejected doc
    expect(out).toMatchObject({ kind: "resumed", via: "dispatchDesignReviewFixLoop" });
  });


  it("backs off a review-INCOMPLETE strand instead of re-entering the fix loop every tick (BI-96885B6B)", async () => {
    const now = Date.now();
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: {
        decision: "fail",
        reviewIncomplete: true,
        issues: [{ severity: "critical", description: "Both review agents failed to respond" }],
      },
    });
    // Three consecutive incomplete outcomes, the latest 20 minutes ago: the
    // streak-3 delay is 2h, so this tick must NOT spend inference.
    buildActivityFindManyMock.mockResolvedValue([
      { summary: "No reviewer could complete a design review, so nothing is known about this design. Leaving the build recoverable; the design is kept and untouched.", createdAt: new Date(now - 20 * 60_000) },
      { summary: "Design review could not be completed — re-reviewing (attempt 2/2); the design is not at fault.", createdAt: new Date(now - 21 * 60_000) },
      { summary: "Design review could not be completed — re-reviewing (attempt 1/2); the design is not at fault.", createdAt: new Date(now - 22 * 60_000) },
      { summary: "No reviewer could complete a design review, so nothing is known about this design. Leaving the build recoverable; the design is kept and untouched.", createdAt: new Date(now - 50 * 60_000) },
      { summary: "No reviewer could complete a design review, so nothing is known about this design. Leaving the build recoverable; the design is kept and untouched.", createdAt: new Date(now - 80 * 60_000) },
    ]);
    const out = await resumePreBuildPhase({ buildId: "FB-FCAC756D", phase: "ideate", userId: "u5" });
    expect(dispatchDesignFixMock).not.toHaveBeenCalled();
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(out.kind).toBe("skipped");
    expect((out as { reason: string }).reason).toMatch(/could not be completed 3x in a row/);
    expect((out as { reason: string }).reason).toMatch(/Backing off: next retry in 1h 40m/);
    expect(buildActivityFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { buildId: "FB-FCAC756D", tool: "design_fix_loop" } }),
    );
  });

  it("re-enters the fix loop for a review-INCOMPLETE strand once its backoff window has elapsed", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: { decision: "fail", reviewIncomplete: true, issues: [] },
    });
    // One incomplete outcome, 31 minutes ago: base delay is 30m, so it is due.
    buildActivityFindManyMock.mockResolvedValue([
      { summary: "No reviewer could complete a design review, so nothing is known about this design.", createdAt: new Date(Date.now() - 31 * 60_000) },
    ]);
    const out = await resumePreBuildPhase({ buildId: "FB-5G", phase: "ideate", userId: "u5" });
    expect(dispatchDesignFixMock).toHaveBeenCalledWith({ buildId: "FB-5G", userId: "u5" });
    expect(out).toMatchObject({ kind: "resumed", via: "dispatchDesignReviewFixLoop" });
  });

  it("does not back off a REAL failed review — the fix loop regenerates as before", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: { decision: "fail", issues: [{ severity: "critical", description: "fails to address security" }] },
    });
    buildActivityFindManyMock.mockResolvedValue([
      { summary: "No reviewer could complete a design review, so nothing is known about this design.", createdAt: new Date() },
    ]);
    const out = await resumePreBuildPhase({ buildId: "FB-5H", phase: "ideate", userId: "u5" });
    expect(buildActivityFindManyMock).not.toHaveBeenCalled();
    expect(dispatchDesignFixMock).toHaveBeenCalled();
    expect(out.kind).toBe("resumed");
  });

  // BI-9B2E7154: a design that already PASSED, blocked only by phase readiness,
  // was re-reviewed on every resume (every ~30 min). The reviewers were fed the
  // prior round's issues each time and drifted to "fail" on a document nobody
  // was asked to change; the fix loop then escalated and the build was
  // abandoned (FB-650326BC). Re-reviewing cannot clear a readiness refusal.
  it("parks a passed design that phase readiness still refuses instead of re-reviewing it", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: { decision: "pass", sizeAssessment: { decision: "ok" } },
      plan: null,
    });
    enforceReadinessMock.mockResolvedValue({ allowed: false, message: "This cannot move into plan yet because the research behind this design has not been recorded." });
    const out = await resumePreBuildPhase({ buildId: "FB-READY", phase: "ideate", userId: "uR" });
    expect(enforceReadinessMock).toHaveBeenCalledWith(expect.objectContaining({ buildId: "FB-READY", target: "plan", expectedPhase: "ideate" }));
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(dispatchDesignFixMock).not.toHaveBeenCalled();
    expect(out.kind).toBe("skipped");
    expect((out as { reason: string }).reason).toContain("research behind this design");
  });

  // BI-454451F1: the shape heal sat after the ideate branch, which returns on
  // every path, so an ideate build's room was never shaped and its passed design
  // was gated as unshaped work.
  it("binds an ideate build's missing delivery shape before gating it", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: { decision: "pass", sizeAssessment: { decision: "ok" } },
      plan: null,
      originatingBacklogItemId: "bi-row",
    });
    healShapeMock.mockResolvedValue({ healed: true, detail: "bound delivery shape delivery-small@1.0.0 on WC-1" });
    const out = await resumePreBuildPhase({ buildId: "FB-HEAL", phase: "ideate", userId: "uH" });
    expect(healShapeMock).toHaveBeenCalledWith({ buildId: "FB-HEAL", userId: "uH" });
    expect(enforceReadinessMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "resumed", via: "healBuildWorkroomShape" });
  });

  it("re-runs the review of a passed design once readiness allows plan, so it advances", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: { decision: "pass", sizeAssessment: { decision: "ok" } },
      plan: null,
    });
    const out = await resumePreBuildPhase({ buildId: "FB-OPEN", phase: "ideate", userId: "uO" });
    expect(executeToolMock).toHaveBeenCalledWith("reviewDesignDoc", { buildId: "FB-OPEN" }, "uO", { featureBuildId: "FB-OPEN" });
    expect(out).toMatchObject({ kind: "resumed", via: "executeTool:reviewDesignDoc" });
  });

  it("parks when design PASSed but persisted happyPath intake is still incomplete (BI-E212CAE2)", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { problemStatement: "p" },
      buildPlan: null,
      designReview: { decision: "pass", sizeAssessment: { decision: "ok" } },
      plan: {
        happyPathState: {
          intake: {
            taxonomyNodeId: null,
            backlogItemId: "BI-X",
            epicId: "EP-X",
            constrainedGoal: null,
            status: "blocked",
            failureReason: "Intake is incomplete",
          },
        },
      },
    });
    const out = await resumePreBuildPhase({ buildId: "FB-INTAKE", phase: "ideate", userId: "uI" });
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(dispatchIdeateMock).not.toHaveBeenCalled();
    expect(out.kind).toBe("skipped");
    expect((out as { reason: string }).reason).toContain("intake is incomplete");
  });

  it("returns failed (never throws) when the build row is missing", async () => {
    findUniqueMock.mockResolvedValue(null);
    const out = await resumePreBuildPhase({ buildId: "FB-6", phase: "plan", userId: "u6" });
    expect(out).toEqual({ kind: "failed", phase: "plan", error: "build not found" });
  });

  it("returns failed (never throws) when a dispatcher rejects", async () => {
    findUniqueMock.mockResolvedValue({ designDoc: { x: 1 }, buildPlan: null });
    dispatchPlanMock.mockRejectedValue(new Error("boom"));
    const out = await resumePreBuildPhase({ buildId: "FB-7", phase: "plan", userId: "u7" });
    expect(out).toMatchObject({ kind: "failed", phase: "plan" });
    expect((out as { error: string }).error).toContain("boom");
  });
});

// ── Age-out cap (BI-A009313E) ───────────────────────────────────────────────
describe("reviewIncompleteBackoff (BI-96885B6B)", () => {
  const T0 = Date.UTC(2026, 8, 5, 12, 0, 0);
  const min = (n: number) => n * 60_000;

  it("is due when there is no streak", () => {
    expect(reviewIncompleteBackoff({ streak: 0, lastAt: null, now: new Date(T0) })).toEqual({ due: true });
    expect(reviewIncompleteBackoff({ streak: 3, lastAt: null, now: new Date(T0) })).toEqual({ due: true });
  });

  it("doubles per consecutive incomplete outcome: 30m, 1h, 2h, 4h", () => {
    for (const [streak, expectedMin] of [[1, 30], [2, 60], [3, 120], [4, 240]] as const) {
      const r = reviewIncompleteBackoff({ streak, lastAt: new Date(T0), now: new Date(T0 + min(1)) });
      expect(r.due).toBe(false);
      if (!r.due) expect(r.nextAt.getTime()).toBe(T0 + min(expectedMin));
    }
  });

  it("caps at 6 hours so a long outage is still probed a few times a day", () => {
    const r = reviewIncompleteBackoff({ streak: 12, lastAt: new Date(T0), now: new Date(T0 + min(1)) });
    expect(r.due).toBe(false);
    if (!r.due) expect(r.nextAt.getTime()).toBe(T0 + REVIEW_INCOMPLETE_BACKOFF_MAX_MS);
    expect(REVIEW_INCOMPLETE_BACKOFF_BASE_MS).toBe(min(30));
  });

  it("is due once the window has elapsed", () => {
    expect(reviewIncompleteBackoff({ streak: 2, lastAt: new Date(T0), now: new Date(T0 + min(60)) })).toEqual({ due: true });
    expect(reviewIncompleteBackoff({ streak: 2, lastAt: new Date(T0), now: new Date(T0 + min(59)) }).due).toBe(false);
  });
});

describe("countReviewIncompleteStreak (BI-96885B6B)", () => {
  const INCOMPLETE = "No reviewer could complete a design review, so nothing is known about this design.";
  const RETRY = "Design review could not be completed — re-reviewing (attempt 1/2); the design is not at fault.";
  const at = (minsAgo: number) => new Date(Date.UTC(2026, 8, 5, 12, 0, 0) - minsAgo * 60_000);

  it("counts consecutive incomplete outcomes, ignoring the intermediate retry lines", () => {
    const r = countReviewIncompleteStreak([
      { summary: INCOMPLETE, createdAt: at(1) },
      { summary: RETRY, createdAt: at(2) },
      { summary: INCOMPLETE, createdAt: at(31) },
      { summary: INCOMPLETE, createdAt: at(61) },
    ]);
    expect(r).toEqual({ streak: 3, lastAt: at(1) });
  });

  it("stops at the first real fix-loop outcome (a regeneration, pass, or escalation)", () => {
    const r = countReviewIncompleteStreak([
      { summary: INCOMPLETE, createdAt: at(1) },
      { summary: "Design review failed — regenerating (round 1/2) against 3 issue(s)", createdAt: at(40) },
      { summary: INCOMPLETE, createdAt: at(70) },
    ]);
    expect(r).toEqual({ streak: 1, lastAt: at(1) });
  });

  it("is zero when the newest line is not an incomplete outcome", () => {
    expect(countReviewIncompleteStreak([{ summary: "Design review passed after 1 fix round(s).", createdAt: at(1) }]))
      .toEqual({ streak: 0, lastAt: null });
    expect(countReviewIncompleteStreak([])).toEqual({ streak: 0, lastAt: null });
  });
});

describe("isStrandedPreBuildAbandonable", () => {
  const now = new Date("2026-07-17T12:00:00Z");
  const old = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000); // 10 days
  const recent = new Date(now.getTime() - 60 * 60 * 1000); // 1 hour
  const thresholdMs = 7 * 24 * 60 * 60 * 1000;

  it("is true for a pre-build strand older than the threshold", () => {
    for (const phase of ["ideate", "plan", "review"]) {
      expect(
        isStrandedPreBuildAbandonable({ phase, createdAt: old, parentEpicId: null, now, thresholdMs }),
      ).toBe(true);
    }
  });

  it("is false for a strand younger than the threshold", () => {
    expect(
      isStrandedPreBuildAbandonable({ phase: "ideate", createdAt: recent, parentEpicId: null, now, thresholdMs }),
    ).toBe(false);
  });

  it("is false for the `build` phase (it has its own step-machine resume) and non-pre-build phases", () => {
    for (const phase of ["build", "ship", "complete", "abandoned", "failed"]) {
      expect(
        isStrandedPreBuildAbandonable({ phase, createdAt: old, parentEpicId: null, now, thresholdMs }),
      ).toBe(false);
    }
  });

  it("is false for an epic-decomposed child even when old (coordinated by the epic)", () => {
    expect(
      isStrandedPreBuildAbandonable({ phase: "ideate", createdAt: old, parentEpicId: "EP-1", now, thresholdMs }),
    ).toBe(false);
  });

  it("defaults the cap to 7 days (survives travel + weekly rate-limit reset)", () => {
    expect(STRANDED_ABANDON_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

describe("abandonStrandedPreBuild", () => {
  beforeEach(() => {
    txFindUniqueMock.mockReset();
    txUpdateMock.mockReset().mockResolvedValue({});
    txActivityCreateMock.mockReset().mockResolvedValue({});
  });

  it("abandons a still-pre-build row, recording reason + activity", async () => {
    txFindUniqueMock.mockResolvedValue({ phase: "ideate", abandonedAt: null });
    const now = new Date("2026-07-17T12:00:00Z");
    const ok = await abandonStrandedPreBuild({ buildId: "FB-DEAD", phase: "ideate", ageMs: 20 * 86_400_000, now });

    expect(ok).toBe(true);
    const updateArg = txUpdateMock.mock.calls[0]![0] as { data: { phase: string; abandonedAt: Date; abandonReason: string } };
    expect(updateArg.data.phase).toBe("abandoned");
    expect(updateArg.data.abandonedAt).toBe(now);
    expect(updateArg.data.abandonReason).toContain("Auto-aged-out");
    expect(updateArg.data.abandonReason).toContain("BI-A009313E");
    expect(txActivityCreateMock).toHaveBeenCalledTimes(1);
  });

  it("is idempotent: no-op when the row is already abandoned", async () => {
    txFindUniqueMock.mockResolvedValue({ phase: "abandoned", abandonedAt: new Date() });
    const ok = await abandonStrandedPreBuild({ buildId: "FB-X", phase: "ideate", ageMs: 20 * 86_400_000 });
    expect(ok).toBe(false);
    expect(txUpdateMock).not.toHaveBeenCalled();
  });

  it("no-ops when the row advanced out of an abandonable phase since the scan", async () => {
    // `complete` is terminal (not abandonable); build advanced there since the scan.
    txFindUniqueMock.mockResolvedValue({ phase: "complete", abandonedAt: null });
    const ok = await abandonStrandedPreBuild({ buildId: "FB-ADV", phase: "ideate", ageMs: 20 * 86_400_000 });
    expect(ok).toBe(false);
    expect(txUpdateMock).not.toHaveBeenCalled();
  });

  // BI-B036209D: the reaper now also retires a build stranded in `build` phase
  // with a null exec-state (previously exempt — `build` was treated as
  // resume-only, so a null-exec-state build orphaned forever).
  it("abandons a row still in `build` phase (build-phase strand reaping)", async () => {
    txFindUniqueMock.mockResolvedValue({ phase: "build", abandonedAt: null });
    const ok = await abandonStrandedPreBuild({ buildId: "FB-BUILD-DEAD", phase: "build", ageMs: 20 * 86_400_000 });
    expect(ok).toBe(true);
    const updateArg = txUpdateMock.mock.calls[0]![0] as { data: { phase: string } };
    expect(updateArg.data.phase).toBe("abandoned");
    expect(txActivityCreateMock).toHaveBeenCalledTimes(1);
  });

  it("never ages out a build parked on an owner answer (BI-B6894001)", async () => {
    txFindUniqueMock.mockResolvedValue({ phase: "ideate", abandonedAt: null, waitingOnOwnerSince: new Date("2026-11-01T00:00:00Z") });
    const ok = await abandonStrandedPreBuild({ buildId: "FB-PARKED", phase: "ideate", ageMs: 20 * 86_400_000 });
    expect(ok).toBe(false);
    expect(txUpdateMock).not.toHaveBeenCalled();
  });

  it("never throws — returns false when the row is missing", async () => {
    txFindUniqueMock.mockResolvedValue(null);
    const ok = await abandonStrandedPreBuild({ buildId: "FB-GONE", phase: "ideate", ageMs: 20 * 86_400_000 });
    expect(ok).toBe(false);
  });
});

// BI-6F2872FC: an identical plan→build refusal with no new readiness input backs off quietly.
describe("unchanged plan→build refusal backoff", () => {
  const at = (iso: string) => new Date(iso);
  const refused = (summary: string, iso: string) => ({ summary, createdAt: at(iso) });

  it("counts only the newest run of identical refusals", () => {
    expect(countUnchangedRefusalStreak([
      refused("PLAN_REQUIRED", "2026-10-13T12:20:00Z"),
      refused("PLAN_REQUIRED", "2026-10-13T12:10:00Z"),
      refused("CANONICAL_DESIGN_REQUIRED", "2026-10-13T12:00:00Z"),
      refused("PLAN_REQUIRED", "2026-10-13T11:50:00Z"),
    ])).toEqual({ streak: 2, lastAt: at("2026-10-13T12:20:00Z") });
    expect(countUnchangedRefusalStreak([])).toEqual({ streak: 0, lastAt: null });
  });

  it("doubles from 10 minutes to a 6-hour cap", () => {
    const lastAt = at("2026-10-13T12:00:00Z");
    const wait = (streak: number) => {
      const out = unchangedRefusalBackoff({ streak, lastAt, inputsChangedAt: null, now: lastAt });
      return out.due ? 0 : out.waitMs;
    };
    expect(wait(1)).toBe(UNCHANGED_REFUSAL_BACKOFF_BASE_MS);
    expect(wait(2)).toBe(2 * UNCHANGED_REFUSAL_BACKOFF_BASE_MS);
    expect(wait(20)).toBe(UNCHANGED_REFUSAL_BACKOFF_MAX_MS);
  });

  it("is due at once when an input landed after the last refusal, or with no refusal", () => {
    const lastAt = at("2026-10-13T12:00:00Z");
    expect(unchangedRefusalBackoff({ streak: 9, lastAt, inputsChangedAt: at("2026-10-13T12:05:00Z"), now: at("2026-10-13T12:06:00Z") }).due).toBe(true);
    expect(unchangedRefusalBackoff({ streak: 0, lastAt: null, inputsChangedAt: null, now: lastAt }).due).toBe(true);
  });

  it("holds a plan-reviewed build quietly without re-running the transition", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "pass" },
      originatingBacklogItemId: "row-1",
    });
    // Newer than this process's start, so only the backoff can hold it.
    const recent = new Date();
    buildActivityFindManyMock.mockImplementation(async (args: { where?: { tool?: string } }) =>
      args.where?.tool === "phase:gate-blocked"
        ? [{ summary: "PLAN_REQUIRED", createdAt: recent }, { summary: "PLAN_REQUIRED", createdAt: new Date(recent.getTime() - 600_000) }]
        : []);
    backlogItemActivityFindFirstMock.mockResolvedValue({ recordedAt: new Date(Date.now() - 86_400_000) });
    performPlanToBuildTransitionMock.mockReset();
    const out = await resumePreBuildPhase({ buildId: "FB-HOLD", phase: "plan", userId: "u" });
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "skipped", quiet: true });
    expect(performPlanToBuildTransitionMock).not.toHaveBeenCalled();
  });

  it("re-runs the transition once a readiness input lands after the last refusal", async () => {
    findUniqueMock.mockResolvedValue({
      designDoc: { x: 1 }, buildPlan: { tasks: [{ title: "t" }] }, planReview: { decision: "pass" },
      originatingBacklogItemId: "row-1",
    });
    const refusedAt = new Date();
    buildActivityFindManyMock.mockImplementation(async (args: { where?: { tool?: string } }) =>
      args.where?.tool === "phase:gate-blocked" ? [{ summary: "PLAN_REQUIRED", createdAt: refusedAt }] : []);
    backlogItemActivityFindFirstMock.mockResolvedValue({ recordedAt: new Date(refusedAt.getTime() + 1) });
    performPlanToBuildTransitionMock.mockReset().mockResolvedValue({ kind: "advanced" });
    const out = await resumePreBuildPhase({ buildId: "FB-NEW", phase: "plan", userId: "u" });
    expect(performPlanToBuildTransitionMock).toHaveBeenCalledOnce();
    expect(out).toMatchObject({ kind: "resumed" });
  });
});
