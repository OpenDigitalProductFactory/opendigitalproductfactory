import "server-only";
import { APPROVAL_BRIEF_PARAM, approvalBriefProblem } from "@/lib/tool-approval-presentation";
import { assertReassessmentOwnerSupport } from "@/lib/shared/reassessment-owner-versions";

import { prisma, type Prisma } from "@dpf/db";
import { randomUUID } from "crypto";

import type {
  GovernedExecuteArgs,
  GovernedExecuteRejection,
} from "@/lib/mcp-governed-execute-types";
import type { ScopeReleasePreflightResult } from "@/lib/work-capsules/scope-release-preflight";
import type { ToolDefinition, ToolResult } from "@/lib/mcp-tool-types";

import {
  buildCoworkerApprovalBinding,
  evaluateCoworkerAuthority,
  fingerprintCoworkerInput,
  type CoworkerAuthorityDecision,
  type CoworkerAuthorityInput,
} from "./coworker-authority-decision";
import { escalationReasonSentence } from "./escalation-gate";
import type { ApprovalClassification } from "@/lib/coworker/approval-lifetime";
import { isBoundReviewTask } from "@/lib/shared/task-execution-fence";
import { reserveTaskRunGenerationWorking } from "@/lib/observability/heartbeat";
import { deriveToolAuditClass, retainedGovernedToolParameters } from "@/lib/governed-tool-audit-parameters";
import { originalToolParameters } from "@/lib/attention/coworker-envelope-decision";
import { toolTakesSecretInput } from "@/lib/proactivity/propose-interception";

export type CoworkerAuthorityInputResolver = (args: {
  execution: GovernedExecuteArgs;
  tool: ToolDefinition;
  agentGrantAllowed: boolean;
}) => Promise<CoworkerAuthorityInput>;

export type AuthorizationDecisionCreate = (
  data: Record<string, unknown>,
) => Promise<unknown>;

export type AuthorityApprovalEnvelopeCreate = (input: {
  binding: Extract<
    CoworkerAuthorityDecision,
    { outcome: "require-approval" }
  >["approvalBinding"];
  authorityDecisionId: string;
  threadId: string | null;
  explanation: string;
  /** Sizes the request's lifetime; never part of the binding (BI-0012E6CA). */
  consequence?: ApprovalClassification;
  /** Raised under a propose boundary: metadata, never part of the binding (BI-C8EC05C9). */
  proposeBoundary?: boolean;
  /** The chat message the request belongs to (BI-C8EC05C9). */
  chatMessageId?: string;
}) => Promise<{ id: string; status: string; expiresAt: Date | null }>;

export type AuthorityApprovalTaskResume = (taskRunId: string) => Promise<void>;

export type AuthorityApprovalEnvelopeFinalize = (
  envelopeId: string,
  success: boolean,
) => Promise<void>;

/** Claims the envelope by stamping `resolvedAt = reservedAt`; true when this run won. */
export type PolicyAuthorityEnvelopeReserve = (envelopeId: string, reservedAt: Date) => Promise<boolean>;

/** BI-5B34D277: hands back a reservation this run took but never spent. */
export type AuthorityApprovalReservationRelease = (envelopeId: string, reservedAt: Date) => Promise<void>;

export type PolicyAuthorityProjectionAttempt = (input: {
  execution: GovernedExecuteArgs;
  authorityInput: CoworkerAuthorityInput;
  approvalBinding: Extract<CoworkerAuthorityDecision, { outcome: "require-approval" }>["approvalBinding"];
}) => Promise<{
  outcome: "approved";
  authorityDecisionId: string;
  envelopeId: string;
  expiresAt: Date;
} | { outcome: "not-authorized"; explanation?: string }
  | {
      outcome: "denied";
      reasonCode: "policy-declined" | "policy-authorization-invalid";
      explanation: string;
    }
  | {
      outcome: "resolution-required";
      reasonCode: "dual-control-required";
      explanation: string;
    }>;

