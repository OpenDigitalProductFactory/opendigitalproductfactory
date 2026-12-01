// The overseer duty's reads and writes (BI-8E1486FA). The rules are pure, in
// lib/work-management/workroom-overseer-duty.ts; the drive cycle calls
// runOverseerDuty before it drives rooms (workroom-drive.ts).
//
// Writers are the governed ones that already exist and nothing else:
//   - close: releaseWorkCapsuleScope, then updateWorkCapsuleStatus(archived),
//     the delivered close-out the reaper and the publication refusal name;
//   - route/clear: a compare-and-set of workspaceState.workroomOverseer, read
//     by the workroom-stall attention source, plus a trail row.
// Merge state is read the way the reaper reads it: the latest verified GitHub
// observation, then positive local trunk reachability. Unknown never closes.

import { isRecord } from "@/lib/shared/coerce";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import { BUILD_PR_DELIVERY_STATUSES, readBuildPrDeliveryState } from "@/lib/build/build-pr-delivery-state";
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
  type BuildStudioCloseout,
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
  close: (action: Extract<OverseerAction, { kind: "close" }>, now: Date) => Promise<boolean>;
  /** Compare-and-set the room's overseer state and add its trail row. False on a lost race. */
  record: (action: Exclude<OverseerAction, { kind: "close" }>, now: Date) => Promise<boolean>;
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
      const applied = action.kind === "close" ? await input.effects.close(action, input.now) : await input.effects.record(action, input.now);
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

/** The PR delivery reconciler recorded a merge of this room's current PR and authored head. */
function buildStudioMerge(row: Pick<RoomRow, "executorKind" | "repositoryFullName" | "pullRequestNumber" | "pullRequestUrl" | "headSha" | "baseSha" | "workspaceState">): BuildStudioCloseout["merge"] {
  if (row.executorKind !== "build-studio") return null;
  const delivery = readBuildPrDeliveryState(row.workspaceState);
  const repository = row.repositoryFullName?.toLowerCase();
  const headSha = authoredHeadSha(row)?.toLowerCase();
  if (!repository || !headSha || delivery?.lastReadiness !== "merged" || delivery.repository.toLowerCase() !== repository
    || delivery.prNumber !== row.pullRequestNumber || delivery.prUrl !== row.pullRequestUrl
    || delivery.lastObservedHeadSha?.toLowerCase() !== headSha) return null;
  return { repository, prNumber: delivery.prNumber, headSha };
}

/** Pure: one loaded row, its item and its merge annotation, as the planner reads it. */
export function toOverseerRoom(row: RoomRow, item: ItemRow | null, merge: Pick<ReaperCapsuleRow, "deliveredSignal" | "pullRequestObservation">, inScan: boolean): OverseerRoom {
  const drive = isRecord(row.workspaceState) && isRecord(row.workspaceState.workroomDrive) ? row.workspaceState.workroomDrive : null;
  const custody = row.executorKind === "build-studio" ? { itemRowId: item?.id ?? null, merge: buildStudioMerge(row) } : null;
  return {
    id: row.id, capsuleId: row.capsuleId, status: row.status, idempotencyKey: row.idempotencyKey,
    scopeSnapshot: { scopeClaims: row.scopeClaims, updatedAt: row.updatedAt },
    shapeKey: readDeclaredWorkShapeKey(row.scopeClaims),
    itemKey: item?.itemId ?? row.backlogItemId, itemStatus: item?.status ?? null, itemEffortSize: item?.effortSize ?? null,
    leaseExpiresAt: row.leaseExpiresAt,
    merged: custody ? (custody.merge ? true : null) : merge.deliveredSignal?.merged ?? null,
    openPullRequest: merge.pullRequestObservation?.state === "open",
    pullRequestNumber: row.pullRequestNumber,
    authoredHead: authoredHeadSha(row) !== null,
    hold: readDriveHold(row.workspaceState),
    driveAction: typeof drive?.action === "string" ? drive.action : null,
    driveReason: typeof drive?.reason === "string" ? drive.reason : null,
    assigneePrincipalRef: overseerAssigneeOf(row),
    overseer: readOverseerState(row.workspaceState),
    inScan,
    ...(custody ? { buildStudioCloseout: custody } : {}),
  };
}

