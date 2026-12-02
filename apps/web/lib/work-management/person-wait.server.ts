import { prisma, type Prisma } from "@dpf/db";
import { ensureCapsuleWorkItemAnchorWithPrisma } from "@/lib/work-capsules/capsule-workitem-anchor.server";
import {
  BACKLOG_ITEM_SOURCE_TYPE, WORK_CAPSULE_SOURCE_TYPE,
} from "@/lib/work-capsules/capsule-workitem-anchor";
import { evaluateWorkCasePolicy } from "./policy-envelope";
import { projectWorkCaseState } from "./status-projection";
import { readWorkspaceRoomPolicy } from "./workspace-room-access";
import { getWorkCaseSourceEntry } from "./source-registry";
import { resolveAgentWorkroomAccess, resolveHumanWorkroomAccess } from "./workroom-agent-access.server";
import {
  applyPersonWait, ownerRoomBlocks, parsePersonWaitReceipt, PERSON_WAIT_MESSAGE_TYPE, PersonWaitError, sameAnchorSnapshot, workroomCaseRouteId,
  type AnchorSnapshot, type PersonWaitRequest,
} from "./person-wait";

const anchorSelect = {
  id: true, itemId: true, sourceType: true, sourceId: true, status: true, evidence: true,
  assignedToType: true, assignedToUserId: true, assignedToAgentId: true, dueAt: true,
} as const;
const roomSelect = {
  id: true, capsuleId: true, title: true, backlogItemId: true, workItemId: true, status: true, archivedAt: true,
  taskRun: { select: { taskRunId: true } },
} as const;

function snapshot(row: Omit<AnchorSnapshot, "dueAt"> & { dueAt: Date | null }): AnchorSnapshot {
  const { status, assignedToType, assignedToUserId, assignedToAgentId, dueAt } = row;
  return { status, assignedToType, assignedToUserId, assignedToAgentId, dueAt: dueAt?.toISOString() ?? null };
}

/** Only the approved envelope executor calls this, inside its transaction.
 * The anchor lock serializes all room siblings and protects the receipt chain. */
