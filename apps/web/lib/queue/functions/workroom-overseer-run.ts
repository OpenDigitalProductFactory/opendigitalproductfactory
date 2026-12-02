// The overseer duty's reads and writes (BI-8E1486FA). The rules are pure, in
// lib/work-management/workroom-overseer-duty.ts; the drive cycle calls
// runOverseerDuty before it drives rooms (workroom-drive.ts).
//
// Writers are the governed ones that already exist and nothing else:
//   - close: releaseWorkCapsuleScope, then updateWorkCapsuleStatus(archived),
//     the delivered close-out the reaper and the publication refusal name;
//   - route/clear: a compare-and-set of workspaceState.workroomOverseer, read
//     by the workroom-stall attention source, plus a trail row.
// A bound PR requires an exact verified provider observation. Ordinary
// non-PR branch rules still use positive local trunk reachability.

import { isRecord } from "@/lib/shared/coerce";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import {
  EXACT_MERGED_PR_SCOPE_KEY, exactMergeScope, matchesExactMergedPr, readSettledMergedPr, verifiedMergeObservations,
  type ExactMergedPrObservation,
} from "@/lib/work-capsules/exact-merged-pr-scope";
import { SCOPE_KIND_SET } from "@/lib/work-capsules";
import { parseOriginalScopeReleaseTargets, SCOPE_RELEASE_EPOCH_PATTERN } from "@/lib/work-capsules/scope-release-targets";
import { authoredHeadSha } from "@/lib/work-capsules/authored-head";
import type { CapsuleDb, WorkCapsuleActor } from "@/lib/work-capsules/work-capsule-store-types";
import type { ReaperCapsuleRow } from "@/lib/work-capsules/work-capsule-reaper";
import { readDeclaredWorkShapeKey } from "@/lib/work-management/work-shapes";
import { readDriveHold } from "@dpf/validators/workroom-policy/drive-hold";
import {
  emptyOverseerSummary,
  formatOverseerSummary,
  planOverseerDuty,
  readOverseerState,
  OVERSEER_TERMINAL_ITEM_STATUSES,
  WORKROOM_OVERSEER_ACTIVITY_KIND,
  type OverseerAction,
  type OverseerCycleSummary,
  type OverseerRoom,
  type OverseerState,
} from "@/lib/work-management/workroom-overseer-duty";

export const OVERSEER_DRY_RUN_FLAG = "DPF_WORKROOM_OVERSEER_DRY_RUN";

const OVERSEER_ACTOR: WorkCapsuleActor = { userId: "system:workroom-overseer", agentId: null, principalId: null };
const TERMINAL_ROOM_STATUSES = ["complete", "abandoned", "archived"];

export type OverseerEffects = {
  /** Close a room through the governed writers. False when a writer refused; the next cycle retries. */
  close: (action: Extract<OverseerAction, { kind: "close" | "release" }>, now: Date) => Promise<boolean>;
  /** Compare-and-set the room's overseer state and add its trail row. False on a lost race. */
  record: (action: Exclude<OverseerAction, { kind: "close" | "release" }>, now: Date) => Promise<boolean>;
};

/**
 * One cycle: read, plan, apply, summarize. A failure on one room is counted as
 * refused and the cycle goes on, as the drive does for its own rooms.
 */
export async function runOverseerDuty(input: {
  now: Date;
  dryRun: boolean;
  loadRooms: () => Promise<OverseerRoom[]>;
  effects: OverseerEffects;
  log?: (line: string) => void;
}): Promise<OverseerCycleSummary> {
  const rooms = await input.loadRooms();
  const actions = planOverseerDuty(rooms, input.now);
  const summary = emptyOverseerSummary(input.dryRun, rooms.filter((room) => room.inScan).length);
  for (const action of actions) {
    if (action.kind === "clear") summary.cleared += 1;
    else summary.fired[action.rule] += 1;
    if (input.dryRun) continue;
    try {
      const applied = action.kind === "close" || action.kind === "release" ? await input.effects.close(action, input.now) : await input.effects.record(action, input.now);
      if (!applied) summary.refused += 1;
      else if (action.kind === "close") summary.closedRoomIds.push(action.room.id);
    } catch (error) {
      summary.refused += 1;
      console.warn(`[workroom-overseer] ${action.rule} on ${action.room.capsuleId} refused; retried next cycle:`, error);
    }
  }
  (input.log ?? console.info)(formatOverseerSummary(summary));
  return summary;
}

