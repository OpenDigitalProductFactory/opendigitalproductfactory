// BI-2894D193 V-RED-1: race the real coordinator writer against PostgreSQL.
// The fixture owns a disposable schema and never writes application rows.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { getErrorMessage } from "@/lib/shared/get-error-message";
import { PrismaClient } from "../../../../packages/db/generated/client/client";
import { executeCoordinatorAppointment } from "./execute-coordinator-appointment.server";
import { planRoomWake, readRoomMessageAddressing } from "./room-message-addressing";

const binding = vi.hoisted(() => ({ current: undefined as (() => PrismaClient) | undefined }));
vi.mock("@dpf/db", () => ({
  // Same writer and assignment helpers as production; only pick the per-call
  // fixture connection instead of the portal's global database.
  prisma: new Proxy({}, {
    get(_target, key) {
      const client = binding.current?.();
      if (!client) throw new Error("No isolated appointment test connection");
      const value = Reflect.get(client, key);
      return typeof value === "function" ? value.bind(client) : value;
    },
  }),
}));

function testDatabaseUrl() {
  const slotUrl = process.env.DATABASE_URL?.trim() ?? "";
  if (process.env.DPF_JOBS_TEST_DATABASE_URL?.trim()) return process.env.DPF_JOBS_TEST_DATABASE_URL.trim();
  try { return /^\/dpf_local_ci_[01]$/.test(new URL(slotUrl).pathname) ? slotUrl : ""; }
  catch { return ""; }
}

const databaseUrl = testDatabaseUrl();
const scope = "WC-APPOINTMENT-RACE";
const successors = ["PRN-successor-a", "PRN-successor-b"] as const;

type Waiter = { pid: number; state: string; waitEventType: string | null; waitEvent: string | null; blocking: number[] };

class AppointmentFixtureWaitError extends Error {
  readonly code = "coordinator_pg_fixture_wait_failed";
  constructor(reason: string, observed: Waiter[], settled: Array<string | undefined>) {
    super(`coordinator_pg_fixture_wait_failed: ${reason}; observed=${JSON.stringify(observed)}; settled=${JSON.stringify(settled)}`);
    this.name = "AppointmentFixtureWaitError";
  }
}

