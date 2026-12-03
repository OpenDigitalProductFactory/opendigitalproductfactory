import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  rooms: vi.fn(), transaction: vi.fn(), lock: vi.fn(), read: vi.fn(), upsert: vi.fn(),
  advance: vi.fn(), principal: vi.fn(),
}));
vi.mock("@dpf/db", () => ({
  prisma: {
    workroom: { findMany: db.rooms },
    principal: { findFirst: db.principal },
    workroomParticipant: { upsert: db.upsert },
    $transaction: db.transaction,
  },
}));

import { persistExplicitWorkroomAssignmentsForWorkItem } from "./room-participant-assignment.server";

beforeEach(() => {
  vi.resetAllMocks();
  db.rooms.mockResolvedValue([{ id: "room-1" }]);
  db.lock.mockResolvedValue([{ id: "room-1" }]);
  db.principal.mockResolvedValue({ id: "human-1" });
  db.transaction.mockImplementation(async (run) => run({
    $queryRaw: db.lock,
    workroom: { update: db.advance },
    principal: { findFirst: db.principal },
    workroomParticipant: { findUnique: db.read, upsert: db.upsert },
  }));
});

it.each([
  { previous: null, role: "coordinator", advances: true },
  { previous: { lifecycle: "active", roles: ["coordinator"] }, role: "contributor", advances: true },
  { previous: { lifecycle: "removed", roles: ["coordinator"] }, role: "coordinator", advances: true },
  { previous: { lifecycle: "active", roles: ["coordinator"] }, role: "coordinator", advances: false },
  { previous: null, role: "contributor", advances: false },
] as const)("$role assignment after $previous advances custody: $advances", async ({ previous, role, advances }) => {
  db.read.mockResolvedValue(previous);
  await persistExplicitWorkroomAssignmentsForWorkItem({
    workItemId: "item-1", principalRef: "PRN-fixture", roles: [role], enteredReason: null,
  });

  expect(db.transaction).toHaveBeenCalledTimes(1);
  expect(db.lock).toHaveBeenCalledBefore(db.read);
  expect(db.read).toHaveBeenCalledBefore(db.upsert);
  expect(db.upsert).toHaveBeenCalledTimes(1);
  if (advances) {
    expect(db.advance).toHaveBeenCalledExactlyOnceWith({
      where: { id: "room-1" }, data: { coordinatorDecisionGeneration: { increment: 1 } },
    });
  } else {
    expect(db.advance).not.toHaveBeenCalled();
  }
});
