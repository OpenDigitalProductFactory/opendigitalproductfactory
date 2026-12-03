/** Opt-in, server-owned observer for synchronous review attempts. */
export type ReviewAttempt = {
  attemptId: string;
  taskRunId: string;
  taskNodeId: string;
  requestDigest: string;
  generation: string;
  sourceHeadSha?: string;
  traceId: string;
  providerId: string;
  providerConnectionId: string;
  modelId: string;
};
export type AttemptEvidence =
  | { state: "unknown"; reason: "timeout" | "client-only-abort" | "provider-observation-unavailable" }
  | { state: "not-dispatched"; reason: "route-unavailable" | "pre-dispatch-refusal" }
  | { state: "completed"; responseId: string; kind?: "truncated" | "empty" | "producer-unverified" }
  | { state: "cancelled"; acknowledgementId: string };
export type ReviewCliLaunchRef = { sandboxContainer: string; runnerSlug: string };
/** A review executor fence refused before this invocation reached the provider. */
export class ReviewDispatchBindingRefused extends Error {
  constructor() { super("semantic-review-executor-binding-refused"); this.name = "ReviewDispatchBindingRefused"; }
}
export type ReviewAttemptObserver = {
  review: Pick<ReviewAttempt, "taskRunId" | "taskNodeId" | "requestDigest" | "generation" | "sourceHeadSha">;
  bindAttempt(attempt: ReviewAttempt, evidence: AttemptEvidence): Promise<void>;
  bindCliLaunch?(attempt: ReviewAttempt, ref: ReviewCliLaunchRef): Promise<void>;
  observeAttempt?(attempt: ReviewAttempt, evidence: AttemptEvidence): Promise<void>;
};

import { randomUUID } from "node:crypto";
import { getEndpointRuntimeState } from "./rate-tracker";
import { accountRuntimeKey } from "./provider-account-candidates";
import { GovernedInferenceDeadlineError } from "./governed-inference-deadline";
import { preserveResponseProducer, type ResponseProducer } from "./response-producer";

export async function bindRoutedReviewAttempt(observer: ReviewAttemptObserver,
  entry: { providerId: string; providerConnectionId?: string | null; modelId: string }, traceId: string | null) {
  if (!traceId) throw new Error("semantic-review-attempt-trace-missing");
  const connection = entry.providerConnectionId ?? `provider-default-${entry.providerId}`;
  const attempt: ReviewAttempt = { ...observer.review, attemptId: randomUUID(), traceId,
    providerId: entry.providerId, providerConnectionId: connection, modelId: entry.modelId };
  const unavailable = getEndpointRuntimeState(entry.providerId, entry.modelId)?.unavailable
    || getEndpointRuntimeState(accountRuntimeKey(entry.providerId, connection), entry.modelId)?.unavailable;
  await observer.bindAttempt(attempt, unavailable ? { state: "not-dispatched", reason: "route-unavailable" }
    : { state: "unknown", reason: "provider-observation-unavailable" });
  return {
    attemptId: attempt.attemptId,
    bindCliLaunch: observer.bindCliLaunch ? (ref: ReviewCliLaunchRef) => observer.bindCliLaunch!(attempt, ref) : undefined,
    unavailable,
    refused: () => observer.observeAttempt?.(attempt, { state: "not-dispatched", reason: "pre-dispatch-refusal" }),
    async completed(result: { asyncOperation?: unknown; truncated?: boolean; responseProducer?: ResponseProducer; content: string; responseId?: string }) {
      // An async start is not a completed synchronous response.
      if (result.asyncOperation) return true;
      const producer = preserveResponseProducer(result.responseProducer, result.content, attempt);
      const kind = result.truncated ? "truncated" : !result.content.trim() ? "empty"
        : producer?.attemptId !== attempt.attemptId ? "producer-unverified" : undefined;
      await observer.observeAttempt?.(attempt, { state: "completed", responseId: result.responseId?.trim() || attempt.attemptId,
        ...(kind ? { kind } : {}) });
      return !!kind;
    },
    async failed(error: unknown, cancellation?: AbortSignal) {
      // These observations never prove downstream cancellation.
      if (cancellation?.aborted || error instanceof GovernedInferenceDeadlineError) {
        await observer.observeAttempt?.(attempt, { state: "unknown",
          reason: error instanceof GovernedInferenceDeadlineError && error.message === "inference-parent-deadline-exhausted"
            ? "timeout" : "client-only-abort" });
      }
    },
  };
}
