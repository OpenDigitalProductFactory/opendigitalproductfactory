// apps/web/lib/routing/inference-error.ts
// The inference error contract: InferenceError and the HTTP-status classifier.
// A leaf (no Prisma, no adapter registry) in routing, the innermost context, so
// the execution adapters can throw it without importing inference/ai-inference.ts,
// which imports them for registration.
// ai-inference.ts re-exports both names, so its public API is unchanged and
// `instanceof InferenceError` sees one class everywhere.

import {
  classifyProviderCapacity,
  type ProviderCapacityClassification,
} from "./provider-capacity";

/** Content-free constraint families shared by routing failures and their projections. */
export type RoutingExclusionBucket = "account-model-eligibility" | "connection-excluded"
  | "sensitivity-clearance" | "quality-floor" | "capability-floor" | "context-window"
  | "output-capacity" | "residency" | "projection-route" | "endpoint-status" | "model-class" | "other";
export type RoutingEligibility = {
  sensitivity: string;
  residencyPolicy: string;
  excludedCount: number;
  exclusions: Array<{ bucket: RoutingExclusionBucket; count: number }>;
  /** Bounded screen outcome explaining a local-only hold; never payload content (BI-D95E97B1). */
  screenReason?: string;
};

/** A routing refusal is not proof of zero dispatch until the outer call attests it. */
export class NoEligibleEndpointsError extends Error {
  providerDispatch: "not-started" | "unknown" = "unknown";
  /** The fallback chain refused every entry before any provider call (BI-D95E97B1). */
  chainDispatchFree?: true;
  constructor(
    public readonly taskType: string,
    public readonly reason: string,
    public readonly excludedCount: number,
    public readonly missingCapability?: string,
    public readonly agentId?: string,
    public readonly eligibility?: RoutingEligibility,
  ) {
    super(`No eligible endpoints for task '${taskType}': ${reason}` +
      (excludedCount > 0 ? ` (${excludedCount} endpoint(s) excluded)` : ""));
    this.name = "NoEligibleEndpointsError";
  }
}

export const WORKROOM_PAYLOAD_BOUNDARY_ACTION =
  "Submit the verified source range with only admitted evidence, or handle private details in an authorized scope.";

/** A Workroom-bound payload still exceeds its admitted boundary after screening. */
export class WorkroomPayloadBoundaryError extends Error {
  providerDispatch: "not-started" | "unknown" = "unknown";
  constructor(public readonly ceiling: string, public readonly sensitivity: string) {
    super(`The screened payload is ${sensitivity}, above the Workroom review limit (${ceiling}). ${WORKROOM_PAYLOAD_BOUNDARY_ACTION}`);
    this.name = "WorkroomPayloadBoundaryError";
  }
}

/** Shared typed refusal for an allowance gate that ran before provider admission. */
export abstract class PreDispatchAllowanceRefusal extends Error {
  readonly code = "daily-allowance-used" as const;

  constructor(message: string, readonly resetAt: string) {
    super(message);
  }
}

export class InferenceError extends Error {
  /** An adapter retried internally without affirmative admission proof for the earlier request. */
  earlierAttemptMayHaveBeenAccepted?: true;

  constructor(
    message: string,
    public readonly code: "network" | "auth" | "rate_limit" | "overloaded" | "model_not_found" | "provider_error" | "transient" | "billing" | "request_too_large" | "required_terminal_writer_not_enforceable",
    public readonly providerId: string,
    public readonly statusCode?: number,
    public readonly headers?: Record<string, string>,
    public readonly rawBody?: string,
    public readonly capacity?: ProviderCapacityClassification,
    /**
     * True when a LOCAL pool check refused the call before it left the process,
     * because the pool is known-saturated until a known reset time.
     *
     * This is not an upstream 429. Nothing was asked of the provider, and
     * waiting on this endpoint cannot make it answer sooner — the reset is
     * wall-clock. The fallback chain uses this to skip its wait-and-retry and
     * move to the next provider immediately, which is what the pool check was
     * always trying to cause (BI-52C6FE5A).
     */
    public readonly localPoolExhausted?: boolean,
    /** Failure was in this account's credential exchange, before model inference. */
    public readonly tokenExchangeConnectionId?: string,
  ) {
    super(message);
    this.name = "InferenceError";
  }
}

export function classifyHttpError(
  status: number,
  providerId: string,
  body: string,
  responseHeaders?: Headers,
): InferenceError {
  // Extract rate-limit-relevant headers
  const rateLimitHeaders: Record<string, string> | undefined = responseHeaders
    ? Object.fromEntries(
        [...responseHeaders.entries()].filter(
          ([k]) =>
            k.startsWith("x-ratelimit") ||
            k.startsWith("anthropic-ratelimit") ||
            k === "retry-after",
        ),
      )
    : undefined;

  const headers = rateLimitHeaders && Object.keys(rateLimitHeaders).length > 0
    ? rateLimitHeaders
    : undefined;
  const capacity = classifyProviderCapacity({
    providerId,
    statusCode: status,
    headers: responseHeaders ?? headers,
    bodyText: body,
    now: new Date(),
  });

  if (status === 401 || status === 403) {
    return new InferenceError(`Auth failed for ${providerId}: ${body.slice(0, 200)}`, "auth", providerId, status, headers, body, capacity);
  }
  if (status === 402 || capacity.state === "billing_action_required" || capacity.state === "unsupported_plan") {
    return new InferenceError(`Billing error on ${providerId}: ${body.slice(0, 200)}`, "billing", providerId, status, headers, body, capacity);
  }
  if (status === 413) {
    return new InferenceError(`Request too large for ${providerId}: ${body.slice(0, 200)}`, "request_too_large", providerId, status, headers, body, capacity);
  }
  if (status === 429) {
    return new InferenceError(`Rate limited by ${providerId}`, "rate_limit", providerId, status, headers, body, capacity);
  }
  if (status === 529 || /\b529\b|overloaded/i.test(body)) {
    return new InferenceError(`Provider overloaded on ${providerId}: ${body.slice(0, 300)}`, "overloaded", providerId, status, headers, body, capacity);
  }
  if (status === 404) {
    return new InferenceError(`Model not found on ${providerId}: ${body.slice(0, 200)}`, "model_not_found", providerId, status, headers, body, capacity);
  }
  if (status === 408 || status === 500 || status === 502 || status === 503 || status === 504) {
    return new InferenceError(`Transient error (${status}) from ${providerId}: ${body.slice(0, 200)}`, "transient", providerId, status, headers, body, capacity);
  }
  return new InferenceError(`HTTP ${status} from ${providerId}: ${body.slice(0, 300)}`, "provider_error", providerId, status, headers, body, capacity);
}
