// The owner's "Waiting on your call" inbox predicate.
//
// BI-EB5E9BE3: this used to select on `routeContext: "/coworker-business"`.
// That is a ROUTE, not an ownership boundary, so a WWWD decision raised
// anywhere else — `approve_demand_for_funding` writes `/ops/demand` — was
// invisible to the owner even though it was theirs to rule on. Verified on
// origin/main @ 2cc2845398: 14 unresolved, unanswered `/ops/demand`
// interactions carrying the organization profile were excluded from the queue,
// leaving approved standing-Workroom prerequisites unfunded.
//
// The canonical boundary is the organization decision profile: a decision the
// owner rules on is one scored against THEIR profile. Route is incidental.
import type { Prisma } from "@dpf/db";
import { humanEscalationWhere, isHumanEscalation, type HumanEscalationRow } from "./human-escalation";
import { retractionOf } from "./retract-superseded";

/** Outcome types that still need a human ruling. */
export { UNRESOLVED_OUTCOMES } from "./human-escalation";

/**
 * Rows that are never the owner's to rule on, regardless of profile, stated
 * as the clauses a row must pass: not a profession gate, not a kernel consult,
 * not a principle_decide route. (Build- and task-bound rows are excluded in
 * `ownerRulingQueueWhere`.) Each nullable column has an explicit NULL branch:
 * SQL `NOT (col = x)` is NULL, not true, for a NULL column, which would drop
 * legacy rows the in-process rule keeps (BI-713DF34D).
 */
export function eligibleForOwnerRulingQueue(): Prisma.DecisionInteractionWhereInput[] {
  return [
    { OR: [{ gateKey: null }, { NOT: { gateKey: "profession" } }] },
    // domainClass is NOT NULL in the schema.
    { NOT: { domainClass: "kernel-consult" } },
    { OR: [{ routeContext: null }, { NOT: { routeContext: { startsWith: "mcp:principle_decide" } } }] },
  ];
}

/**
 * The inbox predicate. `organizationProfileIds` is the ownership boundary — an
 * empty list selects nothing rather than falling back to every profile, so a
 * misconfigured install shows an empty queue instead of platform decisions.
 */
export function ownerRulingQueueWhere(
  organizationProfileIds: readonly string[],
  // `humanOutcome` is a JSON column, and the in-process rule reads both SQL
  // NULL and JSON null as unanswered, so callers pass Prisma.AnyNull. It is
  // injected so this module stays free of a Prisma runtime import and the rule
  // lives in exactly one place.
  unansweredSentinel: unknown,
): Prisma.DecisionInteractionWhereInput {
  return {
    AND: [humanEscalationWhere(), ...eligibleForOwnerRulingQueue()],
    buildId: null,
    taskRunId: null,
    question: { not: "" },
    humanOutcome: { equals: unansweredSentinel as never },
    profileId: { in: [...organizationProfileIds] },
  };
}

/** One interaction, reduced to the fields the predicate reads. */
export type OwnerRulingCandidate = HumanEscalationRow & {
  outcomeType: string;
  buildId: string | null;
  taskRunId: string | null;
  question: string;
  humanOutcome: unknown;
  profileId: string | null;
  routeContext: string | null;
  domainClass: string | null;
  gateKey: string | null;
};

/**
 * Same rules, evaluated in process. Kept beside `ownerRulingQueueWhere` so the
 * acceptance cases are testable without a database, and so the two cannot drift
 * silently — the test asserts them against one shared fixture set.
 */
export function isOwnerRulingQueueRow(
  row: OwnerRulingCandidate,
  organizationProfileIds: readonly string[],
): boolean {
  if (!isHumanEscalation(row)) return false;
  if (row.buildId !== null || row.taskRunId !== null) return false;
  if (!row.question) return false;
  if (row.humanOutcome !== null && row.humanOutcome !== undefined) return false;
  // Explicit NULL branches, matching eligibleForOwnerRulingQueue.
  if (row.gateKey !== null && row.gateKey === "profession") return false;
  if (row.domainClass === "kernel-consult") return false;
  if (row.routeContext !== null && row.routeContext.startsWith("mcp:principle_decide")) return false;
  if (!row.profileId || !organizationProfileIds.includes(row.profileId)) return false;
  return true;
}

/**
 * Open for the owner's answer right now: in the owner's queue and not
 * withdrawn by the supersession sweep (BI-13C38318 marks a retraction in
 * outcomePayload). The decision page renders its answer form only for these
 * rows, and the capture write refuses anything else (BI-713DF34D).
 */
export function isOpenForOwnerRuling(
  row: OwnerRulingCandidate & { outcomePayload?: unknown },
  organizationProfileIds: readonly string[],
): boolean {
  return isOwnerRulingQueueRow(row, organizationProfileIds) && !retractionOf(row.outcomePayload);
}

/** The rows still open for the owner's answer, in their original order. */
export function openForOwnerRuling<T extends OwnerRulingCandidate & { outcomePayload?: unknown }>(
  rows: readonly T[],
  organizationProfileIds: readonly string[],
): T[] {
  return rows.filter((row) => isOpenForOwnerRuling(row, organizationProfileIds));
}

/** The fields `isOpenForOwnerRuling` reads, for a Prisma `select`. */
export const OWNER_RULING_OPEN_SELECT = {
  outcomeType: true, escalationRoute: true, buildId: true, taskRunId: true, question: true, humanOutcome: true,
  profileId: true, routeContext: true, domainClass: true, gateKey: true, outcomePayload: true,
} as const;

/** The Prisma null sentinels the write needs, injected like `unansweredSentinel`. */
export type OwnerRulingNullSentinels = { AnyNull: unknown; JsonNull: unknown };

/**
 * The write-side form of `isOpenForOwnerRuling` for one row read earlier
 * (BI-713DF34D): the queue predicate, the row's id, and the outcomePayload it
 * was read with. Pinning the payload makes the write compare-and-set: a
 * retraction rewrites outcomePayload, so a row withdrawn after it was read no
 * longer matches. Because the payload is pinned to the snapshot, the
 * retraction check on the snapshot is the retraction check on the row; a
 * snapshot already withdrawn matches nothing. outcomePayload is NOT NULL in
 * the schema, so a null read is JSON null and is compared as such.
 */
export function ownerRulingOpenWriteWhere(
  row: { id: string; outcomePayload?: unknown },
  organizationProfileIds: readonly string[],
  nulls: OwnerRulingNullSentinels,
): Prisma.DecisionInteractionWhereInput {
  if (retractionOf(row.outcomePayload)) return { id: { in: [] } };
  const payload = row.outcomePayload === null || row.outcomePayload === undefined ? nulls.JsonNull : row.outcomePayload;
  return {
    AND: [
      ownerRulingQueueWhere(organizationProfileIds, nulls.AnyNull),
      { id: row.id },
      { outcomePayload: { equals: payload as never } },
    ],
  };
}
