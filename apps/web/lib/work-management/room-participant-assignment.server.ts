import { prisma, type Prisma } from "@dpf/db";

import {
  parsePersistedWorkroomParticipantAssignment,
  type PersistedWorkroomParticipantAssignment,
} from "./room-participant-assignment";
import type { WorkroomParticipantRole } from "./room-types";

type AssignmentDb = {
  principal: {
    findFirst: (args: {
      where: { principalId: string; status?: string };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
  workroomParticipant: {
    upsert: (args: Prisma.WorkroomParticipantUpsertArgs) => Promise<unknown>;
  };
};

function roleKind(kind: string): "person" | "agent" | "system" | "external" {
  if (kind === "agent") return "agent";
  if (kind === "system" || kind === "service") return "system";
  if (kind === "external") return "external";
  return "person";
}

export function mapPersistedParticipantRow(row: {
  assignmentSource: "explicit" | "legacy";
  roles: WorkroomParticipantRole[];
  enteredReason: string | null;
  currentWorkSummary: string | null;
  principal: {
    principalId: string;
    displayName: string;
    kind: string;
    authorityMode: string | null;
    sponsorPrincipal: { principalId: string; displayName: string } | null;
  };
}): {
  principalRef: string;
  displayName: string;
  kind: "person" | "agent" | "system" | "external";
  roles: WorkroomParticipantRole[];
  assignmentSource: "explicit" | "legacy";
  enteredReason: string | null;
  currentWorkSummary: string | null;
  sponsorPrincipalRef: string | null;
  sponsorDisplayName: string | null;
  authoritySummary: string;
} {
  const mode = row.principal.authorityMode?.trim();
  const kind = roleKind(row.principal.kind);
  return {
    principalRef: row.principal.principalId,
    displayName: row.principal.displayName,
    kind,
    roles: [...row.roles],
    assignmentSource: row.assignmentSource,
    enteredReason: row.enteredReason,
    currentWorkSummary: row.currentWorkSummary,
    sponsorPrincipalRef: row.principal.sponsorPrincipal?.principalId ?? null,
    sponsorDisplayName: row.principal.sponsorPrincipal?.displayName ?? null,
    authoritySummary: kind === "agent"
      ? (mode
        ? `Acts ${mode}; consequential work remains governed`
        : "May contribute within the room; consequential work remains governed")
      : (mode ? `Participates with ${mode} authority` : "Participates within assigned room authority"),
  };
}

export async function persistWorkroomParticipantAssignment(
  input: PersistedWorkroomParticipantAssignment,
  db: AssignmentDb = prisma as unknown as AssignmentDb,
): Promise<{ workroomId: string; principalId: string } | null> {
  const parsed = parsePersistedWorkroomParticipantAssignment(input);
  const principal = await db.principal.findFirst({
    where: { principalId: parsed.principalRef, status: "active" },
    select: { id: true },
  });
  if (!principal) return null;
  await writeParticipantAssignment(db, parsed, principal.id);
  return { workroomId: parsed.workroomId, principalId: principal.id };
}

async function writeParticipantAssignment(
  db: AssignmentDb,
  parsed: PersistedWorkroomParticipantAssignment,
  principalId: string,
): Promise<void> {
  await db.workroomParticipant.upsert({
    where: {
      workroomId_principalId: {
        workroomId: parsed.workroomId,
        principalId,
      },
    },
    create: {
      workroomId: parsed.workroomId,
      principalId,
      roles: parsed.roles,
      assignmentSource: parsed.assignmentSource,
      enteredReason: parsed.enteredReason,
      currentWorkSummary: parsed.currentWorkSummary,
      lifecycle: "active",
    },
    update: {
      roles: parsed.roles,
      assignmentSource: parsed.assignmentSource,
      enteredReason: parsed.enteredReason,
      currentWorkSummary: parsed.currentWorkSummary,
      lifecycle: "active",
      lifecycleAt: null,
      lifecycleReason: null,
    },
  });
}

export async function persistExplicitWorkroomAssignmentsForWorkItem(input: {
  workItemId: string;
  principalRef: string;
  roles: WorkroomParticipantRole[];
  enteredReason: string | null;
}): Promise<void> {
  const rooms = await prisma.workroom.findMany({
    where: { workItemId: input.workItemId },
    select: { id: true },
  });
  for (const room of rooms) {
    const assignment = parsePersistedWorkroomParticipantAssignment({
      workroomId: room.id,
      principalRef: input.principalRef,
      roles: input.roles,
      assignmentSource: "explicit",
      enteredReason: input.enteredReason,
      currentWorkSummary: null,
    });
    await prisma.$transaction(async (tx) => {
      const principal = await tx.principal.findFirst({
        where: { principalId: assignment.principalRef, status: "active" }, select: { id: true },
      });
      if (!principal) return;
      // Even a contributor-only update can remove an existing coordinator.
      // Share the appointment writer's room lock before inspecting custody.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "WorkCapsule" WHERE "id" = ${room.id} FOR UPDATE`;
      if (locked.length !== 1) return;
      const previous = await tx.workroomParticipant.findUnique({
        where: { workroomId_principalId: { workroomId: room.id, principalId: principal.id } },
        select: { roles: true, lifecycle: true },
      });
      const wasCoordinator = previous?.lifecycle === "active" && previous.roles.includes("coordinator");
      await writeParticipantAssignment(tx, assignment, principal.id);
      if (wasCoordinator !== assignment.roles.includes("coordinator")) {
        await tx.workroom.update({
          where: { id: room.id },
          data: { coordinatorDecisionGeneration: { increment: 1 } },
        });
      }
    });
  }
}
