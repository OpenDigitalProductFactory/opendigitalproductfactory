// Pseudo-User Contract (spec §6.4) — Prisma-bound envelope actions.
// Wraps the pure state machine (envelope-state-machine.ts) with the
// minimum DB I/O needed by the chat handler, the API routes, and the
// future screen_propose_action / screen_dispatch_action handlers.
//
// Each action:
//   1. Loads the current envelope row by id.
//   2. Validates the transition via the state machine.
//   3. Writes the new status (plus side fields — resolvedAt, link to
//      the resulting ToolExecution row when relevant).
//   4. Returns a discriminated union so callers can render a clear
//      success or refusal without exception handling.
//
// Decision races are covered in envelope-actions.expiry.test.ts; the pure
// state-machine layer is covered in envelope-state-machine.test.ts.
//
// BI-0F9C291C / EP-COWORKER-INTERACTIVITY.

import { prisma, type Prisma } from "@dpf/db";
import { createAuthorizationDecisionLog } from "@/lib/governance-data";
import { isRecord } from "@/lib/shared/coerce";
import { getErrorMessage } from "@/lib/shared/get-error-message";
import { humanApprovalMarker } from "./human-approved-execution";
import { approvalActionPolicy } from "./approval-action-policy";
import { labelOnBehalfDecision, readOnBehalfDecision, type OnBehalfDecision } from "./on-behalf-decision";
import {
  buildStandingRuling,
  standingRulingEligibility,
  standingRulingRefusalText,
  type StandingRuling,
} from "./standing-ruling-policy";

import {
  describeTransitionError,
  isEnvelopeStatus,
  transitionOnApprove,
  transitionOnCancel,
  transitionOnDeny,
  transitionOnExecutionFailure,
  transitionOnExecutionSuccess,
  type EnvelopeStatus,
} from "./envelope-state-machine";

export interface EnvelopeRow {
  id: string;
  coworkerAgentId: string;
  delegatingUserId: string;
  threadId: string;
  chatMessageId: string | null;
  manifestActionId: string;
  argsJson: unknown;
  approvalBindingFingerprint?: string | null;
  inputFingerprint?: string | null;
  authorityDecisionId?: string | null;
  rationale: string;
  status: EnvelopeStatus;
  createdAt: Date;
  resolvedAt: Date | null;
  expiresAt?: Date | null;
}

// Deliberately NOT lib/shared/action-result's ActionResult: this is an HTTP
// refusal contract (structured reason + status for the API routes), renamed so
// the generic name has exactly one home (BI-1CED89B9, Simplify & Strengthen W6).
export type EnvelopeActionResult<T = EnvelopeRow> =
  | { ok: true; envelope: T; standing?: StandingRulingOutcome }
  | { ok: false; reason: string; httpStatus: number };

/** Common load + validate prelude. Returns the row in a known-good shape
 *  (with `status` typed as EnvelopeStatus) or a structured refusal. */
async function loadEnvelope(envelopeId: string): Promise<EnvelopeActionResult<EnvelopeRow>> {
  const row = await prisma.coworkerActionEnvelope.findUnique({ where: { id: envelopeId } });
  if (!row) {
    return { ok: false, reason: `Envelope ${envelopeId} not found.`, httpStatus: 404 };
  }
  if (!isEnvelopeStatus(row.status)) {
    return {
      ok: false,
      reason: `Envelope ${envelopeId} has an unrecognised status: ${JSON.stringify(row.status)}.`,
      httpStatus: 500,
    };
  }
  return { ok: true, envelope: row as EnvelopeRow };
}

/** Verify the calling user matches the envelope's delegating user. Coworker
 *  actions only ever resolve on behalf of the user who initiated the
 *  chat turn that produced the proposal. */
