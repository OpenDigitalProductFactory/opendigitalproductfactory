import { boundReviewAttemptCoverage, reviewAttemptObserver } from "./semantic-review-attempt-store";
import { ReviewDispatchBindingRefused, type ReviewAttemptObserver } from "../routing/request-attempt-observer";
import { classifyDispatchFailure } from "../inference/dispatch-failure-class";
import { executionUncertaintyFromError } from "../shared/execution-uncertainty";
import { randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@dpf/db";
import { reserveSubmittedTaskRunWorking, withHeartbeatTicker } from "@/lib/observability/heartbeat";
import { recordExternalEvidenceInStore } from "@/lib/observability/external-evidence-store";
import { sendMcpTaskRunExecutionEvent } from "@/lib/queue/mcp-task-run-events";
import { recordWorkCapsuleEvidence } from "@/lib/work-capsules/work-capsule-store";
import { publishRecordedWorkCapsuleActivity } from "@/lib/work-capsules/activity-events";
import { revalidatePortalContext } from "@/lib/portal-context/invalidation";
import type { SemanticReviewRequest } from "./semantic-review-request";
import { readPersistedSemanticReviewRequest as requestFor } from "./semantic-review-request-store";
import { verifySemanticReviewAuthority } from "./semantic-review-authority";
import { dispatchRoutedSemanticReview } from "./routed-semantic-review";
import { RouteChainExhaustedError } from "../routing/fallback-terminal-outcome";
import { runSemanticChangeReview } from "./semantic-change-review-operation";
import { restoreSemanticReviewCheckpoint, WORKROOM_PAYLOAD_BOUNDARY_REASON, type SemanticReviewResult } from "./semantic-change-review";
import { resolveFailureAnalysisEvidence } from "./failure-analysis-evidence";
import { validateFailureAnalysis } from "./failure-analysis";
import { withInferenceOrigin } from "@/lib/inference/inference-admission";
import { AgentAllowanceExhaustedError } from "@/lib/inference/budget-gate";
import { withGovernedInferenceDeadline } from "@/lib/routing/governed-inference-deadline";

import { SEMANTIC_REVIEW_HEARTBEAT_STALE_MS as STALE_MS } from "./semantic-review-request";
import { isStale } from "@/lib/shared/staleness";
import { livenessNow } from "@/lib/shared/host-suspension";
import { SEMANTIC_REVIEW_MAX_ATTEMPTS as MAX_DISPATCH_ATTEMPTS, semanticReviewRecoveryBudget, isSemanticReviewRecoveryWait, readCapacityRecoveryWait, readSemanticReviewBudget, semanticReviewNodeEligibility,
  semanticReviewCapacityWaitMs, semanticReviewEffectiveDeadline } from "./semantic-review-recovery-policy";
import { readSemanticReviewRemediation } from "./semantic-review-remediation";
import { reviewBoundaryInputIdentity } from "./semantic-review-single-flight";
import { capacityDeferralProof, hasProvenReviewBoundaryCheckpointSet, capacityRecoveryMarker, generationCapacityWaitMs, hasProvenCapacityCheckpointSet, hasFinalReviewCheckpointSet } from "./semantic-review-capacity-recovery";
import { inspectLocalProviderCapacity, noteLocalAiDemand } from "@/lib/routing/local-provider-capacity";
import { inspectLocalGpuAdmission } from "@/lib/inference/host-gpu-admission";
import { NoEligibleEndpointsError, WorkroomPayloadBoundaryError,
  WORKROOM_PAYLOAD_BOUNDARY_ACTION } from "../routing/inference-error";
import { readRoutingEligibility } from "../inference/routing-exclusion-buckets";
import { endpointIneligibleSummary } from "./semantic-review-evidence-budget";
import { json, object, select, native, state, progress, type Run } from "./semantic-review-run";
import { allRequiredReviewRoutesEligible, previewSavedReviewRoutes } from "./saved-semantic-review-eligibility";
import { admitReviewSuccessor, noDispatchSuccessorAvailable, provenNoDispatchLineage } from "./semantic-review-successor";

// Server process identity, not the author Workroom or a caller-provided lease.
const reviewWorkerInstance = randomUUID();
/** The packet's window plus credited capacity wait (BI-73D878A5); the packet itself never changes. */
function reviewDeadline(row: Run, packet: SemanticReviewRequest, now = Date.now()): string {
  return semanticReviewEffectiveDeadline(packet.deadlineAt, state(row), now) ?? packet.deadlineAt;
}
function fence(taskRunId: string, generation: string): Prisma.TaskRunWhereInput {
  return { taskRunId, status: { equals: "working" }, progressPayload: { path: ["semanticReview", "generation"], equals: generation } };
}
async function assertFence(db: Prisma.TransactionClient, taskRunId: string, generation: string) {
  const owned = await db.taskRun.updateMany({ where: fence(taskRunId, generation), data: { lastHeartbeatAt: new Date() } });
  if (owned.count !== 1) throw new Error("semantic-review-generation-no-longer-owned");
}
async function assertDispatchBinding(db: Prisma.TransactionClient, taskRunId: string, generation: string, executorRef: string) {
  const owned = await db.taskRun.updateMany({ where: { ...fence(taskRunId, generation),
    AND: [{ progressPayload: { path: ["semanticReview", "executorRef"], equals: executorRef } }] },
  data: { lastHeartbeatAt: new Date() } });
  if (owned.count !== 1) throw new ReviewDispatchBindingRefused();
}
async function settle(row: Run, status: "failed" | "auth-required" | "input-required", reason: string,
  details: Record<string, unknown> = {}) {
  const changed = await prisma.taskRun.updateMany({ where: { taskRunId: row.taskRunId, status: row.status, updatedAt: row.updatedAt },
    data: { status, ...(status === "failed" ? { completedAt: new Date() } : {}),
      progressPayload: progress(row, { state: status, reason, ...details }) } });
  const current = changed.count === 1 ? status
    : (await prisma.taskRun.findUnique({ where: { taskRunId: row.taskRunId }, select: { status: true } }))?.status ?? "unknown";
  return { taskRunId: row.taskRunId, status: current, changed: changed.count === 1 };
}

const successorDeps = { enqueue: (taskRunId: string) => enqueueSemanticReview(taskRunId),
  quiescenceLevel: async () => (await import("@/lib/self-upgrade/quiescence")).getQuiescenceLevel() };

/** The TaskRun is the outbox; event delivery is advisory and duplicate-safe. */
export async function enqueueSemanticReview(taskRunId: string): Promise<boolean> {
  const row = await prisma.taskRun.findUnique({ where: { taskRunId }, select });
  if (!row || !native(row) || row.status !== "submitted" || state(row).schemaVersion !== 1) return false;
  const prior = state(row);
  const priorAttempt = prior.dispatchAttempt ?? 0;
  if (typeof priorAttempt !== "number" || !Number.isSafeInteger(priorAttempt) || priorAttempt < 0) {
    await settle(row, "input-required", "dispatch-counter-invalid"); return false;
  }
  const attempt = priorAttempt + 1;
  if (attempt > MAX_DISPATCH_ATTEMPTS) { await settle(row, "failed", "dispatch-attempts-exhausted"); return false; }
  const recoveryAttempt = prior.recoveryAttempt ?? 0;
  if (typeof recoveryAttempt !== "number" || !Number.isSafeInteger(recoveryAttempt) || recoveryAttempt < 0 || recoveryAttempt > MAX_DISPATCH_ATTEMPTS) {
    await settle(row, "input-required", "recovery-counter-invalid"); return false;
  }
  const eventId = `semantic-review:${taskRunId}${recoveryAttempt ? `:recovery-${recoveryAttempt}` : ""}:${attempt}`;
  const reserved = await prisma.taskRun.updateMany({ where: { taskRunId, status: row.status, updatedAt: row.updatedAt },
    data: { progressPayload: progress(row, { state: "enqueued", dispatchAttempt: attempt,
      eventId, lastEnqueuedAt: new Date().toISOString() }) } });
  if (reserved.count !== 1) return false;
  try { await sendMcpTaskRunExecutionEvent(taskRunId, eventId); return true; }
  catch { return false; } // Persisted intent remains eligible for bounded reconciliation.
}

type BranchPhase = "checkpoint-read" | "provider-call" | "checkpoint-write";
function safeBranchFailure(error: unknown, agentId: string, phase: BranchPhase) {
  const record = object(error);
  const name = error instanceof Error ? error.name : null;
  const knownKinds = ["Error", "TypeError", "RangeError", "PrismaClientKnownRequestError", "PrismaClientUnknownRequestError", "PrismaClientValidationError", "GovernedInferenceDeadlineError", "NativeCliExecutionUncertainError", "NoEligibleEndpointsError", "AgentAllowanceExhaustedError"];
  const knownCodes = ["P2002", "P2024", "P2028", "P2034", "ETIMEDOUT", "ECONNRESET", "INFERENCE_PARENT_STOPPED"];
  const exhausted = error instanceof RouteChainExhaustedError ? error : null;
  const bindingRefused = error instanceof ReviewDispatchBindingRefused;
  return { agentId, phase, errorKind: exhausted ? exhausted.name : bindingRefused ? error.name : name && knownKinds.includes(name) ? name : "unclassified",
    ...(exhausted ? { providerDispatch: exhausted.providerDispatch, candidateOutcomes: exhausted.candidateOutcomes } : {}),
    ...(bindingRefused ? { providerDispatch: "not-started" as const } : {}),
    errorCode: typeof record.code === "string" && knownCodes.includes(record.code) ? record.code : null,
    ...(error instanceof NoEligibleEndpointsError && readRoutingEligibility(error.eligibility)
      ? { routingEligibility: readRoutingEligibility(error.eligibility)! } : {}),
    ...(classifyDispatchFailure(error).code === "execution-uncertain"
      ? { executionUncertainty: executionUncertaintyFromError(error) } : {}),
    // BI-F3B6713F: refused by the platform's own allowance before dispatch.
    ...(error instanceof AgentAllowanceExhaustedError ? { allowanceResetAt: error.resetAt } : {}) };
}

/** A branch the paid allowance refused before any provider was asked: no outcome is uncertain. */
function allowanceRefusal(failure: ReturnType<typeof safeBranchFailure> | undefined) {
  return failure?.errorKind === "AgentAllowanceExhaustedError" && typeof failure.allowanceResetAt === "string"
    ? { resetAt: failure.allowanceResetAt } : null;
}

export const DAILY_ALLOWANCE_USED_ACTION = "Today's allowance for paid AI is used. Submit a fresh review after it resets, or after an owner raises it in Admin > Platform Development > Paid AI allowance.";

async function checkpointBranch(row: Run, packet: SemanticReviewRequest, generation: string,
  agentId: string, execute: (observer?: ReviewAttemptObserver) => Promise<SemanticReviewResult>,
  onPhase: (phase: BranchPhase) => void, executorRef: string): Promise<SemanticReviewResult> {
  const recoveryAttempt = state(row).recoveryAttempt ?? 0;
  if (typeof recoveryAttempt !== "number" || !Number.isSafeInteger(recoveryAttempt) || recoveryAttempt < 0 || recoveryAttempt > MAX_DISPATCH_ATTEMPTS) {
    throw new Error("semantic-review-recovery-counter-invalid");
  }
  const nodeId = (attempt: number) => `semantic-review:${row.taskRunId}:${agentId}${attempt ? `:recovery-${attempt}` : ""}`;
  const taskNodeId = nodeId(recoveryAttempt);
  const deadlineAt = reviewDeadline(row, packet);
  const prior = await checkpointTransaction(deadlineAt, async (tx) => {
    await assertFence(tx, row.taskRunId, generation);
    const superseded: Array<{ taskNodeId: string; output: Record<string, unknown>; providerOutcome: "unknown" | "inconclusive" | "not-dispatched" }> = [];
    for (let attempt = recoveryAttempt; attempt >= 0; attempt -= 1) {
      const node = await tx.taskNode.findUnique({ where: { taskNodeId: nodeId(attempt) } });
      if (!node) continue;
      const output = object(node.outputSnapshot);
      if (node.status === "completed" && output.requestDigest === packet.digest) {
        const restored = restoreSemanticReviewCheckpoint(output.result, agentId);
        // A new admitted generation may replace an inconclusive response, but
        // retries within this generation and valid prior verdicts reuse it.
        if (attempt === recoveryAttempt || restored.decision !== "inconclusive") return restored;
        superseded.push({ taskNodeId: node.taskNodeId, output, providerOutcome: "inconclusive" });
        continue;
      }
      if (attempt === recoveryAttempt || node.status === "completed") throw new Error("semantic-review-provider-outcome-uncertain");
      if (node.status !== "superseded") superseded.push({ taskNodeId: node.taskNodeId, output,
        providerOutcome: output.requestDigest === packet.digest && output.providerOutcome === "not-dispatched" ? "not-dispatched" : "unknown" });
    }
    const predecessorId = state(row).predecessorTaskRunId;
    if (typeof predecessorId === "string") {
      const predecessor = await tx.taskRun.findUnique({ where: { taskRunId: predecessorId }, select });
      const predecessorPacket = predecessor ? await requestFor(predecessor) : null;
      if (!predecessor || predecessor.status !== "canceled" || state(predecessor).successorTaskRunId !== row.taskRunId
        || !predecessorPacket || predecessorPacket.gateKey !== packet.gateKey
        || JSON.stringify(predecessorPacket.input) !== JSON.stringify(packet.input)) throw new Error("semantic-review-predecessor-binding-mismatch");
      for (let attempt = MAX_DISPATCH_ATTEMPTS; attempt >= 0; attempt -= 1) {
        const id = `semantic-review:${predecessorId}:${agentId}${attempt ? `:recovery-${attempt}` : ""}`;
        const checkpoint = await tx.taskNode.findUnique({ where: { taskNodeId: id } });
        const output = object(checkpoint?.outputSnapshot);
        if (checkpoint?.status !== "completed" || output.requestDigest !== predecessorPacket.digest) continue;
        const restored = restoreSemanticReviewCheckpoint(output.result, agentId);
        if (restored.decision !== "pass") continue;
        await tx.taskNode.create({ data: { taskNodeId, taskRunId: row.id, nodeType: "review", workerRole: "reviewer",
          title: `Semantic review: ${agentId}`, objective: packet.input.title, status: "completed", completedAt: new Date(),
          requestContract: { requestDigest: packet.digest, generation, agentId },
          outputSnapshot: json({ requestDigest: packet.digest, result: restored, reusedFromNodeId: checkpoint.taskNodeId,
            predecessorRequestDigest: predecessorPacket.digest }),
        } });
        return restored;
      }
    }
    if (Date.now() >= Date.parse(deadlineAt)) throw new Error("semantic-review-deadline-exhausted");
    const created = await tx.taskNode.create({ data: { taskNodeId, taskRunId: row.id, nodeType: "review", workerRole: "reviewer",
      title: `Semantic review: ${agentId}`, objective: packet.input.title, status: "running", startedAt: new Date(),
      requestContract: { requestDigest: packet.digest, generation, agentId },
    } });
    for (const previous of superseded) await tx.taskNode.update({ where: { taskNodeId: previous.taskNodeId }, data: {
      status: "superseded", supersededByNodeId: created.id,
      outputSnapshot: json({ ...previous.output, requestDigest: packet.digest, providerOutcome: previous.providerOutcome, recoveryAttempt }),
    } });
    return null;
  });
  if (prior) return prior;
  // A running node is durable before the provider call. If the process dies,
  // reconciliation exposes uncertainty instead of silently repeating the call.
  onPhase("provider-call");
  const branchStartedAt = Date.now();
  let refusedAt = branchStartedAt;
  let result: SemanticReviewResult;
  let capacityDeferral: ReturnType<typeof capacityDeferralProof> = null;
  try {
    result = await withGovernedInferenceDeadline({
      deadlineAt,
      verifyAuthority: async () => {
        const current = await prisma.taskRun.findUnique({ where: { taskRunId: row.taskRunId }, select });
        return current?.status === "working" && state(current).generation === generation && state(current).executorRef === executorRef
          && await verifySemanticReviewAuthority(packet, row.taskRunId);
      },
    }, () => execute(reviewAttemptObserver({
      taskRunId: row.taskRunId, taskNodeId, requestDigest: packet.digest, generation,
      ...(packet.input.identity.sourceHeadSha ? { sourceHeadSha: packet.input.identity.sourceHeadSha } : {}),
    }, executorRef, tx => assertDispatchBinding(tx, row.taskRunId, generation, executorRef))));
  }
  catch (error) {
    // Only a direct typed pre-dispatch refusal proves no provider work began.
    // A wrapped capacity error may also contain a failed paid remote attempt.
    capacityDeferral = capacityDeferralProof(error, packet.digest, generation);
    refusedAt = Date.now();
    const eligibility = error instanceof NoEligibleEndpointsError && error.providerDispatch === "not-started"
      ? readRoutingEligibility(error.eligibility) : null;
    if (error instanceof WorkroomPayloadBoundaryError && error.providerDispatch === "not-started") {
      result = { decision: "inconclusive", issues: [], summary: error.message,
        inconclusiveReason: WORKROOM_PAYLOAD_BOUNDARY_REASON };
    } else if (eligibility) {
      result = { decision: "inconclusive", issues: [], summary: endpointIneligibleSummary([eligibility]),
        inconclusiveReason: "review-endpoint-ineligible", routingEligibility: [eligibility] };
    } else if (capacityDeferral) {
      result = { decision: "inconclusive", issues: [], summary: "Review deferred before provider dispatch because capacity was unavailable.",
        inconclusiveReason: "review-capacity-deferred" };
    } else {
      await prisma.$transaction(async (tx) => {
        await assertFence(tx, row.taskRunId, generation);
        // The allowance error reaches here only when every endpoint refused before dispatch.
        const failure = safeBranchFailure(error, agentId, "provider-call");
        await tx.taskNode.update({ where: { taskNodeId }, data: { status: "failed", completedAt: new Date(),
          outputSnapshot: json({ requestDigest: packet.digest, providerOutcome: allowanceRefusal(failure) || failure.providerDispatch === "not-started" ? "not-dispatched" : "unknown",
            failure }) } });
      });
      throw error;
    }
  }
  onPhase("checkpoint-write");
  await checkpointTransaction(deadlineAt, async (tx) => {
    await assertFence(tx, row.taskRunId, generation);
    await tx.taskNode.update({ where: { taskNodeId }, data: { status: "completed", completedAt: new Date(),
      outputSnapshot: json({ requestDigest: packet.digest, result,
        // BI-49AA6BE8: time queued before a typed pre-dispatch refusal is wait, not review time.
        ...(capacityDeferral ? { providerOutcome: "not-dispatched", capacityDeferral,
          waitedBeforeRefusalMs: Math.max(0, refusedAt - branchStartedAt) } : {}),
        ...(result.inconclusiveReason === WORKROOM_PAYLOAD_BOUNDARY_REASON ? { providerOutcome: "not-dispatched" } : {}),
        ...(result.routingEligibility ? { providerOutcome: "not-dispatched", routingEligibility: result.routingEligibility } : {}) }) } });
  });
  return result;
}

/** Only fenced checkpoint DB operations belong here, never provider calls or receipts. */
async function checkpointTransaction<T>(deadlineAt: string, operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const deadline = Date.parse(deadlineAt);
  for (let attempt = 0; ; attempt += 1) {
    if (Date.now() >= deadline) throw new Error("semantic-review-deadline-exhausted");
    try { return await prisma.$transaction(operation); }
    catch (error) {
      const retryable = error instanceof Error && error.name === "PrismaClientKnownRequestError"
        && ["P2028", "P2034"].includes(String(object(error).code));
      const delay = 100 * (attempt + 1);
      if (!retryable || attempt >= 2 || Date.now() + delay >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

/** Existing operator Retry adapter; never replays a tool or resets the request budget. */
export async function retryPersistedSemanticReview(taskRunId: string, operatorUserId: string, confirmed: boolean,
  successor?: { remediationVerificationId: string; expectedRequestDigest: string }) {
  const row = await prisma.taskRun.findUnique({ where: { taskRunId }, select });
  if (!row || !native(row)) return null;
  if (row.userId !== operatorUserId) throw new Error("semantic-review-recovery-authority-denied");
  if (!confirmed) throw new Error("semantic-review-recovery-confirmation-required: replacing uncertain inference can incur another provider charge");
  if (successor && typeof state(row).successorTaskRunId === "string") {
    const packet = await requestFor(row);
    if (!packet || packet.digest !== successor.expectedRequestDigest
      || !(await verifySemanticReviewAuthority(packet, taskRunId))) throw new Error("semantic-review-recovery-authority-denied");
    return { newTaskRunId: String(state(row).successorTaskRunId), predecessorTaskRunId: taskRunId,
      strategy: "bounded-review-successor", reused: true };
  }
  if (String(state(row).reason ?? "").split(",").includes(WORKROOM_PAYLOAD_BOUNDARY_REASON)) {
    throw new Error(`${WORKROOM_PAYLOAD_BOUNDARY_REASON}: ${WORKROOM_PAYLOAD_BOUNDARY_ACTION}`);
  }
  const expiredBeforeDispatch = row.status === "failed" && state(row).reason === "review-deadline-exhausted";
  if (!isSemanticReviewRecoveryWait(row.status) && !(successor && expiredBeforeDispatch)) throw new Error("semantic-review-not-awaiting-recovery");
  // BI-F3B6713F: a retry while the allowance is still used is certain to be
  // refused again, so it must not spend a recovery attempt.
  const stillUsed = await reviewerAllowanceStillUsed(row);
  if (stillUsed) throw new Error(`semantic-review-daily-allowance-used: ${DAILY_ALLOWANCE_USED_ACTION} It resets at ${stillUsed.resetAt}.`);
  const packet = await requestFor(row);
  if (!packet) throw new Error("semantic-review-request-unavailable");
  const previousAttempt = state(row).recoveryAttempt ?? 0;
  const budget = semanticReviewRecoveryBudget(reviewDeadline(row, packet), previousAttempt);
  const recordedNodes = await prisma.taskNode.findMany({ where: { taskRunId: row.id }, take: 101 });
  if (recordedNodes.length > 100) throw new Error("semantic-review-checkpoint-limit-exceeded");
  if (recordedNodes.some(node => boundReviewAttemptCoverage(node, { taskRunId, requestDigest: packet.digest,
    sourceHeadSha: packet.input.identity.sourceHeadSha })?.settled === false)) {
    throw new Error("semantic-review-execution-unresolved");
  }
  if (recordedNodes.some(node => {
    const snapshot = object(node.outputSnapshot);
    return node.status === "completed" && snapshot.requestDigest === packet.digest
      && snapshot.providerOutcome === "not-dispatched"
      && object(snapshot.result).inconclusiveReason === WORKROOM_PAYLOAD_BOUNDARY_REASON;
  })) throw new Error(`${WORKROOM_PAYLOAD_BOUNDARY_REASON}: ${WORKROOM_PAYLOAD_BOUNDARY_ACTION}`);
  const eligibilityBlocked = readSemanticReviewBudget(row.progressPayload).eligibilityBlocked === true
    || semanticReviewNodeEligibility(recordedNodes, packet.digest).length > 0;
  if (budget === "expired" && successor) return admitReviewSuccessor(row, packet,
    { kind: "remediation", operatorUserId, recovery: successor, eligibilityBlocked }, successorDeps);
  if (successor && !eligibilityBlocked) throw new Error("semantic-review-successor-requires-expired-request");
  if (budget === "expired") throw new Error("semantic-review-deadline-exhausted");
  if (budget !== "available" || typeof previousAttempt !== "number") throw new Error("semantic-review-recovery-exhausted");
  const attempt = previousAttempt + 1;
  if (!(await verifySemanticReviewAuthority(packet, taskRunId))) throw new Error("semantic-review-recovery-authority-denied");
  const { getQuiescenceLevel } = await import("@/lib/self-upgrade/quiescence");
  if (await getQuiescenceLevel() !== "normal") throw new Error("semantic-review-recovery-quiescing");
  const currentEligibilityVerified = eligibilityBlocked && successor?.expectedRequestDigest === packet.digest
    && allRequiredReviewRoutesEligible(packet, await previewSavedReviewRoutes(packet));
  const publication = await prisma.$transaction(async (tx) => {
    if (eligibilityBlocked) {
      if (!successor || successor.expectedRequestDigest !== packet.digest) throw new Error("semantic-review-eligibility-remediation-required");
      const capsule = await tx.workroom.findUnique({ where: { capsuleId: packet.input.identity.capsuleId }, select: { id: true } });
      const verification = await tx.runtimeVerification.findUnique({ where: { verificationId: successor.remediationVerificationId } });
      const proof = capsule ? readSemanticReviewRemediation(verification, { capsuleId: capsule.id,
        taskRunId, requestDigest: packet.digest, updatedAt: row.updatedAt }) : null;
      if (!proof?.eligibilityVerified) throw new Error("semantic-review-eligibility-remediation-required");
      if (!currentEligibilityVerified) throw new Error("semantic-review-eligibility-changed");
      const nodes = await tx.taskNode.findMany({ where: { taskRunId: row.id }, take: 101 });
      if (nodes.length > 100 || nodes.some(node => node.status !== "completed" && node.status !== "superseded"
        && !proof.settledNodeIds.includes(node.taskNodeId))) throw new Error("semantic-review-execution-unresolved");
    }
    const changed = await tx.taskRun.updateMany({ where: { taskRunId, status: row.status, updatedAt: row.updatedAt },
      data: { status: "submitted", progressPayload: progress(row, { state: "pending", generation: null,
        recoveryAttempt: attempt, dispatchAttempt: 0, recoveryReason: "operator-authorized-inference-replacement",
        ...(eligibilityBlocked ? { remediationVerificationId: successor!.remediationVerificationId } : {}),
        recoveryAuthorizedBy: operatorUserId, recoveryAuthorizedAt: new Date().toISOString() }) } });
    if (changed.count !== 1) throw new Error("semantic-review-recovery-state-changed");
    const capsule = await tx.workroom.findUnique({ where: { capsuleId: packet.input.identity.capsuleId }, select: { id: true } });
    if (!capsule) throw new Error("semantic-review-workroom-missing");
    const activity = await recordWorkCapsuleEvidence({ db: tx, capsuleId: packet.input.identity.capsuleId,
      evidence: { kind: "note", summary: `Authorized reviewer recovery ${attempt}; previous execution evidence retained.`,
        targetId: taskRunId, result: { recoveryAttempt: attempt, requestDigest: packet.digest, deadlineAt: packet.deadlineAt } },
      actor: { userId: operatorUserId, agentId: null, principalId: null }, deferPublication: true });
    return { capsuleId: capsule.id, activityId: activity.id };
  });
  publishRecordedWorkCapsuleActivity(publication.capsuleId, publication.activityId);
  await enqueueSemanticReview(taskRunId);
  revalidatePortalContext();
  return { newTaskRunId: taskRunId, strategy: "resume-review-checkpoints" };
}

/** Live recheck: the owner may have raised the allowance since the refusal. An unreadable check never blocks recovery. */
async function reviewerAllowanceStillUsed(row: Run): Promise<{ resetAt: string } | null> {
  const recorded = state(row);
  const agentId = object(recorded.branchFailure).agentId;
  if (recorded.reason !== "reviewer-daily-allowance-used" || typeof agentId !== "string") return null;
  const { checkAgentBudgetFromRegistry, nextAllowanceReset } = await import("@/lib/inference/budget-gate");
  const budget = await checkAgentBudgetFromRegistry(agentId).catch(() => null);
  return budget?.status === "rejected" ? { resetAt: nextAllowanceReset().toISOString() } : null;
}

/** Returns null only for a different TaskRun family, allowing the shared worker to route it. */
export async function executePersistedSemanticReview(taskRunId: string) {
  const row = await prisma.taskRun.findUnique({ where: { taskRunId }, select });
  if (!row || !native(row)) return null;
  if (row.status !== "submitted") return { taskRunId, status: row.status, duplicate: true };
  const packet = await requestFor(row);
  if (!packet) return settle(row, "input-required", "immutable-review-request-unavailable");
  if (Date.now() >= Date.parse(reviewDeadline(row, packet))) {
    return await parkNoDispatchLineage(row, packet, Date.now()) ?? settle(row, "failed", "review-deadline-exhausted");
  }
  if (!(await verifySemanticReviewAuthority(packet, taskRunId))) {
    return settle(row, "auth-required", "submitting-authority-no-longer-valid");
  }
  const automaticRecovery = ["capacity-restored", "restart-from-persisted-checkpoints"].includes(String(state(row).recoveryReason));
  const reviewRoom = await prisma.workroom.findUnique({ where: { capsuleId: packet.input.identity.capsuleId },
    select: { id: true, headSha: true, repositoryFullName: true } });
  if (automaticRecovery) {
    if (!currentReviewSource(packet, reviewRoom)) return settle(row, "failed", "review-source-changed", {
      action: "Submit a refreshed immutable review request for the current source.", capacityRecovery: null });
    const { getQuiescenceLevel } = await import("@/lib/self-upgrade/quiescence");
    if (await getQuiescenceLevel() !== "normal") {
      // This generation has not started. Reuse only complete predecessor proof,
      // without inventing a completed checkpoint or refunding consumed attempts.
      const provenWait = hasProvenCapacityCheckpointSet({
        nodes: await prisma.taskNode.findMany({ where: { taskRunId: row.id }, take: 101 }),
        taskRunId, requestDigest: packet.digest, recoveryAttempt: state(row).recoveryAttempt ?? 0,
        specialistIds: packet.input.identity.specialistIds,
      });
      return settle(row, "input-required", provenWait ? "review-capacity-deferred" : "review-recovery-quiescing", {
        capacityRecovery: provenWait ? capacityRecoveryMarker(packet.digest, Date.now()) : null,
        capacityWaitReason: "portal-quiescing",
        action: provenWait ? "Canonical upgrade in progress; the server will recheck the proven pre-dispatch wait within its original budget."
          : "Reconcile the unchanged review after the canonical upgrade completes.",
      });
    }
  }
  const currentEvidence = reviewRoom ? await resolveFailureAnalysisEvidence(packet.input.failureAnalysis, reviewRoom.id) : [];
  const currentAnalysis = validateFailureAnalysis(packet.input.failureAnalysis, packet.input.identity, currentEvidence);
  if (!currentAnalysis.valid || currentAnalysis.digest !== packet.input.identity.failureAnalysisDigest) {
    // The persisted packet is immutable, so changed evidence cannot be repaired
    // by resuming this TaskRun. Terminalize the stale attempt: the next
    // submission resolves current evidence into a new gate identity instead of
    // subscribing forever to an unrecoverable input-required run.
    return settle(row, "failed", "failure-analysis-evidence-changed", {
      action: "Submit a refreshed immutable review request with current failure evidence.",
    });
  }
  const generation = randomUUID();
  const executorRef = `semantic-review:${reviewWorkerInstance}:${generation}`;
  const owned = await reserveSubmittedTaskRunWorking({ taskRunId, updatedAt: row.updatedAt,
    progressPayload: progress(row, { state: "executing", generation, executorRef }) });
  if (!owned) return { taskRunId, status: "duplicate" };
  return withHeartbeatTicker(taskRunId, async () => {
    const branchFailures: ReturnType<typeof safeBranchFailure>[] = [];
    const outcome = await withInferenceOrigin("autonomous", () => runSemanticChangeReview(packet.input, {
      legacyContract: packet.schemaVersion === 1,
      dispatch: (prompt, context) =>
      dispatchRoutedSemanticReview(prompt, context, async (agentId, execute) => {
        let phase: BranchPhase = "checkpoint-read";
        try { return await checkpointBranch(row, packet, generation, agentId, execute, value => { phase = value; }, executorRef); }
        catch (error) {
          branchFailures.push(safeBranchFailure(error, agentId, phase));
          throw error;
        }
      }) })).finally(async () => {
        // The dispatcher settles every branch first. Parking inside a branch
        // would revoke siblings' write fences and lose already-paid-for results.
        if (branchFailures.length) {
          const authorityValid = await verifySemanticReviewAuthority(packet, taskRunId).catch(() => null);
          const uncertain = branchFailures.find(failure => failure.phase !== "provider-call"
            || (failure.providerDispatch !== "not-started" && !allowanceRefusal(failure)));
          const branchFailure = uncertain ?? branchFailures[0]!;
          await prisma.$transaction(async tx => {
            const nodes = await tx.taskNode.findMany({ where: { taskRunId: row.id }, take: 101 });
            if (nodes.length > 100) throw new Error("semantic-review-checkpoint-limit-exceeded");
            const unfinished = nodes.filter(node => node.status === "running");
            const bindingRefused = branchFailures.some(failure => failure.errorKind === "ReviewDispatchBindingRefused");
            const unresolvedHistory = bindingRefused && nodes.some(node => {
              const output = object(node.outputSnapshot);
              return (output.requestDigest === packet.digest && output.providerOutcome === "unknown")
                || (boundReviewAttemptCoverage(node, { taskRunId, requestDigest: packet.digest })?.unresolved.length ?? 0) > 0;
            });
            const notDispatched = !uncertain && unfinished.length === 0 && !unresolvedHistory;
            const allowance = notDispatched && branchFailures.every(failure => allowanceRefusal(failure))
              ? allowanceRefusal(branchFailure) : null;
            const routingEligibility = [...semanticReviewNodeEligibility(nodes, packet.digest),
              ...(branchFailure?.routingEligibility ? [branchFailure.routingEligibility] : [])].slice(0, 5);
            const changed = await tx.taskRun.updateMany({ where: fence(taskRunId, generation),
              data: { status: authorityValid === false ? "auth-required" : "input-required",
                progressPayload: progress(row, { state: authorityValid === false ? "auth-required" : "input-required", generation, executorRef,
                reason: authorityValid === null ? "review-authority-unavailable"
                  : !authorityValid ? "submitting-authority-no-longer-valid"
                  : allowance ? "reviewer-daily-allowance-used"
                    : notDispatched ? "review-provider-not-dispatched" : "provider-outcome-uncertain", branchFailure,
                executionOutcome: notDispatched ? "not-dispatched" : "unknown",
                ...(routingEligibility.length ? { routingEligibility } : {}),
                ...(allowance && authorityValid ? { allowanceResetAt: allowance.resetAt } : {}),
                action: authorityValid === false ? "Restore the submitting authority and reconcile recorded execution before recovery."
                  : allowance && authorityValid ? `${DAILY_ALLOWANCE_USED_ACTION} It resets at ${allowance.resetAt}.`
                  : notDispatched && authorityValid ? "No failed branch was accepted for inference. Resolve the recorded refusal before requesting recovery."
                  : "Reconcile recorded execution and authority availability before recovery." }) } });
            if (changed.count !== 1) return;
            for (const node of unfinished) await tx.taskNode.update({ where: { taskNodeId: node.taskNodeId }, data: {
              status: "failed", completedAt: new Date(), outputSnapshot: json({ ...object(node.outputSnapshot),
                requestDigest: packet.digest, providerOutcome: "unknown", failure: branchFailure }),
            } });
          });
        }
      });
    // Keep completed branch evidence, but do not publish under revoked authority.
    const currentAuthority = await verifySemanticReviewAuthority(packet, taskRunId).catch(() => null);
    if (currentAuthority !== true) {
      const status = currentAuthority === false ? "auth-required" : "input-required";
      await prisma.taskRun.updateMany({ where: fence(taskRunId, generation), data: {
        status, progressPayload: progress(row, { state: status, generation,
          executorRef, reason: currentAuthority === false ? "submitting-authority-no-longer-valid" : "review-authority-unavailable",
          action: "Re-establish current authority before resuming completed review checkpoints." }),
      } });
      const current = await prisma.taskRun.findUnique({ where: { taskRunId }, select: { status: true } });
      return { taskRunId, status: current?.status ?? "unknown", finalized: false };
    }
    const persisted = await prisma.$transaction(async (tx) => {
      if (Date.now() >= Date.parse(reviewDeadline(row, packet))) {
        await tx.taskRun.updateMany({ where: fence(taskRunId, generation), data: {
          status: "input-required", progressPayload: progress(row, { state: "input-required", generation,
            executorRef, reason: "review-result-arrived-after-deadline" }),
        } });
        return null;
      }
      // BI-FF63D266. An inconclusive review determined nothing, so it is not a
      // verdict on the diff: AGENTS.md §4 requires it be recorded as inconclusive
      // and re-run on the same SHA, "never a FAIL against the diff" (fail closed
      // on safety, fail open on infrastructure). "input-required" is the A2A
      // status this file already parks unresolved runs in — five lines above for
      // a late result, and at settle()'s call sites — and it is the status
      // retryPersistedSemanticReview admits, so the operator recovery route is
      // the existing one rather than a new one. completedAt is stamped only for a
      // terminal outcome, matching settle(); the previous write marked an
      // inconclusive run both failed AND completed.
      const inconclusive = outcome.receipt.result.decision === "inconclusive";
      const reviewReason = outcome.receipt.result.inconclusiveReason;
      const generationNodes = inconclusive && (reviewReason === "review-capacity-deferred" || reviewReason === WORKROOM_PAYLOAD_BOUNDARY_REASON)
        ? await tx.taskNode.findMany({ where: { taskRunId: row.id }, take: 101 }) : [];
      const boundaryCorrection = reviewReason === WORKROOM_PAYLOAD_BOUNDARY_REASON && hasProvenReviewBoundaryCheckpointSet({
        nodes: generationNodes, taskRunId, requestDigest: packet.digest, recoveryAttempt: state(row).recoveryAttempt ?? 0,
        specialistIds: packet.input.identity.specialistIds,
      }) ? { requestDigest: packet.digest, ...reviewBoundaryInputIdentity(packet) } : null;
      const settledAt = Date.now();
      const capacityRecovery = reviewReason === "review-capacity-deferred" && generationNodes.length && hasProvenCapacityCheckpointSet({
          nodes: generationNodes, taskRunId, requestDigest: packet.digest, recoveryAttempt: state(row).recoveryAttempt ?? 0,
          specialistIds: packet.input.identity.specialistIds,
        }) ? capacityRecoveryMarker(packet.digest, settledAt, 0,
          new Date(settledAt - generationCapacityWaitMs(generationNodes, packet.digest, generation)).toISOString()) : null;
      const recordedStatus = inconclusive ? "input-required" : "completed";
      const accepted = await tx.taskRun.updateMany({ where: fence(taskRunId, generation),
        data: { status: recordedStatus, ...(inconclusive ? {} : { completedAt: new Date() }) } });
      if (accepted.count !== 1) return null; // Cancellation or another generation wins.
      const capsule = await tx.workroom.findUnique({ where: { capsuleId: packet.input.identity.capsuleId }, select: { id: true } });
      if (!capsule) throw new Error("semantic-review-workroom-missing");
      const evidence = await recordExternalEvidenceInStore({
        actorUserId: row.userId, ...outcome.evidence.externalEvidence,
        details: json(outcome.evidence.externalEvidence.details), taskRunId, workCapsuleId: capsule.id,
        executorKind: packet.actor.agentId ?? packet.input.authorSurface, recordedByAgentId: packet.actor.agentId ?? undefined,
      }, tx);
      const activity = await recordWorkCapsuleEvidence({ db: tx, capsuleId: packet.input.identity.capsuleId,
        evidence: { kind: "verification", summary: outcome.evidence.activity.summary, targetId: evidence.id,
          result: outcome.evidence.activity.payload },
        actor: { userId: row.userId, agentId: packet.actor.agentId, principalId: null }, deferPublication: true,
      });
      await tx.taskRun.update({ where: { taskRunId }, data: { progressPayload: json({
        ...object(row.progressPayload), evidenceRecordId: evidence.id, resultClass: outcome.receipt.result.decision,
        semanticReview: { ...state(row), generation, executorRef, state: recordedStatus, requestDigest: packet.digest,
          reason: inconclusive ? outcome.receipt.result.inconclusiveReason ?? "semantic-review-inconclusive" : null,
          executionOutcome: null,
          capacityRecovery, boundaryCorrection,
          ...(outcome.receipt.result.inconclusiveReason?.split(",").includes(WORKROOM_PAYLOAD_BOUNDARY_REASON)
            ? { action: WORKROOM_PAYLOAD_BOUNDARY_ACTION } : {}),
          routingEligibility: outcome.receipt.result.routingEligibility ?? [],
          evidenceRecordId: evidence.id, mayPublish: outcome.mayPublish, nextAction: outcome.nextAction },
      }) } });
      return { evidenceRecordId: evidence.id, status: recordedStatus, capsuleId: capsule.id, activityId: activity.id };
    });
    if (!persisted) {
      const current = await prisma.taskRun.findUnique({ where: { taskRunId }, select: { status: true } });
      return { taskRunId, status: current?.status ?? "unknown", finalized: false };
    }
    publishRecordedWorkCapsuleActivity(persisted.capsuleId, persisted.activityId);
    revalidatePortalContext();
    const { publishFailureReadinessStatus } = await import("./failure-readiness-status");
    try { await publishFailureReadinessStatus(packet.input.identity.capsuleId); }
    catch (error) {
      // Review is durable. Do not repeat inference because a GitHub response was lost.
      return { taskRunId, status: persisted.status, evidenceRecordId: persisted.evidenceRecordId,
        publicationPending: true, publicationReason: error instanceof Error ? error.message : "GitHub status unavailable" };
    }
    return { taskRunId, status: persisted.status, evidenceRecordId: persisted.evidenceRecordId };
  });
}

async function parkLostReview(row: Run, reason: string) {
  return prisma.$transaction(async tx => {
    const nodes = await tx.taskNode.findMany({ where: { taskRunId: row.id }, take: 101 });
    if (nodes.length > 100) throw new Error("semantic-review-checkpoint-limit-exceeded");
    const routingEligibility = semanticReviewNodeEligibility(nodes, String(state(row).requestDigest ?? ""));
    const changed = await tx.taskRun.updateMany({ where: { taskRunId: row.taskRunId, status: row.status, updatedAt: row.updatedAt },
      data: { status: "input-required", progressPayload: progress(row, { state: "input-required", reason, executionOutcome: "unknown",
        ...(routingEligibility.length ? { routingEligibility } : {}) }) } });
    if (changed.count !== 1) return { changed: false };
    for (const node of nodes.filter(node => node.status === "running")) await tx.taskNode.update({ where: { taskNodeId: node.taskNodeId }, data: {
      status: "failed", completedAt: new Date(), outputSnapshot: json({ ...object(node.outputSnapshot),
        requestDigest: state(row).requestDigest, providerOutcome: "unknown", failure: { phase: "executor-loss", reason } }),
    } });
    return { changed: true };
  });
}

function currentReviewSource(packet: SemanticReviewRequest, room: { headSha: string | null; repositoryFullName: string | null } | null) {
  const head = packet.input.identity.sourceHeadSha;
  return typeof head === "string" && /^[a-f0-9]{40}$/i.test(head)
    && room?.headSha?.toLowerCase() === head.toLowerCase()
    && room.repositoryFullName?.toLowerCase() === packet.repository.toLowerCase();
}

/**
 * BI-49AA6BE8. A review whose window or attempts ran out before any branch
 * reached a provider is not failed: it waits for capacity, and the server then
 * starts one bounded successor of the same change. Null when not eligible.
 */
async function parkNoDispatchLineage(row: Run, packet: SemanticReviewRequest, now: number) {
  if (!noDispatchSuccessorAvailable(row) || !await provenNoDispatchLineage(prisma, row, packet)) return null;
  return settle(row, "input-required", "review-capacity-deferred", {
    capacityRecovery: capacityRecoveryMarker(packet.digest, now), successorOnCapacity: true, generation: null,
    action: "No branch reached a provider; when capacity returns the server starts one bounded successor review of this change.",
  });
}

/** Admission only: the existing outbox and worker still own execution and its final receipt. */
async function resumeCapacityWait(row: Run, now: Date): Promise<boolean> {
  const marker = readCapacityRecoveryWait(state(row));
  if (!marker || now.getTime() < Date.parse(marker.nextCheckAt)) return false;
  const hold = async (reason: string, action: string, status: "input-required" | "auth-required" = "input-required") => {
    await settle(row, status, reason, { action, capacityRecovery: null, successorOnCapacity: false }); return false;
  };
  let spentWait = false;
  const wait = async (reason: string, action: string) => {
    await settle(row, "input-required", "review-capacity-deferred", {
      capacityRecovery: capacityRecoveryMarker(marker.requestDigest, now.getTime(), marker.checks + 1,
        marker.waitStartedAt ?? now.toISOString()),
      capacityWaitReason: reason, action, ...(spentWait ? { successorOnCapacity: true } : {}),
    });
    return false;
  };
  const packet = await requestFor(row);
  if (!packet || packet.deadlineAt !== state(row).deadlineAt) return hold("immutable-review-request-unavailable", "Inspect the original immutable request before recovery.");
  const attempt = state(row).recoveryAttempt ?? 0;
  const dispatch = state(row).dispatchAttempt;
  const budget = semanticReviewRecoveryBudget(reviewDeadline(row, packet, now.getTime()), attempt, now.getTime());
  const countersValid = typeof attempt === "number" && Number.isSafeInteger(attempt) && attempt >= 0
    && typeof dispatch === "number" && Number.isSafeInteger(dispatch) && dispatch >= 0 && dispatch <= MAX_DISPATCH_ATTEMPTS;
  // BI-49AA6BE8: this window or its attempts are spent, but if no branch ever
  // reached a provider there is nothing to settle; a successor may follow.
  const spent = countersValid && (budget === "expired" || budget === "exhausted" || dispatch >= MAX_DISPATCH_ATTEMPTS);
  const spentHold = () => hold(budget === "expired" ? "review-deadline-exhausted"
      : budget === "exhausted" || dispatch === MAX_DISPATCH_ATTEMPTS ? "review-recovery-attempts-exhausted" : "review-recovery-budget-invalid",
    "Inspect the original expired, exhausted or invalid budget; automatic recovery cannot renew it.");
  if (spent ? !(noDispatchSuccessorAvailable(row) && await provenNoDispatchLineage(prisma, row, packet))
    : budget !== "available" || !countersValid) return spentHold();
  const checkpointSet = async (db: Prisma.TransactionClient | typeof prisma) => hasProvenCapacityCheckpointSet({
    nodes: await db.taskNode.findMany({ where: { taskRunId: row.id }, take: 101 }),
    taskRunId: row.taskRunId, requestDigest: packet.digest, recoveryAttempt: attempt as number,
    specialistIds: packet.input.identity.specialistIds,
  });
  spentWait = spent;
  if (!spent && !await checkpointSet(prisma)) return hold("review-capacity-proof-unavailable", "Reconcile every recorded branch; automatic recovery requires complete pre-dispatch proof.");
  let capacity: Awaited<ReturnType<typeof inspectLocalProviderCapacity>>;
  try {
    capacity = await inspectLocalProviderCapacity();
    if (capacity.available) {
      const gpu = await inspectLocalGpuAdmission();
      if (gpu.defer) capacity = { available: false, reason: gpu.defer };
    }
  } catch {
    return wait("review-capacity-observation-unavailable", "Capacity could not be observed; the server will recheck without dispatching inference.");
  }
  if (!capacity.available) {
    // BI-218A4555: hold this review's place in the overseer queue so gates
    // alternate with it instead of starving it.
    await noteLocalAiDemand(capacity);
    return wait(capacity.reason, "The server will recheck capacity within the original review window; do not submit duplicate inference.");
  }
  const authority = await verifySemanticReviewAuthority(packet, row.taskRunId).catch(() => null);
  if (authority === null) return wait("review-authority-unavailable", "Current authority could not be observed; the server will recheck without dispatching inference.");
  if (!authority) {
    return hold("submitting-authority-no-longer-valid", "Restore the original requester's authority and reconcile recovery.", "auth-required");
  }
  const { getQuiescenceLevel } = await import("@/lib/self-upgrade/quiescence");
  if (await getQuiescenceLevel() !== "normal") {
    return wait("portal-quiescing", "Canonical upgrade in progress; the server will recheck this unchanged review within its original window.");
  }
  const room = await prisma.workroom.findUnique({ where: { capsuleId: packet.input.identity.capsuleId },
    select: { id: true, headSha: true, repositoryFullName: true } });
  if (!currentReviewSource(packet, room)) return hold("review-source-changed", "Submit a refreshed immutable review request for the current source.");
  const evidence = room ? await resolveFailureAnalysisEvidence(packet.input.failureAnalysis, room.id) : [];
  const analysis = validateFailureAnalysis(packet.input.failureAnalysis, packet.input.identity, evidence);
  if (!analysis.valid || analysis.digest !== packet.input.identity.failureAnalysisDigest) {
    return hold("failure-analysis-evidence-changed", "Submit a refreshed immutable review request with current failure evidence.");
  }
  if (spent) {
    try { await admitReviewSuccessor(row, packet, { kind: "proven-no-dispatch" }, successorDeps); }
    catch (error) {
      const message = error instanceof Error ? error.message : "";
      // A refusal is durable; anything else is re-observed on the next check without dispatching.
      if (message.startsWith("semantic-review-")) return hold("review-successor-refused", `The server could not start a successor (${message.split(":")[0]}). Inspect the recorded review.`);
      return wait("review-capacity-observation-unavailable", "Successor admission could not complete; the server will recheck without dispatching inference.");
    }
    return false;
  }
  return prisma.$transaction(async tx => {
    const admittedAt = Math.max(now.getTime(), Date.now());
    if (semanticReviewRecoveryBudget(reviewDeadline(row, packet, admittedAt), attempt as number, admittedAt) !== "available") return false;
    if (!await checkpointSet(tx)) return false;
    const changed = await tx.taskRun.updateMany({ where: { taskRunId: row.taskRunId, status: row.status, updatedAt: row.updatedAt },
      data: { status: "submitted", progressPayload: progress(row, { state: "pending", generation: null,
        recoveryReason: "capacity-restored", recoveryAttempt: (attempt as number) + 1, capacityRecovery: null,
        // Close the open wait into a fixed credit; the resumed run's deadline stops moving.
        capacityWaitCreditMs: semanticReviewCapacityWaitMs(state(row), admittedAt),
        action: "Capacity recovered; observe this task's next recorded result without submitting duplicate inference." }) } });
    return changed.count === 1;
  });
}

/** Reconcile only persisted native requests. Legacy inline requests cannot be reconstructed. */
export async function reconcileSemanticReviews(now = new Date()) {
  const rows = await prisma.taskRun.findMany({ where: {
    status: { in: ["submitted", "working", "stalled", "input-required"] }, a2aMetadata: { path: ["gateKind"], equals: "semantic-review" },
    progressPayload: { path: ["semanticReview", "schemaVersion"], equals: 1 },
    OR: [{ status: { in: ["submitted", "working", "stalled"] }, OR: [
      { updatedAt: { lt: new Date(now.getTime() - STALE_MS) } },
      { progressPayload: { path: ["semanticReview", "deadlineAt"], lt: now.toISOString() } }] },
      { status: "input-required", AND: [
        { progressPayload: { path: ["semanticReview", "capacityRecovery", "schemaVersion"], equals: 1 } },
        { progressPayload: { path: ["semanticReview", "capacityRecovery", "nextCheckAt"], lte: now.toISOString() } }] }],
  }, select, orderBy: { updatedAt: "asc" }, take: 50 });
  let enqueued = 0;
  let waiting = 0;
  for (const row of rows) {
    if (state(row).schemaVersion !== 1) continue;
    if (row.status === "input-required") {
      if (await resumeCapacityWait(row, now) && await enqueueSemanticReview(row.taskRunId)) enqueued += 1;
      else waiting += 1;
      continue;
    }
    const deadline = Date.parse(semanticReviewEffectiveDeadline(state(row).deadlineAt, state(row), now.getTime()) ?? "");
    if (!Number.isFinite(deadline)) {
      if ((await settle(row, "input-required", "review-deadline-invalid")).changed) waiting += 1;
      continue;
    }
    if (now.getTime() >= deadline) {
      const packet = row.status === "submitted" ? await requestFor(row) : null;
      const parked = packet ? await parkNoDispatchLineage(row, packet, now.getTime()) : null;
      if ((parked ?? await (row.status === "submitted" ? settle(row, "failed", "review-deadline-exhausted")
        : parkLostReview(row, "review-deadline-exhausted"))).changed) waiting += 1;
      continue;
    }
    // Selected only because the packet's own window passed while credited wait keeps it open.
    // A fresh queued run is left alone: re-enqueueing it would spend a dispatch attempt.
    if (row.status === "submitted" && now.getTime() >= Date.parse(String(state(row).deadlineAt))
      && row.updatedAt.getTime() >= now.getTime() - STALE_MS) continue;
    if (row.status !== "submitted") {
      // BI-4FDE4050: measure silence in this process's running time. After the
      // host wakes, this wall-clock cron can fire before the executor's ticker
      // (monotonic) beats again; host sleep is not executor loss.
      const heartbeatAt = row.lastHeartbeatAt;
      if (heartbeatAt && !isStale(livenessNow(now, heartbeatAt), heartbeatAt, STALE_MS)) continue;
      const unfinished = await prisma.taskNode.findFirst({ where: { taskRunId: row.id, status: { notIn: ["completed", "superseded"] } }, select: { id: true } });
      if (unfinished) {
        if ((await parkLostReview(row, "provider-outcome-uncertain-after-restart")).changed) waiting += 1;
        continue;
      }
      const priorRecovery = state(row).recoveryAttempt ?? 0;
      if (typeof priorRecovery !== "number" || !Number.isSafeInteger(priorRecovery) || priorRecovery < 0) {
        if ((await settle(row, "input-required", "recovery-counter-invalid")).changed) waiting += 1;
        continue;
      }
      const recoveryAttempt = priorRecovery + 1;
      if (recoveryAttempt > MAX_DISPATCH_ATTEMPTS) {
        if ((await settle(row, "failed", "restart-recovery-attempts-exhausted")).changed) waiting += 1;
        continue;
      }
      const packet = await requestFor(row);
      const nodes = await prisma.taskNode.findMany({ where: { taskRunId: row.id }, take: 101 });
      const checkpointInput = packet ? { nodes, taskRunId: row.taskRunId, requestDigest: packet.digest,
        recoveryAttempt: priorRecovery, specialistIds: packet.input.identity.specialistIds } : null;
      if (packet && checkpointInput && hasProvenCapacityCheckpointSet(checkpointInput)) {
        await settle(row, "input-required", "review-capacity-deferred", {
          capacityRecovery: capacityRecoveryMarker(packet.digest, now.getTime()),
          action: "Complete pre-dispatch checkpoints recovered; the server will recheck capacity within the original window.",
        });
        waiting += 1;
        continue;
      }
      if (!checkpointInput || !hasFinalReviewCheckpointSet(checkpointInput)) {
        if ((await parkLostReview(row, "provider-outcome-uncertain-after-restart")).changed) waiting += 1;
        continue;
      }
      const reserved = await prisma.taskRun.updateMany({ where: { taskRunId: row.taskRunId, status: row.status, updatedAt: row.updatedAt },
        data: { status: "submitted", progressPayload: progress(row, { state: "pending", generation: null,
          recoveryReason: "restart-from-persisted-checkpoints", recoveryAttempt }) } });
      if (reserved.count !== 1) continue;
    }
    if (await enqueueSemanticReview(row.taskRunId)) enqueued += 1;
  }
  return { scanned: rows.length, enqueued, waiting };
}
