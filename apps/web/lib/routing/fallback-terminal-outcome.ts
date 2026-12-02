import type { InferenceError } from "./inference-error";

export type RouteCandidateOutcome = {
  providerId: string;
  modelId: string;
  refusalClass: string;
  providerDispatch: "not-started" | "unknown";
};

/** Transport evidence only. A CLI hint, generic code or absent metering is not proof. */
export function inferenceRefusal(error: InferenceError): Pick<RouteCandidateOutcome, "refusalClass" | "providerDispatch"> {
  const { code, statusCode } = error;
  const refused = error.localPoolExhausted === true || Boolean(error.tokenExchangeConnectionId)
    || code === "required_terminal_writer_not_enforceable"
    || (code === "auth" && (statusCode === 401 || statusCode === 403))
    || (code === "billing" && (statusCode === 402 || statusCode === 429))
    || (code === "rate_limit" && statusCode === 429)
    || (code === "model_not_found" && statusCode === 404)
    || (code === "request_too_large" && statusCode === 413);
  return { refusalClass: code,
    providerDispatch: refused && !error.earlierAttemptMayHaveBeenAccepted ? "not-started" : "unknown" };
}

/** A bounded, ordered record of the failed attempts, including internal retries. */
export class RouteChainExhaustedError extends Error {
  readonly name = "RouteChainExhaustedError";
  readonly providerDispatch: RouteCandidateOutcome["providerDispatch"];
  readonly candidateOutcomes: readonly RouteCandidateOutcome[];

  constructor(taskType: string, attempts: unknown, outcomes: readonly RouteCandidateOutcome[], options?: ErrorOptions) {
    // The legacy diagnostics parser reads this prefix and the Attempts array.
    super(`All endpoints failed for ${taskType}. Attempts: ${JSON.stringify(attempts)}`, options);
    this.candidateOutcomes = [...outcomes];
    this.providerDispatch = outcomes.length && outcomes.every(attempt => attempt.providerDispatch === "not-started")
      ? "not-started" : "unknown";
  }
}
