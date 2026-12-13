import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../packages/db/generated/client/client";
import { parsePersonWaitRequest } from "./person-wait";
import { readPersonWait, writePersonWait } from "./person-wait.server";

// Only the exact-room policy adapter is injected. The command, Work Case policy,
// Prisma writes/reads, rollback and FOR UPDATE run against PostgreSQL.
const access = vi.hoisted(() => vi.fn());
vi.mock("./workroom-agent-access.server", () => ({ resolveAgentWorkroomAccess: access }));
vi.mock("@dpf/db", async () => ({
  Prisma: (await import("../../../../packages/db/generated/client/client")).Prisma, prisma: {},
}));

const canonicalUrl = process.env.DPF_LOCAL_CI_TEST_DATABASE_URL;
const url = process.env.DPF_JOBS_TEST_DATABASE_URL || canonicalUrl;
if (process.env.DPF_LOCAL_CI_SLOT_KEY && !url) throw new Error("The admitted CI slot did not supply its test database.");
const schema = `dpf_person_wait_${randomUUID().replaceAll("-", "")}`;
const dueAt = new Date(Date.now() + 3_600_000).toISOString();
const originalDueAt = new Date(Date.now() + 7_200_000);
const request = parsePersonWaitRequest("needs-input", { assignedToUserId: "assignee", dueAt });
const resume = parsePersonWaitRequest("resume", {});
const approval = parsePersonWaitRequest("needs-auth", { assignedToAgentId: "AGT-ONE", decisionInteractionId: "DI-ROOM" });

