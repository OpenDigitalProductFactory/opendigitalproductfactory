import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import { resolveCanonicalAgentId } from "@dpf/db/agent-identity";
import type { InitiativeReviewBinding } from "../mcp-task-review-contract";
import { appendCapturedTaskArtifact, capturedTaskArtifactId } from "../shared/captured-effect-store";
import { isRecord } from "../shared/coerce";
import { hasTaskExecutionDispatchClaim, parseTaskExecutionFence, sameTaskExecutionFence, taskExecutionEligible, type TaskExecutionFence } from "../shared/task-execution-fence";
import type { AdapterRequest } from "./adapter-types";
import { inspectSharedNativeReviewSandbox } from "./native-review-container.server";

type CaptureScope = Readonly<{
  taskRunId: string;
  taskRunRecordId: string;
  userId: string;
  agentId: string;
  binding: InitiativeReviewBinding;
  executionFence: TaskExecutionFence | null;
}>;

const scope = new AsyncLocalStorage<{ input: CaptureScope; ordinal: number; ended: boolean }>();
const digest = (value: unknown): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
const launchKind = "native-review-launch-v1";
export const NATIVE_REVIEW_CLOSURE_KIND = "native-review-closure-v1";
export const NATIVE_REVIEW_CAPTURE_NAMESPACE = "native-review";
const sameAgent = (left: string | null | undefined, right: string): boolean =>
  !!left && resolveCanonicalAgentId(left) === resolveCanonicalAgentId(right);

/** Only the admitted worker opens the capture scope. A model, callback, or
 * artifact payload cannot construct the AsyncLocalStorage capability. */
export async function withNativeReviewLaunchCapture<T>(input: CaptureScope, execute: () => Promise<T>): Promise<T> {
  if (scope.getStore()) throw new Error("native-review-launch-nested-scope");
  const frame = { input, ordinal: 0, ended: false };
  try {
    return await scope.run(frame, execute);
  } finally {
    frame.ended = true;
  }
}

type LaunchRequest = Pick<AdapterRequest, "providerId" | "modelId" | "mcpSession"> & {
  plan: Pick<AdapterRequest["plan"], "providerConnectionId" | "providerConnectionVersion">;
};

/** Returns only after the create-only pre-preparation reservation commits. The
 * captured shared target is explicitly unqualified for closure regardless of
 * exit, output, cancellation or what happens after the reservation. */
