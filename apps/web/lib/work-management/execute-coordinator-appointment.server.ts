// The one write path for a room's Process Overseer: validate, stand the
// incumbent down, record the handover, write the appointee (BI-F63200A8,
// BI-061B2BC0). appoint_room_coordinator and the account handover
// (BI-F25A5FC7) both call this, so a room's owner changes by one rule.

import { randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@dpf/db";

import { err, ok, type ActionResult } from "@/lib/shared/action-result";
import { CommandIdConflictError, commandPayloadBinding, ReplayedCommandRejection, runReceiptedCommand, type ReceiptDb } from "@/lib/work-capsules/command-receipts";

import { COORDINATOR_ROLES, planCoordinatorAppointment, rolesAfterStandDown } from "./appoint-room-coordinator";
import { persistWorkroomParticipantAssignment } from "./room-participant-assignment.server";
import { appendRoomPolicyParticipant } from "./room-policy";
import { loadRoomMembersForWorkItem } from "./room-policy-members.server";
import { readWorkspaceRoomPolicy } from "./workspace-room-access";

export type ExecutedAppointment = {
  capsuleId: string;
  principalRef: string;
  displayName: string;
  decisionGeneration: number;
};

type CoordinatorAppointment = {
  capsuleId: string;
  principalRef: string;
  replaceExisting: boolean;
  reason: string | null;
  /** Older callers take the current snapshot at admission; continuations bind their prior snapshot. */
  expectedGeneration?: number;
  commandId?: string;
  kind?: "appointment" | "session-roll";
};

class AppointmentRefusal extends Error {
  constructor(readonly code: string, detail: string) {
    super(`${code}: ${detail}`);
  }
}

export async function executeCoordinatorAppointment(input: CoordinatorAppointment): Promise<ActionResult<ExecutedAppointment>> {
  const target = await prisma.workroom.findUnique({
    where: { capsuleId: input.capsuleId },
    select: { id: true, coordinatorDecisionGeneration: true },
  });
  if (!target) return err(`workroom_not_found: no Workroom ${input.capsuleId}.`);
  const expected = input.expectedGeneration ?? target.coordinatorDecisionGeneration;
  if (!Number.isInteger(expected) || expected < 0 || expected >= 2_147_483_647) {
    return err("invalid_coordinator_generation: The expected Workroom generation cannot be incremented.");
  }
  // A continuation must carry the generation and command id it was admitted for.
  if ((input.kind === "session-roll" || input.commandId !== undefined)
    && (input.expectedGeneration === undefined || !input.commandId?.trim())) {
    return err("coordinator_command_binding_required: Supply the admitted generation and command id.");
  }

  try {
    return await runReceiptedCommand({
      db: prisma as unknown as ReceiptDb,
      authorityScopeKey: `workroom-coordinator:${target.id}`,
      commandId: input.commandId ?? randomUUID(),
      commandType: "coordinator-custody",
      target: { kind: "workroom", id: input.capsuleId },
      expectedRoomRowId: target.id,
      payloadBinding: commandPayloadBinding({ principalRef: input.principalRef, expected,
        kind: input.kind ?? "appointment", replaceExisting: input.replaceExisting, reason: input.reason }),
      run: (tx) => writeCoordinatorAppointment(tx as unknown as Prisma.TransactionClient, input, expected),
      rejectionOf: (error) => error instanceof AppointmentRefusal
        ? { code: error.code, message: error.message } : null,
    });
  } catch (error) {
    if (error instanceof CommandIdConflictError) return err(`${error.code}: ${error.message}`);
    if (error instanceof AppointmentRefusal || error instanceof ReplayedCommandRejection) return err(error.message);
    throw error;
  }
}

async function writeCoordinatorAppointment(
  tx: Prisma.TransactionClient, input: CoordinatorAppointment, expected: number,
): Promise<ActionResult<ExecutedAppointment>> {
  const current = await tx.workroom.findUnique({
    where: { capsuleId: input.capsuleId },
    select: { id: true, coordinatorDecisionGeneration: true },
  });
  if (current?.coordinatorDecisionGeneration !== expected) {
    throw new AppointmentRefusal("stale_coordinator_generation", "The Workroom coordinator has already changed.");
  }
  const plan = await planCoordinatorAppointment({
    db: tx as never,
    capsuleId: input.capsuleId,
    principalRef: input.principalRef,
    replaceExisting: input.replaceExisting,
  });
  if (!plan.ok) throw new AppointmentRefusal("coordinator_appointment_refused", plan.error);
  const appointed = plan.data;

  if (input.kind === "session-roll") {
    const incumbent = await tx.workroomParticipant.findMany({
      where: { workroomId: appointed.workroomId, lifecycle: "active", roles: { has: "coordinator" } },
      select: { principal: { select: { principalId: true } } },
    });
    if (incumbent.length !== 1 || incumbent[0]?.principal.principalId !== input.principalRef) {
      throw new AppointmentRefusal("coordinator_role_changed", "Only the current coordinator can roll within the same role.");
    }
  }
  const advanced = await tx.workroom.updateMany({
    where: { id: current.id, coordinatorDecisionGeneration: expected },
    data: { coordinatorDecisionGeneration: { increment: 1 } },
  });
  if (advanced.count !== 1) {
    throw new AppointmentRefusal("stale_coordinator_generation", "The Workroom coordinator has already changed.");
  }
  // A session rollover fences the old generation without rewriting the person's roles.
  if (input.kind === "session-roll") {
    return ok({ capsuleId: appointed.capsuleId, principalRef: appointed.principalRef,
      displayName: appointed.displayName, decisionGeneration: expected + 1 });
  }

  // Demotion, appointment, policy and generation are committed together.
  for (const outgoing of appointed.standDown) {
    await tx.workroomParticipant.update({
      where: { id: outgoing.participantId },
      data: {
        roles: rolesAfterStandDown(outgoing.roles),
        lifecycleReason: `Stood down as Process Overseer: handed over to ${appointed.principalRef}.`,
      },
    });
    await tx.workroomActivity.create({
      data: {
        workCapsuleId: appointed.workroomId,
        kind: "coworker-handoff",
        summary: `Process Overseer handed over to ${appointed.displayName} (${appointed.principalRef}).`,
        payload: {
          fromPrincipalId: outgoing.principalId,
          toPrincipalRef: appointed.principalRef,
          rolesRetained: rolesAfterStandDown(outgoing.roles),
          reason: input.reason,
        },
      },
    });
  }

  const written = await persistWorkroomParticipantAssignment({
    workroomId: appointed.workroomId,
    principalRef: appointed.principalRef,
    roles: COORDINATOR_ROLES,
    assignmentSource: "explicit",
    enteredReason: input.reason || "Appointed as the room's Process Overseer.",
    currentWorkSummary: null,
  }, tx);
  if (!written) throw new AppointmentRefusal("assignment_failed", "The participant row could not be written.");

  // An explicit WorkItem policy narrows the persisted roster. Keep the one
  // canonical appointment writer responsible for synchronizing both, or a
  // newly appointed owner remains excluded by the stale policy that made the
  // room need recovery in the first place (BI-B8142BB4).
  if (appointed.workItemId) {
    const item = await tx.workItem.findUnique({
      where: { id: appointed.workItemId },
      select: { evidence: true },
    });
    const policy = readWorkspaceRoomPolicy(item?.evidence);
    const restrictsAdmission = policy.admittedPrincipalRefs !== undefined || policy.actionPrincipalRefs !== undefined;
    if (item && restrictsAdmission) {
      const evidence = appendRoomPolicyParticipant(item.evidence, {
        principalRef: appointed.principalRef,
        roles: COORDINATOR_ROLES,
        canAct: true,
        enteredReason: input.reason || "Appointed as the room's Process Overseer.",
      }, await loadRoomMembersForWorkItem(appointed.workItemId, tx));
      await tx.workItem.update({
        where: { id: appointed.workItemId },
        data: { evidence: evidence as never },
      });
    }
  }
  return ok({ capsuleId: appointed.capsuleId, principalRef: appointed.principalRef, displayName: appointed.displayName, decisionGeneration: expected + 1 });
}
