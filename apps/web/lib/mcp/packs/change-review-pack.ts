import { prisma, type Prisma } from "@dpf/db";

import { recordExternalEvidence } from "@/lib/actions/external-evidence";
import { enqueueSemanticReview, retryPersistedSemanticReview } from "@/lib/change-review/semantic-review-background";
import { resolveFailureAnalysisEvidence } from "@/lib/change-review/failure-analysis-evidence";
import { validateFailureAnalysis } from "@/lib/change-review/failure-analysis";
import { parseReviewArtifactSource, readReviewArtifactFromSource } from "@/lib/change-review/review-artifact-source";
import { createSemanticReviewRequest, REVIEW_ARTIFACT_TYPES, REVIEW_RISKS, REVIEW_PROFILES } from "@/lib/change-review/semantic-review-request";
import {
  runSemanticChangeReview,
  resolveSemanticReviewCoordination,
  type SemanticChangeReviewMode,
} from "@/lib/change-review/semantic-change-review-operation";
import {
  assessSemanticReviewReceiptFreshness,
  isSemanticReviewReceipt,
  type SemanticReviewReceipt,
  type SemanticReviewRisk,
} from "@/lib/change-review/semantic-change-review";
import {
  claimSemanticReviewSingleFlight,
  createPrismaSemanticReviewSingleFlightStore,
  type SemanticReviewSingleFlightClaim,
  reviewBoundaryInputIdentity,
} from "@/lib/change-review/semantic-review-single-flight";
import {
  SEMANTIC_REVIEW_OUTCOME_SCHEMA_VERSION,
  projectSemanticReviewOutcome,
  type SemanticReviewOutcome,
} from "@/lib/change-review/semantic-review-enforcement";
import type { DeliberationArtifactType, StrategyProfile } from "@/lib/deliberation/external-review-activation";
import type { RegisteredToolDefinition, ToolResult } from "@/lib/mcp-tool-types";
import { getErrorMessage } from "@/lib/shared/get-error-message";
import { isRecord } from "@/lib/shared/coerce";
import { recordWorkCapsuleEvidence } from "@/lib/work-capsules/work-capsule-store";
import type { ToolPack, ToolPackHandler } from "../tool-pack";
import { gateRunDispositionsTotal } from "@/lib/operate/metrics";
import { SAVED_REVIEW_ELIGIBILITY_TOOL, verifySavedSemanticReviewEligibility } from "@/lib/change-review/saved-semantic-review-eligibility";
import { CHANGE_REVIEW_TOOL_GRANTS } from "@/lib/tak/change-review-tool-grants";
import { recordSemanticReviewExemption, semanticReviewExemptionDefinition } from "@/lib/change-review/semantic-review-policy-exemption";

const ARTIFACT_TYPES = [...REVIEW_ARTIFACT_TYPES];
const RISKS = [...REVIEW_RISKS];
const PROFILES = [...REVIEW_PROFILES];

