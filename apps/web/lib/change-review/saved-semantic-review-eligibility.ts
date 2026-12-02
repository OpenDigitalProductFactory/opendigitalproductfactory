import { randomUUID } from "node:crypto";
import { prisma } from "@dpf/db";
import { decideExternalReviewActivation } from "@/lib/deliberation/external-review-activation";
import { withInferenceOrigin } from "@/lib/inference/inference-admission";
import { recordRuntimeVerification, type RuntimeCoordinationDb, type RuntimeCoordinationActor } from "@/lib/runtime-coordination/runtime-targets";
import { prepareSemanticReviewDispatch, resolveSemanticReviewCoordination } from "./semantic-change-review-operation";
import { previewRoutedSemanticReview } from "./routed-semantic-review";
import { readPersistedSemanticReviewRequest } from "./semantic-review-request-store";
import { isSemanticReviewRecoveryWait, readSemanticReviewBudget, semanticReviewNodeEligibility } from "./semantic-review-recovery-policy";
import { verifySemanticReviewAuthority } from "./semantic-review-authority";
import { native, object, select, state } from "./semantic-review-run";
import { restoreSemanticReviewCheckpoint, WORKROOM_PAYLOAD_BOUNDARY_REASON } from "./semantic-change-review";
import type { SemanticReviewRequest } from "./semantic-review-request";

export const SAVED_REVIEW_ELIGIBILITY_TOOL = "verify_semantic_review_eligibility";

export function previewSavedReviewRoutes(packet: SemanticReviewRequest) {
  const { input } = packet;
  const { identity, risk } = resolveSemanticReviewCoordination(input, packet.schemaVersion === 1);
  const { strategyProfile } = decideExternalReviewActivation({ artifactType: input.artifactType,
    authorSurface: input.authorSurface, risk, sensitivityFloor: input.sensitivityFloor });
  const { prompt, context } = prepareSemanticReviewDispatch(input, identity, strategyProfile);
  return withInferenceOrigin("autonomous", () => previewRoutedSemanticReview(prompt, context));
}

export function allRequiredReviewRoutesEligible(packet: SemanticReviewRequest,
  branches: ReadonlyArray<{ agentId: string; selectedEndpoint: string | null }>) {
  const required = new Set(["change-reviewer", ...packet.input.identity.specialistIds]);
  return branches.length === required.size
    && new Set(branches.map(branch => branch.agentId)).size === required.size
    && branches.every(branch => required.has(branch.agentId) && Boolean(branch.selectedEndpoint));
}

async function rootRuntimeTarget() {
  const target = await prisma.runtimeTarget.findUnique({ where: { targetId: "RT-ROOT-PORTAL" }, select: { id: true } });
  return target?.id ?? null;
}

/** Reads the same immutable request as the worker. The only write is a scoped observation. */
export async function verifySavedSemanticReviewEligibility(
  input: { taskRunId: string; expectedRequestDigest: string; caller: RuntimeCoordinationActor },
  deps = { preview: previewSavedReviewRoutes, runtimeTarget: rootRuntimeTarget },
) {
  const row = await prisma.taskRun.findUnique({ where: { taskRunId: input.taskRunId }, select });
  if (!row || !native(row)) throw new Error("semantic-review-request-unavailable");
  const packet = await readPersistedSemanticReviewRequest(row);
  if (!packet) throw new Error("semantic-review-request-unavailable");
  if (packet.digest !== input.expectedRequestDigest) throw new Error("semantic-review-recovery-digest-mismatch");
  if (!(await verifySemanticReviewAuthority(packet, row.taskRunId))) throw new Error("semantic-review-recovery-authority-denied");
  const startedAt = new Date();
  const [branches, nodes] = await Promise.all([deps.preview(packet),
    prisma.taskNode.findMany({ where: { taskRunId: row.id }, select: { taskNodeId: true,
      status: true, requestContract: true, outputSnapshot: true }, take: 101 })]);
  const eligible = allRequiredReviewRoutesEligible(packet, branches);
  const required = new Set(["change-reviewer", ...packet.input.identity.specialistIds]);
  const covered = new Set<string>();
  const executionSettled = nodes.length > 0 && nodes.length <= 100 && nodes.every(node => {
    const stored = object(node.requestContract);
    const output = object(node.outputSnapshot);
    const agentId = typeof stored.agentId === "string" ? stored.agentId : "";
    if (node.status !== "completed" || stored.requestDigest !== packet.digest
      || output.requestDigest !== packet.digest || !required.has(agentId)) return false;
    const result = restoreSemanticReviewCheckpoint(output.result, agentId);
    if (result.decision === "pass" || (output.providerOutcome === "not-dispatched"
      && object(output.result).decision === "inconclusive"
      && result.inconclusiveReason !== WORKROOM_PAYLOAD_BOUNDARY_REASON)) {
      covered.add(agentId);
      return true;
    }
    return false;
  }) && covered.size === required.size;
  const report = { taskRunId: row.taskRunId, requestDigest: packet.digest, observedAt: new Date().toISOString(),
    eligible, executionSettled, branches };
  if (!isSemanticReviewRecoveryWait(row.status) || state(row).successorTaskRunId
    || !(readSemanticReviewBudget(row.progressPayload).eligibilityBlocked || semanticReviewNodeEligibility(nodes, packet.digest).length)) {
    return { ...report, verificationId: null, evidenceBlocker: "request-not-awaiting-eligibility-recovery" };
  }
  const [capsule, runtimeTargetId, current] = await Promise.all([
    prisma.workroom.findUnique({ where: { capsuleId: packet.input.identity.capsuleId }, select: { id: true } }),
    deps.runtimeTarget(),
    prisma.taskRun.findUnique({ where: { taskRunId: row.taskRunId }, select }),
  ]);
  if (!capsule || !runtimeTargetId) return { ...report, verificationId: null, evidenceBlocker: "verification-target-unavailable" };
  if (current?.updatedAt.getTime() !== row.updatedAt.getTime() || current.status !== row.status) {
    return { ...report, verificationId: null, evidenceBlocker: "request-state-changed" };
  }
  const proofReady = eligible && executionSettled;
  const evidence = await recordRuntimeVerification({
    db: prisma as unknown as RuntimeCoordinationDb, actor: input.caller,
    input: { verificationId: `RV-SEMANTIC-REVIEW-${randomUUID()}`, kind: "health",
      status: proofReady ? "passed" : "failed", workCapsuleId: capsule.id, runtimeTargetId,
      command: SAVED_REVIEW_ELIGIBILITY_TOOL, startedAt, completedAt: new Date(report.observedAt),
      result: { semanticReviewRecovery: { taskRunId: row.taskRunId, requestDigest: packet.digest,
        executionSettled, eligibilityVerified: eligible, settledNodeIds: executionSettled ? nodes.map(node => node.taskNodeId) : [],
        observation: "Reconstructed saved review branches and evaluated their current routing constraints without dispatch.",
      }, semanticReviewRouting: report },
    },
  });
  return { ...report, verificationId: evidence.verificationId, evidenceBlocker: proofReady ? null
    : eligible ? "execution-unsettled" : "review-endpoint-ineligible" };
}