type RoomRow = {
  id: string; capsuleId: string; title: string; status: string; source: string; executorKind: string | null;
  idempotencyKey: string | null; scopeClaims: unknown; workspaceState: unknown; backlogItemId: string | null;
  leaseExpiresAt: Date | null; lastSyncedAt: Date | null; updatedAt: Date;
  repositoryFullName: string | null; headBranch: string | null; headSha: string | null; baseSha: string | null;
  pullRequestNumber: number | null; pullRequestUrl: string | null; worktreePath: string | null; featureBuildId: string | null;
  participants?: Array<{ roles: string[]; principal: { principalId: string } }>;
};

const ROOM_SELECT = {
  id: true, capsuleId: true, title: true, status: true, source: true, executorKind: true, idempotencyKey: true,
  scopeClaims: true, workspaceState: true, backlogItemId: true, leaseExpiresAt: true, lastSyncedAt: true, updatedAt: true,
  repositoryFullName: true, headBranch: true, headSha: true, baseSha: true, pullRequestNumber: true, pullRequestUrl: true,
  worktreePath: true, featureBuildId: true,
  participants: { where: { lifecycle: "active" }, select: { roles: true, principal: { select: { principalId: true } } } },
} as const;

/** The room's Process Overseer as conformance recorded it, else its coordinator, else its accountable participant. */
export function overseerAssigneeOf(row: Pick<RoomRow, "workspaceState" | "participants">): string | null {
  const drive = isRecord(row.workspaceState) && isRecord(row.workspaceState.workroomDrive) ? row.workspaceState.workroomDrive : null;
  const recorded = isRecord(drive?.conformance) ? drive.conformance.processOverseerPrincipalRef : null;
  if (typeof recorded === "string" && recorded.length > 0) return recorded;
  for (const role of ["coordinator", "accountable"]) {
    const found = row.participants?.find((participant) => participant.roles.includes(role));
    if (found) return found.principal.principalId;
  }
  return null;
}

type ItemRow = { id: string; itemId: string; status: string; effortSize: string | null };

/** Pure: one loaded row, its item and its merge annotation, as the planner reads it. */
export function toOverseerRoom(row: RoomRow, item: ItemRow | null, merge: Pick<ReaperCapsuleRow, "deliveredSignal" | "pullRequestObservation">,
  inScan: boolean, proof?: ExactMergedPrObservation, settlementOnly = row.executorKind === "build-studio"): OverseerRoom {
  const drive = isRecord(row.workspaceState) && isRecord(row.workspaceState.workroomDrive) ? row.workspaceState.workroomDrive : null;
  const exactPrObserved = !!proof && matchesExactMergedPr(row, proof);
  const scope = proof && (item || !row.backlogItemId) ? exactMergeScope(row, proof) : null;
  const hasBoundPr = row.pullRequestNumber != null || row.pullRequestUrl != null;
  return {
    id: row.id, capsuleId: row.capsuleId, status: row.status, idempotencyKey: row.idempotencyKey,
    scopeSnapshot: { scopeClaims: row.scopeClaims, updatedAt: row.updatedAt },
    shapeKey: readDeclaredWorkShapeKey(row.scopeClaims),
    itemKey: item?.itemId ?? row.backlogItemId, itemStatus: item?.status ?? null, itemEffortSize: item?.effortSize ?? null,
    leaseExpiresAt: row.leaseExpiresAt,
    // A loose branch hint cannot be upgraded to a positive bound-PR result.
    merged: exactPrObserved ? true
      : hasBoundPr && merge.deliveredSignal?.merged ? null : merge.deliveredSignal?.merged ?? null,
    openPullRequest: merge.pullRequestObservation?.state === "open",
    pullRequestNumber: row.pullRequestNumber,
    authoredHead: authoredHeadSha(row) !== null,
    hold: readDriveHold(row.workspaceState),
    driveAction: typeof drive?.action === "string" ? drive.action : null,
    driveReason: typeof drive?.reason === "string" ? drive.reason : null,
    assigneePrincipalRef: overseerAssigneeOf(row),
    overseer: readOverseerState(row.workspaceState),
    inScan, settlementOnly, hasBoundPr, exactPrObserved,
    ...(scope && proof ? { mergedPrSettlement: {
      itemRowId: item?.id ?? null, proof, hasEditsToRelease: scope.claims.length > 0,
      canClose: scope.canClose, alreadySettled: !!readSettledMergedPr(row),
    } } : {}),
  };
}