const definitions: RegisteredToolDefinition[] = [{
  name: "review_semantic_change",
  description:
    "Independently review an immutable committed change before its first publication, record one fresh semantic-review receipt on the Work Capsule, and return whether the author should publish, repair, or escalate. " +
    "Call ONCE per committed (baseTreeHash, headTreeHash, diffDigest) identity — not as a status poll. " +
    "New reviews are persisted and queued before this call returns. Use MCP tasks/get and tasks/result with the returned taskRunId for progress and evidence. " +
    "After a publish/repair/escalate decision, do not re-call until the tree digests change. repairRound > 2 escalates instead of looping.",
  inputSchema: {
    type: "object",
    properties: {
      capsuleId: { type: "string", description: "WC-* Work Capsule governing this change" },
      authorSurface: { type: "string", description: "Authoring surface, for example codex-desktop, claude-desktop, or grok-desktop" },
      artifactType: { type: "string", enum: ARTIFACT_TYPES },
      title: { type: "string", description: "Human-readable committed change title" },
      artifact: { type: "string", description: "Exact committed diff or equivalent immutable assembled-change artifact. Supply this or artifactSource." },
      artifactSource: {
        type: "object",
        description: "Instead of pasting artifact: the full base and head commit ids. The server reads the committed full-index binary diff from its source checkout and reviews it only if its trees match baseTreeHash/headTreeHash, its sha256 matches diffDigest, and headSha is the Workroom's recorded head.",
        properties: { baseSha: { type: "string" }, headSha: { type: "string" } },
        required: ["baseSha", "headSha"],
        additionalProperties: false,
      },
      verificationEvidence: { type: "string", description: "Tests, typecheck, build, migration, or scoped verification evidence available before publication" },
      failureAnalysis: { type: "object", description: "Versioned failure analysis: design, scope, eliminated opportunities, scenarios with business effects and prevention/containment/detection/recovery, existing verification evidence IDs, accountable residual risks. See shared failure-analysis contract." },
      changedFiles: { type: "array", items: { type: "string" } },
      baseTreeHash: { type: "string", description: "Git base tree hash for the committed review identity" },
      headTreeHash: { type: "string", description: "Git head tree hash for the committed review identity" },
      diffDigest: { type: "string", description: "SHA-256 of the exact reviewed diff. Supply 64 lowercase hex characters with no sha256: prefix." },
      repairRound: { type: "number", description: "Zero-based repair round; after two failed repairs the operation escalates instead of looping" },
      risk: { type: "string", enum: RISKS },
      sensitivityFloor: { type: "string", enum: PROFILES },
    },
    required: [
      "capsuleId",
      "authorSurface",
      "artifactType",
      "title",
      "verificationEvidence",
      "changedFiles",
      "baseTreeHash",
      "headTreeHash",
      "diffDigest",
    ],
  },
  workroomAccess: "outside-workroom",
  requiredCapability: "view_platform",
  executionMode: "immediate",
  sideEffect: true,
  buildPhases: ["build", "review", "ship"],
}, {
  name: "record_semantic_review_outcome",
  description:
    "Correlate one persisted semantic-review receipt with its terminal GitHub/CI outcome, recording measured quality telemetry while excluding infrastructure-inconclusive samples from precision and unique-yield denominators.",
  inputSchema: {
    type: "object",
    properties: {
      capsuleId: { type: "string" },
      receiptId: { type: "string", description: "ExternalEvidenceRecord id for semantic-change-review.receipt" },
      surface: { type: "string", enum: ["external", "build-studio"] },
      pullRequestNumber: { type: "number" },
      ciPassed: { type: "boolean" },
      merged: { type: "boolean" },
      acceptedFindingCount: { type: "number" },
      falsePositiveFindingCount: { type: "number" },
      uniqueLocalFindingCount: { type: "number" },
      postPublicationMissCount: { type: "number" },
      escapedFailureFollowUps: { type: "array", items: { type: "object", properties: {
        scenarioKey: { type: "string" }, incidentReference: { type: "string" }, followUpReference: { type: "string" },
      }, required: ["scenarioKey", "incidentReference", "followUpReference"] } },
      correctivePushCount: { type: "number" },
      timeToFirstSignalMs: { type: "number" },
      costUsd: { type: "number" },
    },
    required: ["capsuleId", "receiptId", "surface", "pullRequestNumber", "ciPassed", "merged"],
  },
  workroomAccess: "outside-workroom",
  requiredCapability: "view_platform",
  executionMode: "immediate",
  sideEffect: true,
  buildPhases: ["review", "ship"],
}, {
  name: "verify_semantic_review_eligibility",
  description: "AI Ops: evaluate the current router for every required branch of an exact saved review. Returns the routing inputs and endpoint/account exclusions without starting inference or changing policy. Records scoped health evidence for eligible recovery, or a failed diagnostic. The original requester must separately use retry_semantic_review.",
  inputSchema: { type: "object", properties: {
    taskRunId: { type: "string", description: "Saved semantic review TaskRun id." },
    expectedRequestDigest: { type: "string", description: "Exact immutable request digest from task readback." },
  }, required: ["taskRunId", "expectedRequestDigest"], additionalProperties: false },
  workroomAccess: "outside-workroom",
  requiredCapability: "manage_provider_connections", executionMode: "immediate", sideEffect: true,
  consequence: "irreversible", // The health observation is an append-only internal receipt.
}, {
  name: "retry_semantic_review",
  description: "Confirm one bounded replacement inference for your own waiting native semantic review. Replacement can incur another provider charge. Within the window, reuses the original immutable request, deadline and attempt budget. An eligibility refusal requires remediationVerificationId plus expectedRequestDigest and fresh scoped health evidence from verify_semantic_review_eligibility. For expiry, that evidence requests one bounded successor. Current requester and saved authority are rechecked. Does not override an authorization refusal or restart unrelated tasks.",
  inputSchema: { type: "object", properties: {
    taskRunId: { type: "string", description: "Existing TR-* identity returned by review_semantic_change." },
    confirmed: { type: "boolean", description: "Explicit confirmation that replacement inference may incur another provider charge." },
    remediationVerificationId: { type: "string", description: "Passed runtime health verification for settled execution and infrastructure remediation on this Workroom; required for eligibility refusal or an expired successor. Eligibility recovery also requires semanticReviewRecovery.eligibilityVerified=true." },
    expectedRequestDigest: { type: "string", description: "Exact predecessor immutable request digest; required together with remediationVerificationId." },
  }, required: ["taskRunId", "confirmed"], additionalProperties: false },
  workroomAccess: "outside-workroom",
  requiredCapability: "view_platform", executionMode: "immediate", sideEffect: true,
  buildPhases: ["review", "ship"],
}];

