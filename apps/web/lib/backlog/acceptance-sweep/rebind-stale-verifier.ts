import { ACCEPTANCE_SWEEP_AGENT_ID } from "@dpf/db/acceptance-sweep-config";
import type { Prisma } from "@dpf/db";
import { isRecord } from "@/lib/shared/coerce";
import { runsInPlatform } from "@/lib/coworker-lifecycle/execution-runtime";
import { coworkerAuthorityAgentId } from "@/lib/coworker-identity";
import { isToolAllowedByGrants, persistedAgentToolGrants } from "@/lib/tak/agent-grants";
import { ACCEPTANCE_VERIFICATION_SHAPE_KEY, ACCEPTANCE_VERIFIER_ROLE } from "@/lib/work-management/acceptance-verification-shape";
import { TERMINAL_WORKROOM_STATUSES } from "@/lib/work-management/standing-room-nesting";
import { readWorkShapeRoleBindings, resolveWorkShapeClaim } from "@/lib/work-management/workroom-shape-claim";
import { ACCEPTANCE_ROOM_SOURCE, acceptanceRoomCapsuleId, acceptanceRoomKey, ROOM_VERIFIER_REASON } from "./acceptance-room-identity";
import { loadItemDeliveryActorIds, type DeliveryActorDb } from "./delivery-actors";
import { acceptanceStewardDriveTaskId } from "./steward-objective-mapping-authority";

export type RebindVerifierInput = {
  itemId: string;
  fromAgentId: string;
  toAgentId: string;
  objective: string;
  requiredWriters: readonly string[];
};

type RebindResult = "rebound" | "verifier-assignment-changed" | "verifier-execution-unsettled" | "verifier-replacement-ineligible" | "verifier-room-admission-unavailable";
export type RebindAcceptanceVerifier = (input: RebindVerifierInput) => Promise<RebindResult>;
export type RebindVerifierDb = Pick<Prisma.TransactionClient, "$queryRaw" | "agent" | "principal" | "workroom"
  | "scheduledAgentTask" | "taskRun" | "backlogItem" | "workroomParticipant" | "workroomActivity"> & DeliveryActorDb;

function replaceBinding(claims: Prisma.JsonValue, toAgentId: string, at: Date): Prisma.InputJsonValue | null {
  const entries = Array.isArray(claims) ? claims : [claims];
  const slot = entries.findIndex(entry => isRecord(entry) && isRecord(entry.workShapeRoleBindings));
  if (slot < 0) return null;
  const current = entries[slot];
  if (!isRecord(current)) return null;
  return entries.map((entry, index) => index === slot ? {
    ...current,
    workShapeRoleBindings: { ...readWorkShapeRoleBindings(claims), [ACCEPTANCE_VERIFIER_ROLE]: `agent:${toAgentId}` },
    recordedAt: at.toISOString(),
  } : entry) as Prisma.InputJsonValue;
}

/** Runs inside the acceptance sweep's serializable write fence. An assignment
 * changes in place; Drive's existing checkpoints and retry budget stay intact. */