function assertCallerIsDelegate(envelope: EnvelopeRow, callerUserId: string): EnvelopeActionResult<EnvelopeRow> {
  if (envelope.delegatingUserId !== callerUserId) {
    return {
      ok: false,
      reason: `User ${callerUserId} cannot act on envelope ${envelope.id} — delegating user is ${envelope.delegatingUserId}.`,
      httpStatus: 403,
    };
  }
  return { ok: true, envelope };
}

// ─── Deciding on someone's behalf (BI-7BCC87BB, plan B8, AC-OVERRIDE) ──────────
//
// The founder's answer to waiver W6: the person whose authority is lent (for a
// scheduled task, its owner) is the primary approver, and an admin can decide
// in their place — when that person has left, or cannot sign in — with a reason.
// "Admin" is the capability the user-management surface checks (manage_users,
// lib/actions/users.ts); the route resolves it from the session and passes it
// in. The request keeps its delegating user: the approved call still runs with
// that person's authority, re-checked by the monitor (spec D4). Nothing is
// reassigned (BI-D9562C1D's WWMD answer, no reassignment, stands); the
// override is a recorded decision, not a transfer.

/** What the caller asked for when deciding someone else's request. */
export type OnBehalfDecisionRequest = { reason: string; callerIsAdmin: boolean };

export { readOnBehalfDecision, type OnBehalfDecision } from "./on-behalf-decision";

/** The on-behalf record with each person named by their sign-in email, for the card. */
export async function describeOnBehalfDecision(argsJson: unknown): Promise<OnBehalfDecision | null> {
  const decision = readOnBehalfDecision(argsJson);
  if (!decision) return null;
  const users = await prisma.user.findMany({
    where: { id: { in: [decision.by, decision.onBehalfOf] } },
    select: { id: true, email: true },
  }).catch(() => [] as Array<{ id: string; email: string }>);
  return labelOnBehalfDecision(decision, new Map(users.map((user) => [user.id, user.email])));
}

/** The bound authority envelope's metadata, or null for a screen-action envelope (verbatim args). */
function boundAuthorityArgs(envelope: EnvelopeRow): Record<string, unknown> | null {
  return envelope.approvalBindingFingerprint
    && isRecord(envelope.argsJson) && isRecord(envelope.argsJson.approvalBinding)
    ? envelope.argsJson : null;
}

/**
 * Who may decide: the delegate, unchanged; otherwise an admin with a non-empty
 * reason, on a bound authority envelope only. Returns the cleaned reason when
 * this is an on-behalf decision, null when it is the delegate's own.
 */
function authorizeDecider(
  envelope: EnvelopeRow,
  callerUserId: string,
  onBehalf: OnBehalfDecisionRequest | undefined,
): { refusal: Extract<EnvelopeActionResult, { ok: false }> } | { refusal: null; reason: string | null } {
  if (envelope.delegatingUserId === callerUserId) return { refusal: null, reason: null };
  const notDelegate = assertCallerIsDelegate(envelope, callerUserId);
  if (!onBehalf?.callerIsAdmin) return { refusal: notDelegate as Extract<EnvelopeActionResult, { ok: false }> };
  const reason = onBehalf.reason.trim();
  if (!reason) {
    return { refusal: { ok: false, reason: "Deciding someone else's request needs a reason, which is recorded with the decision.", httpStatus: 400 } };
  }
  if (!boundAuthorityArgs(envelope)) {
    return { refusal: { ok: false, reason: "Only the person who was asked can decide this request.", httpStatus: 409 } };
  }
  return { refusal: null, reason };
}

/**
 * The audit row follows a decision that has already committed, and the
 * decision itself carries who, for whom and why on the envelope. A failed audit
 * write is logged, never thrown: throwing here would fail the approve route
 * before the approved call runs and strand an approved request.
 */