export async function captureSharedNativeReviewLaunch(request: LaunchRequest, adapter: "claude-cli" | "codex-cli", sandboxRef: string): Promise<string> {
  const current = scope.getStore();
  if (!current) return sandboxRef;
  const { input } = current;
  const session = request.mcpSession;
  const fence = parseTaskExecutionFence(input.executionFence);
  if (current.ended || !fence?.requestDigest || !hasTaskExecutionDispatchClaim(fence) || session?.taskRunId !== input.taskRunId
    || session.userId !== input.userId || !sameAgent(session.agentId, input.agentId) || !sameTaskExecutionFence(session.taskExecutionFence, fence)) {
    throw new Error("native-review-launch-context-mismatch");
  }

  const ordinal = ++current.ordinal;
  const runtime = await inspectSharedNativeReviewSandbox(sandboxRef);
  const { prisma } = await import("@dpf/db");
  const sourceDigest = digest(input.binding.artifactRef);
  const manifestDigest = digest({ sourceDigest, executionFence: fence });
  const routeDigest = digest({ adapter, providerId: request.providerId, modelId: request.modelId,
    providerConnectionId: request.plan.providerConnectionId ?? null, providerConnectionVersion: request.plan.providerConnectionVersion ?? null });
  try {
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "TaskRun" WHERE "taskRunId" = ${input.taskRunId} FOR UPDATE`;
      const row = await tx.taskRun.findUnique({ where: { taskRunId: input.taskRunId }, select: {
        id: true, userId: true, currentAgentId: true, status: true, a2aMetadata: true, progressPayload: true,
      } });
      const metadata = isRecord(row?.a2aMetadata) ? row.a2aMetadata : {};
      const progress = isRecord(row?.progressPayload) ? row.progressPayload : {};
      const dispatch = isRecord(progress.dispatch) ? progress.dispatch : {};
      if (current.ended || !row || row.id !== input.taskRunRecordId || row.userId !== input.userId || !sameAgent(row.currentAgentId, input.agentId)
        || metadata.trigger !== "external-mcp" || digest(metadata.initiativeReviewBinding ?? null) !== digest(input.binding)
        || dispatch.state !== "claimed" || typeof dispatch.attempt !== "number" || !Number.isSafeInteger(dispatch.attempt) || dispatch.attempt <= 0
        || !taskExecutionEligible({ status: row.status, progressPayload: progress, requestDigest: metadata.requestDigest, executionFence: fence })) {
        throw new Error("native-review-launch-displaced");
      }
      await appendCapturedTaskArtifact(tx, {
        namespace: NATIVE_REVIEW_CAPTURE_NAMESPACE, taskRunId: input.taskRunId, taskRunRecordId: row.id, agentId: input.agentId,
        manifestDigest, kind: launchKind, key: ordinal,
        data: { schemaVersion: 1, kind: launchKind, phase: "reserved-before-preparation", ordinal, dispatchAttempt: dispatch.attempt,
          executionFence: fence, sourceDigest, routeDigest, adapter,
          runtime: { kind: "shared-docker-exec", closureQualified: false, ...runtime },
          providerUsage: "unknown", providerCost: "unknown", refreshEffects: "unknown" },
        metadata: { schemaVersion: 1, manifestDigest },
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message === "native-review-launch-displaced") throw error;
    // No database messages or credential/model metadata are exposed at the adapter.
    throw new Error("native-review-launch-capture-failed");
  }
  return runtime.containerId;
}

type OriginalClosureProof = {
  prior: { dispatchAttempt: number; fenceDigest: string };
  executionFence: TaskExecutionFence;
  sourceDigest: string;
  requestDigest: string;
};
type ClosureArtifact = {
  artifactId: string; taskRunId: string; name: string; parts: unknown; metadata: unknown;
  producerAgentId: string | null; producerNodeId: string | null;
};
type ClosureProofResult = { ok: true; proof: OriginalClosureProof } | { ok: false; reason:
  "original-review-proof-not-found" | "original-review-proof-digest-mismatch" |
  "original-review-proof-incomplete" | "original-review-proof-binding-mismatch" };
const sha256 = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/** Decodes a server-owned ledger row, not a closure assertion from the request.
 * An observation, shared launch capture or missing writer is never this proof. */
export function parseNativeReviewClosureArtifact(artifact: ClosureArtifact | null, expected: {
  taskRunId: string; taskRunRecordId: string; userId: string; agentId: string; proofArtifactId: string; proofDigest: string;
}): ClosureProofResult {
  if (!artifact) return { ok: false, reason: "original-review-proof-not-found" };
  const part = Array.isArray(artifact.parts) && artifact.parts.length === 1 ? artifact.parts[0] : null;
  const data = isRecord(part) && part.type === NATIVE_REVIEW_CLOSURE_KIND && part.mimeType === "application/json"
    && isRecord(part.data) ? part.data : null;
  if (artifact.name !== NATIVE_REVIEW_CLOSURE_KIND || !data || data.schemaVersion !== 1 || data.kind !== NATIVE_REVIEW_CLOSURE_KIND) {
    return { ok: false, reason: "original-review-proof-incomplete" };
  }
  if (!sha256(expected.proofDigest) || !isRecord(artifact.metadata) || artifact.metadata.schemaVersion !== 1
    || artifact.metadata.manifestDigest !== expected.proofDigest || digest(data) !== expected.proofDigest) {
    return { ok: false, reason: "original-review-proof-digest-mismatch" };
  }
  const fence = parseTaskExecutionFence(data.executionFence);
  if (artifact.taskRunId !== expected.taskRunRecordId || artifact.producerNodeId !== null
    || !sameAgent(artifact.producerAgentId, expected.agentId) || data.taskRunId !== expected.taskRunId
    || data.userId !== expected.userId || typeof data.agentId !== "string" || !sameAgent(data.agentId, expected.agentId)
    || !sha256(data.requestDigest) || !sha256(data.sourceDigest) || !hasTaskExecutionDispatchClaim(fence)
    || fence.requestDigest !== data.requestDigest) return { ok: false, reason: "original-review-proof-binding-mismatch" };
  if (!isRecord(data.prior) || Object.keys(data.prior).length !== 2 || typeof data.prior.dispatchAttempt !== "number"
    || !Number.isSafeInteger(data.prior.dispatchAttempt) || data.prior.dispatchAttempt < 1
    || data.prior.fenceDigest !== digest(fence) || data.closure !== "ended-without-receipt" || data.coverage !== "complete"
    || data.effects !== "reconciled-and-fenced") return { ok: false, reason: "original-review-proof-incomplete" };

  const prior = { dispatchAttempt: data.prior.dispatchAttempt, fenceDigest: data.prior.fenceDigest };
  if (artifact.artifactId !== expected.proofArtifactId || artifact.artifactId !== capturedTaskArtifactId({
    namespace: NATIVE_REVIEW_CAPTURE_NAMESPACE, taskRunId: expected.taskRunId, manifestDigest: expected.proofDigest,
    kind: NATIVE_REVIEW_CLOSURE_KIND, key: prior,
  })) return { ok: false, reason: "original-review-proof-binding-mismatch" };
  return { ok: true, proof: { prior, executionFence: fence, sourceDigest: data.sourceDigest, requestDigest: data.requestDigest } };
}
