import { createHash } from "node:crypto";
import { resolveCanonicalAgentId } from "@dpf/db/agent-identity";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import { ORIGINAL_PROOF_INVENTORY_LIMIT } from "./mcp-task-original-proof-inventory";
import type { InitiativeReviewBinding } from "./mcp-task-review-contract";
import { capturedTaskArtifactId } from "./shared/captured-effect-store";
import { isRecord } from "./shared/coerce";
import { hasExecutionUncertainty } from "./shared/execution-uncertainty";
import { captureTaskExecutionFence, hasTaskExecutionDispatchClaim, sameTaskExecutionFence } from "./shared/task-execution-fence";

export const ORIGINAL_NATIVE_LAUNCH_KIND = "native-review-launch-v1";
export const ORIGINAL_NATIVE_LAUNCH_TAKE = ORIGINAL_PROOF_INVENTORY_LIMIT + 1;

type CaptureFailure = "capture-unavailable" | "capture-binding-mismatch" | "capture-over-budget";
type Snapshot = { evidence: "observed"; count: number; fingerprint: string } | { evidence: CaptureFailure };
type Facts = { schemaVersion: 1; settlement: "unknown"; canceled: boolean; waitReason?: "execution-uncertain" };
export type OriginalNativeQualification = Facts & (
  | { status: "unqualified"; reason: "shared-docker-exec"; launchCount: number }
  | { status: "unknown"; reason: CaptureFailure | "capture-changed" | "capture-not-observed" | "unsupported-historical-provenance" }
);

type LaunchBinding = {
  taskRowId: string;
  taskRunId: string;
  agentId: string;
  artifactRef: InitiativeReviewBinding["artifactRef"];
  requestDigest: string;
  dispatchAttempt: number | null;
  attemptStart: number;
  progress: unknown;
};

const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const hexDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/** An authenticated original-result read supplies the exact task binding.
 * Only S2a reservations written by the native launcher can be observed here. */
export async function observeOriginalNativeLaunches(binding: LaunchBinding, read: () => Promise<unknown[]>): Promise<Snapshot> {
  try {
    const rows = await read();
    if (!Array.isArray(rows)) return { evidence: "capture-unavailable" };
    if (rows.length >= ORIGINAL_NATIVE_LAUNCH_TAKE) return { evidence: "capture-over-budget" };
    const executionFence = captureTaskExecutionFence(binding.progress, binding.requestDigest);
    const sourceDigest = digest(binding.artifactRef);
    const manifestDigest = digest({ sourceDigest, executionFence });
    const keys = new Set<string>(), rowIds = new Set<string>();
    const fingerprints: unknown[] = [];

    for (const row of rows) {
      if (!hasTaskExecutionDispatchClaim(executionFence) || binding.dispatchAttempt === null || !Number.isFinite(binding.attemptStart)
        || !isRecord(row) || row.taskRunId !== binding.taskRowId || row.name !== ORIGINAL_NATIVE_LAUNCH_KIND
        || typeof row.id !== "string" || !row.id || row.id.length > 300 || rowIds.has(row.id)
        || typeof row.producerAgentId !== "string" || resolveCanonicalAgentId(row.producerAgentId) !== resolveCanonicalAgentId(binding.agentId)
        || row.producerNodeId !== null
        || !(row.createdAt instanceof Date) || !Number.isFinite(row.createdAt.getTime()) || row.createdAt.getTime() < binding.attemptStart
        || !isRecord(row.metadata) || row.metadata.schemaVersion !== 1 || row.metadata.manifestDigest !== manifestDigest
        || !Array.isArray(row.parts) || row.parts.length !== 1) return { evidence: "capture-binding-mismatch" };
      const part: unknown = row.parts[0];
      if (!isRecord(part) || part.type !== ORIGINAL_NATIVE_LAUNCH_KIND || part.mimeType !== "application/json"
        || !isRecord(part.data)) return { evidence: "capture-binding-mismatch" };
      const data = part.data;
      const runtime = data.runtime;
      if (data.schemaVersion !== 1 || data.kind !== ORIGINAL_NATIVE_LAUNCH_KIND || data.phase !== "reserved-before-preparation"
        || typeof data.ordinal !== "number" || !Number.isSafeInteger(data.ordinal) || data.ordinal < 1
        || data.dispatchAttempt !== binding.dispatchAttempt || data.sourceDigest !== sourceDigest
        || !sameTaskExecutionFence(data.executionFence, executionFence) || !hexDigest(data.routeDigest)
        || (data.adapter !== "claude-cli" && data.adapter !== "codex-cli")
        || data.providerUsage !== "unknown" || data.providerCost !== "unknown" || data.refreshEffects !== "unknown"
        || !isRecord(runtime) || runtime.kind !== "shared-docker-exec" || runtime.closureQualified !== false
        || !hexDigest(runtime.containerId) || typeof runtime.imageDigest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(runtime.imageDigest)) {
        return { evidence: "capture-binding-mismatch" };
      }
      const key = capturedTaskArtifactId({ namespace: "native-review", taskRunId: binding.taskRunId,
        manifestDigest, kind: ORIGINAL_NATIVE_LAUNCH_KIND, key: data.ordinal });
      if (row.artifactId !== key || keys.has(key)) return { evidence: "capture-binding-mismatch" };
      keys.add(key); rowIds.add(row.id);
      fingerprints.push([row.id, key, row.createdAt.toISOString(), row.producerAgentId,
        data.adapter, data.routeDigest, runtime.containerId, runtime.imageDigest]);
    }
    return { evidence: "observed", count: rows.length, fingerprint: digest(fingerprints) };
  } catch {
    return { evidence: "capture-unavailable" };
  }
}

/** No result of this projection is closure, settlement, or live qualification. */
export function projectOriginalNativeQualification(before: Snapshot, after: Snapshot,
  input: { status: string; progress: unknown; historical: boolean }): OriginalNativeQualification {
  const facts: Facts = { schemaVersion: 1, settlement: "unknown", canceled: input.status === "canceled",
    ...(hasExecutionUncertainty(input.progress) ? { waitReason: "execution-uncertain" } : {}) };
  if (before.evidence !== "observed") return { ...facts, status: "unknown", reason: before.evidence };
  if (after.evidence !== "observed") return { ...facts, status: "unknown", reason: after.evidence };
  if (before.fingerprint !== after.fingerprint) return { ...facts, status: "unknown", reason: "capture-changed" };
  return before.count > 0
    ? { ...facts, status: "unqualified", reason: "shared-docker-exec", launchCount: before.count }
    : { ...facts, status: "unknown", reason: input.historical ? "unsupported-historical-provenance" : "capture-not-observed" };
}