type OverseerDb = CapsuleDb & {
  backlogItem: { findMany(args: unknown): Promise<ItemRow[]> } & NonNullable<CapsuleDb["backlogItem"]>;
  workroom: CapsuleDb["workroom"] & { updateMany(args: unknown): Promise<{ count: number }> };
  $transaction<T>(fn: (tx: OverseerDb) => Promise<T>): Promise<T>;
};

const MERGED_PR_SETTLEMENT_LIMIT = 200;

/** Separate budget from dispatch. Only rows with exact proof and a possible effect enter it. */
async function loadMergedPrSettlementIds(db: OverseerDb, proofs: ExactMergedPrObservation[]): Promise<string[]> {
  if (!db.$queryRaw) return [];
  const bindings = proofs.map(pr => ({
    repository: pr.repositoryFullName.toLowerCase(), pr_number: pr.number, url: pr.url.toLowerCase(),
    branch: pr.headBranch,
    head: pr.headSha.toLowerCase(), cutoff: pr.mergedAt, fingerprint: pr.observationFingerprint,
  }));
  const rows = await db.$queryRaw`
    SELECT room."id"
    FROM "WorkCapsule" room
    JOIN "BacklogItem" item ON item."id" = room."backlogItemId" OR item."itemId" = room."backlogItemId"
    CROSS JOIN LATERAL (SELECT room."workspaceState"->${EXACT_MERGED_PR_SCOPE_KEY}::text AS value) receipt
    LEFT JOIN LATERAL (
      SELECT candidate.* FROM jsonb_to_recordset(${JSON.stringify(bindings)}::jsonb)
        AS candidate(repository text, pr_number int, url text, branch text, head text, cutoff timestamptz, fingerprint text)
      WHERE lower(room."repositoryFullName") = candidate.repository
        AND lower(btrim(room."headSha")) = candidate.head
        AND ((room."pullRequestNumber" = candidate.pr_number AND lower(room."pullRequestUrl") = candidate.url)
          OR (room."pullRequestNumber" IS NULL AND room."pullRequestUrl" IS NULL
            AND room."headBranch" = candidate.branch))
      ORDER BY candidate.cutoff ASC, candidate.pr_number ASC LIMIT 1
    ) proof ON true
    WHERE room."archivedAt" IS NULL AND room."status" <> ALL(${TERMINAL_ROOM_STATUSES}::text[])
      AND (room."idempotencyKey" IS NULL OR room."idempotencyKey" NOT LIKE 'standing-room:%')
      AND lower(btrim(room."headSha")) IS DISTINCT FROM lower(btrim(room."baseSha"))
      AND jsonb_typeof(room."scopeClaims") = 'array'
      AND ((proof.head IS NOT NULL AND (
          (receipt.value->>'observationFingerprint') IS DISTINCT FROM proof.fingerprint
          OR item."status" = ANY(${OVERSEER_TERMINAL_ITEM_STATUSES}::text[])
          OR room."scopeClaims" @> '[{"intent":"edit"}]'::jsonb))
        OR (item."status" = ANY(${OVERSEER_TERMINAL_ITEM_STATUSES}::text[])
          AND receipt.value->>'state' = 'merged'
          AND lower(receipt.value->>'repositoryFullName') = lower(room."repositoryFullName")
          AND ((receipt.value->>'number' = room."pullRequestNumber"::text
              AND lower(receipt.value->>'url') = lower(room."pullRequestUrl"))
            OR (room."pullRequestNumber" IS NULL AND room."pullRequestUrl" IS NULL
              AND receipt.value->>'headBranch' = room."headBranch"))
          AND lower(receipt.value->>'headSha') = lower(btrim(room."headSha"))))
      AND (NOT room."scopeClaims" @> '[{"intent":"edit"}]'::jsonb OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(room."scopeClaims") = 'array'
          THEN room."scopeClaims" ELSE '[]'::jsonb END) AS owned(claim)
        WHERE claim->>'intent' = 'edit'
          AND CASE WHEN pg_input_is_valid(claim->>'recordedAt', 'timestamp with time zone')
            THEN (claim->>'recordedAt')::timestamptz < proof.cutoff ELSE false END
      ))
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(room."scopeClaims") = 'array'
          THEN room."scopeClaims" ELSE '[]'::jsonb END) AS owned(claim)
        WHERE jsonb_typeof(claim) = 'object' AND (claim ? 'kind' OR claim ? 'value')
        GROUP BY claim->>'kind', regexp_replace(claim->>'value', '^[[:space:]]+|[[:space:]]+$', '', 'g')
        HAVING count(*) > 1 OR NOT bool_and(COALESCE(
          claim->>'kind' = ANY(${[...SCOPE_KIND_SET]}::text[])
          AND jsonb_typeof(claim->'value') = 'string' AND claim->>'value' ~ '[^[:space:]]'
          AND claim->>'intent' IN ('edit', 'read')
          AND jsonb_typeof(claim->'recordedByPrincipalId') = 'string' AND claim->>'recordedByPrincipalId' ~ '[^[:space:]]'
          AND jsonb_typeof(claim->'recordedAt') = 'string' AND claim->>'recordedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
          AND pg_input_is_valid(claim->>'recordedAt', 'timestamp with time zone')
          AND claim->>'releaseEpoch' ~ ${SCOPE_RELEASE_EPOCH_PATTERN.source},
          false
        ))
      )
    ORDER BY room."updatedAt" ASC, room."id" ASC
    LIMIT ${MERGED_PR_SETTLEMENT_LIMIT}
  `;
  return Array.isArray(rows) ? rows.map((row: { id: string }) => row.id) : [];
}