async function auditOnBehalf(envelope: EnvelopeRow, by: string, reason: string, verb: "approve" | "decline"): Promise<void> {
  try {
    await createAuthorizationDecisionLog({
      actorType: "user",
      actorRef: by,
      humanContextRef: envelope.delegatingUserId,
      actionKey: `coworker_envelope.${verb}_on_behalf`,
      objectRef: envelope.id,
      decision: "allow",
      rationale: {
        by, onBehalfOf: envelope.delegatingUserId, reason,
        toolName: envelope.manifestActionId, coworkerAgentId: envelope.coworkerAgentId,
      },
    });
  } catch (err) {
    const message = getErrorMessage(err);
    console.error(`[envelope-actions] on-behalf audit not written: envelope=${JSON.stringify(envelope.id)} verb=${JSON.stringify(verb)} error=${JSON.stringify(message)}`);
  }
}

/**
 * A decision that arrives after the window closed settles the request as
 * `expired` instead of approving or declining it (BI-12E5DD91, BI-78D3CF1E).
 * The periodic sweep does the same later; doing it here means a stale card
 * can never approve a lapsed request, and the person sees why.
 */
async function refuseIfLapsed(envelope: EnvelopeRow): Promise<EnvelopeActionResult<EnvelopeRow> | null> {
  if (!envelope.expiresAt || envelope.expiresAt.getTime() > Date.now()) return null;
  const decisionOnly = approvalActionPolicy(envelope.manifestActionId)?.decision === "owner-one-time";
  // For a decision-only rehearsal the stored cutoff dates the decision,
  // not its separately revocable permit. Do not overwrite an owner decision.
  if (decisionOnly && envelope.status !== "proposed") return null;
  if (envelope.status === "proposed" || envelope.status === "approved") {
    await prisma.coworkerActionEnvelope.updateMany({
      where: { id: envelope.id, status: { in: decisionOnly ? ["proposed"] : ["proposed", "approved"] }, resolvedAt: null },
      data: { status: "expired", resolvedAt: new Date() },
    });
  }
  return {
    ok: false,
    reason: decisionOnly
      ? "This rehearsal attempt expired and cannot be reopened."
      : "This request's decision window closed before it was answered, so it has expired. Your coworker can ask again.",
    httpStatus: 409,
  };
}

// ─── Verbs ───────────────────────────────────────────────────────────────────

/** A decision may only replace the unresolved snapshot the caller validated.
 * Execution reserves an approved envelope by setting resolvedAt, so even a
 * cancellation must lose to a reservation without changing the audit row. */
async function writeDecision(
  envelope: EnvelopeRow,
  data: { status: "approved" | "declined" | "cancelled"; resolvedAt?: Date; argsJson?: Prisma.InputJsonObject },
  boundTx?: Prisma.TransactionClient,
): Promise<EnvelopeActionResult<EnvelopeRow>> {
  const claimed = await (boundTx ?? prisma).coworkerActionEnvelope.updateMany({
    where: {
      id: envelope.id, status: envelope.status, resolvedAt: null,
      ...(boundTx ? { manifestActionId: envelope.manifestActionId, authorityDecisionId: envelope.authorityDecisionId,
        inputFingerprint: envelope.inputFingerprint, approvalBindingFingerprint: envelope.approvalBindingFingerprint,
        delegatingUserId: envelope.delegatingUserId, coworkerAgentId: envelope.coworkerAgentId, expiresAt: envelope.expiresAt,
        argsJson: { equals: envelope.argsJson as Prisma.InputJsonObject } } : {}),
      // The decision window may close after refuseIfLapsed reads it. A
      // cancellation can still stop unreserved work after the window closes.
      ...(data.status === "cancelled" ? {} : {
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(Date.now()) } }],
      }),
    },
    data,
  });
  if (claimed.count !== 1) {
    return { ok: false, reason: "This request was already decided, expired, or execution has started.", httpStatus: 409 };
  }
  return { ok: true, envelope: { ...envelope, ...data } };
}

/** BI-E5631708: what became of a request to make this approval standing. */
export type StandingRulingOutcome =
  | { recorded: true; ruling: StandingRuling }
  | { recorded: false; reason: string; message: string };

