import { expect, it, type Mock } from "vitest";
import { createBuildPrDeliveryState, writeBuildPrDeliveryState } from "@/lib/build/build-pr-delivery-state";
import type { runBuildPrDeliveryReconcile as runReconcile } from "./build-pr-delivery-reconcile";

export function registerCaseOutcomeTests({
  mocks, custodyRoom, prCustody, redPolicyGuards, openNoRed, runBuildPrDeliveryReconcile,
}: {
  mocks: Record<"findMany" | "observe" | "updateMany" | "dispatchWorkroom" | "createIssue", Mock>;
  custodyRoom: (overrides?: Record<string, unknown>) => unknown;
  prCustody: (overrides?: Record<string, unknown>) => unknown;
  redPolicyGuards: () => unknown;
  openNoRed: () => unknown;
  runBuildPrDeliveryReconcile: typeof runReconcile;
}) {
  it("returns an exact-head observation-only outcome for the scheduled run to retain", async () => {
    mocks.findMany.mockResolvedValue([custodyRoom({
      executorKind: "human",
      scopeClaims: [{ workroomPosture: { proactivityLevel: "balanced", actionBoundary: "advise" }, recordedAt: "2026-11-24T00:00:00Z" }],
      workspaceState: prCustody({ mode: "observe-only", recoveryReason: "fork-pull-request", headRepositoryFullName: "fork/r" }),
    })]);
    mocks.observe.mockResolvedValue(redPolicyGuards());

    const result = await runBuildPrDeliveryReconcile();

    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
    expect(result).toMatchObject({ caseOutcomes: [{
      repository: "o/r", prNumber: 7184, headSha: "sha1", kind: "observation-only", reason: "fork-pull-request",
    }] });
  });

  it.each([1, 0])("publishes a repair receipt only after the exact room write succeeds (count %i)", async (count) => {
    mocks.findMany.mockResolvedValue([custodyRoom()]);
    mocks.observe.mockResolvedValue(redPolicyGuards());
    mocks.updateMany.mockResolvedValue({ count });
    mocks.dispatchWorkroom.mockImplementationOnce(async ({ onAcceptedReceipt }) => {
      onAcceptedReceipt("activity-42");
      return "dispatched";
    });

    const result = await runBuildPrDeliveryReconcile();

    expect(mocks.dispatchWorkroom).toHaveBeenCalledTimes(1);
    expect(result.caseOutcomes).toEqual(count === 1 ? [{
      repository: "o/r", prNumber: 7184, headSha: "sha1", kind: "repair-accepted", receiptRef: "activity-42",
    }] : undefined);
  });

  it.each(["sha1", "old-head"])("only projects a custody hold for its own head (%s)", async (custodyHead) => {
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState: prCustody({
      headSha: custodyHead, mode: "observe-only", recoveryReason: "accountable-owner-not-admitted",
      hold: { principalId: "prin-coordinator", role: "pull-request-flow coordinator", nextCheck: "next-complete-pr-inventory-sweep" },
    }) })]);
    mocks.observe.mockResolvedValue(redPolicyGuards());

    const result = await runBuildPrDeliveryReconcile();

    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
    expect(result.caseOutcomes).toEqual([{
      repository: "o/r", prNumber: 7184, headSha: "sha1",
      ...(custodyHead === "sha1" ? {
        kind: "held", reason: "accountable-owner-not-admitted",
        accountableAction: "pull-request-flow-coordinator-resolve-custody-hold", recheck: "next-complete-pr-inventory-sweep",
      } : {
        kind: "held", reason: "repair-propose",
        accountableAction: "workroom-owner-decide-staged-repair", recheck: "owner-action-or-new-head",
      }),
    }]);
  });

  it("does not report an old custody hold when the current head has no repair disposition", async () => {
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState: prCustody({
      headSha: "old-head", mode: "observe-only", recoveryReason: "accountable-owner-not-admitted",
      hold: { principalId: "prin-coordinator", role: "pull-request-flow coordinator", nextCheck: "next-complete-pr-inventory-sweep" },
    }) })]);
    mocks.observe.mockResolvedValue(openNoRed());

    const result = await runBuildPrDeliveryReconcile();

    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
    expect(result.caseOutcomes).toEqual([{
      repository: "o/r", prNumber: 7184, headSha: "sha1", kind: "unknown", reason: "no-case-disposition",
    }]);
  });

  it("reports the actionable same-head hold when repair identity is unavailable", async () => {
    mocks.findMany.mockResolvedValue([custodyRoom()]);
    mocks.observe.mockResolvedValue(redPolicyGuards());
    mocks.dispatchWorkroom.mockResolvedValueOnce("repair-identity-unavailable");

    const result = await runBuildPrDeliveryReconcile();

    expect(result.caseOutcomes).toEqual([{
      repository: "o/r", prNumber: 7184, headSha: "sha1", kind: "held",
      reason: "repair-identity-unavailable", accountableAction: "workroom-coordinator-confirm-eligible-repair-identity",
      recheck: "next-delivery-reconcile",
    }]);
  });

  it.each(["sha1", "stale-head"])("records the exhausted startup handoff only for current custody (%s)", async (custodyHead) => {
    const prUrl = "https://github.com/o/r/pull/7184";
    const state = createBuildPrDeliveryState({ repository: "o/r", prNumber: 7184, prUrl });
    state.followThrough = {
      ...state.followThrough,
      hold: "awaiting-person",
      judgedHeadSha: "sha1",
      attentionKey: "follow-through:repair-startup-retry-exhausted:sha1",
    };
    const workspaceState = {
      ...writeBuildPrDeliveryState(prCustody({ headSha: custodyHead }), { ...state, nextObservationAt: null }),
      prFollowThroughHandoff: null,
    };
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState })]);
    mocks.observe.mockResolvedValue(redPolicyGuards());

    const first = await runBuildPrDeliveryReconcile();
    const persisted = mocks.updateMany.mock.calls.at(-1)?.[0].data.workspaceState;
    expect(persisted).toBeDefined();
    mocks.findMany.mockResolvedValue([custodyRoom({ workspaceState: persisted })]);
    const second = await runBuildPrDeliveryReconcile();

    const ownedRefusal = {
      repository: "o/r", prNumber: 7184, headSha: "sha1", kind: "held",
      reason: "repair-startup-retry-exhausted",
      accountableAction: "platform-operator-verify-supervised-runtime-recovery",
      recheck: "verified-runtime-recovery-or-new-head",
    };
    expect(first.caseOutcomes).toEqual([ownedRefusal]);
    expect(second.caseOutcomes).toEqual([ownedRefusal]);
    // Reconstruct the handoff from persisted state, not from a new failure signal.
    // A projection alone is not a durable recovery ask, and is no permit to start.
    expect(persisted.prFollowThroughHandoff).toEqual(custodyHead === "sha1" ? expect.objectContaining({
      headSha: "sha1",
      attentionKey: "follow-through:repair-startup-retry-exhausted:sha1",
      authorityKey: expect.any(String),
      disposition: expect.objectContaining({ kind: "routed", reportId: "PIR-1" }),
    }) : null);
    expect(mocks.createIssue).toHaveBeenCalledTimes(custodyHead === "sha1" ? 1 : 0);
    expect(mocks.dispatchWorkroom).not.toHaveBeenCalled();
  });
}