/** Stage-drive rooms and their R5 siblings, plus an independent exact-PR settlement batch. */
export async function loadOverseerRooms(db: OverseerDb, roomIds: readonly string[], now: Date): Promise<OverseerRoom[]> {
  const driveIds = new Set(roomIds);
  const { annotateDeliveredSignals, annotateProviderDeliverySignals, loadLatestSuccessfulProviderPayloads } = await import("@/lib/work-capsules/work-capsule-reaper");
  const provider = await loadLatestSuccessfulProviderPayloads(db as never);
  const proofs = verifiedMergeObservations(provider.payloads);
  const settlementIds = await loadMergedPrSettlementIds(db, proofs).catch((error: unknown) => {
    console.warn("[workroom-overseer] merged PR settlement lookup failed; ordinary duty continues:", error);
    return [];
  });
  const selectedIds = [...new Set([...driveIds, ...settlementIds])];
  if (selectedIds.length === 0) return [];
  const selected = (await db.workroom.findMany({ where: { id: { in: selectedIds } }, select: ROOM_SELECT })) as RoomRow[];
  const proofByRoom = new Map(selected.map(row => {
    const observed = row.pullRequestNumber != null
      ? proofs.find(pr => pr.number === row.pullRequestNumber
        && pr.repositoryFullName.toLowerCase() === row.repositoryFullName?.toLowerCase())
      : proofs.find(pr => matchesExactMergedPr(row, pr));
    return [row.id, observed
      ? (matchesExactMergedPr(row, observed) ? observed : undefined)
      : readSettledMergedPr(row) ?? undefined] as const;
  }));
  const scanned = selected.filter(row => driveIds.has(row.id) || proofByRoom.get(row.id));
  const keys = [...new Set(scanned.map((row) => row.backlogItemId).filter((key): key is string => Boolean(key)))];
  const items = keys.length === 0 ? [] : await db.backlogItem.findMany({
    where: { OR: [{ id: { in: keys } }, { itemId: { in: keys } }] }, select: { id: true, itemId: true, status: true, effortSize: true },
  });
  const itemByKey = new Map<string, ItemRow>();
  for (const item of items) { itemByKey.set(item.id, item); itemByKey.set(item.itemId, item); }
  const driveItems = scanned.flatMap((row) => {
    const item = driveIds.has(row.id) && row.backlogItemId ? itemByKey.get(row.backlogItemId) : null;
    return item ? [item.id, item.itemId] : [];
  });
  const itemKeys = [...new Set(driveItems)];
  const siblings = itemKeys.length === 0 ? [] : (await db.workroom.findMany({
    where: { backlogItemId: { in: itemKeys }, id: { notIn: scanned.map((row) => row.id) }, archivedAt: null, status: { notIn: TERMINAL_ROOM_STATUSES } },
    select: ROOM_SELECT, take: 200,
  })) as RoomRow[];

  const rows = [...scanned.map((row) => ({ row, inScan: true })), ...siblings.map((row) => ({ row, inScan: false }))];
  const annotated: Array<ReaperCapsuleRow & Pick<RoomRow, "id">> = rows.map(({ row }) => ({ ...row, deliveredSignal: null, pullRequestObservation: null }));
  const generic = annotated.filter((row) => driveIds.has(row.id) && row.executorKind !== "build-studio");
  if (generic.length > 0) {
    // The reaper's branch/time signal is not authority here. The independent
    // exact proof is retained for both bound and unbound rooms. Local git
    // remains a fallback for unbound branches.
    await annotateProviderDeliverySignals(generic, provider.payloads, now, provider.confirmedAt);
    for (const row of generic) if (row.deliveredSignal?.merged) row.deliveredSignal = null;
    await annotateDeliveredSignals(generic.filter((row) => row.pullRequestNumber == null && row.pullRequestUrl == null));
  }
  return rows.map(({ row, inScan }, index) => toOverseerRoom(
    row, row.backlogItemId ? itemByKey.get(row.backlogItemId) ?? null : null, annotated[index]!, inScan,
    proofByRoom.get(row.id), !driveIds.has(row.id) || row.executorKind === "build-studio",
  ));
}

