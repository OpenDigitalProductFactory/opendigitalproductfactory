import { mocks, state } from "./semantic-review-background.test-fixtures";
import { describe, expect, it, vi } from "vitest";

const verifier = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/lib/runtime-coordination/runtime-targets", () => ({ recordRuntimeVerification: verifier.record }));

import { verifySavedSemanticReviewEligibility, type previewSavedReviewRoutes } from "./saved-semantic-review-eligibility";

function hold() {
  state.row.status = "input-required";
  const progress = state.row.progressPayload as { semanticReview: Record<string, unknown> };
  progress.semanticReview.reason = "review-endpoint-ineligible";
  mocks.db.taskNode.findMany.mockResolvedValue([{
    taskNodeId: "semantic-review:TR-1:change-reviewer", status: "completed",
    requestContract: { requestDigest: state.packet.digest, agentId: "change-reviewer" },
    outputSnapshot: { requestDigest: state.packet.digest, providerOutcome: "not-dispatched",
      result: { decision: "inconclusive", inconclusiveReason: "review-endpoint-ineligible" } },
  }]);
}

const caller = { userId: "ops", agentId: "platform-engineer", principalId: null };
const selected = { agentId: "change-reviewer", sensitivity: "internal" as const, residencyPolicy: "any_enabled" as const,
  selectedEndpoint: "good", excludedCount: 0, endpoints: [], reason: null,
  minContextTokens: 18000, maxOutputTokens: 16384, minimumCapabilities: {} };
const runtimeTarget = vi.fn(async () => "rt-row");

describe("saved review eligibility verifier", () => {
  it("binds the exact request, records eligible evidence only, and never enqueues", async () => {
    hold();
    const preview = vi.fn<typeof previewSavedReviewRoutes>().mockResolvedValue([selected]);
    verifier.record.mockResolvedValue({ verificationId: "RV-new" });
    await expect(verifySavedSemanticReviewEligibility({ taskRunId: "TR-1",
      expectedRequestDigest: state.packet.digest, caller }, { preview, runtimeTarget })).resolves.toMatchObject({
      verificationId: "RV-new", eligible: true, executionSettled: true, branches: [selected],
    });
    expect(preview).toHaveBeenCalledWith(state.packet);
    expect(verifier.record).toHaveBeenCalledWith(expect.objectContaining({ actor: caller,
      input: expect.objectContaining({ workCapsuleId: "room-1", runtimeTargetId: "rt-row",
        kind: "health", status: "passed", result: expect.objectContaining({ semanticReviewRecovery:
          expect.objectContaining({ taskRunId: "TR-1", requestDigest: state.packet.digest,
            executionSettled: true, eligibilityVerified: true }),
        }) }),
    }));
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.db.taskRun.updateMany).not.toHaveBeenCalled();
  });

  it("does not mint a passing proof on wrong request, ineligible route or unsettled execution", async () => {
    hold();
    const preview = vi.fn<typeof previewSavedReviewRoutes>()
      .mockResolvedValue([{ ...selected, selectedEndpoint: null, reason: "no-eligible-endpoint" }]);
    verifier.record.mockResolvedValue({ verificationId: "RV-diagnostic" });
    const deps = { preview, runtimeTarget };
    const input = { taskRunId: "TR-1", expectedRequestDigest: state.packet.digest, caller };
    await expect(verifySavedSemanticReviewEligibility({ ...input, expectedRequestDigest: "f".repeat(64) }, deps))
      .rejects.toThrow("semantic-review-recovery-digest-mismatch");
    expect(preview).not.toHaveBeenCalled();
    await expect(verifySavedSemanticReviewEligibility(input, deps)).resolves.toMatchObject({ eligible: false, verificationId: "RV-diagnostic", evidenceBlocker: "review-endpoint-ineligible" });
    mocks.db.taskNode.findMany.mockResolvedValue([]);
    preview.mockResolvedValueOnce([selected]);
    await expect(verifySavedSemanticReviewEligibility(input, deps)).resolves.toMatchObject({
      eligible: true, executionSettled: false, verificationId: "RV-diagnostic", evidenceBlocker: "execution-unsettled",
    });
    expect(verifier.record).toHaveBeenCalledTimes(2);
    for (const [call] of verifier.record.mock.calls) expect(call.input.status).toBe("failed");
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