type AuthorityGateOverrides = {
  resolveCoworkerAuthorityInput?: CoworkerAuthorityInputResolver | null;
  authorizationDecisionCreate?: AuthorizationDecisionCreate | null;
  authorityApprovalEnvelopeCreate?: AuthorityApprovalEnvelopeCreate | null;
  authorityApprovalTaskResume?: AuthorityApprovalTaskResume | null;
  authorityApprovalEnvelopeFinalize?: AuthorityApprovalEnvelopeFinalize | null;
  authorityApprovalReservationRelease?: AuthorityApprovalReservationRelease | null;
  policyAuthorityProjectionAttempt?: PolicyAuthorityProjectionAttempt | null;
  policyAuthorityEnvelopeReserve?: PolicyAuthorityEnvelopeReserve | null;
  authorityExecutedOutcome?: AuthorityExecutedOutcome | null;
};

/** BI-12E5DD91: the recorded outcome of an identical call that already ran on approval. */
export type AuthorityExecutedOutcome = (
  binding: Extract<CoworkerAuthorityDecision, { outcome: "require-approval" }>["approvalBinding"],
) => Promise<{ envelopeId: string; status: "executed" | "failed"; result: unknown } | null>;

export type CoworkerToolAuthorityGateResult =
  | Exclude<ScopeReleasePreflightResult, { outcome: "reject" }>
  | { outcome: "not-admitted"; result: ToolResult }
  | {
      /** The identical call already ran once on a person's approval. */
      outcome: "settled";
      envelopeId: string;
      status: "executed" | "failed";
      result: unknown;
    }
  | {
      outcome: "allow";
      approvedEnvelopeId: string | null;
      /** The `resolvedAt` this run stamped when it reserved the approval (BI-5B34D277). */
      reservedAt: Date | null;
      authorityDecisionId: string;
    }
  | {
      outcome: "reject";
      rejection: Extract<
        GovernedExecuteRejection,
        | "precondition_denied"
        | "authority_denied"
        | "approval_required"
        | "authority_evidence_unavailable"
        | "authority_subject_not_found"
        | "authority_binding_mismatch"
        | "authority_scope_missing"
      >;
      message: string;
      authorityReason?: CoworkerAuthorityDecision["reasonCode"];
      data?: {
        approvalBinding: Extract<
          CoworkerAuthorityDecision,
          { outcome: "require-approval" }
        >["approvalBinding"];
        envelopeId: string;
        expiresAt: string | null;
      };
    };

export type DeterministicAuthorityRefusal = Extract<
  GovernedExecuteRejection,
  | "authority_subject_not_found"
  | "authority_binding_mismatch"
  | "authority_scope_missing"
>;

/**
 * Resolution errors that are an answer, not a missed check (BI-5FDE148A).
 * Anything else, including database, timeout, and connection failures, stays
 * inconclusive. Match the stable sentences the resolver throws; a generic
 * "does not exist" (a missing relation) is infrastructure and must not match.
 */
export function classifyDeterministicAuthorityRefusal(
  error: unknown,
): DeterministicAuthorityRefusal | null {
  const message = error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "";
  if (message.includes("The governed backlog item does not exist.")) {
    return "authority_subject_not_found";
  }
  if (
    message.includes("writer tool does not match")
    || message.includes("invalid immutable initiative review binding")
    || message.includes("requires an external MCP TaskRun")
    || message.includes("does not match the authenticated organization")
  ) {
    return "authority_binding_mismatch";
  }
  if (
    message.includes("missing exact authority scope")
    || message.includes("requires an authenticated organization context")
  ) {
    return "authority_scope_missing";
  }
  return null;
}

function resolutionErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return "verified authority context is unavailable";
}

let overrides: AuthorityGateOverrides = {};