export function createOverseerEffects(loadDb: () => Promise<OverseerDb>): OverseerEffects {
  return {
    async close(action, now) {
      const db = await loadDb();
      const snapshot = action.room.scopeSnapshot;
      if (!snapshot || !(snapshot.updatedAt instanceof Date) || !Array.isArray(snapshot.scopeClaims)) return false;
      const originalClaims = snapshot.scopeClaims;
      const settlement = action.room.mergedPrSettlement;
      const written = await db.$transaction(async raw => {
        const tx = raw as OverseerDb;
        let lockedItem: Pick<ItemRow, "id" | "itemId" | "status"> | undefined;
        if (settlement) {
          if (!tx.$queryRaw) return null;
          // Same lock order as acceptance and governed claims.
          if (settlement.itemRowId) {
            const items = await tx.$queryRaw`
              SELECT "id", "itemId", "status" FROM "BacklogItem"
              WHERE "id" = ${settlement.itemRowId}
              FOR SHARE
            `;
            lockedItem = Array.isArray(items) ? items[0] : undefined;
            if (!lockedItem || lockedItem.id !== settlement.itemRowId) return null;
          }
          if (action.rule === "R1" && (!lockedItem || !OVERSEER_TERMINAL_ITEM_STATUSES.includes(lockedItem.status))) return null;
        } else if (action.kind === "release") return null;
        if (tx.$queryRaw) await tx.$queryRaw`SELECT "id" FROM "WorkCapsule" WHERE "id" = ${action.room.id} FOR UPDATE`;
        const current = await tx.workroom.findUnique({ where: { id: action.room.id } });
        if (!current || current.id !== action.room.id || current.archivedAt || TERMINAL_ROOM_STATUSES.includes(current.status)
          || !(current.updatedAt instanceof Date) || current.updatedAt.getTime() !== snapshot.updatedAt.getTime()
          || canonicalJson(current.scopeClaims) !== canonicalJson(snapshot.scopeClaims)) return null;

        let claims;
        let recordSettlement = false;
        if (settlement) {
          if (lockedItem
            ? current.backlogItemId !== lockedItem.id && current.backlogItemId !== lockedItem.itemId
            : current.backlogItemId != null) return null;
          if (action.kind === "close" && action.rule !== "R1"
            && (current.executorKind === "build-studio" || current.pullRequestNumber != null || current.pullRequestUrl != null)) return null;
          const scope = exactMergeScope(current, settlement.proof);
          if (!scope || (action.kind === "close" && !scope.canClose)) return null;
          claims = scope.claims;
          recordSettlement = action.kind === "release" && scope.canClose && !readSettledMergedPr(current);
          if (action.kind === "release" && claims.length === 0 && !recordSettlement) return null;
        } else {
          if (current.executorKind === "build-studio" || current.pullRequestNumber != null || current.pullRequestUrl != null) return null;
          const ownership = originalClaims.filter(entry => isRecord(entry) && ("kind" in entry || "value" in entry));
          claims = ownership.length ? parseOriginalScopeReleaseTargets(ownership) : [];
          if (!claims) return null;
        }

        const { releaseWorkCapsuleScope, updateWorkCapsuleStatus } = await import("@/lib/work-capsules/work-capsule-store");
        if (claims.length > 0) await releaseWorkCapsuleScope({ db: tx, capsuleId: action.room.capsuleId, expectedRoomId: action.room.id,
          claims, actor: OVERSEER_ACTOR, now });
        if (action.kind === "close") {
          await updateWorkCapsuleStatus({ db: tx, capsuleId: action.room.capsuleId, status: "archived", reason: action.summary, actor: OVERSEER_ACTOR, now });
        } else if (recordSettlement && settlement) {
          const state = isRecord(current.workspaceState) ? current.workspaceState : {};
          await tx.workroom.update({ where: { id: current.id }, data: {
            workspaceState: { ...state, [EXACT_MERGED_PR_SCOPE_KEY]: settlement.proof },
          } });
        }
        return { activityId: await writeTrailRow(tx, action, { ...action.facts, releasedClaims: claims.length,
          status: action.kind === "close" ? "archived" : current.status }) };
      });
      if (!written) return false;
      publish(action.room.id, written.activityId);
      return true;
    },
    async record(action) {
      const db = await loadDb();
      const written = await db.$transaction(async (raw): Promise<string | null> => {
        const tx = raw as OverseerDb;
        const current = await tx.workroom.findUnique({ where: { id: action.room.id }, select: { workspaceState: true, updatedAt: true, status: true } });
        if (!current || TERMINAL_ROOM_STATUSES.includes(current.status)) return null;
        // Re-read, then compare: a cycle that raced another writer leaves this for the next one.
        if (JSON.stringify(readOverseerState(current.workspaceState)) !== JSON.stringify(action.room.overseer)) return null;
        const state = isRecord(current.workspaceState) ? current.workspaceState : {};
        const next: OverseerState = action.next;
        const updated = await tx.workroom.updateMany({
          where: { id: action.room.id, updatedAt: current.updatedAt },
          data: { workspaceState: { ...state, workroomOverseer: next } as object },
        });
        if (updated.count !== 1) return null;
        return writeTrailRow(tx, action, action.facts);
      });
      if (written) publish(action.room.id, written);
      return written !== null;
    },
  };
}

