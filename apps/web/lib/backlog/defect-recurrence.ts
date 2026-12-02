import type { Prisma, PrismaClient } from "@dpf/db";
import { isRecord } from "@/lib/shared/coerce";
import { err, ok, type ActionResult } from "@/lib/shared/action-result";
import { CLEAR_DEFERRAL_PROJECTION as clearDeferralProjection } from "./deferral-contract";
import { isOwnedPreventionTarget, isTrackedDefect, readPreventionReference } from "./defect-prevention";
import { peerOwnedStatusRefusal } from "./peer-owned-item";

const REOPEN = new Set(["done", "deferred", "retired", "awaiting-acceptance"]);
const selectItem = {
  id: true, itemId: true, body: true, scopeKind: true, organizationId: true,
  workType: true, source: true, defectTracked: true, completedAt: true, status: true,
} as const;

type ReopenedDefect = { itemId: string; preventionItemId: string | null; status: string; replayed?: true };

export const RECURRENCE_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  recurrence_item_unavailable: "Report the recurrence on the installation that owns the original defect.",
  recurrence_item_not_closed: "A recurrence must name a completed defect.",
  invalid_recurrence_evidence: "Cite attributed failure evidence recorded on this defect after its last completion.",
  recurrence_not_defect: "The item was not classified as a defect or declared break-fix.",
  recurrence_prevention_unavailable: "The recorded prevention item is missing or not owned in this scope. No status changed.",
};

async function readReplayedRecurrence(
  db: Pick<Prisma.TransactionClient, "backlogItemActivity">,
  item: { id: string; itemId: string; status: string },
  evidenceId: string,
): Promise<ReopenedDefect | null> {
  const prior = await db.backlogItemActivity.findFirst({
    where: { backlogItemId: item.id, kind: "status_change", AND: [
      { payload: { path: ["basis"], equals: "defect-recurrence" } },
      { payload: { path: ["recurrenceEvidenceId"], equals: evidenceId } },
    ] },
    select: { payload: true },
  });
  return prior && isRecord(prior.payload) ? {
    itemId: item.itemId, status: item.status, replayed: true,
    preventionItemId: typeof prior.payload.preventionItemId === "string" ? prior.payload.preventionItemId : null,
  } : null;
}

/** Only the governed status command enters here. A status edit alone is not recurrence. */
export async function reopenDefectOnRecurrence(input: {
  db: Pick<PrismaClient, "$transaction" | "backlogItem" | "backlogItemActivity">;
  itemId: string;
  evidenceId: string;
  userId: string;
  agentId: string | null;
  reason: string | null;
}): Promise<ActionResult<ReopenedDefect>> {
  const where = { itemId: input.itemId };
  return input.db.$transaction(async (tx): Promise<ActionResult<ReopenedDefect>> => {
    const item = await tx.backlogItem.findUnique({ where, select: selectItem });
    if (!item || peerOwnedStatusRefusal(item.itemId, item.body)) {
      return err("recurrence_item_unavailable");
    }
    if (item.status !== "done" || !item.completedAt) {
      const replay = await readReplayedRecurrence(tx, item, input.evidenceId);
      return replay ? ok(replay) : err("recurrence_item_not_closed");
    }
    const failure = await tx.backlogItemActivity.findFirst({
      where: { id: input.evidenceId, backlogItemId: item.id, kind: "evidence",
        recordedAt: { gt: item.completedAt }, recordedById: { not: null } },
      select: { payload: true },
    });
    const payload = failure?.payload;
    const failureKind = isRecord(payload) ? payload.evidenceKind : null;
    const observedAt = isRecord(payload) && payload.source === "functional-test-failure" && typeof payload.createdAt === "string"
      ? Date.parse(payload.createdAt) : null;
    if ((failureKind !== "test_fail" && failureKind !== "ux_fail" && failureKind !== "manual_fail")
      || (observedAt !== null && (!Number.isFinite(observedAt) || observedAt <= item.completedAt.getTime() || observedAt > Date.now()))) {
      return err("invalid_recurrence_evidence");
    }
    const closure = await tx.backlogItemActivity.findFirst({
      where: { backlogItemId: item.id, kind: "status_change", recordedAt: { gte: item.completedAt },
        payload: { path: ["to"], equals: "done" } },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
      select: { payload: true },
    });
    const closedWith = isRecord(closure?.payload) && isRecord(closure.payload.prevention) ? closure.payload.prevention : null;
    if (!isTrackedDefect(item) && !closedWith && !await tx.backlogItemActivity.findFirst({
      where: { backlogItemId: item.id, kind: "break_fix_declared" }, select: { id: true },
    })) {
      return err("recurrence_not_defect");
    }
    // For legacy done records only, use the explicitly linked item in the body.
    // A typed closure is authoritative even if someone edited the body later.
    const previous = closedWith ?? readPreventionReference(item.body);
    const target = previous?.kind === "backlog" && typeof previous.itemId === "string"
      ? await tx.backlogItem.findUnique({ where: { itemId: previous.itemId }, select: selectItem }) : null;
    if (previous?.kind === "backlog" && (!target || !isOwnedPreventionTarget(item, target))) {
      return err("recurrence_prevention_unavailable");
    }
    const preventionItemId = target?.itemId ?? null;
    for (const entry of [item, ...(target && REOPEN.has(target.status) ? [target] : [])]) {
      const changed = await tx.backlogItem.updateMany({
        where: { id: entry.id, status: entry.status, completedAt: entry.completedAt },
        data: { status: "open", completedAt: null, resolution: null, claimStatus: "released", ...clearDeferralProjection },
      });
      if (changed.count !== 1) throw new Error("A defect or its prevention changed while recording recurrence.");
      await tx.backlogItemActivity.create({ data: {
        backlogItemId: entry.id, kind: "status_change", summary: `${entry.status} → open — verified defect recurrence`,
        payload: {
          from: entry.status, to: "open", basis: "defect-recurrence", originalItemId: item.itemId,
          preventionItemId, recurrenceEvidenceId: input.evidenceId, reason: input.reason,
        },
        recordedById: input.userId, recordedByAgentId: input.agentId,
      } });
    }
    return ok({ itemId: item.itemId, preventionItemId, status: "open" });
  }, { isolationLevel: "Serializable" }).catch(async (error) => {
    // An identical writer may have won the serializable race. Do not replay
    // an effect. Only acknowledge the winner's exact committed receipt.
    if (isRecord(error) && error.code === "P2034") {
      const item = await input.db.backlogItem.findUnique({ where, select: selectItem });
      if (item && item.status !== "done" && !peerOwnedStatusRefusal(item.itemId, item.body)) {
        const replay = await readReplayedRecurrence(input.db, item, input.evidenceId);
        if (replay) return ok(replay);
      }
    }
    throw error;
  });
}
