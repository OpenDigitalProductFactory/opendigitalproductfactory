import { mocks, state } from "./semantic-review-background.test-fixtures";
import { describe, expect, it } from "vitest";
import { NativeCliExecutionUncertainError } from "../routing/cli-owned-runner";
import type { ReviewAttemptObserver } from "../routing/request-attempt-observer";
import { executePersistedSemanticReview } from "./semantic-review-background";
import { semanticReviewRecoveryObservation } from "./semantic-review-recovery-policy";

describe("native semantic review executor binding", () => {
  it("records non-dispatch without invoking a provider when no executor is bound to this run", async () => {
    mocks.db.workroom.findUnique.mockResolvedValue({ id: "room-1", taskRunId: "another-run-row",
      leaseExpiresAt: new Date(Date.now() - 60_000), executorRef: "author-executor" });

    let checkpoint: Record<string, unknown> | undefined;
    mocks.db.taskNode.create.mockImplementationOnce(async ({ data }) => {
      checkpoint = { ...data, routeDecision: null };
      return { id: "node-new" };
    });
    mocks.db.taskNode.findUnique.mockImplementation(async () => checkpoint ?? null);
    mocks.db.taskNode.findMany.mockImplementation(async () => checkpoint ? [checkpoint] : []);
    mocks.db.taskNode.updateMany.mockImplementationOnce(async ({ data }) => {
      Object.assign(checkpoint!, data);
      return { count: 1 };
    });
    mocks.db.taskNode.update.mockImplementationOnce(async ({ data }) => Object.assign(checkpoint!, data));
    mocks.dispatch.mockImplementation(async (_prompt, _context, branch) => branch("change-reviewer", async (observer: ReviewAttemptObserver) => {
      await observer.bindAttempt({ ...observer.review, attemptId: "attempt-1", traceId: "trace-1",
        providerId: "fixture-provider", providerConnectionId: "fixture-account", modelId: "fixture-model" },
      { state: "unknown", reason: "provider-observation-unavailable" });
      state.providerCalls += 1;
      throw new NativeCliExecutionUncertainError("fixture-provider");
    }));

    await executePersistedSemanticReview("TR-1").catch(error => {
      if (!(error instanceof NativeCliExecutionUncertainError)) throw error;
    });

    const readback = semanticReviewRecoveryObservation(String(state.row.status), state.row.progressPayload);
    expect({ status: state.row.status, classification: readback.classification,
      providerCalls: state.providerCalls, attemptRecord: checkpoint?.routeDecision ?? null }).toEqual({
      status: "input-required", classification: "not-dispatched", providerCalls: 0, attemptRecord: null,
    });
    expect(mocks.evidence).not.toHaveBeenCalled();
  });
});
