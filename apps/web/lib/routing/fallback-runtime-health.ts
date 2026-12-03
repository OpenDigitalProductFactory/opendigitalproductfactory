import { prisma } from "@dpf/db";
import type { InferenceError } from "./inference-error";
import { invalidateRoutingLoaderCache } from "./loader";
import { extractRetryAfterMs, type EndpointUnavailableReason } from "./rate-tracker";

/** Runtime circuit cooldowns: short for transient failures; long for auth/billing. */
const RUNTIME_COOLDOWN_MS: Record<EndpointUnavailableReason, number> = {
  rate_limit: 30_000,
  overloaded: 15_000,
  transient: 10_000,
  provider_error: 15_000,
  auth: 600_000,
  billing: 600_000,
};

/**
 * Map an InferenceError to a runtime-circuit reason + cooldown (with jitter, per
 * AWS backoff-with-jitter). For rate limits the provider's retry-after header
 * wins when present (capped at 60s).
 */
export function runtimeCooldownFor(e: InferenceError): {
  reason: EndpointUnavailableReason;
  ms: number;
} {
  let reason: EndpointUnavailableReason;
  switch (e.code) {
    case "rate_limit":
    case "overloaded":
    case "transient":
    case "auth":
    case "billing":
      reason = e.code;
      break;
    default:
      reason = "provider_error";
      break;
  }
  let base = RUNTIME_COOLDOWN_MS[reason];
  if (reason === "rate_limit") {
    const retry = extractRetryAfterMs(e.headers);
    if (retry !== undefined) base = Math.min(retry, 60_000);
  }
  const jitter = Math.random() * Math.min(base * 0.1, 1_000);
  return { reason, ms: base + jitter };
}

export async function markModelDegraded(
  providerId: string,
  modelId: string,
  reason: string,
): Promise<void> {
  await prisma.modelProfile
    .updateMany({
      where: { providerId, modelId },
      data: { modelStatus: "degraded" },
    })
    .catch((err) =>
      console.error(
        `[callWithFallbackChain] failed to degrade ${providerId}/${modelId} after ${reason}:`,
        err,
      ),
    );
  // The manifest loader derives EndpointManifest.status from modelStatus, so this
  // degrade changes what loadEndpointManifests would return — drop the request-
  // scoped loader cache so the next routing iteration sees the degraded status
  // rather than a stale "active" manifest.
  invalidateRoutingLoaderCache();
}