export function setCoworkerToolAuthorityOverridesForTests(
  next: AuthorityGateOverrides,
): void {
  if ("resolveCoworkerAuthorityInput" in next) {
    overrides.resolveCoworkerAuthorityInput =
      next.resolveCoworkerAuthorityInput ?? null;
  }
  if ("authorizationDecisionCreate" in next) {
    overrides.authorizationDecisionCreate =
      next.authorizationDecisionCreate ?? null;
  }
  if ("authorityApprovalEnvelopeCreate" in next) {
    overrides.authorityApprovalEnvelopeCreate =
      next.authorityApprovalEnvelopeCreate ?? null;
  }
  if ("authorityApprovalTaskResume" in next) {
    overrides.authorityApprovalTaskResume =
      next.authorityApprovalTaskResume ?? null;
  }
  if ("authorityApprovalEnvelopeFinalize" in next) {
    overrides.authorityApprovalEnvelopeFinalize =
      next.authorityApprovalEnvelopeFinalize ?? null;
  }
  if ("authorityApprovalReservationRelease" in next) {
    overrides.authorityApprovalReservationRelease = next.authorityApprovalReservationRelease ?? null;
  }
  if ("policyAuthorityProjectionAttempt" in next) {
    overrides.policyAuthorityProjectionAttempt = next.policyAuthorityProjectionAttempt ?? null;
  }
  if ("policyAuthorityEnvelopeReserve" in next) {
    overrides.policyAuthorityEnvelopeReserve = next.policyAuthorityEnvelopeReserve ?? null;
  }
  if ("authorityExecutedOutcome" in next) {
    overrides.authorityExecutedOutcome = next.authorityExecutedOutcome ?? null;
  }
}

async function executedOutcome(
  binding: Parameters<AuthorityExecutedOutcome>[0],
): Promise<{ envelopeId: string; status: "executed" | "failed"; result: unknown } | null> {
  if (overrides.authorityExecutedOutcome) return overrides.authorityExecutedOutcome(binding);
  const { findExecutedAuthorityOutcome } = await import("@/lib/coworker/authority-approval-envelope");
  return findExecutedAuthorityOutcome(binding);
}

async function attemptPolicyAuthorityProjection(input: Parameters<PolicyAuthorityProjectionAttempt>[0]) {
  const projector = overrides.policyAuthorityProjectionAttempt
    ?? (await import("./resolve-policy-action-authority")).resolveAndPersistPolicyActionAuthority;
  return projector(input);
}

/**
 * Claim an approved envelope for exactly one run: a compare-and-set on
 * `resolvedAt`. Every approved run reserves (BI-12E5DD91), not only
 * policy-derived ones, because a person's approval can now be spent by the
 * platform's own replay and by a client retry at the same moment.
 */
async function reserveApprovedEnvelope(envelopeId: string, reservedAt: Date): Promise<boolean> {
  if (overrides.policyAuthorityEnvelopeReserve) {
    return overrides.policyAuthorityEnvelopeReserve(envelopeId, reservedAt);
  }
  const result = await prisma.coworkerActionEnvelope.updateMany({
    where: { id: envelopeId, status: "approved", resolvedAt: null },
    data: { resolvedAt: reservedAt },
  });
  return result.count === 1;
}

async function resolveAuthorityInput(
  execution: GovernedExecuteArgs,
  tool: ToolDefinition,
  agentGrantAllowed: boolean,
): Promise<CoworkerAuthorityInput> {
  const resolver = overrides.resolveCoworkerAuthorityInput
    ?? (await import("./resolve-coworker-tool-authority"))
      .resolveCoworkerToolAuthorityInput;
  const resolved = await resolver({ execution, tool, agentGrantAllowed });
  return {
    ...resolved,
    action: {
      ...resolved.action,
      agentGrantAllowed,
    },
    rawParams: execution.rawParams,
  };
}