async function writeTrailRow(db: CapsuleDb, action: OverseerAction, facts: Record<string, unknown>): Promise<string | null> {
  const activity = await db.workroomActivity.create({
    data: {
      workCapsuleId: action.room.id, kind: WORKROOM_OVERSEER_ACTIVITY_KIND, summary: action.summary,
      payload: { rule: action.rule, action: action.kind, facts } as object,
      recordedById: OVERSEER_ACTOR.userId, recordedByAgentId: null,
    },
  });
  return typeof activity?.id === "string" ? activity.id : null;
}

function publish(roomId: string, activityId: string | null): void {
  // Realtime is advisory; the trail row is already written.
  void import("@/lib/work-capsules/activity-events")
    .then(({ publishRecordedWorkCapsuleActivity }) => publishRecordedWorkCapsuleActivity(roomId, activityId))
    .catch(() => undefined);
}

/** The live cycle the drive runs: stage-drive ids plus the independent closeout-only selector. */
export async function runLiveOverseerDuty(roomIds: readonly string[], now: Date): Promise<OverseerCycleSummary> {
  const loadDb = async () => (await import("@dpf/db")).prisma as unknown as OverseerDb;
  return runOverseerDuty({
    now,
    dryRun: process.env[OVERSEER_DRY_RUN_FLAG] === "1",
    loadRooms: async () => loadOverseerRooms(await loadDb(), roomIds, now),
    effects: createOverseerEffects(loadDb),
  });
}

