import type { Prisma } from "@dpf/db";
import { readImplementationChange } from "./implementation-change";
import { peerOwnedStatusRefusal } from "./peer-owned-item";
import { mergeSignalRoots, readTrunkPullRequestCommit } from "./initiative-readiness/merge-delivery-signal";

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

/** Explicit section only. A citation elsewhere in the BI does not bind prevention. */
export function readPreventionReference(body: string | null): PreventionReference | null {
  const sections = (body ?? "").split(/^#{1,6}[ \t]+/m).filter((section) => /^Prevention[ \t]*\r?\n/.test(section));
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

export function isOwnedPreventionTarget(item: PreventionItem, target: PreventionItem): boolean {
  return target.id !== item.id && target.organizationId === item.organizationId
    && target.scopeKind === item.scopeKind && !peerOwnedStatusRefusal(target.itemId, target.body);
}

export async function resolveLandedPrevention(input: {
  itemId: string;
  pullRequest: number;
  after: Date | null;
}): Promise<string | null> {
  for (const root of mergeSignalRoots()) {
    const commit = await readTrunkPullRequestCommit(root, input.pullRequest);
    if (!commit || (input.after && commit.committedAt <= input.after)) continue;
    // Exact declaration on the immutable squash. A PR number or the fix PR
    // itself is not proof that it also delivered a prevention change.
    if (!commit.body.split(/\r?\n/).some((line) => line.trim() === `Prevents ${input.itemId}`)) continue;
    if (await readImplementationChange(root, commit.sha) === true) return commit.sha;
  }
  return null;
}

export async function resolveDefectPrevention(args: {
  db: Pick<Prisma.TransactionClient, "backlogItem" | "backlogItemActivity" | "decisionInteraction">;
  item: PreventionItem;
  resolvePr?: typeof resolveLandedPrevention;
}): Promise<VerifiedDefectPrevention | null> {
  const { db, item } = args;
  const reference = readPreventionReference(item.body);
  if (!reference) return null;

  if (reference.kind === "backlog") {
    const target = await db.backlogItem.findUnique({
      where: { itemId: reference.itemId },
      select: { id: true, itemId: true, organizationId: true, scopeKind: true, body: true, status: true },
    });
    return target && target.status !== "retired" && isOwnedPreventionTarget(item, target) ? reference : null;
  }

  const recurrence = await db.backlogItemActivity.findFirst({
    where: { backlogItemId: item.id, kind: "status_change", payload: { path: ["basis"], equals: "defect-recurrence" } },
    orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    select: { recordedAt: true },
  });
  if (reference.kind === "pull-request") {
    const commitSha = await (args.resolvePr ?? resolveLandedPrevention)({
      itemId: item.itemId, pullRequest: reference.pullRequest, after: recurrence?.recordedAt ?? null,
    });
    return commitSha ? { ...reference, commitSha } : null;
  }

  // An unrelated DI, a recommendation alone, or an unrecorded choice cannot
  // grant an exception. Use the existing decision ledger and owning scope.
  const key = "no-prevention-possible";
  const organizationId = item.scopeKind === "platform" ? null : item.organizationId;
  if (organizationId === null && item.scopeKind !== "platform") return null;
  const decision = await db.decisionInteraction.findFirst({
    where: {
      interactionId: reference.decisionId,
      profile: { ownerOrganizationId: organizationId },
      gateKey: organizationId === null ? "kernel-consult" : "org-business",
      gateFallbackUsed: false,
      escalationRoute: "decided",
      question: `Prevention exception for ${item.itemId}: ${reference.reason}`,
      chosenOptionId: key,
      recommendedOptionId: key,
      ...(recurrence ? { createdAt: { gt: recurrence.recordedAt } } : {}),
    },
    select: { id: true },
  });
  return decision ? reference : null;
}