async function writeAuthorizationDecision(
  input: CoworkerAuthorityInput,
  decision: CoworkerAuthorityDecision,
  execution: GovernedExecuteArgs,
): Promise<string | null> {
  const subject = input.subject
    ? `${input.subject.kind}:${input.subject.id}`
    : null;
  const row = {
    decisionId: `AUTH-${randomUUID()}`,
    actorType: "ai-coworker",
    actorRef:
      input.authContext.actingAgentId
      ?? execution.context?.agentId
      ?? "unknown",
    humanContextRef:
      input.authContext.actingHumanUserId ?? execution.userId,
    agentContextRef:
      input.authContext.actingAgentId ?? execution.context?.agentId ?? null,
    delegationGrantId: null,
    // `organizationId` is a tenant Organization FK. Platform-scoped initiatives
    // deliberately use the in-memory `platform` authority sentinel, but that
    // sentinel is not (and must never become) a synthetic tenant row.
    organizationId: input.organizationId === "platform"
      ? null
      : input.organizationId ?? null,
    purposeOfUse: execution.context?.workCase?.action ?? "tool-execution",
    policyVersion: input.dataPolicy.decisionVersionIds?.join(",") || null,
    actionKey: execution.toolName,
    objectRef: subject,
    decision: decision.outcome,
    rationale: {
      reasonCode: decision.reasonCode,
      nextAction: decision.nextAction,
      chainId: input.delegation?.chainId ?? null,
      taskRunId:
        input.task?.taskRunId ?? execution.context?.taskRunId ?? null,
      subjectKind: input.subject?.kind ?? null,
      authorityOrganizationScope: input.organizationId ?? null,
      ...(input.authorResearchBinding ? {
        authorResearchBinding: input.authorResearchBinding,
        artifactFingerprint: buildCoworkerApprovalBinding(input).inputFingerprint,
        expiresAt: (input.approval?.expiresAt ?? new Date(Date.now() + 60_000)).toISOString(),
      } : {}),
      ...(input.action.consequenceRefinement
        ? { consequenceRefinement: input.action.consequenceRefinement }
        : {}),
      // BI-12E5DD91: which escalation branch decided, so "why did this need a
      // person?" is answerable from the record instead of re-derived.
      ...("escalation" in decision && decision.escalation
        ? {
            escalationReason: decision.escalation.reasonCode,
            escalationSteering: decision.escalation.steering,
            damaging: decision.escalation.damaging,
            ...(decision.escalation.reasonCode === "steered-by-standing-ruling" && input.standingRulingEnvelopeId
              ? { standingRulingEnvelopeId: input.standingRulingEnvelopeId }
              : {}),
          }
        : {}),
    },
    // The OAuth consent this call ran under, when it ran under one.
    authorityBindingId:
      execution.context?.connectionDelegation?.authorityBindingId ?? null,
    endpointUsed: execution.source,
    mode: input.action.executionMode,
    routeContext: input.action.routeContext,
    sensitivityLevel: input.dataPolicy.sensitivity,
    sensitivityOverride: false,
  };
  try {
    if (overrides.authorizationDecisionCreate) {
      await overrides.authorizationDecisionCreate(row);
    } else {
      await prisma.authorizationDecisionLog.create({ data: row });
    }
    return row.decisionId;
  } catch (error) {
    console.error(
      "[governed-execute] authority decision write failed tool=%s source=%s: %s",
      JSON.stringify(execution.toolName),
      JSON.stringify(execution.source),
      error instanceof Error
        ? JSON.stringify(error.message)
        : JSON.stringify(String(error)),
    );
    return null;
  }
}

/**
 * The envelope's stored reason. When the call says in plain words what will
 * happen (BI-88D51B8F), that leads; then the rule and the branch that decided it.
 */
export function approvalExplanation(
  decision: Extract<CoworkerAuthorityDecision, { outcome: "require-approval" }>,
  approverSummary?: string,
): string {
  const why = decision.escalation
    ? escalationReasonSentence(decision.escalation.reasonCode)
    : null;
  const rule = why ? `${decision.explanation} ${why}` : decision.explanation;
  return approverSummary?.trim() ? `${approverSummary.trim()} ${rule}` : rule;
}

async function ensureApproval(
  input: Parameters<AuthorityApprovalEnvelopeCreate>[0],
): Promise<Awaited<ReturnType<AuthorityApprovalEnvelopeCreate>>> {
  if (overrides.authorityApprovalEnvelopeCreate) {
    return overrides.authorityApprovalEnvelopeCreate(input);
  }
  const { ensureAuthorityApprovalEnvelope } = await import(
    "@/lib/coworker/authority-approval-envelope"
  );
  return ensureAuthorityApprovalEnvelope(input);
}

class ReviewResumeRefusal extends Error {
  constructor(message: string, readonly settled: boolean) { super(message); }
}

