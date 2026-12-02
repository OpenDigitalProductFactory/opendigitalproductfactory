import type { Prisma } from "@dpf/db";
import { isRecord } from "@/lib/shared/coerce";
import { resolveGateDecisionAgentId } from "@/lib/decision/decision-shadow-ledger-bridge";
import { DEFECT_PREVENTION_REVIEW, NO_DEFECT_PREVENTION } from "@/lib/decision/decision-outcome";
import type { TerminalActor } from "./initiative-readiness/terminal-transition-repository";
import { readImplementationChange } from "./implementation-change";
import { peerOwnedStatusRefusal } from "./peer-owned-item";
import { mergeSignalRoots, readTrunkPullRequestCommit, type MergeSignalConfigDb } from "./initiative-readiness/merge-delivery-signal";

const ITEM_ID = "BI-[A-Z0-9]+(?:-[A-Z0-9]+)*";
const DECISION_ID = "DI-[A-F0-9]{12}";

type PreventionReference =
  | { kind: "backlog"; itemId: string }
  | { kind: "pull-request"; pullRequest: number }
  | { kind: "exception"; decisionId: string; reason: string };

export type VerifiedDefectPrevention = Exclude<PreventionReference, { kind: "pull-request" }>
  | { kind: "pull-request"; pullRequest: number; commitSha: string };

export type PreventionItem = {
  id: string;
  itemId: string;
  body: string | null;
  scopeKind: string | null;
  organizationId: string | null;
};

export function isTrackedDefect(item: {
  defectTracked?: boolean | null;
  workType?: string | null;
  source?: string | null;
  activeBuild?: { kind: string | null } | null;
}): boolean {
  return item.defectTracked === true || item.workType === "bug"
    || item.source === "functional-test-failure" || item.activeBuild?.kind === "fix";
}

