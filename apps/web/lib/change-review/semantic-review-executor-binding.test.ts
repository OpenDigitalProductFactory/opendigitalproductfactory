import { mocks, result, state } from "./semantic-review-background.test-fixtures";
import { describe, expect, it } from "vitest";
import { ReviewDispatchBindingRefused, type ReviewAttemptObserver } from "../routing/request-attempt-observer";
import { executePersistedSemanticReview } from "./semantic-review-background";
import { semanticReviewRecoveryObservation } from "./semantic-review-recovery-policy";

function fixture() {
  mocks.db.workroom.findUnique.mockResolvedValue({ id: "room-1", taskRunId: "another-run-row",
    leaseExpiresAt: new Date(Date.now() - 60_000), executorRef: "author-executor" });
  let checkpoint: Record<string, unknown> | undefined;
  mocks.db.taskNode.create.mockImplementationOnce(async ({ data }) => {
    checkpoint = { ...data, routeDecision: null };
    return { id: "node-new" };
  });
  mocks.db.taskNode.findUnique.mockImplementation(async () => checkpoint ?? null);
  mocks.db.taskNode.findMany.mockImplementation(async () => checkpoint ? [checkpoint] : []);
  const write = async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(checkpoint!, data);
    return { count: 1 };
  };
  mocks.db.taskNode.updateMany.mockImplementation(write);
  mocks.db.taskNode.update.mockImplementation(write);
  mocks.dispatch.mockImplementation(async (_prompt, _context, branch) => branch("change-reviewer", async (observer: ReviewAttemptObserver) => {
    const attempt = { ...observer.review, attemptId: "attempt-1", traceId: "trace-1",
      providerId: "fixture-provider", providerConnectionId: "fixture-account", modelId: "fixture-model" };
    await observer.bindAttempt(attempt, { state: "unknown", reason: "provider-observation-unavailable" });
    state.providerCalls += 1;
    await observer.observeAttempt!(attempt, { state: "completed", responseId: "result-1" });
    return result;
  }));
  return () => checkpoint;
}

describe("native semantic review executor binding", () => {
  it("records non-dispatch without invoking a provider when no executor is bound to this run", async () => {
    const checkpoint = fixture();
    const update = mocks.db.taskRun.updateMany.getMockImplementation()!;
    mocks.db.taskRun.updateMany.mockImplementation(async args => {
      if (args.where.AND?.[0]?.progressPayload?.path?.join(".") === "semanticReview.executorRef") return { count: 0 };
      return update(args);
    });
    await expect(executePersistedSemanticReview("TR-1")).rejects.toBeInstanceOf(ReviewDispatchBindingRefused);

    const readback = semanticReviewRecoveryObservation(String(state.row.status), state.row.progressPayload);
    expect({ status: state.row.status, classification: readback.classification,
      providerCalls: state.providerCalls, attemptRecord: checkpoint()?.routeDecision ?? null }).toEqual({
      status: "input-required", classification: "not-dispatched", providerCalls: 0, attemptRecord: null,
    });
    expect(mocks.evidence).not.toHaveBeenCalled();
  });

  it("dispatches once with the reserved worker identity despite a crossed and expired author lease", async () => {
    const checkpoint = fixture();
    await executePersistedSemanticReview("TR-1");
    const claim = mocks.reserve.mock.calls[0]?.[0]?.progressPayload.semanticReview;
    expect(claim).toMatchObject({ generation: expect.any(String), executorRef: expect.stringMatching(/^semantic-review:[\w-]+:[\w-]+$/) });
    expect(claim.executorRef).toMatch(new RegExp(`:${claim.generation}$`));
    expect(mocks.db.taskRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ taskRunId: "TR-1",
        progressPayload: { path: ["semanticReview", "generation"], equals: claim.generation },
        AND: [{ progressPayload: { path: ["semanticReview", "executorRef"], equals: claim.executorRef } }] }),
    }));
    expect(checkpoint()).toMatchObject({ routeDecision: { semanticReviewSettlement: { attempts: [{
      executorRef: claim.executorRef, generation: claim.generation, evidence: { state: "completed" },
    }] } } });
    expect(state.providerCalls).toBe(1);
    expect(state.row.status).toBe("completed");
  });
});