describe.skipIf(!url)("BI-C264BEE5 person wait (real PostgreSQL)", () => {
  let pool: Pool;
  let db: PrismaClient;
  beforeAll(async () => {
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema}` });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    db = new PrismaClient({ adapter: new PrismaPg({
      connectionString: url, options: `-c search_path=${schema}`,
    }, { schema }) });
    await pool.query(`
      CREATE TABLE "TaskRun" (id TEXT PRIMARY KEY, "taskRunId" TEXT NOT NULL);
      CREATE TABLE "WorkCapsule" (
        id TEXT PRIMARY KEY, "capsuleId" TEXT UNIQUE NOT NULL, title TEXT NOT NULL DEFAULT 'Room',
        "backlogItemId" TEXT, "workItemId" TEXT, "taskRunId" TEXT, status TEXT NOT NULL DEFAULT 'working',
        "archivedAt" TIMESTAMP(3), "updatedAt" TIMESTAMP(3)
      );
      CREATE TABLE "WorkQueue" (
        id TEXT PRIMARY KEY, "queueId" TEXT UNIQUE NOT NULL, name TEXT, "queueType" TEXT,
        "routingPolicy" JSONB, "isActive" BOOLEAN, "createdAt" TIMESTAMP(3), "updatedAt" TIMESTAMP(3)
      );
      CREATE TABLE "WorkItem" (
        id TEXT PRIMARY KEY, "itemId" TEXT UNIQUE NOT NULL, "sourceType" TEXT NOT NULL, "sourceId" TEXT,
        status TEXT NOT NULL, "assignedToType" TEXT, "assignedToUserId" TEXT, "assignedToAgentId" TEXT,
        "dueAt" TIMESTAMP(3), "updatedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3), title TEXT, description TEXT,
        urgency TEXT, "effortClass" TEXT, "workerConstraint" JSONB, "queueId" TEXT, "attemptCount" INT, evidence JSONB,
        CONSTRAINT refuse_fixture_anchor CHECK ("sourceId" IS DISTINCT FROM 'WC-FAIL')
      );
      CREATE TABLE "Principal" (id TEXT PRIMARY KEY, "principalId" TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE "PrincipalAlias" (id TEXT PRIMARY KEY, "principalId" TEXT NOT NULL REFERENCES "Principal"(id),
        "aliasType" TEXT NOT NULL, "aliasValue" TEXT NOT NULL, issuer TEXT NOT NULL DEFAULT '');
      CREATE TABLE "User" (id TEXT PRIMARY KEY, "isActive" BOOLEAN NOT NULL);
      CREATE TABLE "Agent" (id TEXT PRIMARY KEY, "agentId" TEXT UNIQUE NOT NULL, status TEXT NOT NULL, archived BOOLEAN NOT NULL);
      CREATE TABLE "DecisionInteraction" (id TEXT PRIMARY KEY, "interactionId" TEXT UNIQUE NOT NULL, "routeContext" TEXT, "taskRunId" TEXT);
      CREATE TABLE "WorkItemMessage" (
        id TEXT PRIMARY KEY, "messageId" TEXT UNIQUE NOT NULL, "workItemId" TEXT NOT NULL REFERENCES "WorkItem"(id),
        "senderType" TEXT NOT NULL, "senderUserId" TEXT, "senderAgentId" TEXT, "messageType" TEXT NOT NULL,
        body TEXT NOT NULL CHECK (body <> 'refuse-receipt'), "structuredPayload" JSONB, channel TEXT, "createdAt" TIMESTAMP(3) NOT NULL
      );
      CREATE FUNCTION delay_wait_write() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.status IN ('awaiting-input', 'awaiting-approval') THEN PERFORM pg_sleep(0.12); END IF;
          RETURN NEW;
        END;
      $$;
      CREATE TRIGGER wait_write BEFORE UPDATE ON "WorkItem" FOR EACH ROW EXECUTE FUNCTION delay_wait_write();
    `);
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (pool) {
      try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await pool.end(); }
    }
  });
  beforeEach(async () => {
    access.mockReset().mockResolvedValue({ decision: { level: "action" } });
    await pool.query(`
      TRUNCATE "WorkItemMessage", "WorkItem", "WorkCapsule", "WorkQueue", "User", "Agent", "DecisionInteraction", "PrincipalAlias", "Principal";
      INSERT INTO "WorkItem" (id, "itemId", "sourceType", "sourceId", status, "assignedToType", "assignedToUserId", "dueAt", evidence)
        VALUES ('anchor', 'WI-ANCHOR', 'backlog-item', 'BI-SHARED', 'in-progress', 'human', 'worker', '${originalDueAt.toISOString()}',
          '{"workroomPolicy":{"actionPrincipalRefs":["PRN-AGENT","PRN-ASG","PRN-WORKER"]}}');
      INSERT INTO "WorkCapsule" (id, "capsuleId", "backlogItemId", "workItemId")
        VALUES ('a', 'WC-A', 'BI-SHARED', 'anchor'), ('b', 'WC-B', 'BI-SHARED', 'anchor'),
          ('fail', 'WC-FAIL', NULL, NULL), ('unlinked', 'WC-UNLINKED', 'BI-SHARED', NULL), ('new', 'WC-NEW', NULL, NULL);
      INSERT INTO "User" (id, "isActive") VALUES ('assignee', true), ('worker', true), ('inactive', false), ('not-admitted', true);
      INSERT INTO "Principal" VALUES ('principal-a', 'PRN-AGENT', 'agent', 'active'), ('principal-assignee', 'PRN-ASG', 'human', 'active'), ('principal-worker', 'PRN-WORKER', 'human', 'active');
      INSERT INTO "PrincipalAlias" (id, "principalId", "aliasType", "aliasValue") VALUES ('alias-a', 'principal-a', 'agent', 'AGT-ONE'), ('alias-assignee', 'principal-assignee', 'user', 'assignee'), ('alias-worker', 'principal-worker', 'user', 'worker');
      INSERT INTO "Agent" (id, "agentId", status, archived)
        VALUES ('agent-row', 'AGT-ONE', 'active', false), ('shadow', 'AGT-TWO', 'active', false),
          ('AGT-TWO', 'AGT-THREE', 'active', false), ('archived', 'AGT-OLD', 'active', true);
      INSERT INTO "DecisionInteraction" (id, "interactionId", "routeContext")
        VALUES ('decision', 'DI-ROOM', '/workspace/cases/work-capsule%3AWC-A');
    `);
  });

  function run(capsuleId: string, cmd = request, reason = "Need an answer") {
    return db.$transaction(tx => writePersonWait(tx, {
      capsuleId, request: cmd, reason, envelopeId: `env-${capsuleId}`,
      actor: { userId: "writer", agentId: "AGT-WRITER" },
    }), { isolationLevel: "ReadCommitted" });
  }
  const receipts = async () => (await pool.query(`SELECT "messageId", "structuredPayload" FROM "WorkItemMessage"
    ORDER BY "createdAt", "messageId"`)).rows;
  const anchor = () => db.workItem.findUniqueOrThrow({ where: { id: "anchor" },
    select: { status: true, assignedToUserId: true, assignedToAgentId: true, assignedToType: true, dueAt: true } });

  it("sets the anchor, reads it from a separate query, and restores it with a room-bound receipt (P1 P3)", async () => {
    const original = await anchor();
    const set = await run("WC-A");
    expect(set).toMatchObject({ capsuleId: "WC-A", status: "awaiting-input", assignedToUserId: "assignee", dueAt });
    expect(await anchor()).toEqual({
      status: "awaiting-input", assignedToType: "human", assignedToUserId: "assignee", assignedToAgentId: null, dueAt: new Date(dueAt),
    });
    expect((await receipts())[0]).toMatchObject({
      messageId: set.receiptId,
      structuredPayload: { capsuleId: "WC-A", actor: { userId: "writer", agentId: "AGT-WRITER" },
        reason: "Need an answer", assignee: { userId: "assignee", agentId: null }, dueAt },
    });
    access.mockResolvedValue({ decision: { level: "content" } });
    const actor = { userId: "writer", agentId: "AGT-WRITER" };
    expect(await readPersonWait({ ...actor, workroomId: "a" }, db)).toMatchObject({
      capsuleId: "WC-A", receiptId: set.receiptId, state: "waiting-on-person", dueAt, assignedToUserId: "assignee",
    });
    expect(await readPersonWait({ ...actor, workroomId: "b" }, db)).toBeNull();
    access.mockResolvedValue({ decision: { level: "action" } });
    expect(await run("WC-A", resume)).toMatchObject({ status: "in-progress", assignedToUserId: "worker" });
    expect(await anchor()).toEqual(original);
    expect((await receipts())[1].structuredPayload).toMatchObject({
      operation: "resume", previousReceipt: { capsuleId: "WC-A", receiptId: set.receiptId },
    });
  });

  it("one sibling wins racing writes on the shared locked anchor", async () => {
    const results = await Promise.allSettled([run("WC-A"), run("WC-B")]);
    const winners = results.filter(r => r.status === "fulfilled");
    expect(winners).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "hold-owned-by-other-room" } });
    const winner = winners[0]!;
    const rows = await receipts();
    expect(rows).toHaveLength(1);
    expect(rows[0].structuredPayload).toMatchObject({ capsuleId: winner.value.capsuleId });
  });

  it("rejects an unrelated decision, then stores a bound approval wait for an active agent", async () => {
    await pool.query(`UPDATE "WorkItem" SET "assignedToUserId" = NULL, "assignedToType" = NULL WHERE id = 'anchor'`);
    await expect(run("WC-B", approval)).rejects.toMatchObject({ code: "policy-denied" });
    expect(await receipts()).toEqual([]);
    expect(await run("WC-A", approval)).toMatchObject({ status: "awaiting-approval", assignedToType: "ai-agent", assignedToAgentId: "agent-row", dueAt: null });
  });

  it("refuses a bad principal, room policy denial, and failed anchor creation with no partial write (P2)", async () => {
    const original = await anchor();
    for (const args of [{ assignedToUserId: "inactive" }, { assignedToAgentId: "AGT-TWO" }, { assignedToAgentId: "AGT-OLD" }]) {
      await expect(run("WC-A", parsePersonWaitRequest("needs-input", args))).rejects.toMatchObject({ code: "invalid-assignee" });
    }
    access.mockResolvedValueOnce({ decision: { level: "none" } });
    await expect(run("WC-A")).rejects.toMatchObject({ code: "policy-denied" });
    await expect(run("WC-FAIL")).rejects.toMatchObject({ code: "anchor-unavailable" });
    await expect(run("WC-NEW")).rejects.toMatchObject({ code: "assignment-would-grant-access" });
    await expect(run("WC-B", parsePersonWaitRequest("needs-input", { assignedToUserId: "not-admitted" })))
      .rejects.toMatchObject({ code: "assignment-would-grant-access" });
    await expect(run("WC-B", parsePersonWaitRequest("needs-input", { assignedToAgentId: "AGT-ONE" })))
      .rejects.toMatchObject({ code: "assignment-would-grant-access" });
    expect(await receipts()).toEqual([]);
    expect(await anchor()).toEqual(original);
    expect((await pool.query(`SELECT "workItemId" FROM "WorkCapsule" WHERE "capsuleId" = 'WC-FAIL'`)).rows).toEqual([{ workItemId: null }]);
    expect((await pool.query(`SELECT id FROM "WorkQueue"`)).rows).toEqual([]);
    expect((await pool.query(`SELECT id FROM "WorkItem"`)).rows).toEqual([{ id: "anchor" }]);
  });

  it("links a missing room anchor to the existing canonical shared WorkItem", async () => {
    expect(await run("WC-UNLINKED")).toMatchObject({ workItemId: "WI-ANCHOR", status: "awaiting-input" });
    expect((await pool.query(`SELECT "workItemId" FROM "WorkCapsule" WHERE "capsuleId" = 'WC-UNLINKED'`)).rows).toEqual([{ workItemId: "anchor" }]);
    expect((await pool.query(`SELECT id FROM "WorkItem"`)).rows).toEqual([{ id: "anchor" }]);
  });

  it("rolls back the anchor update if the hold receipt insert fails", async () => {
    await expect(run("WC-A", request, "refuse-receipt")).rejects.toThrow(/check|constraint/i);
    expect(await anchor()).toMatchObject({ status: "in-progress", dueAt: originalDueAt });
    expect((await pool.query(`SELECT id FROM "WorkItem"`)).rows).toEqual([{ id: "anchor" }]);
    expect((await pool.query(`SELECT id FROM "WorkQueue"`)).rows).toEqual([]);
    expect(await receipts()).toEqual([]);
  });

  it("refuses resume after an unreceipted anchor write, even by the hold owner", async () => {
    await run("WC-A");
    await pool.query(`UPDATE "WorkItem" SET "dueAt" = NULL WHERE id = 'anchor'`);
    await expect(run("WC-A", resume)).rejects.toMatchObject({ code: "anchor-changed-since-hold" });
    expect(await anchor()).toMatchObject({ status: "awaiting-input", assignedToUserId: "assignee", dueAt: null });
    expect(await receipts()).toHaveLength(1);
  });
});