function stringParam(params: Record<string, unknown>, key: string): string {
  return typeof params[key] === "string" ? String(params[key]).trim() : "";
}

function reviewMode(): SemanticChangeReviewMode {
  return process.env.DPF_SEMANTIC_CHANGE_REVIEW_MODE === "enforce" ? "enforce" : "shadow";
}

const reviewSemanticChange: ToolPackHandler = async (params, userId, context): Promise<ToolResult> => {
  const capsuleId = stringParam(params, "capsuleId");
  const authorSurface = stringParam(params, "authorSurface");
  const artifactType = stringParam(params, "artifactType") as DeliberationArtifactType;
  const title = stringParam(params, "title");
  let artifact = typeof params.artifact === "string" ? params.artifact : "";
  let artifactSource = params.artifactSource === undefined ? null : parseReviewArtifactSource(params.artifactSource);
  const verificationEvidence = stringParam(params, "verificationEvidence");
  const baseTreeHash = stringParam(params, "baseTreeHash");
  const headTreeHash = stringParam(params, "headTreeHash");
  const diffDigest = stringParam(params, "diffDigest");
  if (diffDigest && !/^[0-9a-f]{64}$/.test(diffDigest)) {
    return { success: false, error: "invalid_input",
      message: "Supply diffDigest as 64 lowercase SHA-256 hex characters without a sha256: prefix." };
  }
  const changedFiles = Array.isArray(params.changedFiles)
    ? params.changedFiles.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    : [];
  if (
    !capsuleId || !authorSurface || !ARTIFACT_TYPES.includes(artifactType) || !title || (!artifact && !artifactSource) ||
    !verificationEvidence || changedFiles.length === 0 || !baseTreeHash || !headTreeHash || !diffDigest
    || (params.artifactSource !== undefined && !artifactSource) || (artifact && params.artifactSource !== undefined)
  ) {
    return {
      success: false,
      error: "invalid_input",
      message: "A Work Capsule, committed tree identity, changed files, verification evidence and exactly one of artifact or artifactSource (full baseSha and headSha) are required.",
    };
  }

  const capsule = await prisma.workroom.findUnique({
    where: { capsuleId },
    select: { id: true, baseSha: true, headSha: true, repositoryFullName: true, pullRequestNumber: true },
  });
  if (!capsule) {
    return { success: false, error: "capsule_not_found", message: `Work Capsule ${capsuleId} was not found.` };
  }
  if (artifactSource) {
    // BI-FC2AF393: read the exact diff from source instead of trusting a paste of it.
    if (artifactSource.headSha !== capsule.headSha) {
      return { success: false, error: "review-source-head-mismatch",
        message: `artifactSource.headSha must be the Workroom's recorded head (${capsule.headSha ?? "none"}); re-sync the Workroom first.` };
    }
    const publishedPullRequest = capsule.repositoryFullName && capsule.pullRequestNumber
      ? { repositoryFullName: capsule.repositoryFullName, number: capsule.pullRequestNumber } : undefined;
    const read = await readReviewArtifactFromSource({ source: artifactSource, baseTreeHash, headTreeHash, diffDigest,
      publishedPullRequest });
    if (!read.ok) {
      return { success: false, error: read.code, message: read.message,
        ...(read.serverDigest ? { data: { serverDigest: read.serverDigest } } : {}) };
    }
    artifact = read.data.artifact;
  } else if (artifactType === "code-change") {
    // A paste earns the same provenance only when it is exactly the diff read
    // from the admitted Workroom range. The dispatcher still verifies publication.
    const source = parseReviewArtifactSource({ baseSha: capsule.baseSha, headSha: capsule.headSha });
    if (source) {
      const read = await readReviewArtifactFromSource({ source, baseTreeHash, headTreeHash, diffDigest }).catch(() => null);
      if (read?.ok && read.data.artifact === artifact) artifactSource = source;
    }
  }

  const previousEvidence = await prisma.externalEvidenceRecord.findFirst({
    where: { workCapsuleId: capsule.id, operationType: "semantic-change-review.receipt" },
    orderBy: { createdAt: "desc" },
    select: { id: true, details: true },
  });
  const priorReceipt = isSemanticReviewReceipt(previousEvidence?.details) ? previousEvidence.details : null;
  const risk = RISKS.includes(params.risk as SemanticReviewRisk) ? params.risk as SemanticReviewRisk : undefined;
  const sensitivityFloor = PROFILES.includes(params.sensitivityFloor as StrategyProfile)
    ? params.sensitivityFloor as StrategyProfile
    : undefined;
  const operationInput: Parameters<typeof runSemanticChangeReview>[0] = {
    surface: "external",
    authorSurface,
    artifactType,
    title,
    artifact,
    ...(artifactSource ? { artifactSource } : {}),
    verificationEvidence,
    failureAnalysis: params.failureAnalysis,
    resolvedFailureEvidence: await resolveFailureAnalysisEvidence(params.failureAnalysis, capsule.id),
    changedFiles,
    identity: {
      capsuleId,
      baseTreeHash,
      headTreeHash,
      diffDigest,
      specialistIds: [],
      sourceHeadSha: capsule.headSha ?? undefined,
    },
    priorReceipt,
    repairRound: typeof params.repairRound === "number" ? params.repairRound : 0,
    risk,
    sensitivityFloor,
    mode: reviewMode(),
  };
  const failureValidation = validateFailureAnalysis(operationInput.failureAnalysis,
    operationInput.identity, operationInput.resolvedFailureEvidence ?? []);
  if (!failureValidation.valid) {
    return {
      success: false,
      error: "invalid_failure_analysis",
      message: "Review was not started. Correct the failure analysis, reconcile the Workroom head, and cite current passing verification evidence bound to this Workroom and exact change.",
      data: { reasons: failureValidation.reasons },
    };
  }
  let singleFlight: SemanticReviewSingleFlightClaim | null = null;

  try {
    const coordination = resolveSemanticReviewCoordination(operationInput);
    const packet = createSemanticReviewRequest(operationInput, {
      userId, agentId: context?.agentId ?? null, apiTokenId: context?.apiTokenId ?? null,
      authSource: context?.authSource ?? null,
    });
    const { gateKey } = packet;
    const store = createPrismaSemanticReviewSingleFlightStore(prisma as never, { packet });
    singleFlight = await claimSemanticReviewSingleFlight({
      gateKey,
      userId,
      capsuleId,
      title: `Semantic review: ${title}`,
      objective: `Independently review the immutable change at ${headTreeHash}.`,
      boundaryInput: reviewBoundaryInputIdentity(packet),
    }, store, async (evidenceRecordId) => {
      const row = await prisma.externalEvidenceRecord.findUnique({
        where: { id: evidenceRecordId },
        select: { workCapsuleId: true, details: true },
      });
      if (row?.workCapsuleId !== capsule.id || !isSemanticReviewReceipt(row.details)) return false;
      return row.details.result.decision !== "inconclusive"
        && assessSemanticReviewReceiptFreshness(row.details, coordination.identity).fresh;
    });
    gateRunDispositionsTotal.inc({
      gate_kind: "semantic-review",
      disposition: singleFlight.disposition,
      result_class: singleFlight.disposition === "reused" ? singleFlight.resultClass : "none",
    });

    if (singleFlight.disposition === "admitted") {
      const queued = await enqueueSemanticReview(singleFlight.taskRunId);
      return { success: true, entityId: singleFlight.taskRunId,
        message: `Semantic review ${singleFlight.taskRunId} persisted; ${queued ? "queued for execution" : "dispatch reconciliation pending"}.`,
        data: { disposition: "admitted", gateKey, taskRunId: singleFlight.taskRunId,
          attempt: singleFlight.attempt, queued, deadlineAt: packet.deadlineAt },
      };
    }

    if (singleFlight.disposition === "subscribed") {
      return {
        success: true,
        entityId: singleFlight.taskRunId,
        message: `Subscribed to canonical semantic review ${singleFlight.taskRunId}.`,
        data: {
          disposition: "subscribed",
          gateKey,
          taskRunId: singleFlight.taskRunId,
          attempt: singleFlight.attempt,
          recovery: singleFlight.recovery,
        },
      };
    }

    const existing = await prisma.externalEvidenceRecord.findUnique({
      where: { id: singleFlight.evidenceRecordId }, select: { details: true },
    });
    if (!isSemanticReviewReceipt(existing?.details)) throw new Error("Canonical semantic-review evidence is missing or invalid");
    const outcome = await runSemanticChangeReview({ ...operationInput, priorReceipt: existing.details }, {
      dispatch: async () => { throw new Error("Canonical semantic-review evidence is no longer fresh"); },
    });
    const { publishFailureReadinessStatus } = await import("@/lib/change-review/failure-readiness-status");
    await publishFailureReadinessStatus(capsuleId);
    return { success: true, entityId: singleFlight.evidenceRecordId,
      message: `Reused the fresh semantic review receipt for ${capsuleId}.`,
      data: { disposition: "reused", gateKey, taskRunId: singleFlight.taskRunId,
        receipt: outcome.receipt, fresh: true, reusedFreshReceipt: true, staleReasons: outcome.staleReasons,
        mayPublish: outcome.mayPublish, nextAction: outcome.nextAction,
        repairLimitReached: outcome.repairLimitReached, mode: reviewMode() },
    };
  } catch (error) {
    if (singleFlight?.disposition === "admitted") {
      return { success: true, entityId: singleFlight.taskRunId,
        message: "The immutable review is persisted; background dispatch reconciliation will continue.",
        data: { disposition: "admitted", taskRunId: singleFlight.taskRunId, queued: false },
      };
    }
    return { success: false, error: "review_failed", message: getErrorMessage(error) };
  }
};