/** The owner asked for a standing ruling: is it allowed, and what is stored? */
async function standingRulingFor(
  envelope: EnvelopeRow,
  callerUserId: string,
  onBehalf: boolean,
): Promise<StandingRulingOutcome> {
  if (!boundAuthorityArgs(envelope)) {
    return { recorded: false, reason: "not-an-authority-request", message: standingRulingRefusalText("not-an-authority-request") };
  }
  const log = envelope.authorityDecisionId
    ? await prisma.authorizationDecisionLog.findUnique({
        where: { decisionId: envelope.authorityDecisionId },
        select: { rationale: true },
      }).catch(() => null)
    : null;
  const eligibility = standingRulingEligibility({
    envelope,
    decisionRationale: log?.rationale ?? null,
    onBehalf,
  });
  if (!eligibility.eligible) {
    return { recorded: false, reason: eligibility.reason, message: standingRulingRefusalText(eligibility.reason) };
  }
  return { recorded: true, ruling: buildStandingRuling(eligibility.actionClass, callerUserId, new Date()) };
}

/** User-side approve: proposed → approved. The actual underlying-tool
 *  execution happens in a follow-on call (markExecutedOnSuccess /
 *  markFailedOnExecutionError); they're split so the approval audit row
 *  lands before the side effect runs and the side-effect outcome is
 *  recorded against the same envelope. */
export async function approveEnvelope(
  envelopeId: string,
  callerUserId: string,
  onBehalf?: OnBehalfDecisionRequest,
  options?: { makeStanding?: boolean },
): Promise<EnvelopeActionResult<EnvelopeRow>> {
  const load = await loadEnvelope(envelopeId);
  if (!load.ok) return load;
  const action = approvalActionPolicy(load.envelope.manifestActionId);
  if (action?.decision === "owner-one-time" && (onBehalf || options?.makeStanding)) {
    return { ok: false, reason: "This request requires its owner's exact one-time approval.", httpStatus: 409 };
  }
  const authz = authorizeDecider(load.envelope, callerUserId, onBehalf);
  if (authz.refusal) return authz.refusal;
  const lapsed = await refuseIfLapsed(load.envelope);
  if (lapsed) return lapsed;
  // BI-E5631708: an owner's "don't ask again" rides on the same write as the
  // approval, so a ruling never exists without the approval it came from.
  const standing = options?.makeStanding === true
    ? await standingRulingFor(load.envelope, callerUserId, authz.reason !== null)
    : undefined;

  const transition = transitionOnApprove(load.envelope.status);
  if (!transition.ok) {
    return {
      ok: false,
      reason: describeTransitionError(transition) ?? "Transition refused.",
      httpStatus: 409,
    };
  }

  // Bound authority envelopes store metadata, not executable arguments. Screen
  // action envelopes replay argsJson verbatim, so never add metadata to them.
  const boundArgs = boundAuthorityArgs(load.envelope);
  const decisionData = () => {
    const marker = humanApprovalMarker(callerUserId);
    return {
      status: "approved" as const,
      // BI-E6E2E704: distinguish an authenticated person's decision from a
      // policy-projected envelope. Preserve the existing exact-call binding.
      // BI-7BCC87BB: an on-behalf approval names the admin, the owner and why.
      ...(boundArgs ? { argsJson: {
        ...boundArgs,
        humanApproval: authz.reason
          ? { ...marker, by: callerUserId, onBehalfOf: load.envelope.delegatingUserId, reason: authz.reason }
          : marker,
        ...(standing?.recorded ? { standingRuling: standing.ruling } : {}),
      } as Prisma.InputJsonObject } : {}),
    };
  };
  // Approving does NOT mark the waiting task working here, and must not.
  // Marking it working at approval time makes the resume's CAS on
  // `status: "input-required"` unmatchable and the approval unusable — #4796
  // did exactly that and was reverted. The approve route instead runs the
  // resume itself (approved-task-run.ts, BI-9FD11E5E), taking that same CAS, so
  // it and a client replay of the immutable packet cannot both run the writer.
  // If an approval appears not to take effect, check the envelope's
  // `expiresAt` first: outward requests close after 15 minutes, everything
  // else after seven days (approval-lifetime.ts, BI-0012E6CA), and execution
  // re-checks freshness against the call's current classification.
  const decided = action
    ? await action.commitDecision(load.envelope, callerUserId, tx => writeDecision(load.envelope, decisionData(), tx)).catch(() => null)
    : await writeDecision(load.envelope, decisionData());
  if (!decided) return { ok: false, reason: "This rehearsal needs a current independent platform approver and its original pins. Check the saved decision before retrying.", httpStatus: 403 };
  if (decided.ok && authz.reason) await auditOnBehalf(load.envelope, callerUserId, authz.reason, "approve");
  return decided.ok && standing ? { ...decided, standing } : decided;
}

