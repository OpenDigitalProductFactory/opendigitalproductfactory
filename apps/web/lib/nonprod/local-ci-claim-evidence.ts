import { isRecord } from "@/lib/shared/coerce";
import { localCiHostObservationTimeIssue } from "./local-ci-pool-policy";

export type LocalCiClaimSampleIssue = "missing" | "unmeasurable" | "stale";

function measuredNumber(value: unknown, minimum = 0, maximum = Infinity): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

/** Request contract only. The broker and pool policy still decide host safety. */
export function localCiClaimSampleIssue(sample: unknown, now: Date): LocalCiClaimSampleIssue | null {
  if (sample === undefined) return "missing";
  if (!isRecord(sample)) return "unmeasurable";
  const timeIssue = localCiHostObservationTimeIssue(sample.observedAt, now);
  if (timeIssue) return timeIssue === "host-observation-stale" ? "stale" : "unmeasurable";
  // A measured host has positive total memory. Zero available memory is valid pressure.
  if (!measuredNumber(sample.totalMemoryBytes, 1)
    || !measuredNumber(sample.availableMemoryBytes)
    || !measuredNumber(sample.sustainedCpuPercent, 0, 100)
    || !measuredNumber(sample.diskFreeBytes)
    || typeof sample.dockerHealthy !== "boolean"
    || typeof sample.convergenceActive !== "boolean"
    || typeof sample.fencesHealthy !== "boolean"
    || typeof sample.evidenceIsolationHealthy !== "boolean") return "unmeasurable";
  return null;
}