function preventionSections(body: string | null): string[] {
  return (body ?? "").split(/^#{1,6}[ \t]+/m).filter((section) => /^Prevention[ \t]*\r?\n/.test(section));
}

/** Explicit section only. A citation elsewhere in the BI does not bind prevention. */
export function readPreventionReference(body: string | null): PreventionReference | null {
  const sections = preventionSections(body);
  if (sections.length !== 1) return null;
  const value = sections[0].slice(sections[0].indexOf("\n") + 1).trim();
  const backlog = new RegExp(`^Backlog: (${ITEM_ID})$`).exec(value);
  if (backlog) return { kind: "backlog", itemId: backlog[1]! };
  const pullRequest = /^Merged PR: #([1-9]\d{0,9})$/.exec(value);
  if (pullRequest) return { kind: "pull-request", pullRequest: Number(pullRequest[1]) };
  const exception = new RegExp(`^No prevention: (${DECISION_ID}) — ([^\\r\\n]+)$`).exec(value);
  const reason = exception?.[2]?.trim();
  if (exception && reason && reason.length <= 1000) return { kind: "exception", decisionId: exception[1]!, reason };
  return null;
}

function declaresPreventionFor(body: string | null, itemId: string) {
  return (body ?? "").split(/\r?\n/).some((line) => line.trim() === `Prevents ${itemId}`);
}

export function isOwnedPreventionTarget(item: PreventionItem, target: PreventionItem): boolean {
  return target.id !== item.id && target.organizationId === item.organizationId
    && target.scopeKind === item.scopeKind && !peerOwnedStatusRefusal(target.itemId, target.body);
}

export async function resolveLandedPrevention(input: {
  itemId: string;
  pullRequest: number;
  after: Date | null;
}, db?: MergeSignalConfigDb): Promise<string | null> {
  for (const root of await mergeSignalRoots(db)) {
    const commit = await readTrunkPullRequestCommit(root, input.pullRequest);
    if (!commit || (input.after && commit.committedAt <= input.after)) continue;
    // Exact declaration on the immutable squash. A PR number or the fix PR
    // itself is not proof that it also delivered a prevention change.
    if (!declaresPreventionFor(commit.body, input.itemId)) continue;
    if (await readImplementationChange(root, commit.sha) === true) return commit.sha;
  }
  return null;
}

export async function resolveDefectPrevention(args: {
  db: Pick<Prisma.TransactionClient, "backlogItem" | "backlogItemActivity" | "decisionInteraction" | "agent"> & MergeSignalConfigDb;
  item: PreventionItem & { createdAt: Date };
  resolvePr?: typeof resolveLandedPrevention;
  closingActor?: TerminalActor;
}): Promise<VerifiedDefectPrevention | null> {
  const { db, item } = args;
  const reference = readPreventionReference(item.body);
  if (!reference) return null;

  const recurrence = await db.backlogItemActivity.findFirst({
    where: { backlogItemId: item.id, kind: "status_change", payload: { path: ["basis"], equals: "defect-recurrence" } },
    orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    select: { recordedAt: true },
  });
  if (reference.kind === "backlog") {
    const target = await db.backlogItem.findUnique({
      where: { itemId: reference.itemId },
      select: { id: true, itemId: true, organizationId: true, scopeKind: true, body: true, status: true,
        defectTracked: true, workType: true, source: true, createdAt: true, completedAt: true },
    });
    if (!target || target.status === "retired" || !isOwnedPreventionTarget(item, target)
      || isTrackedDefect(target) || preventionSections(target.body).length > 0
      || !declaresPreventionFor(target.body, item.itemId)) return null;
    if (target.status === "done" && (!target.completedAt || target.completedAt < item.createdAt)) return null;
    // An earlier target may be reopened, but it no longer proves the next
    // resolution until that repair itself is delivered again.
    if (recurrence && !(target.createdAt > recurrence.recordedAt
      || (target.status === "done" && target.completedAt && target.completedAt > recurrence.recordedAt))) return null;
    return reference;
  }

  if (reference.kind === "pull-request") {
    const input = { itemId: item.itemId, pullRequest: reference.pullRequest, after: recurrence?.recordedAt ?? null };
    const commitSha = await (args.resolvePr ? args.resolvePr(input) : resolveLandedPrevention(input, db));
    return commitSha ? { ...reference, commitSha } : null;
  }

  // A recommendation or an outcome attributed only by a caller cannot grant
  // an exception. Read the existing scoped decision and its actual recorder.
  const key = NO_DEFECT_PREVENTION;
  const organizationId = item.scopeKind === "platform" ? null : item.organizationId;
  if (organizationId === null && item.scopeKind !== "platform") return null;
  const decision = await db.decisionInteraction.findFirst({
    where: {
      interactionId: reference.decisionId,
      question: `Prevention exception for ${item.itemId}: ${reference.reason}`,
      chosenOptionId: key,
      ...(recurrence ? { createdAt: { gt: recurrence.recordedAt } } : {}),
    },
    select: {
      gateKey: true, gateFallbackUsed: true, escalationRoute: true, recommendedOptionId: true,
      agentId: true, triggeredByUserId: true, humanOutcome: true, outcomePayload: true,
      profile: { select: { ownerOrganizationId: true } },
      escalationCapture: { select: { resolverUserId: true, resolverPrincipalId: true } },
    },
  });
  if (!decision || !isRecord(decision.humanOutcome)) return null;
  const outcome = decision.humanOutcome;
  const ownerResolution = (decision.escalationRoute === "human" || decision.escalationRoute === null)
    && outcome.type === "escalation" && outcome.clearsGate === true
    && outcome.chosenOptionId === key && typeof outcome.resolverUserId === "string"
    && outcome.resolverUserId === decision.escalationCapture?.resolverUserId
    && typeof outcome.directOwnerPrincipalId === "string" && !!outcome.directOwnerPrincipalId
    && outcome.directOwnerPrincipalId === decision.escalationCapture?.resolverPrincipalId;
  if (organizationId === null) {
    if (decision.profile.ownerOrganizationId !== null
      || !(decision.gateKey === "kernel-consult" || (ownerResolution && decision.gateKey === "build-studio"))) return null;
  } else {
    if (decision.gateKey !== "org-business") return null;
    const recordedOrg = isRecord(decision.outcomePayload) ? decision.outcomePayload.decisionOrganizationId : null;
    if (decision.gateFallbackUsed ? recordedOrg !== organizationId
      : (decision.profile.ownerOrganizationId !== organizationId || (recordedOrg != null && recordedOrg !== organizationId))) return null;
  }
  // An authenticated owner ruling resolves silence and can differ from the
  // advisory recommendation. A deferral is not an owner approval.
  if (ownerResolution) return reference;
  const acceptedRecommendation = !decision.gateFallbackUsed && decision.escalationRoute === "decided"
    && decision.recommendedOptionId === key && outcome.type === "kernel-consult-resolution";
  const coveredIndependentReview = decision.gateKey === "org-business"
    && decision.escalationRoute === "independent_review" && outcome.type === DEFECT_PREVENTION_REVIEW;
  if ((!acceptedRecommendation && !coveredIndependentReview)
    || outcome.chosenOptionId !== key || !isRecord(outcome.recorder)) return null;
  const { kind, id } = outcome.recorder;
  if ((kind !== "agent" && kind !== "human") || typeof id !== "string" || !id) return null;
  const proposer = decision.agentId ? { kind: "agent", id: decision.agentId }
    : decision.triggeredByUserId ? { kind: "human", id: decision.triggeredByUserId } : null;
  if (!proposer || (proposer.kind === kind && proposer.id === id)) return null;
  const actor = args.closingActor;
  if (actor?.agentContextRef) {
    const closingAgent = await resolveGateDecisionAgentId(db, actor.agentContextRef);
    if (!closingAgent || (kind === "agent" && id === closingAgent)) return null;
  } else if (actor?.actorType === "human" && kind === "human" && id === actor.humanContextRef) {
    return null;
  }
  return reference;
}
