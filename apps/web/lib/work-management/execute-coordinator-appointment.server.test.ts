import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  room: vi.fn(), principal: vi.fn(), participants: vi.fn(), participantUpdate: vi.fn(),
  activityCreate: vi.fn(), workItemFind: vi.fn(), workItemUpdate: vi.fn(), persist: vi.fn(), members: vi.fn(),
  tx: vi.fn(), query: vi.fn(), sql: vi.fn(), receipt: vi.fn(), generation: vi.fn(),
}));

const fixtureDb = vi.hoisted(() => ({
  workroom: { findUnique: mocks.room, updateMany: mocks.generation },
  principal: { findFirst: mocks.principal },
  workroomParticipant: { findMany: mocks.participants, update: mocks.participantUpdate },
  workroomActivity: { create: mocks.activityCreate, findFirst: mocks.receipt },
  workItem: { findUnique: mocks.workItemFind, update: mocks.workItemUpdate },
  $transaction: mocks.tx, $queryRaw: mocks.query, $executeRaw: mocks.sql,
}));
vi.mock("@dpf/db", () => ({ prisma: fixtureDb }));
vi.mock("./room-participant-assignment.server", () => ({ persistWorkroomParticipantAssignment: mocks.persist }));
vi.mock("./room-policy-members.server", () => ({ loadRoomMembersForWorkItem: mocks.members }));

import { executeCoordinatorAppointment } from "./execute-coordinator-appointment.server";

beforeEach(() => {
  vi.resetAllMocks();
  let tail: Promise<unknown> = Promise.resolve();
  mocks.tx.mockImplementation((run: (tx: typeof fixtureDb) => Promise<unknown>) => {
    const result = tail.then(() => run(fixtureDb));
    tail = result.catch(() => {});
    return result;
  });
  let generation = 0;
  mocks.room.mockImplementation(async () => ({ id: "room-1", capsuleId: "WC-ONE", workItemId: "work-item-1", coordinatorDecisionGeneration: generation }));
  mocks.query.mockResolvedValue([{ id: "room-1" }]);
  mocks.sql.mockResolvedValue(1);
  mocks.generation.mockImplementation(async ({ where }: { where: { coordinatorDecisionGeneration: number } }) =>
    where.coordinatorDecisionGeneration === generation ? (generation++, { count: 1 }) : { count: 0 });
  mocks.principal.mockResolvedValue({ id: "human-new", displayName: "Alice" });
  mocks.participants.mockResolvedValue([{ id: "old", principalId: "human-old", roles: ["coordinator"] }]);
  mocks.persist.mockResolvedValue({ workroomId: "room-1", principalId: "human-new" });
  mocks.members.mockResolvedValue([
    { principalRef: "PRN-old", canAct: true },
    { principalRef: "PRN-new", canAct: true },
    { principalRef: "PRN-agent", canAct: true },
  ]);
  mocks.workItemFind.mockResolvedValue({
    evidence: [{ workroomPolicy: {
      admittedPrincipalRefs: ["PRN-old", "PRN-agent"],
      actionPrincipalRefs: ["PRN-old", "PRN-agent"],
      participants: [],
    } }],
  });
});

it("adds the new coordinator to an existing explicit room policy", async () => {
  const result = await executeCoordinatorAppointment({
    capsuleId: "WC-ONE",
    principalRef: "PRN-new",
    replaceExisting: true,
    reason: "Recover the room for its active owner.",
  });

  expect(result.ok).toBe(true);
  expect(mocks.workItemUpdate).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: "work-item-1" },
    data: { evidence: expect.arrayContaining([expect.objectContaining({
      workroomPolicy: expect.objectContaining({
        admittedPrincipalRefs: expect.arrayContaining(["PRN-new", "PRN-agent"]),
        actionPrincipalRefs: expect.arrayContaining(["PRN-new", "PRN-agent"]),
      }),
    })]) },
  }));
});

it("does not invent a restrictive WorkItem policy where none existed", async () => {
  mocks.workItemFind.mockResolvedValue({ evidence: [] });
  expect((await executeCoordinatorAppointment({
    capsuleId: "WC-ONE", principalRef: "PRN-new", replaceExisting: true, reason: null,
  })).ok).toBe(true);
  expect(mocks.workItemUpdate).not.toHaveBeenCalled();
});

it("AC-1: only one replacement from the same expected generation commits", async () => {
  const appoint = (principalRef: string) => {
    const command = { capsuleId: "WC-ONE", principalRef, replaceExisting: true, reason: null,
      expectedGeneration: 0, commandId: principalRef };
    return executeCoordinatorAppointment(command);
  };
  const results = await Promise.all([appoint("PRN-first"), appoint("PRN-second")]);
  expect(results.map((result) => result.ok)).toEqual([true, false]);
  expect(results[1]).toMatchObject({ ok: false, error: expect.stringContaining("stale_coordinator_generation") });
  expect(mocks.generation).toHaveBeenCalledTimes(1);
  expect(mocks.persist).toHaveBeenCalledTimes(1);
});

it("holds a same-person roll unless the target is the single current coordinator", async () => {
  mocks.participants.mockResolvedValueOnce([{ id: "old", principalId: "human-old", roles: ["coordinator"] }])
    .mockResolvedValueOnce([{ principal: { principalId: "PRN-old" } }]);
  const result = await executeCoordinatorAppointment({
    capsuleId: "WC-ONE", principalRef: "PRN-new", replaceExisting: true, reason: null,
    expectedGeneration: 0, commandId: "roll-not-incumbent", kind: "session-roll",
  });
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("coordinator_role_changed") });
  expect(mocks.generation).not.toHaveBeenCalled();
  expect(mocks.persist).not.toHaveBeenCalled();
});

it("holds a session roll when the roller is listed first among two current coordinators", async () => {
  mocks.participants.mockResolvedValueOnce([
    { id: "new", principalId: "human-new", roles: ["coordinator"] },
    { id: "old", principalId: "human-old", roles: ["coordinator"] },
  ]).mockResolvedValueOnce([
    { principal: { principalId: "PRN-new" } },
    { principal: { principalId: "PRN-old" } },
  ]);
  const result = await executeCoordinatorAppointment({
    capsuleId: "WC-ONE", principalRef: "PRN-new", replaceExisting: true, reason: null,
    expectedGeneration: 0, commandId: "roll-with-ambiguous-custody", kind: "session-roll",
  });
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("coordinator_role_changed") });
  expect(mocks.generation).not.toHaveBeenCalled();
  expect(mocks.persist).not.toHaveBeenCalled();
});

it("returns a typed refusal when a receipted command id is reused for a different appointment", async () => {
  const input = { capsuleId: "WC-ONE", principalRef: "PRN-new", replaceExisting: true, reason: null,
    expectedGeneration: 0, commandId: "appointment-reuse" };
  expect(await executeCoordinatorAppointment(input)).toMatchObject({ ok: true });
  mocks.receipt.mockResolvedValue(mocks.activityCreate.mock.calls.at(-1)?.[0].data);
  await expect(executeCoordinatorAppointment({ ...input, principalRef: "PRN-other" }))
    .resolves.toMatchObject({ ok: false, error: expect.stringMatching(/^command_id_conflict:/) });
  expect(mocks.generation).toHaveBeenCalledTimes(1);
});