function nonNegativeNumber(params: Record<string, unknown>, key: string): number {
  const value = params[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

const recordSemanticReviewOutcome: ToolPackHandler = async (params, userId, context): Promise<ToolResult> => {
  const capsuleId = stringParam(params, "capsuleId");
  const receiptId = stringParam(params, "receiptId");
  const surface = params.surface === "build-studio" ? "build-studio" : params.surface === "external" ? "external" : null;
  const pullRequestNumber = nonNegativeNumber(params, "pullRequestNumber");
  if (!capsuleId || !receiptId || !surface || !Number.isInteger(pullRequestNumber) || pullRequestNumber <= 0 ||
    typeof params.ciPassed !== "boolean" || typeof params.merged !== "boolean") {
    return { success: false, error: "invalid_input", message: "Capsule, receipt, surface, PR number, and terminal GitHub/CI state are required." };
  }
  const capsule = await prisma.workroom.findUnique({ where: { capsuleId }, select: { id: true } });
  if (!capsule) return { success: false, error: "capsule_not_found", message: `Work Capsule ${capsuleId} was not found.` };
  const receiptRow = await prisma.externalEvidenceRecord.findFirst({
    where: { id: receiptId, workCapsuleId: capsule.id, operationType: "semantic-change-review.receipt" },
    select: { details: true, createdAt: true },
  });
  if (!isSemanticReviewReceipt(receiptRow?.details)) {
    return { success: false, error: "receipt_not_found", message: `A current semantic-review receipt ${receiptId} was not found on ${capsuleId}.` };
  }
  const priorOutcome = await prisma.externalEvidenceRecord.findFirst({
    where: {
      workCapsuleId: capsule.id,
      operationType: "semantic-change-review.outcome",
      target: receiptId,
    },
    select: { id: true, resultSummary: true, details: true },
    orderBy: { createdAt: "desc" },
  });
  if (priorOutcome && isRecord(priorOutcome.details)
    && (priorOutcome.details.postPublicationMissCount ?? null) === (params.postPublicationMissCount ?? null)
    && JSON.stringify(priorOutcome.details.escapedFailureFollowUps ?? []) === JSON.stringify(params.escapedFailureFollowUps ?? [])) {
    return {
      success: true,
      entityId: priorOutcome.id,
      message: priorOutcome.resultSummary,
      data: { outcome: priorOutcome.details, reused: true },
    };
  }
  const receipt = receiptRow.details;
  const correlationStatus = receipt.result.decision === "inconclusive"
    ? "infrastructure-inconclusive" as const
    : "completed" as const;
  const outcome: SemanticReviewOutcome = {
    schemaVersion: SEMANTIC_REVIEW_OUTCOME_SCHEMA_VERSION,
    receiptId,
    capsuleId,
    surface,
    reviewDisposition: receipt.disposition,
    reviewDecision: receipt.result.decision,
    correlationStatus,
    acceptedFindingCount: correlationStatus === "completed" ? nonNegativeNumber(params, "acceptedFindingCount") : 0,
    falsePositiveFindingCount: correlationStatus === "completed" ? nonNegativeNumber(params, "falsePositiveFindingCount") : 0,
    uniqueLocalFindingCount: correlationStatus === "completed" ? nonNegativeNumber(params, "uniqueLocalFindingCount") : 0,
    postPublicationMissCount: correlationStatus === "completed" && typeof params.postPublicationMissCount === "number"
      && Number.isInteger(params.postPublicationMissCount) && params.postPublicationMissCount >= 0 ? params.postPublicationMissCount : null,
    escapedFailureFollowUps: Array.isArray(params.escapedFailureFollowUps) ? params.escapedFailureFollowUps.filter(
      (v): v is { scenarioKey: string; incidentReference: string; followUpReference: string } => Boolean(v && typeof v === "object"
        && ["scenarioKey", "incidentReference", "followUpReference"].every(key => typeof v[key] === "string" && v[key].trim())),
    ) : [],
    correctivePushCount: correlationStatus === "completed" ? nonNegativeNumber(params, "correctivePushCount") : 0,
    timeToFirstSignalMs: correlationStatus === "completed" && typeof params.timeToFirstSignalMs === "number"
      ? nonNegativeNumber(params, "timeToFirstSignalMs")
      : null,
    costUsd: correlationStatus === "completed" && typeof params.costUsd === "number" ? nonNegativeNumber(params, "costUsd") : null,
    github: { pullRequestNumber, ciPassed: params.ciPassed, merged: params.merged },
    recordedAt: new Date().toISOString(),
  };
  const projection = projectSemanticReviewOutcome(outcome);
  const evidence = await recordExternalEvidence({
    actorUserId: userId,
    routeContext: projection.externalEvidence.routeContext,
    operationType: projection.externalEvidence.operationType,
    target: projection.externalEvidence.target,
    provider: projection.externalEvidence.provider,
    resultSummary: projection.externalEvidence.resultSummary,
    details: projection.externalEvidence.details as unknown as Prisma.InputJsonValue,
    workCapsuleId: capsule.id,
    executorKind: context?.agentId ?? surface,
    recordedByAgentId: context?.agentId,
  });
  await recordWorkCapsuleEvidence({
    db: prisma,
    capsuleId,
    evidence: { kind: "verification", summary: projection.activity.summary, targetId: evidence.id, result: projection.activity.payload },
    actor: { userId, agentId: context?.agentId ?? null, principalId: null },
  });
  return { success: true, entityId: evidence.id, message: projection.activity.summary, data: { outcome } };
};

const verifySemanticReviewEligibility: ToolPackHandler = async (params, userId, context) => {
  const taskRunId = stringParam(params, "taskRunId");
  const expectedRequestDigest = stringParam(params, "expectedRequestDigest");
  if (!taskRunId || !/^[a-f0-9]{64}$/.test(expectedRequestDigest)) return { success: false,
    error: "invalid_input", message: "An exact saved task and a 64-character request digest are required." };
  try {
    const report = await verifySavedSemanticReviewEligibility({ taskRunId, expectedRequestDigest,
      caller: { userId, agentId: context?.agentId ?? null, principalId: null } });
    return { success: true, entityId: report.verificationId ?? undefined, data: report,
      message: !report.evidenceBlocker ? "Routing and execution settlement verified. No review was started."
        : `Routing check complete. Recovery evidence is not ready (${report.evidenceBlocker}).` };
  } catch (error) {
    const message = getErrorMessage(error);
    return { success: false, error: "semantic_review_eligibility_unavailable",
      message: /^semantic-review-[a-z-]+$/.test(message) ? message : "The saved review routes could not be verified." };
  }
};

const retrySemanticReview: ToolPackHandler = async (params, userId) => {
  const taskRunId = stringParam(params, "taskRunId");
  if (!taskRunId || params.confirmed !== true) return { success: false,
    error: "recovery_confirmation_required", message: "A task identity and explicit replacement-inference confirmation are required." };
  try {
    const remediationVerificationId = stringParam(params, "remediationVerificationId");
    const expectedRequestDigest = stringParam(params, "expectedRequestDigest");
    if (Boolean(remediationVerificationId) !== Boolean(expectedRequestDigest)) return { success: false,
      error: "recovery_evidence_required", message: "Remediation verification and expected request digest must be provided together." };
    const result = remediationVerificationId
      ? await retryPersistedSemanticReview(taskRunId, userId, true, { remediationVerificationId, expectedRequestDigest })
      : await retryPersistedSemanticReview(taskRunId, userId, true);
    return result ? { success: true, entityId: result.newTaskRunId, data: result,
      message: result.strategy === "bounded-review-successor" ? "Bounded successor recorded; observe the returned canonical task."
        : "Confirmed recovery queued under the original request and budget." }
      : { success: false, error: "native_review_not_found", message: "No native review matches this task identity." };
  } catch (error) {
    return { success: false, error: "semantic_review_recovery_refused", message: getErrorMessage(error) };
  }
};

export const changeReviewPack: ToolPack = {
  packId: "change-review",
  definitions: [...definitions, semanticReviewExemptionDefinition],
  handlers: {
    review_semantic_change: reviewSemanticChange,
    record_semantic_review_outcome: recordSemanticReviewOutcome,
    retry_semantic_review: retrySemanticReview,
    [SAVED_REVIEW_ELIGIBILITY_TOOL]: verifySemanticReviewEligibility,
    record_semantic_review_exemption: recordSemanticReviewExemption,
  },
  grants: CHANGE_REVIEW_TOOL_GRANTS,
};
