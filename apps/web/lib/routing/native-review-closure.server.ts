import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import { resolveCanonicalAgentId } from "@dpf/db/agent-identity";
import type { InitiativeReviewBinding } from "../mcp-task-review-contract";
import { appendCapturedTaskArtifact } from "../shared/captured-effect-store";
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
        namespace: "native-review", taskRunId: input.taskRunId, taskRunRecordId: row.id, agentId: input.agentId,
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