export async function rebindStaleAcceptanceVerifier(db: RebindVerifierDb, input: RebindVerifierInput): Promise<RebindResult> {
  const { itemId, fromAgentId, toAgentId, objective, requiredWriters } = input;
  const key = acceptanceRoomKey(itemId);
  // Same lock order as scheduling: room before its stage task.
  const [locked] = await db.$queryRaw<Array<{ id: string; now: Date }>>`
    SELECT id, clock_timestamp() AS now FROM "WorkCapsule" WHERE "idempotencyKey" = ${key} FOR UPDATE`;
  if (!locked) return "verifier-assignment-changed";
  const room = await db.workroom.findUnique({ where: { id: locked.id },
    select: { capsuleId: true, source: true, status: true, archivedAt: true, scopeClaims: true, outcomeAnchor: true, leaseExpiresAt: true, workspaceState: true } });
  const shape = resolveWorkShapeClaim(room?.scopeClaims);
  if (!room || room.capsuleId !== acceptanceRoomCapsuleId(itemId) || room.source !== ACCEPTANCE_ROOM_SOURCE
    || room.archivedAt || TERMINAL_WORKROOM_STATUSES.has(room.status) || shape?.key !== ACCEPTANCE_VERIFICATION_SHAPE_KEY
    || !isRecord(room.outcomeAnchor) || room.outcomeAnchor.kind !== "backlog-item" || room.outcomeAnchor.id !== itemId
    || readWorkShapeRoleBindings(room.scopeClaims)[ACCEPTANCE_VERIFIER_ROLE] !== `agent:${fromAgentId}`) return "verifier-assignment-changed";
  if (room.leaseExpiresAt && room.leaseExpiresAt >= locked.now) return "verifier-execution-unsettled";

  const taskId = acceptanceStewardDriveTaskId(itemId);
  await db.$queryRaw`SELECT id FROM "ScheduledAgentTask" WHERE "taskId" = ${taskId} FOR UPDATE`;
  const task = await db.scheduledAgentTask.findUnique({ where: { taskId }, select: {
    agentId: true, isActive: true, lastStatus: true, taskRunId: true, ownerUserId: true,
  } });
  // Missing task history is not proof that a previously queued attempt never ran.
  const workspace = isRecord(room.workspaceState) ? room.workspaceState : {};
  const drive = isRecord(workspace.workroomDrive) ? workspace.workroomDrive : {};
  if (!task && (workspace.workroomDispatchCheckpoint != null || drive.taskId != null)) return "verifier-execution-unsettled";
  if (task) {
    if (task.isActive || task.agentId !== fromAgentId || task.lastStatus !== "error" || !task.taskRunId) return "verifier-execution-unsettled";
    const run = await db.taskRun.findUnique({ where: { taskRunId: task.taskRunId }, select: {
      status: true, completedAt: true, currentAgentId: true, userId: true, progressPayload: true, a2aMetadata: true,
    } });
    const source = isRecord(run?.a2aMetadata) && isRecord(run.a2aMetadata.sourceRef) ? run.a2aMetadata.sourceRef : null;
    if (!run || run.status !== "failed" || !run.completedAt || run.userId !== task.ownerUserId
      || run.currentAgentId !== fromAgentId || source?.kind !== "scheduled-task" || source.id !== taskId
      || !isRecord(run.progressPayload) || run.progressPayload.terminalOutcome !== "not-dispatched") return "verifier-execution-unsettled";
  }

  const item = await db.backlogItem.findUnique({ where: { itemId }, select: { status: true } });
  if (item?.status !== "awaiting-acceptance") return "verifier-assignment-changed";
  const actors = await loadItemDeliveryActorIds(db, itemId);
  const canonical = coworkerAuthorityAgentId(toAgentId);
  if (canonical === coworkerAuthorityAgentId(fromAgentId) || !actors.ok || actors.data.some(id => coworkerAuthorityAgentId(id) === canonical)) return "verifier-replacement-ineligible";
  const grantRows = { toolGrants: true, toolGrantRevocations: true } as const;
  const previous = await db.agent.findUnique({ where: { agentId: coworkerAuthorityAgentId(fromAgentId) }, include: grantRows });
  if (requiredWriters.every(tool => isToolAllowedByGrants(tool, persistedAgentToolGrants(previous)))) return "verifier-assignment-changed";
  const agent = await db.agent.findUnique({ where: { agentId: canonical }, include: { ...grantRows, executionConfig: true } });
  if (!agent || agent.status !== "active" || agent.archived || agent.lifecycleStage !== "production"
    || !runsInPlatform(agent.executionConfig?.executionType)
    || requiredWriters.some(tool => !isToolAllowedByGrants(tool, persistedAgentToolGrants(agent)))) return "verifier-replacement-ineligible";

  const replacement = await db.principal.findFirst({ where: {
    kind: "agent", status: "active", aliases: { some: { aliasType: "agent", issuer: "", aliasValue: canonical } },
  }, select: { id: true } });
  if (!replacement) return "verifier-room-admission-unavailable";
  const membership = await db.workroomParticipant.findUnique({ where: {
    workroomId_principalId: { workroomId: locked.id, principalId: replacement.id },
  }, select: { lifecycle: true, roles: true } });
  if (membership && (membership.lifecycle !== "active" || !membership.roles.includes("contributor"))) return "verifier-room-admission-unavailable";

  const scopeClaims = replaceBinding(room.scopeClaims, toAgentId, locked.now);
  if (!scopeClaims) return "verifier-assignment-changed";
  if (!membership) await db.workroomParticipant.create({ data: {
    workroomId: locked.id, principalId: replacement.id, roles: ["contributor"], assignmentSource: "explicit",
    enteredReason: ROOM_VERIFIER_REASON, lifecycle: "active",
  } });
  // Retire only the outgoing membership this router created for verification.
  await db.workroomParticipant.updateMany({ where: {
    workroomId: locked.id, lifecycle: "active", roles: { equals: ["contributor"] },
    assignmentSource: "explicit", enteredReason: ROOM_VERIFIER_REASON,
    principal: { kind: "agent", aliases: { some: { aliasType: "agent", issuer: "", aliasValue: fromAgentId } } },
  }, data: { lifecycle: "superseded", lifecycleAt: locked.now, lifecycleReason: "Acceptance verifier reassigned." } });
  await db.workroom.update({ where: { id: locked.id }, data: { scopeClaims, objective, lastSyncedAt: locked.now } });
  await db.workroomActivity.create({ data: {
    workCapsuleId: locked.id, kind: "acceptance-verifier-rebound", summary: `Acceptance verification moved from ${fromAgentId} to ${toAgentId}.`,
    payload: { itemId, fromAgentId, toAgentId, requiredWriters: [...requiredWriters] }, recordedByAgentId: ACCEPTANCE_SWEEP_AGENT_ID,
  } });
  return "rebound";
}
