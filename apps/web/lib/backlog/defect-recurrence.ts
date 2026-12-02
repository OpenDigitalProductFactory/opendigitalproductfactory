import type { PrismaClient } from "@dpf/db";
import { isRecord } from "@/lib/shared/coerce";
import { CLEAR_DEFERRAL_PROJECTION } from "./deferral-contract";
import { isOwnedPreventionTarget, readPreventionReference } from "./defect-prevention";
import { peerOwnedStatusRefusal } from "./peer-owned-item";

const REOPEN = new Set(["done", "deferred", "retired", "awaiting-acceptance"]);
const selectItem = {
  id: true, itemId: true, body: true, scopeKind: true, organizationId: true,
  workType: true, completedAt: true, status: true,
} as const;

type ReopenResult = { ok: true; itemId: string; preventionItemId: string | null; status: string; replayed?: true }
  | { ok: false; error: string; message: string };

/** Only the governed status command enters here. A status edit alone is not recurrence. */
export async function reopenDefectOnRecurrence(input: {
  db: Pick<PrismaClient, "$transaction">;
  itemId: string;
  evidenceId: string;
  userId: string;
  agentId: string | null;
  reason: string | null;
}): Promise<ReopenResult> {
  return input.db.$transaction(async (tx): Promise<ReopenResult> => {
    const item = await tx.backlogItem.findUnique({ where: { itemId: input.itemId }, select: selectItem });
    if (!item || peerOwnedStatusRefusal(item.itemId, item.body)) {
      return { ok: false, error: "recurrence_item_unavailable", message: "Report the recurrence on the installation that owns the original defect." };
    }
    if (item.status !== "done" || !item.completedAt) {
      const prior = await tx.backlogItemActivity.findFirst({
        where: { backlogItemId: item.id, kind: "status_change", AND: [
          { payload: { path: ["basis"], equals: "defect-recurrence" } },
          { payload: { path: ["recurrenceEvidenceId"], equals: input.evidenceId } },
        ] },
        select: { payload: true },
      });
      if (prior && isRecord(prior.payload)) return {
        ok: true, itemId: item.itemId, status: item.status, replayed: true,
        preventionItemId: typeof prior.payload.preventionItemId === "string" ? prior.payload.preventionItemId : null,
      };
      return { ok: false, error: "recurrence_item_not_closed", message: "A recurrence must name a completed defect." };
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
      return { ok: false, error: "invalid_recurrence_evidence", message: "Cite attributed failure evidence recorded on this defect after its last completion." };
    }
    const closure = await tx.backlogItemActivity.findFirst({
      where: { backlogItemId: item.id, kind: "status_change", recordedAt: { gte: item.completedAt },
        payload: { path: ["to"], equals: "done" } },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
      select: { payload: true },
    });
    const closedWith = isRecord(closure?.payload) && isRecord(closure.payload.prevention) ? closure.payload.prevention : null;
    if (item.workType !== "bug" && !closedWith && !await tx.backlogItemActivity.findFirst({
      where: { backlogItemId: item.id, kind: "break_fix_declared" }, select: { id: true },
    })) {
      return { ok: false, error: "recurrence_not_defect", message: "The item was not classified as a defect or declared break-fix." };
    }
    // For legacy done records only, use the explicitly linked item in the body.
    // A typed closure is authoritative even if someone edited the body later.
    const previous = closedWith ?? readPreventionReference(item.body);
    const target = previous?.kind === "backlog" && typeof previous.itemId === "string"
      ? await tx.backlogItem.findUnique({ where: { itemId: previous.itemId }, select: selectItem }) : null;
    if (previous?.kind === "backlog" && (!target || !isOwnedPreventionTarget(item, target))) {
      return { ok: false, error: "recurrence_prevention_unavailable", message: "The recorded prevention item is missing or not owned in this scope. No status changed." };
    }
    const preventionItemId = target?.itemId ?? null;
    for (const entry of [item, ...(target && REOPEN.has(target.status) ? [target] : [])]) {
      const changed = await tx.backlogItem.updateMany({
        where: { id: entry.id, status: entry.status, completedAt: entry.completedAt },
        data: { status: "open", completedAt: null, resolution: null, claimStatus: "released", ...CLEAR_DEFERRAL_PROJECTION },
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
    return { ok: true, itemId: item.itemId, preventionItemId, status: "open" };
  }, { isolationLevel: "Serializable" });
}
