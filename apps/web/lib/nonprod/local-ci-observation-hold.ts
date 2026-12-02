import { isRecord } from "@/lib/shared/coerce";
import type { ResolvedLocalCiPoolPolicy } from "./local-ci-pool-policy";

const OBSERVATION_REASONS = [
  "host-observation-unmeasurable", "host-observation-stale",
  "host-memory-unmeasurable", "host-cpu-unmeasurable", "host-disk-unmeasurable",
] as const;

type ObservationReason = typeof OBSERVATION_REASONS[number] | `host-probe-unreadable:${string}`;

export type LocalCiObservationHold = {
  kind: "host-observation";
  reason: ObservationReason;
  checkedAt: string;
};

export const LOCAL_CI_ENVIRONMENT = "local-integration-ci";
export const LOCAL_CI_QUEUE_KEY = `compute:nonprod-${LOCAL_CI_ENVIRONMENT}`;

function isObservationReason(reason: unknown): reason is ObservationReason {
  return typeof reason === "string" && (
    OBSERVATION_REASONS.some((known) => known === reason)
    || /^host-probe-unreadable:[a-zA-Z]+(?:,[a-zA-Z]+)*$/.test(reason)
  );
}

export function localCiObservationHold(
  policy: Pick<ResolvedLocalCiPoolPolicy, "effectiveCapacity" | "rollbackReason"> | undefined,
  now = new Date(),
): LocalCiObservationHold | undefined {
  if (policy?.effectiveCapacity !== 0 || !isObservationReason(policy.rollbackReason)) return;
  return { kind: "host-observation", reason: policy.rollbackReason, checkedAt: now.toISOString() };
}

export function parseLocalCiObservationHold(value: unknown): LocalCiObservationHold | undefined {
  if (!isRecord(value) || value.kind !== "host-observation" || !isObservationReason(value.reason)
    || typeof value.checkedAt !== "string" || !Number.isFinite(Date.parse(value.checkedAt))) return;
  return { kind: value.kind, reason: value.reason, checkedAt: value.checkedAt };
}

export function explainLocalCiObservationHold(hold: LocalCiObservationHold): string {
  return hold.reason.startsWith("host-probe-unreadable:")
    ? `Blocked by an unreadable portal host probe (${hold.reason}). Check the named probe before re-claiming.`
    : `Host evidence is incomplete or stale (${hold.reason}). Collect a fresh local-CI host sample through the governed host path before re-claiming.`;
}