async function waitForBothDatabaseWaiters(pool: Pool, pids: number[], blockerPid: number, settled: Array<string | undefined>) {
  const deadline = Date.now() + 6_000;
  let observed: Waiter[] = [];
  do {
    const { rows } = await pool.query<Waiter>(
      `SELECT pid, state, wait_event_type AS "waitEventType", wait_event AS "waitEvent",
         pg_blocking_pids(pid) AS blocking
       FROM pg_stat_activity WHERE pid = ANY($1::int[]) ORDER BY pid`,
      [pids],
    );
    observed = rows;
    if (settled.some((result) => result !== undefined)) {
      throw new AppointmentFixtureWaitError("appointment settled before the fixture released its row lock", observed, settled);
    }
    // On the fenced writer, one appointment can wait behind the other on the
    // Workroom row. On the old writer, both wait on the incumbent participant.
    const waitingOnFixture = (pid: number, visited = new Set<number>()): boolean => {
      if (pid === blockerPid) return true;
      if (visited.has(pid)) return false;
      visited.add(pid);
      const backend = rows.find((row) => row.pid === pid);
      return backend?.waitEventType === "Lock"
        && backend.blocking.some((holder) => waitingOnFixture(holder, visited));
    };
    if (pids.every((pid) => waitingOnFixture(pid))) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  throw new AppointmentFixtureWaitError("both appointment PIDs did not block behind the fixture row lock", observed, settled);
}

describe.skipIf(!databaseUrl)("coordinator appointment (real PostgreSQL)", () => {
  it.each([
    { scenario: "V-RED-1: retains exactly one active coordinator when two replacements race", recover: false },
    { scenario: "restart fixture: reconnects to the stored generation and applies wake policy to fixture report states", recover: true },
  ])("$scenario", async ({ recover }) => {
    const schema = `dpf_appointment_test_${randomUUID().replaceAll("-", "")}`;
    const options = `-c search_path=${schema} -c lock_timeout=10000`;
    const pool = new Pool({ connectionString: databaseUrl, options, max: 3 });
    // One persistent backend per writer, so the warmed PID is also the one
    // running the admission read and the real appointment transaction.
    const clients = successors.map(() => new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl, options, max: 1, idleTimeoutMillis: 0 }, { schema }),
    }));
    const context = new AsyncLocalStorage<PrismaClient>();
    binding.current = () => {
      const client = context.getStore();
      if (!client) throw new Error("Appointment escaped its test connection");
      return client;
    };
    try {
      // Match the Prisma models the production writer touches for a Workroom
      // without an explicit WorkItem roster. Use the real enum/column names.
      await pool.query(`CREATE SCHEMA "${schema}";
        CREATE TYPE "WorkroomParticipantRole" AS ENUM ('coordinator', 'contributor');
        CREATE TYPE "WorkroomParticipantAssignmentSource" AS ENUM ('explicit', 'legacy');
        CREATE TYPE "RecordLifecycle" AS ENUM ('active', 'archived');
        CREATE TABLE "WorkCapsule" (id text PRIMARY KEY, "capsuleId" text UNIQUE NOT NULL,
          "workItemId" text, "coordinatorDecisionGeneration" int NOT NULL DEFAULT 0,
          "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE "Principal" (id text PRIMARY KEY, "principalId" text UNIQUE NOT NULL,
          "displayName" text NOT NULL, status text NOT NULL);
        CREATE TABLE "WorkCapsuleParticipant" (id text PRIMARY KEY, "workroomId" text NOT NULL,
          "principalId" text NOT NULL, roles "WorkroomParticipantRole"[] NOT NULL,
          "assignmentSource" "WorkroomParticipantAssignmentSource" NOT NULL, "enteredReason" text,
          "currentWorkSummary" text, lifecycle "RecordLifecycle" NOT NULL, "lifecycleAt" timestamp(3),
          "lifecycleReason" text, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" timestamp(3) NOT NULL, UNIQUE ("workroomId", "principalId"));
        CREATE TABLE "WorkCapsuleActivity" (id text PRIMARY KEY, "workCapsuleId" text NOT NULL,
          kind text NOT NULL, summary text NOT NULL, payload jsonb NOT NULL DEFAULT '{}',
          "recordedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "recordedById" text,
          "recordedByAgentId" text, "toolExecutionId" text, "commandScopeKey" text,
          "commandKey" text, sequence int, UNIQUE ("commandScopeKey", "commandKey"));
        INSERT INTO "WorkCapsule" (id, "capsuleId") VALUES ('room', 'WC-APPOINTMENT-RACE');
        INSERT INTO "Principal" (id, "principalId", "displayName", status) VALUES
          ('incumbent', 'PRN-incumbent', 'Incumbent', 'active'),
          ('successor-a', 'PRN-successor-a', 'Successor A', 'active'),
          ('successor-b', 'PRN-successor-b', 'Successor B', 'active');
        INSERT INTO "WorkCapsuleParticipant"
          (id, "workroomId", "principalId", roles, "assignmentSource", lifecycle, "updatedAt")
          VALUES ('incumbent-row', 'room', 'incumbent', ARRAY['coordinator']::"WorkroomParticipantRole"[],
            'explicit', 'active', CURRENT_TIMESTAMP)`);

      const pids = await Promise.all(clients.map(async (client) =>
        (await client.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0]!.pid));
      expect(new Set(pids).size).toBe(successors.length);
      const blocker = await pool.connect();
      const calls = [];
      const settled: Array<string | undefined> = [];
      try {
        await blocker.query("BEGIN");
        let outcomes;
        try {
          const { rows } = await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
          await blocker.query(`SELECT id FROM "WorkCapsuleParticipant" WHERE id = 'incumbent-row' FOR UPDATE`);
          for (const [index, principalRef] of successors.entries()) {
            const input = { capsuleId: scope, principalRef, replaceExisting: true, reason: "V-RED-1 fixture",
              expectedGeneration: 0, commandId: `replace-${index}` };
            const call = context.run(clients[index]!, () => executeCoordinatorAppointment(input));
            // Keep failures from the real writer visible even if it never waits.
            void call.then((result) => { settled[index] = result.ok ? "accepted" : result.error; },
              (error: unknown) => { settled[index] = getErrorMessage(error); });
            calls.push(call);
          }
          outcomes = Promise.allSettled(calls);
          await waitForBothDatabaseWaiters(pool, pids, rows[0]!.pid, settled);
        } finally { await blocker.query("ROLLBACK"); }
        for (const result of await outcomes) {
          if (result.status === "rejected") throw result.reason;
        }
      } finally {
        blocker.release();
        await Promise.allSettled(calls);
      }

      const { rows } = await pool.query<{ principalId: string }>(`
        SELECT "principalId" FROM "WorkCapsuleParticipant"
        WHERE "workroomId" = 'room' AND lifecycle = 'active' AND 'coordinator' = ANY(roles)
        ORDER BY "principalId"`);
      const coordinators = rows.map((row) => row.principalId);
      expect(coordinators, `active coordinators: ${coordinators.join(", ")}`).toHaveLength(1);
      expect([...settled].sort(), "appointment outcomes").toEqual([
        "accepted", expect.stringMatching(/^stale_coordinator_generation:/),
      ]);
      const { rows: generations } = await pool.query<{ coordinatorDecisionGeneration: number }>(
        `SELECT "coordinatorDecisionGeneration" FROM "WorkCapsule" WHERE id = 'room'`,
      );
      expect(generations[0]?.coordinatorDecisionGeneration).toBe(1);
      if (!recover) return;

      // Synthetic wake inputs, not receiver records or dispatch receipts. C3
      // owns intake and AC-4's production receipt/restart verification.
      await pool.query(`CREATE TABLE "WorkItemMessage" ("messageId" text PRIMARY KEY, "structuredPayload" jsonb NOT NULL)`);
      for (const [messageId, state, fixtureDispatchState] of [
        ["pending-child", "pending", "not-dispatched"],
        ["consumed-child", "woken", "settled"],
        ["uncertain-child", "pending", "unknown"],
      ]) {
        await pool.query('INSERT INTO "WorkItemMessage" VALUES ($1, $2)', [messageId, { fixtureDispatchState, addressing: {
          agents: ["PRN-incumbent"], roles: ["coordinator"], sessions: [], hop: 0, senderGaid: null,
          actingUserId: "fixture-user", wake: { state, at: "2026-12-02T00:00:00.000Z" },
        } }]);
      }
      // New connections, no runtime cache or in-memory report count.
      const recovered = new Pool({ connectionString: databaseUrl, options, max: 1 });
      try {
        const saved = (await recovered.query<{ coordinatorDecisionGeneration: number }>(
          'SELECT "coordinatorDecisionGeneration" FROM "WorkCapsule" WHERE id = \'room\'',
        )).rows[0]!.coordinatorDecisionGeneration;
        expect(saved).toBe(1);
        const messages = await recovered.query<{ messageId: string; structuredPayload: { fixtureDispatchState: string } }>(
          'SELECT "messageId", "structuredPayload" FROM "WorkItemMessage" ORDER BY "messageId"',
        );
        const restored = Object.fromEntries(messages.rows.map(({ messageId, structuredPayload }) => {
          const addressing = readRoomMessageAddressing(structuredPayload)!;
          return [messageId, planRoomWake({ addressing, senderAgentId: null, roleAgents: { coordinator: coordinators },
            coordinatorAgentIds: coordinators, executor: null, wakesLastHour: 0,
            coordinatorReport: { expectedGeneration: saved, currentGeneration: saved, originalId: messageId,
              admittedOriginalId: messageId, alreadyConsumed: addressing.wake.state === "woken",
              settlementUnknown: structuredPayload.fixtureDispatchState === "unknown" },
          })];
        }));
        expect(restored["pending-child"]).toMatchObject({ kind: "wake", agents: coordinators });
        expect(restored["consumed-child"]).toMatchObject({ kind: "none", code: "duplicate_child_report" });
        expect(restored["uncertain-child"]).toMatchObject({ kind: "hold", code: "child_report_settlement_unknown" });
      } finally { await recovered.end(); }
    } finally {
      binding.current = undefined;
      await Promise.all(clients.map((client) => client.$disconnect()));
      try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await pool.end(); }
    }
  }, 20_000);
});
