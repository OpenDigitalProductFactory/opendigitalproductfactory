import { createHash } from "node:crypto";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import { resolveCanonicalAgentId } from "@dpf/db/agent-identity";
import { captureTaskExecutionFence, sameTaskExecutionFence, type TaskExecutionFence } from "./shared/task-execution-fence";
import { prisma, type Prisma } from "@dpf/db";
import { hasExecutionUncertainty } from "./shared/execution-uncertainty";
import { reserveTaskRunGenerationWorking } from "./observability/heartbeat";
import { resolveThresholdForTaskRun } from "./observability/threshold-lookup";
import { isStale } from "./shared/staleness";
import { INITIATIVE_CORRECTABLE_ERRORS } from "./backlog/initiative-readiness/disposition-contract";
import { reconcileReviewReplayScope, remoteTaskRequestMatches } from "./mcp-task-capacity-contract";
import type { ExistingRemoteTask } from "./mcp-task-submit-types";
import type { RemoteTaskSubmitParams } from "./mcp-task-submit-params";
import { IMMUTABLE_PAGE_READER_TOOLS, type createInitiativeReviewTerminalToolPolicy } from "./tak/terminal-tool-policy";
import { needsTerminalReaderBootstrap, type PersistedTerminalReaderExecution } from "./mcp-task-terminal-writer-context";
import { isApprovalCorrectionHold, recoverTerminalWriterEscalation, terminalWriterRetryIsExhausted } from "./mcp-task-terminal-writer-escalation";
import { parseTerminalWriterWait, type TerminalWriterWait } from "./mcp-task-replay-projection";
import { isRecord } from "./shared/coerce";
import { parseInitiativeReviewBinding } from "./mcp-task-review-contract";
import { appendCapturedTaskArtifact, capturedTaskArtifactId, capturedJsonValue } from "./shared/captured-effect-store";
function optionalString(value: unknown): string | null { return typeof value === "string" && value.trim() ? value.trim() : null; }

function persistedWriterError(result: unknown): string | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const error = (result as Record<string, unknown>).error;
  return typeof error === "string" ? error : null;
}

/**
 * The attempt a resumed terminal-writer wait runs as. BI-50B0C471: a wait the
 * writer never caused (a capacity deferral after banked reads) resumes at the
 * same attempt; only a real writer no-show spends one of the bounded attempts.
 */
export function nextTerminalWriterAttempt(existingWait: TerminalWriterWait | null): number {
  if (!existingWait) return 2;
  return existingWait.attempt + (existingWait.capacityDeferred ? 0 : 1);
}

export async function persistedTerminalReaderExecutions(
  taskRunId: string,
): Promise<PersistedTerminalReaderExecution[]> {
  return prisma.toolExecution.findMany({
    where: {
      taskRunId,
      toolName: { in: [...IMMUTABLE_PAGE_READER_TOOLS] },
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      toolName: true,
      parameters: true,
      result: true,
      success: true,
      createdAt: true,
    },
  }) as Promise<PersistedTerminalReaderExecution[]>;
}
function approvalEnvelopeIdFromWriterAttempt(result: unknown): string | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const row = result as Record<string, unknown>;
  if (row["success"] !== false || row["error"] !== "approval_required") return null;
  const data = row["data"];
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  return optionalString((data as Record<string, unknown>)["envelopeId"]);
}