async function resumeApprovedTask(taskRunId: string, execution: GovernedExecuteArgs): Promise<void> {
  assertReassessmentOwnerSupport("approval", 2);
  if (overrides.authorityApprovalTaskResume) {
    await overrides.authorityApprovalTaskResume(taskRunId);
    return;
  }
  const task = await prisma.taskRun.findUnique({ where: { taskRunId }, select: {
    status: true, updatedAt: true, progressPayload: true, a2aMetadata: true,
  } });
  if (task && isBoundReviewTask(task.a2aMetadata)) {
    const { reviewRecoveryToolRefusal } = await import("@/lib/mcp-task-review-recovery");
    const refusal = await reviewRecoveryToolRefusal({ taskRunId, userId: execution.userId,
      apiTokenId: execution.context?.apiTokenId, actingAgentId: execution.context?.agentId,
      executionFence: execution.context?.taskExecutionFence, phase: "approval-resume" });
    if (refusal) throw new ReviewResumeRefusal(refusal.message, refusal.error !== "review_execution_authority_unavailable");
    if (!await reserveTaskRunGenerationWorking({ taskRunId, expectedStatus: task.status,
      updatedAt: task.updatedAt, progressPayload: (task.progressPayload ?? {}) as Prisma.InputJsonValue })) {
      throw new ReviewResumeRefusal("The approved review generation changed before resuming.", true);
    }
    return;
  }
  const { resumeAuthorityApprovalTask } = await import(
    "@/lib/coworker/authority-approval-envelope"
  );
  await resumeAuthorityApprovalTask(taskRunId);
}

export async function finalizeCoworkerAuthorityApproval(
  envelopeId: string,
  success: boolean,
): Promise<void> {
  if (overrides.authorityApprovalEnvelopeFinalize) {
    await overrides.authorityApprovalEnvelopeFinalize(envelopeId, success);
    return;
  }
  const { finalizeAuthorityApprovalEnvelope } = await import(
    "@/lib/coworker/authority-approval-envelope"
  );
  await finalizeAuthorityApprovalEnvelope(envelopeId, success);
}

/**
 * BI-5B34D277: return an unspent reservation, so a refusal that reached no
 * verdict does not strand the person's approval until it expires.
 */
export async function releaseCoworkerAuthorityReservation(
  envelopeId: string,
  reservedAt: Date,
): Promise<void> {
  if (overrides.authorityApprovalReservationRelease) {
    await overrides.authorityApprovalReservationRelease(envelopeId, reservedAt);
    return;
  }
  const { releaseAuthorityApprovalReservation } = await import(
    "@/lib/coworker/authority-approval-envelope"
  );
  await releaseAuthorityApprovalReservation(envelopeId, reservedAt);
}

/** The reason a supplied approvalBrief cannot be admitted, or null (absent or usable). */
function admittedApprovalBriefProblem(rawParams: unknown): string | null {
  if (!rawParams || typeof rawParams !== "object") return null;
  const brief = (rawParams as Record<string, unknown>)[APPROVAL_BRIEF_PARAM];
  return brief === undefined || brief === null ? null : approvalBriefProblem(brief);
}