type OverseerDb = CapsuleDb & {
  backlogItem: { findMany(args: unknown): Promise<ItemRow[]> } & NonNullable<CapsuleDb["backlogItem"]>;
  workroom: CapsuleDb["workroom"] & { updateMany(args: unknown): Promise<{ count: number }> };
  $transaction<T>(fn: (tx: OverseerDb) => Promise<T>): Promise<T>;
};

const BUILD_STUDIO_CLOSEOUT_LIMIT = 200;

/** Separate budget from stage dispatch. Rows the writer cannot use must not consume the cap. */
async function loadBuildStudioCloseoutIds(db: OverseerDb): Promise<string[]> {
  if (!db.$queryRaw) return [];
  const rows = await db.$queryRaw`
    SELECT room."id"
    FROM "WorkCapsule" room
    CROSS JOIN LATERAL (SELECT COALESCE(room."workspaceState"->'prDelivery',
      room."workspaceState"#>'{buildStudio,delivery}') AS value) snapshot
    WHERE room."executorKind" = 'build-studio' AND room."archivedAt" IS NULL
      AND room."status" <> ALL(${TERMINAL_ROOM_STATUSES}::text[])
      AND (room."idempotencyKey" IS NULL OR room."idempotencyKey" NOT LIKE 'standing-room:%')
      AND snapshot.value->'schemaVersion' = '1'::jsonb
      AND snapshot.value->>'status' = ANY(${[...BUILD_PR_DELIVERY_STATUSES]}::text[])
      AND snapshot.value->>'lastReadiness' = 'merged'
      AND jsonb_typeof(snapshot.value->'repository') = 'string' AND room."repositoryFullName" <> ''
      AND lower(snapshot.value->>'repository') = lower(room."repositoryFullName")
      AND jsonb_typeof(snapshot.value->'prNumber') = 'number' AND room."pullRequestNumber" > 0
      AND snapshot.value->>'prNumber' = room."pullRequestNumber"::text
      AND jsonb_typeof(snapshot.value->'prUrl') = 'string' AND room."pullRequestUrl" <> ''
      AND snapshot.value->>'prUrl' = room."pullRequestUrl"
      AND jsonb_typeof(snapshot.value->'lastObservedHeadSha') = 'string' AND btrim(room."headSha") <> ''
      AND lower(snapshot.value->>'lastObservedHeadSha') = lower(btrim(room."headSha"))
      AND lower(btrim(room."headSha")) IS DISTINCT FROM lower(btrim(room."baseSha"))
      AND EXISTS (
        SELECT 1 FROM "BacklogItem" item
        WHERE (item."id" = room."backlogItemId" OR item."itemId" = room."backlogItemId")
          AND item."status" = ANY(${OVERSEER_TERMINAL_ITEM_STATUSES}::text[])
      )
      AND jsonb_typeof(room."scopeClaims") = 'array'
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
    LIMIT ${BUILD_STUDIO_CLOSEOUT_LIMIT}
  `;
  return Array.isArray(rows) ? rows.map((row: { id: string }) => row.id) : [];
}