export async function reserveTerminalWriterReplay(input: {
  existing: ExistingRemoteTask;
  parsed: RemoteTaskSubmitParams;
  terminalToolPolicy: NonNullable<ReturnType<typeof createInitiativeReviewTerminalToolPolicy>>;
}): Promise<{
  wait: TerminalWriterWait;
  readerExecutions: PersistedTerminalReaderExecution[];
  bootstrapReaderEvidence: boolean;
  executionFence: TaskExecutionFence;
} | null> {
  if (!remoteTaskRequestMatches(input.existing.a2aMetadata, input.parsed)) return null;
  if (hasExecutionUncertainty(input.existing.progressPayload)) return null;
  if (recoverTerminalWriterEscalation(input.existing.progressPayload)) return null;

  const existingWait = parseTerminalWriterWait(input.existing.progressPayload);
  if (existingWait && isApprovalCorrectionHold(existingWait.writerToolName, existingWait.writerRejection)) return null;
  const isProjectedWait = existingWait !== null
    && ["input-required", "stalled", "failed"].includes(input.existing.status);
  // A legacy completed row with no receipt/exit evidence cannot prove that a
  // second execution is safe. Verified existing receipts settle before this lane.
  if (!isProjectedWait) return null;
  if (existingWait && existingWait.writerToolName !== input.terminalToolPolicy.writerToolName) return null;

  const [readerExecutions, successfulWriter, writerAttempt] = await Promise.all([
    persistedTerminalReaderExecutions(input.existing.taskRunId),
    prisma.toolExecution.findFirst({
      where: {
        taskRunId: input.existing.taskRunId,
        toolName: input.terminalToolPolicy.writerToolName,
        success: true,
      },
      select: { id: true },
    }),
    prisma.toolExecution.findFirst({
      where: {
        taskRunId: input.existing.taskRunId,
        toolName: input.terminalToolPolicy.writerToolName,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, success: true, result: true, parameters: true },
    }),
  ]);
  if (successfulWriter) return null;
  const bootstrapReaderEvidence = needsTerminalReaderBootstrap(input.terminalToolPolicy, readerExecutions);

  if (writerAttempt) {
    const proposalEnvelopeId = writerAttempt.success === false
      ? approvalEnvelopeIdFromWriterAttempt(writerAttempt.result)
      : null;
    if (proposalEnvelopeId) {
      const declinedProposalEnvelope = await prisma.coworkerActionEnvelope.findFirst({
        where: {
          id: proposalEnvelopeId,
          taskRunId: input.existing.taskRunId,
          manifestActionId: input.terminalToolPolicy.writerToolName,
          status: "declined",
        },
        select: { id: true },
      });
      if (declinedProposalEnvelope?.id !== proposalEnvelopeId) return null;
    } else if (
      writerAttempt.success !== false
      || !existingWait
      || !["input-required", "stalled", "failed"].includes(input.existing.status)
    ) return null;
    // Resuming would hydrate readers and can replace this refusal with
    // terminal_reader_identity_conflict. The writer's refusal is terminal.
    if (writerAttempt.success === false && persistedWriterError(writerAttempt.result) === "CANONICAL_DESIGN_REQUIRED") {
      return null;
    }
  }

  const progress = input.existing.progressPayload && typeof input.existing.progressPayload === "object"
    && !Array.isArray(input.existing.progressPayload)
    ? input.existing.progressPayload as Record<string, unknown>
    : {};
  const now = new Date().toISOString();
  const wait: TerminalWriterWait = {
    schemaVersion: 1,
    kind: "missing-terminal-writer",
    writerToolName: input.terminalToolPolicy.writerToolName,
    resumeMode: "same-taskrun",
    attempt: nextTerminalWriterAttempt(existingWait),
    observedAt: now,
    // BI-C35576A9: a re-dispatch has not run yet, so it cannot claim a contract;
    // carry forward what the last real dispatch recorded, if anything.
    ...(existingWait?.dispatchContract ? { dispatchContract: existingWait.dispatchContract } : {}),
    ...(writerAttempt?.success === false && writerAttempt.result && typeof writerAttempt.result === "object"
      && !Array.isArray(writerAttempt.result)
      && INITIATIVE_CORRECTABLE_ERRORS.has(String((writerAttempt.result as Record<string, unknown>).error ?? ""))
      ? { validationFailure: {
          error: String((writerAttempt.result as Record<string, unknown>).error),
          message: String((writerAttempt.result as Record<string, unknown>).message ?? "Receipt validation failed."),
          ...(writerAttempt.parameters ? { proposal: writerAttempt.parameters } : {}),
        } } : {}),
  };
  const reservedProgress = { ...progress, terminalWriterWait: wait, resumeReservedAt: now };
  const metadata = input.existing.a2aMetadata && typeof input.existing.a2aMetadata === "object"
    && !Array.isArray(input.existing.a2aMetadata) ? input.existing.a2aMetadata as Record<string, unknown> : {};
  const captured = captureTaskExecutionFence(reservedProgress, metadata.requestDigest ?? null);
  if (!captured || (input.parsed.initiativeReviewBinding && !captured.requestDigest)) return null;
  const executionFence = Object.freeze(captured);
  const reserved = await reserveTaskRunGenerationWorking({
    taskRunId: input.existing.taskRunId,
    expectedStatus: input.existing.status,
    updatedAt: input.existing.updatedAt,
    progressPayload: reservedProgress as Prisma.InputJsonValue,
  });
  return reserved
    ? { wait, readerExecutions, bootstrapReaderEvidence, executionFence }
    : null;
}

