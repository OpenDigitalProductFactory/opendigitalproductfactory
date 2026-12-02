// BI-2894D193 V-RED-1: race the real coordinator writer against PostgreSQL.
// The fixture owns a disposable schema and never writes application rows.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../packages/db/generated/client/client";
import { executeCoordinatorAppointment } from "./execute-coordinator-appointment.server";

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

async function waitForBothDatabaseWaiters(pool: Pool, names: string[]) {
  const deadline = Date.now() + 4_000;
  do {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE application_name = ANY($1::text[]) AND cardinality(pg_blocking_pids(pid)) > 0`,
      [names],
    );
    if (rows[0]?.n === names.length) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  } while (Date.now() < deadline);
  throw new Error("V-RED-1 setup: PostgreSQL did not observe both appointment transactions waiting");
}

describe.skipIf(!databaseUrl)("coordinator appointment (real PostgreSQL)", () => {
  it("V-RED-1: retains exactly one active coordinator when two replacements race", async () => {
    const schema = `dpf_appointment_test_${randomUUID().replaceAll("-", "")}`;
    const options = `-c search_path=${schema} -c lock_timeout=7000`;
    const pool = new Pool({ connectionString: databaseUrl, options, max: 3 });
    const names = successors.map((_, i) => `${schema}_${i}`);
    const clients = names.map((application_name) => new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl, options, application_name, max: 1 }, { schema }),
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
          "workItemId" text, "coordinatorDecisionGeneration" int NOT NULL DEFAULT 0);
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

      const blocker = await pool.connect();
      const calls = [];
      try {
        await blocker.query("BEGIN");
        // On today's writer both unlocked reads see the incumbent, then both
        // write transactions wait here. A serialized writer may instead make
        // the second call wait behind the first call's Workroom row lock.
        await blocker.query(`SELECT id FROM "WorkCapsuleParticipant" WHERE id = 'incumbent-row' FOR UPDATE`);
        for (const [index, principalRef] of successors.entries()) {
          const input = { capsuleId: scope, principalRef, replaceExisting: true, reason: "V-RED-1 fixture",
            expectedGeneration: 0, commandId: `replace-${index}` };
          calls.push(context.run(clients[index]!, () => executeCoordinatorAppointment(input)));
        }
        // Attach rejection handlers immediately, including on fixture timeout.
        const outcomes = Promise.allSettled(calls);
        try { await waitForBothDatabaseWaiters(pool, names); }
        finally { await blocker.query("ROLLBACK"); }
        for (const result of await outcomes) {
          if (result.status === "rejected") throw result.reason;
          if (!result.value.ok && !/stale/i.test(result.value.error)) throw new Error(result.value.error);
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
    } finally {
      binding.current = undefined;
      await Promise.all(clients.map((client) => client.$disconnect()));
      try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await pool.end(); }
    }
  }, 15_000);
});
