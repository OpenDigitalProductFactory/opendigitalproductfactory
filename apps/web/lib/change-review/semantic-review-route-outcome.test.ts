import { mocks, state } from "./semantic-review-background.test-fixtures";
import { describe, expect, it } from "vitest";
import { AgentAllowanceExhaustedError } from "@/lib/inference/budget-gate";
import type { ReviewAttemptObserver } from "../routing/request-attempt-observer";
import { executePersistedSemanticReview } from "./semantic-review-background";
import { semanticReviewRecoveryObservation } from "./semantic-review-recovery-policy";
import { RouteChainExhaustedError } from "../routing/fallback-terminal-outcome";

const candidate = { providerId: "fixture-http", modelId: "fixture-model",
  refusalClass: "auth", providerDispatch: "not-started" } as const;
const refuse = () => new RouteChainExhaustedError("build-review", [], [candidate]);

describe("durable native review dispatch proof", () => {
  it("uses the existing attempt observer and projects an exact recovery refusal", async () => {
    const progress = state.row.progressPayload as { semanticReview: Record<string, unknown> };
    progress.semanticReview.recoveryAttempt = 1;
    const taskNodeId = "semantic-review:TR-1:change-reviewer:recovery-1";
    mocks.dispatch.mockImplementation(async (_prompt, _context, branch) => branch("change-reviewer", async (observer?: ReviewAttemptObserver) => {
      expect(observer?.review).toMatchObject({ taskRunId: "TR-1", taskNodeId, requestDigest: state.packet.digest, generation: expect.any(String) });
      expect(mocks.db.taskNode.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        taskNodeId, taskRunId: "run-row-1", status: "running",
        requestContract: expect.objectContaining({ requestDigest: state.packet.digest,
          generation: observer?.review.generation }),
      }) });
      throw refuse();
    }));
    await expect(executePersistedSemanticReview("TR-1")).rejects.toThrow(RouteChainExhaustedError);
    expect(mocks.db.taskNode.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { taskNodeId }, data: expect.objectContaining({ status: "failed", outputSnapshot: expect.objectContaining({
        providerOutcome: "not-dispatched", failure: expect.objectContaining({ candidateOutcomes: [candidate] }),
      }) }),
    }));
    expect(state.row).toMatchObject({ status: "input-required", progressPayload: { semanticReview: {
      reason: "review-provider-not-dispatched", executionOutcome: "not-dispatched",
    } } });
    expect(semanticReviewRecoveryObservation("input-required", state.row.progressPayload)).toMatchObject({
      classification: "not-dispatched", pollUseful: false,
    });
    expect(mocks.evidence).not.toHaveBeenCalled();
  });

  it("holds the aggregate outcome unknown while a sibling checkpoint is still running", async () => {
    const siblingId = "semantic-review:TR-1:AGT-181";
    mocks.db.taskNode.findMany.mockResolvedValue([{ taskNodeId: siblingId, status: "running", outputSnapshot: null }]);
    mocks.dispatch.mockImplementation(async (_prompt, _context, branch) =>
      branch("change-reviewer", async () => { throw refuse(); }));

    await expect(executePersistedSemanticReview("TR-1")).rejects.toThrow(RouteChainExhaustedError);
    expect(state.row.progressPayload).toMatchObject({ semanticReview: {
      reason: "provider-outcome-uncertain", executionOutcome: "unknown",
    } });
    expect(mocks.db.taskNode.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { taskNodeId: siblingId }, data: expect.objectContaining({ status: "failed",
        outputSnapshot: expect.objectContaining({ providerOutcome: "unknown" }) }),
    }));
  });

  it("does not project an allowance reset when another branch refused for a different reason", async () => {
    const allowance = new AgentAllowanceExhaustedError({ agentId: "change-reviewer",
      budget: { status: "rejected", actualTokens: 101, limitTokens: 100, ratioPercent: 101, governedBy: "agent-cap" } });
    mocks.dispatch.mockImplementation(async (_prompt, _context, branch) => {
      await branch("change-reviewer", async () => { throw allowance; }).catch(() => null);
      return branch("AGT-181", async () => { throw refuse(); });
    });

    await expect(executePersistedSemanticReview("TR-1")).rejects.toThrow(RouteChainExhaustedError);
    const progress = (state.row.progressPayload as { semanticReview: Record<string, unknown> }).semanticReview;
    expect(progress).toMatchObject({ reason: "review-provider-not-dispatched", executionOutcome: "not-dispatched" });
    expect(progress).not.toHaveProperty("allowanceResetAt");
  });

  it("preserves a superseded attempt's proven non-dispatch for the same immutable request", async () => {
    const previousId = "semantic-review:TR-1:change-reviewer";
    const progress = state.row.progressPayload as { semanticReview: Record<string, unknown> };
    progress.semanticReview.recoveryAttempt = 1;
    mocks.db.taskNode.findUnique.mockImplementation(async ({ where }: { where: { taskNodeId: string } }) =>
      where.taskNodeId === previousId ? { taskNodeId: previousId, status: "failed",
        outputSnapshot: { requestDigest: state.packet.digest, providerOutcome: "not-dispatched" } } : null);
    mocks.dispatch.mockImplementation(async (_prompt, _context, branch) =>
      branch("change-reviewer", async () => { throw refuse(); }));

    await expect(executePersistedSemanticReview("TR-1")).rejects.toThrow(RouteChainExhaustedError);
    expect(mocks.db.taskNode.update).toHaveBeenCalledWith({ where: { taskNodeId: previousId }, data: {
      status: "superseded", supersededByNodeId: "node-new", outputSnapshot: expect.objectContaining({
        requestDigest: state.packet.digest, providerOutcome: "not-dispatched", recoveryAttempt: 1,
      }),
    } });
  });

  it("does not let a definite refusal hide a sibling's possibly accepted invocation", async () => {
    mocks.dispatch.mockImplementation(async (_prompt, _context, branch) => {
      await branch("change-reviewer", async () => { throw refuse(); }).catch(() => null);
      return branch("AGT-181", async () => { throw new Error("lost response"); });
    });
    await expect(executePersistedSemanticReview("TR-1")).rejects.toThrow("lost response");
    expect(state.row.progressPayload).toMatchObject({ semanticReview: { reason: "provider-outcome-uncertain",
      executionOutcome: "unknown", branchFailure: { agentId: "AGT-181" } } });
  });
});