export async function writePersonWait(tx: Prisma.TransactionClient, input: {
  capsuleId: string; request: PersonWaitRequest; actor: { userId: string; agentId: string };
  reason: string; envelopeId: string;
}) {
  let room = await tx.workroom.findUnique({ where: { capsuleId: input.capsuleId }, select: roomSelect });
  if (!room || !ownerRoomBlocks(room)) throw new PersonWaitError("policy-denied", "This Workroom is not available for action.");

  const assertActionAccess = async (id: string) => {
    const access = await resolveAgentWorkroomAccess({ ...input.actor, workroomId: id, requested: "action" }, tx);
    if (access.decision.level !== "action") throw new PersonWaitError("policy-denied", "The actor cannot act in this Workroom.");
  };
  if (!room.workItemId) {
    await assertActionAccess(room.id);
    try {
      // Siblings may both need to repair a missing link before an anchor exists to lock.
      const source = room.backlogItemId
        ? [BACKLOG_ITEM_SOURCE_TYPE, room.backlogItemId] : [WORK_CAPSULE_SOURCE_TYPE, room.capsuleId];
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(source)}, 0))`;
      room = await tx.workroom.findUniqueOrThrow({ where: { id: room.id }, select: roomSelect });
      if (!room.workItemId && !await ensureCapsuleWorkItemAnchorWithPrisma(room, tx)) {
        throw new PersonWaitError("anchor-unavailable", "The Workroom anchor could not be created.");
      }
      room = await tx.workroom.findUniqueOrThrow({ where: { id: room.id }, select: roomSelect });
    } catch {
      throw new PersonWaitError("anchor-unavailable", "The Workroom anchor could not be resolved or created.");
    }
  }

  const anchorId = room.workItemId;
  if (!anchorId) throw new PersonWaitError("anchor-unavailable", "The Workroom has no anchor.");
  await tx.$queryRaw`SELECT id FROM "WorkItem" WHERE id = ${anchorId} FOR UPDATE`;

  const [currentRoom, anchor] = await Promise.all([
    tx.workroom.findUnique({ where: { id: room.id }, select: roomSelect }),
    tx.workItem.findUnique({ where: { id: anchorId }, select: anchorSelect }),
  ]);
  if (!anchor || currentRoom?.workItemId !== anchorId) {
    throw new PersonWaitError("anchor-unavailable", "The Workroom anchor changed or is unavailable.");
  }
  if (!ownerRoomBlocks(currentRoom)) throw new PersonWaitError("policy-denied", "This Workroom is not available for action.");
  await assertActionAccess(currentRoom.id);

  let lastRecordedAt: Date | undefined;
  const applied = await applyPersonWait({
    ...input, store: {
      anchor: snapshot(anchor),
      async latestReceipt() {
        const latest = await tx.workItemMessage.findFirst({
          where: { workItemId: anchorId, messageType: PERSON_WAIT_MESSAGE_TYPE },
          orderBy: [{ createdAt: "desc" }, { messageId: "desc" }],
          select: { messageId: true, structuredPayload: true, createdAt: true },
        });
        lastRecordedAt = latest?.createdAt;
        return latest && { id: latest.messageId, payload: latest.structuredPayload };
      },
      ownerRoom: capsuleId => tx.workroom.findUnique({
        where: { capsuleId }, select: { status: true, archivedAt: true },
      }),
      async activeAssignee(requested) {
        if (requested.userId) {
          const user = await tx.user.findUnique({ where: { id: requested.userId }, select: { id: true, isActive: true } });
          return user?.isActive ? { userId: user.id, agentId: null } : null;
        }
        const matches = await tx.agent.findMany({
          where: { OR: [{ id: requested.agentId }, { agentId: requested.agentId }] },
          select: { id: true, status: true, archived: true }, take: 2,
        });
        const agent = matches[0];
        return matches.length === 1 && agent?.status === "active" && !agent.archived
          ? { userId: null, agentId: agent.id } : null;
      },
      async independentlyAdmitted(type, id) {
        const refs = readWorkspaceRoomPolicy(anchor.evidence).actionPrincipalRefs;
        if (!refs?.length) return false;
        // Canonical assignment PKs and the room policy's semantic Principal
        // refs are intentionally different identifiers.
        const agent = type === "agent" ? await tx.agent.findUnique({ where: { id }, select: { agentId: true } }) : null;
        const aliasValue = type === "agent" ? agent?.agentId : id;
        if (!aliasValue) return false;
        const alias = await tx.principalAlias.findFirst({
          where: { aliasType: type, aliasValue, issuer: "" },
          select: { principal: { select: { principalId: true, kind: true, status: true } } },
        });
        const principal = alias?.principal;
        return principal?.status === "active" && principal.kind === (type === "agent" ? "agent" : "human")
          && refs.includes(principal.principalId);
      },
      async policy(request) {
        const source = getWorkCaseSourceEntry(anchor.sourceType);
        let decisionInteractionId: string | null = null;
        if (request.action === "needs-auth" && request.decisionInteractionId) {
          const decision = await tx.decisionInteraction.findUnique({
            where: { interactionId: request.decisionInteractionId },
            select: { interactionId: true, routeContext: true, taskRunId: true },
          });
          const exactRoute = decision?.routeContext && workroomCaseRouteId(decision.routeContext) === input.capsuleId;
          const exactTask = decision?.taskRunId && decision.taskRunId === currentRoom.taskRun?.taskRunId;
          if (decision && (exactRoute || exactTask)) decisionInteractionId = decision.interactionId;
        }
        const sourceId = anchor.sourceId ?? anchor.itemId;
        return evaluateWorkCasePolicy({
          action: request.action, caseRef: { caseId: `${anchor.sourceType}:${sourceId}`, sourceId, sourceType: anchor.sourceType },
          currentState: projectWorkCaseState({ workItem: anchor }),
          envelope: {
            autonomyMode: "supervised",
            receiptPolicy: source ? { required: true, kind: source.receiptPolicy.defaultReceiptKind } : undefined,
          },
          coworkerEnvelope: { envelopeId: input.envelopeId, status: "approved" },
          decisionInteractionId,
        });
      },
      async write(receipt) {
        const { dueAt, ...fields } = receipt.written;
        const readback = await tx.workItem.update({
          where: { id: anchorId }, data: { ...fields, dueAt: dueAt ? new Date(dueAt) : null }, select: anchorSelect,
        });
        // Postgres now() is transaction start, which can predate the previous
        // receipt for a transaction queued on the lock. Keep this chain ordered.
        const createdAt = new Date(Math.max(Date.now(), (lastRecordedAt?.getTime() ?? 0) + 1));
        const { messageId } = await tx.workItemMessage.create({
          data: {
            workItemId: anchorId, messageType: PERSON_WAIT_MESSAGE_TYPE, body: receipt.reason, createdAt,
            senderType: "agent", senderUserId: input.actor.userId, senderAgentId: input.actor.agentId,
            structuredPayload: receipt,
          },
          select: { messageId: true },
        });
        return { receiptId: messageId, anchor: snapshot(readback) };
      },
    },
  });
  return { capsuleId: input.capsuleId, workItemId: anchor.itemId, receiptId: applied.receiptId, ...applied.anchor };
}

/** Room-specific readback. A shared anchor's assignment is not a sibling's
 * hold. Return only a currently matching receipt to an admitted reader. */
export async function readPersonWait(input: {
  workroomId: string; userId: string; agentId?: string;
}, db = prisma) {
  return db.$transaction(async tx => {
    const row = await tx.workroom.findUnique({ where: { id: input.workroomId }, select: {
      capsuleId: true,
      workItem: { select: {
        ...anchorSelect,
        messages: { where: { messageType: PERSON_WAIT_MESSAGE_TYPE },
          orderBy: [{ createdAt: "desc" }, { messageId: "desc" }], take: 1,
          select: { messageId: true, structuredPayload: true },
        },
      } },
    } });
    if (!row?.workItem) return null;
    const item = row.workItem;
    const latest = item.messages[0];
    const receipt = latest && parsePersonWaitReceipt(latest.structuredPayload);
    if (!latest || !receipt || receipt.operation === "resume" || receipt.capsuleId !== row.capsuleId) return null;
    const current = snapshot(item);
    if (!sameAnchorSnapshot(current, receipt.written)) return null;
    const access = input.agentId
      ? await resolveAgentWorkroomAccess({ ...input, agentId: input.agentId, requested: "content" }, tx)
      : await resolveHumanWorkroomAccess({ ...input, requested: "content" }, tx);
    if (access.decision.level !== "content") return null;
    const projection = projectWorkCaseState({ workItem: item });
    return { capsuleId: row.capsuleId, workItemId: item.itemId, receiptId: latest.messageId, ...current,
      state: projection.state, blockingActorKind: projection.blockingActorKind };
  }, { isolationLevel: "RepeatableRead" });
}
