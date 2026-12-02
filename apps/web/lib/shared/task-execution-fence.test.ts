import { describe, expect, it } from "vitest";
import { captureTaskExecutionFence, isBoundReviewTask, parseTaskExecutionFence, sameTaskExecutionFence, taskExecutionEligible } from "./task-execution-fence";

it.each(["working", "approval-resume", "approval-renewal"] as const)("never revives a quarantined historical review during %s", phase => {
  const requestDigest = "a".repeat(64), progressPayload = { reassessmentQuarantine: { schemaVersion: 1, supersededByTaskRunId: "TR-present" } };
  expect(taskExecutionEligible({ status: phase === "working" ? "working" : "input-required", progressPayload, requestDigest,
    executionFence: captureTaskExecutionFence(progressPayload, requestDigest), phase })).toBe(false);
});

describe("admitted task execution identity", () => {
  it("distinguishes absent review metadata from an explicit invalid binding", () => {
    expect(isBoundReviewTask({})).toBe(false);
    expect(isBoundReviewTask({ initiativeReviewBinding: null })).toBe(false);
    for (const initiativeReviewBinding of [undefined, {}, 42]) {
      expect(isBoundReviewTask({ initiativeReviewBinding })).toBe(true);
    }
  });
  const requestDigest = "9".repeat(64);
  const executionFence = captureTaskExecutionFence({}, requestDigest);
  it("distinguishes exact, earlier, and malformed versions of a resumed generation", () => {
    const earlier = { resumeReservedAt: "r1", dispatch: { claimedAt: "d1" } };
    const current = { resumeReservedAt: "r2", dispatch: { claimedAt: "d2" } };
    const currentFence = captureTaskExecutionFence(current, requestDigest);
    expect(sameTaskExecutionFence(currentFence, captureTaskExecutionFence(current, requestDigest))).toBe(true);
    expect(sameTaskExecutionFence(currentFence, captureTaskExecutionFence(earlier, requestDigest))).toBe(false);
    expect(sameTaskExecutionFence(currentFence, { ...currentFence, dispatchClaim: 2 })).toBe(false);
    expect(taskExecutionEligible({ status: "canceled", progressPayload: current, requestDigest, executionFence: currentFence })).toBe(false);
  });
  it("allows a current executor and only an exact parked approval to resume", () => {
    expect(taskExecutionEligible({ status: "working", progressPayload: {}, requestDigest, executionFence })).toBe(true);
    expect(taskExecutionEligible({ status: "input-required", progressPayload: {}, requestDigest, executionFence })).toBe(false);
    expect(taskExecutionEligible({ status: "input-required", progressPayload: {}, requestDigest, executionFence, phase: "approval-resume" })).toBe(true);
  });
  it.each([
    { status: "canceled" }, { executionFence: null }, { requestDigest: "8".repeat(64) },
    { progressPayload: { executionUncertainty: {} } }, { progressPayload: { resumeReservedAt: "later" } },
    { progressPayload: { dispatch: { claimedAt: "later" } } },
    { progressPayload: { reviewExecutionAuthority: { schemaVersion: 1, tokenId: "later" } } },
  ])("refuses held, unversioned and displaced executors at both execution and approval boundaries: %j", over => {
    for (const phase of ["working", "approval-resume", "approval-renewal"] as const) {
      expect(taskExecutionEligible({ status: "working", progressPayload: {}, requestDigest, executionFence, phase, ...over })).toBe(false);
    }
  });
  it("distinguishes an admitted initial generation from a missing callback fence", () => {
    const initial = captureTaskExecutionFence(null);
    expect(initial).toEqual({ schemaVersion: 1, reservation: null, dispatchClaim: null, authorityDigest: null, requestDigest: null });
    expect(parseTaskExecutionFence(undefined)).toBeNull();
    expect(sameTaskExecutionFence(initial, captureTaskExecutionFence({}))).toBe(true);
  });

  it.each([
    { resumeReservedAt: "new-reservation" },
    { dispatch: { claimedAt: "new-dispatch" } },
    { reviewExecutionAuthority: { schemaVersion: 1, tokenId: "new-authority" } },
  ])("does not lend a later generation to the old admitted identity: %j", (progress) => {
    expect(sameTaskExecutionFence(captureTaskExecutionFence({}), captureTaskExecutionFence(progress))).toBe(false);
  });

  it("captures authority by content and never exposes its identity in the signed fence", () => {
    const progress = { reviewExecutionAuthority: { schemaVersion: 1, tokenId: "private-token-id", recordedAt: "before" } };
    const first = captureTaskExecutionFence(progress);
    expect(first?.authorityDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(first)).not.toContain("private-token-id");
    progress.reviewExecutionAuthority.recordedAt = "after";
    expect(sameTaskExecutionFence(first, captureTaskExecutionFence(progress))).toBe(false);
  });

  it("binds the originally admitted request rather than a callback's current request", () => {
    expect(sameTaskExecutionFence(captureTaskExecutionFence({}, "9".repeat(64)), captureTaskExecutionFence({}, "8".repeat(64)))).toBe(false);
    expect(captureTaskExecutionFence({}, "invalid")).toBeNull();
  });

  it.each([[], { resumeReservedAt: 42 }, { dispatch: [] }, { dispatch: { claimedAt: 42 } },
    { reviewExecutionAuthority: "unreadable" }])("refuses malformed current generation data: %j", (progress) => {
    expect(captureTaskExecutionFence(progress)).toBeNull();
  });

  it.each([
    { schemaVersion: 2, reservation: null, dispatchClaim: null, authorityDigest: null, requestDigest: null },
    { schemaVersion: 1, reservation: null, dispatchClaim: null, requestDigest: null },
    { schemaVersion: 1, reservation: null, dispatchClaim: null, authorityDigest: "invalid", requestDigest: null },
    { schemaVersion: 1, reservation: null, dispatchClaim: null, authorityDigest: null, requestDigest: "invalid" },
    { schemaVersion: 1, reservation: " padded ", dispatchClaim: null, authorityDigest: null, requestDigest: null },
    { schemaVersion: 1, reservation: null, dispatchClaim: null, authorityDigest: null, requestDigest: null, forged: true },
  ])("refuses incomplete or future callback formats: %j", (fence) => {
    expect(parseTaskExecutionFence(fence)).toBeNull();
  });
});
