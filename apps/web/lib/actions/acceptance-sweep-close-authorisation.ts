"use server";

// BI-45D3BBF4: operator actions that grant and revoke the acceptance sweep's
// pre-authorisation to close items whose completion gate already allows done.
//
// Restricted to an operator who holds manage_platform (an operator setting)
// AND manage_backlog (every closure runs in this operator's human context, and
// the sweep re-checks that capability at each run).

import { prisma } from "@dpf/db";

import { requireCapabilityContext } from "@/lib/actions/shared/guards";
import { mayManageCloseAuthorisation } from "@/lib/backlog/acceptance-sweep/close-authorisation-access";
import { writeCloseAuthorisation, type CloseAuthorisationWriterDb } from "@/lib/backlog/acceptance-sweep/close-authorisation-writer";
import {
  BOUNDED_CLOSE_AUTHORISATION_SCOPE,
  exactCloseItemIds,
  readCloseScope,
  type BoundedCloseScope,
  type CloseAuthorisationRecord,
  type CloseScopeInput,
} from "@/lib/backlog/acceptance-sweep/close-authorisation";
import { isRecord } from "@/lib/shared/coerce";
import { err, type ActionResult } from "@/lib/shared/action-result";

async function requireOperator(): Promise<{ userId: string } | null> {
  const { userId, userContext } = await requireCapabilityContext("manage_platform");
  return mayManageCloseAuthorisation(userContext) ? { userId } : null;
}

const APPROVE_EXACT_CLOSE = "approve-exact-close";

async function hasExactCloseDecision(scope: BoundedCloseScope, userId: string): Promise<boolean> {
  // Only a structured, approved binding in this installation's decision store
  // counts. A ruling's prose, a recommendation, or a caller-supplied ID alone
  // does not authorize a config write.
  const decision = await prisma.decisionInteraction.findUnique({
    where: { interactionId: scope.authorizingDecisionId },
    select: { outcomeType: true, chosenOptionId: true, humanOutcome: true, outcomePayload: true },
  });
  if (!decision || decision.outcomeType !== "escalate" || decision.chosenOptionId !== APPROVE_EXACT_CLOSE) return false;
  const outcome = decision.humanOutcome;
  if (!isRecord(outcome) || outcome.type !== "escalation" || outcome.clearsGate !== true
    || outcome.chosenOptionId !== APPROVE_EXACT_CLOSE
    || typeof outcome.resolverUserId !== "string" || !outcome.resolverUserId.trim()) return false;
  const binding = isRecord(decision.outcomePayload) ? decision.outcomePayload.acceptanceSweepClose : null;
  if (!isRecord(binding) || binding.action !== scope.scope || binding.operatorUserId !== userId) return false;
  const approvedIds = exactCloseItemIds(binding.allowedItemIds);
  return approvedIds !== null && approvedIds.length === scope.allowedItemIds.length
    && approvedIds.every((id, index) => id === scope.allowedItemIds[index]);
}

export async function grantAcceptanceSweepCloseAuthorisation(input: {
  reason: string;
  maxClosuresPerRun?: number;
} & CloseScopeInput): Promise<ActionResult<CloseAuthorisationRecord>> {
  const operator = await requireOperator();
  if (!operator) return err("Granting this needs both manage_platform and manage_backlog.");
  const scoped = readCloseScope(input);
  if ("problem" in scoped) return err(scoped.because);
  if (scoped.scope.scope === BOUNDED_CLOSE_AUTHORISATION_SCOPE
    && !(await hasExactCloseDecision(scoped.scope, operator.userId))) {
    return err("The cited decision does not approve these exact backlog item IDs for this operator.");
  }
  return writeCloseAuthorisation(prisma as unknown as CloseAuthorisationWriterDb, {
    ...scoped.scope,
    action: "grant",
    userId: operator.userId,
    reason: input.reason,
    now: new Date(),
    ...(input.maxClosuresPerRun !== undefined ? { maxClosuresPerRun: input.maxClosuresPerRun } : {}),
  });
}

export async function revokeAcceptanceSweepCloseAuthorisation(input: {
  reason: string;
}): Promise<ActionResult<CloseAuthorisationRecord>> {
  const operator = await requireOperator();
  if (!operator) return err("Revoking this needs both manage_platform and manage_backlog.");
  return writeCloseAuthorisation(prisma as unknown as CloseAuthorisationWriterDb, {
    action: "revoke",
    userId: operator.userId,
    reason: input.reason,
    now: new Date(),
  });
}