export async function enforceCoworkerToolAuthority(
  execution: GovernedExecuteArgs,
  tool: ToolDefinition,
  agentGrantAllowed: boolean,
): Promise<CoworkerToolAuthorityGateResult> {
  // BI-713DF34D: a plain-words brief for the person who must answer is
  // admitted with the call or not at all, before any approval request exists.
  const briefProblem = admittedApprovalBriefProblem(execution.rawParams);
  if (briefProblem) {
    return { outcome: "not-admitted", result: { success: false, error: "invalid_params", message: briefProblem } };
  }
  let input: CoworkerAuthorityInput;
  try {
    input = await resolveAuthorityInput(execution, tool, agentGrantAllowed);
  } catch (error) {
    const message = resolutionErrorMessage(error);
    const refusal = classifyDeterministicAuthorityRefusal(error);
    console.error(
      "[governed-execute] authority context %s tool=%s source=%s: %s",
      refusal ? "refused" : "unavailable",
      JSON.stringify(execution.toolName),
      JSON.stringify(execution.source),
      JSON.stringify(message),
    );
    if (refusal) {
      return { outcome: "reject", rejection: refusal, message };
    }
    return {
      outcome: "reject",
      rejection: "authority_evidence_unavailable",
      message,
    };
  }

  let decision = evaluateCoworkerAuthority(input);
  if (decision.outcome === "require-approval" && !input.approval
    && execution.context?.approvalCompletion !== "platform"
    && execution.context?.allowApprovalRequest !== false
    && execution.toolName === "request_self_upgrade") {
    const { preflightUnadmittedUpgrade } = await import("@/lib/self-upgrade/request-approval-preflight");
    const result = await preflightUnadmittedUpgrade(execution, decision.approvalBinding);
    if (result) return { outcome: "not-admitted", result };
  }
  if (decision.outcome !== "deny" && ["release_workroom_scope", "release_capsule_scope"].includes(execution.toolName)) {
    const { preflightOriginalScopeRelease } = await import("@/lib/work-capsules/scope-release-preflight");
    const precondition = await preflightOriginalScopeRelease(execution,
      () => executedOutcome(buildCoworkerApprovalBinding(input)));
    if (precondition) return precondition;
  }
  let projectedDecisionId: string | null = null;
  if (decision.outcome === "require-approval") {
    const projected = await attemptPolicyAuthorityProjection({
      execution,
      authorityInput: input,
      approvalBinding: decision.approvalBinding,
    });
    if (projected.outcome === "approved") {
      input = {
        ...input,
        approval: {
          envelopeId: projected.envelopeId,
          status: "approved",
          expiresAt: projected.expiresAt,
          binding: decision.approvalBinding,
        },
      };
      decision = evaluateCoworkerAuthority(input);
      projectedDecisionId = projected.authorityDecisionId;
    } else if (projected.outcome === "denied") {
      decision = {
        outcome: "deny",
        reasonCode: projected.reasonCode,
        explanation: projected.explanation,
        nextAction: "request-authority",
      };
    } else if (projected.outcome === "resolution-required") {
      decision = {
        outcome: "deny",
        reasonCode: projected.reasonCode,
        explanation: projected.explanation,
        nextAction: "request-authority",
      };
    } else if (projected.explanation) {
      decision = {
        ...decision,
        explanation: projected.explanation,
      };
    }
  }
  if (decision.outcome === "require-approval") {
    // An already settled exact call remains its recorded outcome. A new
    // platform request must survive the same audit round trip as its runner.
    const settled = await executedOutcome(decision.approvalBinding).catch(() => null);
    if (settled) return { outcome: "settled", ...settled };
    if (execution.context?.approvalCompletion === "platform") {
      const retained = retainedGovernedToolParameters({ tool, rawParams: execution.rawParams }, deriveToolAuditClass(tool));
      if (toolTakesSecretInput(tool) || retained === null
        || fingerprintCoworkerInput(originalToolParameters(retained) ?? {}, input.authorResearchBinding) !== decision.approvalBinding.inputFingerprint) {
        decision = { outcome: "deny", reasonCode: "approval-binding-mismatch", nextAction: "request-authority",
          explanation: "This call cannot preserve its exact arguments for delayed approval. No approval request was created; the owner must use an authorized direct action." };
      }
    }
  }
  const decisionId = projectedDecisionId ?? await writeAuthorizationDecision(
    input,
    decision,
    execution,
  );
  if (!decisionId) {
    return {
      outcome: "reject",
      rejection: "authority_evidence_unavailable",
      message: "authority evidence could not be recorded",
    };
  }

  if (decision.outcome === "deny") {
    return {
      outcome: "reject",
      rejection: "authority_denied",
      message: decision.explanation,
      authorityReason: decision.reasonCode,
    };
  }

  if (decision.outcome === "require-approval") {
    if (execution.context?.allowApprovalRequest === false) return {
      outcome: "reject", rejection: "authority_denied",
      message: "Scheduled stage authority was withheld. No new approval request was created; reconcile the dispatch or use its existing exact authorization.",
    };
    try {
      const envelope = await ensureApproval({
        binding: decision.approvalBinding,
        authorityDecisionId: decisionId,
        threadId: execution.context?.threadId ?? null,
        explanation: approvalExplanation(decision, input.action.consequenceRefinement?.approverSummary),
        // The call's resolved consequence sizes how long the person has to
        // answer: outward stays short, everything else waits for them.
        ...(input.action.consequence !== undefined ? { consequence: input.action.consequence } : {}),
        // Server-set context only (BI-C8EC05C9); absent for every existing caller.
        ...(execution.context?.proposeBoundary === true ? { proposeBoundary: true } : {}),
        ...(execution.context?.chatMessageId ? { chatMessageId: execution.context.chatMessageId } : {}),
      });
      return {
        outcome: "reject",
        rejection: "approval_required",
        message: decision.explanation,
        authorityReason: decision.reasonCode,
        data: {
          approvalBinding: decision.approvalBinding,
          envelopeId: envelope.id,
          expiresAt: envelope.expiresAt?.toISOString() ?? null,
        },
      };
    } catch (error) {
      console.error(
        "[governed-execute] approval envelope unavailable tool=%s source=%s: %s",
        JSON.stringify(execution.toolName),
        JSON.stringify(execution.source),
        error instanceof Error
          ? JSON.stringify(error.message)
          : JSON.stringify(String(error)),
      );
      return {
        outcome: "reject",
        rejection: "authority_evidence_unavailable",
        message: "approval evidence could not be recorded",
      };
    }
  }

  if (input.steering === "scheduled-mandate" && execution.toolName === "record_workroom_evidence") {
    const settled = await executedOutcome(buildCoworkerApprovalBinding(input)).catch(() => undefined);
    if (settled === undefined) return { outcome: "reject", rejection: "authority_evidence_unavailable", message: "The existing evidence approval outcome could not be read." };
    if (settled) return { outcome: "settled", ...settled };
  }
  const approvedEnvelopeId = input.approval?.envelopeId ?? null;
  const reservedAt = approvedEnvelopeId ? new Date() : null;
  if (approvedEnvelopeId && reservedAt && !await reserveApprovedEnvelope(approvedEnvelopeId, reservedAt)) {
    // BI-5B34D277: the run that holds it may already have settled it; its
    // recorded outcome is the answer, not "already used".
    const binding = input.approval?.binding;
    const settled = binding ? await executedOutcome(binding).catch(() => null) : null;
    if (settled) return { outcome: "settled", ...settled };
    return {
      outcome: "reject",
      rejection: "authority_evidence_unavailable",
      message: projectedDecisionId
        ? "the policy-derived single-use authorization was already consumed"
        : "the approval was already used by another run of this exact request",
    };
  }
  // A propose-boundary request never paused its TaskRun, so there is nothing
  // to resume, and resuming would flip a finished run back to working.
  if (approvedEnvelopeId && reservedAt && input.task?.taskRunId && input.approval?.proposeBoundary !== true) {
    try {
      await resumeApprovedTask(input.task.taskRunId, execution);
    } catch (error) {
      if (error instanceof ReviewResumeRefusal && error.settled) {
        await finalizeCoworkerAuthorityApproval(approvedEnvelopeId, false);
        return { outcome: "reject", rejection: "authority_denied", message: error.message };
      }
      // Nothing ran and nothing was decided: give the approval back (BI-5B34D277).
      await releaseCoworkerAuthorityReservation(approvedEnvelopeId, reservedAt).catch((releaseError) => {
        console.error(
          "[governed-execute] approval reservation release failed envelope=%s: %s",
          JSON.stringify(approvedEnvelopeId),
          releaseError instanceof Error ? JSON.stringify(releaseError.message) : JSON.stringify(String(releaseError)),
        );
      });
      console.error(
        "[governed-execute] approved task resume failed task=%s tool=%s: %s",
        JSON.stringify(input.task.taskRunId),
        JSON.stringify(execution.toolName),
        error instanceof Error
          ? JSON.stringify(error.message)
          : JSON.stringify(String(error)),
      );
      return {
        outcome: "reject",
        rejection: "authority_evidence_unavailable",
        message: "the approved task could not be resumed",
      };
    }
  }

  return { outcome: "allow", approvedEnvelopeId, reservedAt, authorityDecisionId: decisionId };
}