/** Stage-drive rooms and their R5 siblings, plus a closeout-only Build Studio batch. */
export async function loadOverseerRooms(db: OverseerDb, roomIds: readonly string[], now: Date): Promise<OverseerRoom[]> {
  const driveIds = new Set(roomIds);
  const closeoutIds = new Set(await loadBuildStudioCloseoutIds(db).catch((error: unknown) => {
    console.warn("[workroom-overseer] Build Studio closeout lookup failed; ordinary duty continues:", error);
    return [];
  }));
  const selectedIds = [...new Set([...driveIds, ...closeoutIds])];
  if (selectedIds.length === 0) return [];
  const selected = (await db.workroom.findMany({ where: { id: { in: selectedIds } }, select: ROOM_SELECT })) as RoomRow[];
  // A custody change between selection and read cannot add a room to the generic duty.
  const scanned = selected.filter((row) => driveIds.has(row.id) || (closeoutIds.has(row.id) && row.executorKind === "build-studio"));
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
  const annotated: ReaperCapsuleRow[] = rows.map(({ row }) => ({ ...row, deliveredSignal: null, pullRequestObservation: null }));
  const generic = annotated.filter((row) => row.executorKind !== "build-studio");
  if (generic.length > 0) {
    const { annotateDeliveredSignals, annotateProviderDeliverySignals, loadLatestSuccessfulProviderPayloads } = await import("@/lib/work-capsules/work-capsule-reaper");
    const provider = await loadLatestSuccessfulProviderPayloads(db as never);
    await annotateProviderDeliverySignals(generic, provider.payloads, now, provider.confirmedAt);
    await annotateDeliveredSignals(generic);
  }
  return rows.map(({ row, inScan }, index) =>
    toOverseerRoom(row, row.backlogItemId ? itemByKey.get(row.backlogItemId) ?? null : null, annotated[index]!, inScan));
}

export function createOverseerEffects(loadDb: () => Promise<OverseerDb>): OverseerEffects {
  return {
    async close(action, now) {
      const db = await loadDb();
      const snapshot = action.room.scopeSnapshot;
      if (!snapshot || !(snapshot.updatedAt instanceof Date) || !Array.isArray(snapshot.scopeClaims)) return false;
      const ownership = snapshot.scopeClaims.filter(entry => isRecord(entry) && ("kind" in entry || "value" in entry));
      const claims = ownership.length ? parseOriginalScopeReleaseTargets(ownership) : [];
      if (!claims) return false;
      const written = await db.$transaction(async raw => {
        const tx = raw as OverseerDb;
        const custody = action.room.buildStudioCloseout;
        let lockedItem: Pick<ItemRow, "id" | "itemId" | "status"> | undefined;
        if (custody) {
          if (!tx.$queryRaw || !custody.itemRowId || !custody.merge) return null;
          // Acceptance and governed claims lock the item before the room.
          // Keep its terminal status stable through the closeout writes.
          const items = await tx.$queryRaw`
            SELECT "id", "itemId", "status" FROM "BacklogItem"
            WHERE "id" = ${custody.itemRowId}
            FOR SHARE
          `;
          lockedItem = Array.isArray(items) ? items[0] : undefined;
          if (!lockedItem || lockedItem.id !== custody.itemRowId || !OVERSEER_TERMINAL_ITEM_STATUSES.includes(lockedItem.status)) return null;
        }
        if (tx.$queryRaw) await tx.$queryRaw`SELECT "id" FROM "WorkCapsule" WHERE "id" = ${action.room.id} FOR UPDATE`;
        const current = await tx.workroom.findUnique({ where: { id: action.room.id } });
        if (!current || current.id !== action.room.id || TERMINAL_ROOM_STATUSES.includes(current.status)
          || !(current.updatedAt instanceof Date) || current.updatedAt.getTime() !== snapshot.updatedAt.getTime()
          || canonicalJson(current.scopeClaims) !== canonicalJson(snapshot.scopeClaims)) return null;
        if (custody || current.executorKind === "build-studio") {
          if (!lockedItem || (current.backlogItemId !== lockedItem.id && current.backlogItemId !== lockedItem.itemId)
            || !custody?.merge
            || canonicalJson(buildStudioMerge(current)) !== canonicalJson(custody.merge)) return null;
        }
        const { releaseWorkCapsuleScope, updateWorkCapsuleStatus } = await import("@/lib/work-capsules/work-capsule-store");
        if (claims.length > 0) {
          await releaseWorkCapsuleScope({ db: tx, capsuleId: action.room.capsuleId, expectedRoomId: action.room.id,
            claims, actor: OVERSEER_ACTOR, now });
        }
        await updateWorkCapsuleStatus({ db: tx, capsuleId: action.room.capsuleId, status: "archived", reason: action.summary, actor: OVERSEER_ACTOR, now });
        return { activityId: await writeTrailRow(tx, action, { ...action.facts, releasedClaims: claims.length, status: "archived" }) };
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