/** User-side deny: proposed → declined. Terminal — the envelope cannot
 *  be reopened. (If the user wants the same action they re-prompt the
 *  coworker; this is auditable as a fresh envelope.) */
export async function denyEnvelope(
  envelopeId: string,
  callerUserId: string,
  onBehalf?: OnBehalfDecisionRequest,
): Promise<EnvelopeActionResult<EnvelopeRow>> {
  const load = await loadEnvelope(envelopeId);
  if (!load.ok) return load;
  const authz = authorizeDecider(load.envelope, callerUserId, onBehalf);
  if (authz.refusal) return authz.refusal;
  const lapsed = await refuseIfLapsed(load.envelope);
  if (lapsed) return lapsed;

  const transition = transitionOnDeny(load.envelope.status);
  if (!transition.ok) {
    return {
      ok: false,
      reason: describeTransitionError(transition) ?? "Transition refused.",
      httpStatus: 409,
    };
  }

  const declinedOnBehalf = authz.reason ? {
    argsJson: {
      ...boundAuthorityArgs(load.envelope),
      humanDecline: { by: callerUserId, onBehalfOf: load.envelope.delegatingUserId, reason: authz.reason, declinedAt: new Date().toISOString() },
    } as Prisma.InputJsonObject,
  } : {};
  const decided = await writeDecision(load.envelope, { status: "declined", resolvedAt: new Date(), ...declinedOnBehalf });
  if (decided.ok && authz.reason) await auditOnBehalf(load.envelope, callerUserId, authz.reason, "decline");
  return decided;
}

/** Cancellation: either status (proposed | approved) → cancelled. Used
 *  by the chat handler when the user navigates away or the turn ends
 *  with an envelope still in flight. */
export async function cancelEnvelope(
  envelopeId: string,
  callerUserId: string,
): Promise<EnvelopeActionResult<EnvelopeRow>> {
  const load = await loadEnvelope(envelopeId);
  if (!load.ok) return load;
  const authz = assertCallerIsDelegate(load.envelope, callerUserId);
  if (!authz.ok) return authz;

  const transition = transitionOnCancel(load.envelope.status);
  if (!transition.ok) {
    return {
      ok: false,
      reason: describeTransitionError(transition) ?? "Transition refused.",
      httpStatus: 409,
    };
  }

  return writeDecision(load.envelope, { status: "cancelled", resolvedAt: new Date() });
}

/** Side-effect-side finalisers. Called by the dispatcher after the
 *  underlying tool runs. The dispatcher itself owns the executeTool
 *  call; these helpers only record the outcome against the envelope.
 *  Status flow: approved → executed (on success) or approved → failed
 *  (on error). Both are terminal. */