type ClosedOriginalTarget = {
  taskRunId: string; requestDigest: string; sourceDigest: string; expectedUpdatedAt: string;
  proof: { proofArtifactId: string; proofDigest: string };
};
type ClosedOriginalReservation =
  | { kind: "admitted"; taskRunId: string; executionFence: TaskExecutionFence; terminalWriterAttempt: number }
  | { kind: "existing-receipt"; receiptId: string }
  | { kind: "refused"; reason: string };
const refusal = (reason: string): ClosedOriginalReservation => ({ kind: "refused", reason });
const consumedProofKind = "native-review-successor-consumption-v1";
const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const sameAgent = (a: string, b: string) => resolveCanonicalAgentId(a) === resolveCanonicalAgentId(b);

const closedArtifactFields = { artifactId: true, taskRunId: true, name: true, parts: true,
  metadata: true, producerAgentId: true, producerNodeId: true } as const;

/** Source-only transaction. There is no served caller or live closure producer.
 * Package compatibility is necessary, not the activation gate. A future
 * caller must be owned by the deployment and rollback barrier and the
 * authenticated reviewRecovery lane, never by incoming submit parameters. */
export async function reserveClosedOriginalReview(input: {
  parsed: RemoteTaskSubmitParams; target: ClosedOriginalTarget; currentOwner: { userId: string; agentId: string };
}): Promise<ClosedOriginalReservation> {
  const { target, parsed, currentOwner } = input;
  const { taskRunId, requestDigest, sourceDigest, proof } = target;
  const [{ readCurrentReassessmentContract }, { validateReassessmentRuntimeCompatibility },
    { NATIVE_REVIEW_CAPTURE_NAMESPACE, parseNativeReviewClosureArtifact }, { readLockedOriginalReviewReceipt }] = await Promise.all([
    import("./mcp-task-reassessment-contract"), import("./shared/reassessment-owner-versions"),
    import("./routing/native-review-closure.server"), import("./mcp-task-review-outcome"),
  ]);
  // This can use host I/O. Do not hold a database lock while observing it.
  const compatibility = await readCurrentReassessmentContract().catch(() => null);
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "TaskRun" WHERE "taskRunId" = ${taskRunId} FOR UPDATE`;
    const row = await tx.taskRun.findUnique({ where: { taskRunId } });
    if (!row || row.userId !== currentOwner.userId || !row.currentAgentId
      || !sameAgent(row.currentAgentId, currentOwner.agentId) || !sameAgent(row.currentAgentId, parsed.agentId)) {
      return refusal("original-review-owner-changed");
    }

    const stored = await tx.taskArtifact.findUnique({ where: { artifactId: proof.proofArtifactId }, select: closedArtifactFields });
    const closure = parseNativeReviewClosureArtifact(stored, { taskRunId, taskRunRecordId: row.id,
      userId: row.userId, agentId: row.currentAgentId, ...proof });
    const consumption = closure.ok ? {
      namespace: NATIVE_REVIEW_CAPTURE_NAMESPACE, taskRunId, manifestDigest: proof.proofDigest,
      kind: consumedProofKind, key: closure.data.prior,
    } : null;
    const consumedData = closure.ok ? {
      schemaVersion: 1, kind: consumedProofKind, taskRunId, requestDigest: closure.data.requestDigest,
      sourceDigest: closure.data.sourceDigest, proofArtifactId: proof.proofArtifactId, proofDigest: proof.proofDigest,
      prior: closure.data.prior,
    } : null;
    const consumptionArtifactId = consumption ? capturedTaskArtifactId(consumption) : null;
    if (closure.ok && consumptionArtifactId && closure.data.requestDigest === requestDigest && closure.data.sourceDigest === sourceDigest) {
      const consumed = await tx.taskArtifact.findUnique({ where: { artifactId: consumptionArtifactId }, select: closedArtifactFields });
      if (consumed) {
        const part = Array.isArray(consumed.parts) && consumed.parts.length === 1 ? consumed.parts[0] : null;
        return refusal(consumed.taskRunId === row.id && consumed.name === consumedProofKind && consumed.producerNodeId === null
          && !!consumed.producerAgentId && sameAgent(consumed.producerAgentId, row.currentAgentId)
          && isRecord(consumed.metadata) && consumed.metadata.schemaVersion === 1 && consumed.metadata.manifestDigest === proof.proofDigest
          && isRecord(part) && part.type === consumedProofKind && part.mimeType === "application/json"
          && canonicalJson(part.data ?? null) === canonicalJson(consumedData)
          ? "original-review-proof-already-consumed" : "original-review-consumption-unreadable");
      }
    }

    const progress = isRecord(row.progressPayload) ? row.progressPayload : {};
    const metadata = isRecord(row.a2aMetadata) ? row.a2aMetadata : {};
    if (row.status !== "input-required" || row.archivedAt || !hasExecutionUncertainty(progress)
      || Object.hasOwn(progress, "closedOriginalRecovery") || Object.hasOwn(progress, "reassessmentQuarantine")
      || Object.hasOwn(metadata, "reassessmentExecution")) return refusal("original-review-status-ineligible");
    if (row.updatedAt.toISOString() !== target.expectedUpdatedAt) return refusal("original-review-checkpoint-stale");
    if (metadata.trigger !== "external-mcp" || metadata.requestDigest !== requestDigest
      || !remoteTaskRequestMatches(metadata, parsed)) return refusal("original-review-request-changed");
    if (!reconcileReviewReplayScope(metadata, row.authorityScope, parsed)) return refusal("original-review-scope-changed");

    const binding = parseInitiativeReviewBinding(metadata.initiativeReviewBinding);
    if (!binding?.workroomRef || binding.presentReassessment || digest(binding.artifactRef) !== sourceDigest
      || canonicalJson(binding) !== canonicalJson(metadata.initiativeReviewBinding)
      || canonicalJson(binding) !== canonicalJson(parsed.initiativeReviewBinding ?? null)) return refusal("original-review-source-changed");

    const receipt = await readLockedOriginalReviewReceipt(tx, { taskRunId, requestDigest, userId: row.userId, agentId: row.currentAgentId, binding });
    if (receipt.kind === "existing-receipt") return receipt;
    if (receipt.kind === "unreadable") return refusal("original-review-receipt-unreadable");
    if (await tx.toolExecution.findFirst({ where: { taskRunId, toolName: binding.writerToolName, success: true }, select: { id: true } })) {
      return refusal("original-review-writer-effect-unreconciled");
    }

    try { validateReassessmentRuntimeCompatibility(compatibility); }
    catch { return refusal("original-review-deployment-fence-closed"); }
    if (!closure.ok) return refusal(closure.error);
    if (closure.data.requestDigest !== requestDigest || closure.data.sourceDigest !== sourceDigest) {
      return refusal("original-review-proof-binding-mismatch");
    }
    const dispatch = isRecord(progress.dispatch) ? progress.dispatch : {};
    if (dispatch.state !== "claimed" || dispatch.attempt !== closure.data.prior.dispatchAttempt
      || !sameTaskExecutionFence(closure.data.executionFence, captureTaskExecutionFence(progress, requestDigest))) {
      return refusal("original-review-proof-stale");
    }
    if (!consumption || !consumptionArtifactId || !consumedData) return refusal("original-review-proof-incomplete");

    // The uncertainty-aware escalation projection suppresses even a stored
    // escalation on these rows. The recorded checkpoint itself still binds
    // this budget, and an absent/malformed count cannot authorize a fresh one.
    const wait = parseTerminalWriterWait(progress);
    if (Object.hasOwn(progress, "terminalWriterEscalation") || !wait || wait.writerToolName !== binding.writerToolName
      || terminalWriterRetryIsExhausted(wait.attempt)) {
      return refusal("original-review-unsupported-checkpoint");
    }
    const terminalWriterAttempt = nextTerminalWriterAttempt(wait);

    const threshold = await resolveThresholdForTaskRun(taskRunId, tx).catch(() => null);
    const now = new Date();
    // The watchdog uses startedAt for a total wall-clock cap. A new heartbeat
    // is not a new runtime allowance for continuation of this same TaskRun.
    if (!threshold || !Number.isSafeInteger(threshold.totalPhaseTimeoutSeconds) || threshold.totalPhaseTimeoutSeconds <= 0
      || row.startedAt > now || isStale(now, row.startedAt, threshold.totalPhaseTimeoutSeconds * 1_000)) {
      return refusal("original-review-unsupported-checkpoint");
    }
    const limits: Record<string, string> = {};
    for (const key of ["deadlineAt", "expiresAt"] as const) {
      for (const checkpoint of [metadata, progress]) {
        const value = checkpoint[key];
        if (value == null) continue;
        if (typeof value !== "string" || !(Date.parse(value) > now.getTime())) return refusal("original-review-budget-expired");
        if (checkpoint === progress) limits[key] = value;
      }
    }
    const reservedProgress = capturedJsonValue({ ...limits, requiresApproval: false, resumeReservedAt: now.toISOString(),
      closedOriginalRecovery: { ...proof, consumptionArtifactId, prior: closure.data.prior, priorProgress: progress },
    });
    const executionFence = captureTaskExecutionFence(reservedProgress, requestDigest);
    if (!executionFence) return refusal("original-review-reservation-invalid");
    await appendCapturedTaskArtifact(tx, { ...consumption, taskRunRecordId: row.id, agentId: row.currentAgentId,
      data: consumedData, metadata: { schemaVersion: 1, manifestDigest: proof.proofDigest } });
    if (!await reserveTaskRunGenerationWorking({ taskRunId, expectedStatus: row.status,
      updatedAt: new Date(target.expectedUpdatedAt), progressPayload: reservedProgress, preserveStartedAt: true }, tx)) {
      // Refusal must roll back the ledger append, not commit an orphan use.
      throw new ClosedOriginalCheckpointLost();
    }
    // Pass this exact field to executeRemoteTaskAttempt rather than its
    // default for a fresh review. The old wait remains history only.
    return { kind: "admitted", taskRunId, executionFence: Object.freeze(executionFence), terminalWriterAttempt } as const;
  }, { isolationLevel: "ReadCommitted" }).catch(error => {
    if (error instanceof ClosedOriginalCheckpointLost) return refusal("original-review-checkpoint-stale");
    throw error;
  });
}

class ClosedOriginalCheckpointLost extends Error {}