/**
 * The drive's call: run the duty over the rooms it is about to drive. A failed
 * duty is logged and the tick drives every room exactly as before it existed.
 */
export async function runDriveOverseer(
  rooms: readonly { id: string }[],
  now: Date,
  run: (roomIds: readonly string[], now: Date) => Promise<OverseerCycleSummary> = runLiveOverseerDuty,
): Promise<OverseerCycleSummary | null> {
  try {
    return await run(rooms.map((room) => room.id), now);
  } catch (error) {
    console.warn("[workroom-overseer] cycle failed; the drive continues without it:", error);
    return null;
  }
}

export type DriveOverseerDeps = {
  /** BI-8E1486FA: the overseer duty over a tick's room ids. Defaults to the live duty; caller-supplied rooms skip it. */
  overseer?: (roomIds: readonly string[], now: Date) => Promise<OverseerCycleSummary>;
};

export type DriveOverseerResult = {
  /** BI-8E1486FA: what the per-room overseer duty did this tick; absent when it did not run. */
  overseer?: OverseerCycleSummary | null;
};

/** The drive's rooms minus those the duty closed, so a closed room is not planned in the same tick. */
export async function overseeDriveRooms<R extends { id: string }>(
  rooms: R[],
  now: Date,
  deps: (DriveOverseerDeps & { listRooms?: unknown }) | undefined,
): Promise<{ rooms: R[]; overseer: OverseerCycleSummary | null }> {
  if (deps && !deps.overseer && deps.listRooms) return { rooms, overseer: null };
  const overseer = await runDriveOverseer(rooms, now, deps?.overseer);
  return { rooms: overseer ? rooms.filter((room) => !overseer.closedRoomIds.includes(room.id)) : rooms, overseer };
}