export async function markEnvelopeExecuted(envelopeId: string): Promise<EnvelopeActionResult<EnvelopeRow>> {
  const load = await loadEnvelope(envelopeId);
  if (!load.ok) return load;

  const transition = transitionOnExecutionSuccess(load.envelope.status);
  if (!transition.ok) {
    return {
      ok: false,
      reason: describeTransitionError(transition) ?? "Transition refused.",
      httpStatus: 409,
    };
  }

  const updated = await prisma.coworkerActionEnvelope.update({
    where: { id: envelopeId },
    data: { status: "executed", resolvedAt: new Date() },
  });
  return { ok: true, envelope: updated as EnvelopeRow };
}

export async function markEnvelopeFailed(envelopeId: string): Promise<EnvelopeActionResult<EnvelopeRow>> {
  const load = await loadEnvelope(envelopeId);
  if (!load.ok) return load;

  const transition = transitionOnExecutionFailure(load.envelope.status);
  if (!transition.ok) {
    return {
      ok: false,
      reason: describeTransitionError(transition) ?? "Transition refused.",
      httpStatus: 409,
    };
  }

  const updated = await prisma.coworkerActionEnvelope.update({
    where: { id: envelopeId },
    data: { status: "failed", resolvedAt: new Date() },
  });
  return { ok: true, envelope: updated as EnvelopeRow };
}

/** Screen person-wait is domain dispatch, not another MCP tool. Its local
 * effects allow the envelope, anchor and receipt to commit together. */
export async function dispatchWorkroomPersonWaitEnvelope(input: {
  envelopeId: string; action: import("@/lib/work-management/person-wait").PersonWaitAction;
  capsuleId: string; userId: string; agentId: string; threadId: string;
}): Promise<import("@/lib/mcp-tool-types").ToolResult> {
  const { parsePersonWaitRequest, PersonWaitError } = await import("@/lib/work-management/person-wait");
  const { writePersonWait } = await import("@/lib/work-management/person-wait.server");
  try {
    const data = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "CoworkerActionEnvelope" WHERE id = ${input.envelopeId} FOR UPDATE`;
      const envelope = await tx.coworkerActionEnvelope.findUnique({ where: { id: input.envelopeId } });
      if (!envelope || envelope.status !== "approved" || envelope.resolvedAt
          || !envelope.expiresAt || envelope.expiresAt.getTime() <= Date.now()
          || !transitionOnExecutionSuccess(envelope.status).ok) {
        throw new PersonWaitError("envelope-not-approved", "The Workroom envelope is not currently approved.");
      }
      if (envelope.manifestActionId !== input.action || envelope.delegatingUserId !== input.userId
          || envelope.coworkerAgentId !== input.agentId || envelope.threadId !== input.threadId
          || !isRecord(envelope.argsJson) || envelope.argsJson.capsuleId !== input.capsuleId) {
        throw new PersonWaitError("envelope-context-mismatch", "The approved Workroom, user, coworker and thread must match.");
      }
      const { capsuleId: _, ...args } = envelope.argsJson;
      const result = await writePersonWait(tx, {
        capsuleId: input.capsuleId, envelopeId: envelope.id, reason: envelope.rationale,
        actor: { userId: input.userId, agentId: input.agentId },
        request: parsePersonWaitRequest(input.action, args),
      });
      // Recheck expiry at the final write in case the anchor lock held us.
      if (envelope.expiresAt.getTime() <= Date.now()) {
        throw new PersonWaitError("envelope-not-approved", "The Workroom approval expired before dispatch completed.");
      }
      await tx.coworkerActionEnvelope.update({
        where: { id: envelope.id }, data: { status: "executed", resolvedAt: new Date() },
      });
      return result;
    }, { isolationLevel: "ReadCommitted" });
    return { success: true, entityId: input.envelopeId, message: "Workroom person wait updated.", data };
  } catch (error) {
    if (error instanceof PersonWaitError) return { success: false, error: error.code, message: error.message };
    console.warn("[workroom-person-wait] Transaction failed.");
    return { success: false, error: "person-wait-write-failed", message: "The Workroom update did not commit." };
  }
}
