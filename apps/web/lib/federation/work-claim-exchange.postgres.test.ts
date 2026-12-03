import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../packages/db/generated/client/client";
import { requestWorkClaim, type WorkClaimRequesterDb } from "./work-claim-exchange";

vi.mock("@/lib/queue/queue-telemetry", () => ({ recordQueueTransition: vi.fn().mockResolvedValue(undefined) }));

const cloudCi = process.env.GITHUB_ACTIONS === "true" && process.env.CI === "true";
const url = process.env.DPF_SQL_TEST_DATABASE_URL ?? process.env.DPF_LOCAL_CI_TEST_DATABASE_URL
  ?? (cloudCi ? process.env.DATABASE_URL : undefined);
if ((process.env.DPF_LOCAL_CI_SLOT_KEY || cloudCi) && !url) {
  throw new Error("The admitted SQL slot did not supply its PostgreSQL test URL.");
}
const schema = `federated_claim_tx_${randomUUID().replaceAll("-", "")}`;
const now = new Date("2026-11-12T00:00:00Z"); // clock-bomb-guard: allow injected clock
const identity = { installationId: "inst_00000000000000000000000000000002", projectionSecret: "fixture-only" };
const capsuleId = "WC-DEV";
const claim = { capsuleId, action: "claim" as const, identity, now };
type SqlClient = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;
type Snapshot = { state: { federatedClaim?: { lastRequestId?: string } }; mirrors: number; jobs: number };

describe.skipIf(!url)("requester Workroom lock and claim enqueue on PostgreSQL", () => {
  let admin: Pool;
  let pool: Pool;
  let prisma: PrismaClient;
  let failProjection: boolean;
  let requesterDb: WorkClaimRequesterDb;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema} -c statement_timeout=4000`, max: 3 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
    await pool.query(`
      CREATE TABLE "WorkCapsule" ("id" text PRIMARY KEY, "capsuleId" text UNIQUE NOT NULL, "workspaceState" jsonb NOT NULL);
      CREATE TABLE "FixtureOutbox" ("mirrorId" text PRIMARY KEY);
      CREATE TABLE "FixtureJob" ("itemId" text PRIMARY KEY, "status" text NOT NULL CHECK ("status" = 'queued'));
    `);
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    if (pool && !pool.ended) await pool.end();
    if (admin && /^federated_claim_tx_[a-f0-9]{32}$/.test(schema)) await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.end();
  });
  beforeEach(async () => {
    failProjection = false;
    await pool.query('TRUNCATE "WorkCapsule", "FixtureOutbox", "FixtureJob"');
    await pool.query('INSERT INTO "WorkCapsule" VALUES ($1, $2, $3::jsonb)', ["room-row", capsuleId, "{}"]);
    requesterDb = {
      $transaction: run => prisma.$transaction(async tx => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '250ms'`;
        // Use the real interactive client for locking and transactions, and
        // small delegates on the same connection for these fixture records.
        return run(delegates(tx));
      }),
    } as WorkClaimRequesterDb;
  });

  function delegates(tx: SqlClient): WorkClaimRequesterDb {
    const nested = (tx as SqlClient & Partial<Pick<PrismaClient, "$transaction">>).$transaction;
    return {
      $queryRaw: tx.$queryRaw.bind(tx),
      ...(nested ? { $transaction: <T>(run: (db: WorkClaimRequesterDb) => Promise<T>) => {
        throw new Error(`Unexpected nesting of the requester transaction (callback type ${typeof run})`);
      } } : {}),
      workroom: {
        findUnique: async () => {
          const [row] = await tx.$queryRaw<Array<{ id: string; workspaceState: unknown }>>`
            SELECT "id", "workspaceState" FROM "WorkCapsule" WHERE "capsuleId" = ${capsuleId}
          `;
          return row ? { ...row, capsuleId, backlogItemId: "BI-HOME", repositoryFullName: "fixture/repo", headBranch: "fix/x", status: "ready" } : null;
        },
        update: async ({ data }: { data: { workspaceState: unknown } }) => {
          await tx.$executeRaw`UPDATE "WorkCapsule" SET "workspaceState" = ${JSON.stringify(data.workspaceState)}::jsonb WHERE "capsuleId" = ${capsuleId}`;
          if (failProjection) throw new Error("fixture failure after projection write");
        },
      },
      backlogItem: { findFirst: async () => ({ id: "item-row", itemId: "BI-HOME",
        body: "[origin:federatedWork:inst_00000000000000000000000000000001:BI-HOME]" }) },
      federatedRecordMirror: {
        findFirst: async () => ({ federationLinkId: "link_1" }),
        findUnique: async () => null,
        create: async ({ data }: { data: { mirrorId: string } }) => tx.$executeRaw`INSERT INTO "FixtureOutbox" VALUES (${data.mirrorId})`,
      },
      workQueue: { upsert: async () => ({ id: "queue-row" }) },
      workItem: { upsert: async () => {
        await tx.$executeRaw`INSERT INTO "FixtureJob" VALUES ('job-row', 'queued')`;
        return { itemId: "job-row" };
      } },
    } as unknown as WorkClaimRequesterDb;
  }

  async function read(): Promise<Snapshot> {
    const { rows } = await pool.query<Snapshot>(`SELECT "workspaceState" AS state,
      (SELECT count(*)::int FROM "FixtureOutbox") AS mirrors,
      (SELECT count(*)::int FROM "FixtureJob") AS jobs
      FROM "WorkCapsule" WHERE "capsuleId" = $1`, [capsuleId]);
    return rows[0]!;
  }

  it("waits on the real Workroom lock before queue writes, and queues successfully once it is released", async () => {
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query('SELECT "id" FROM "WorkCapsule" WHERE "capsuleId" = $1 FOR UPDATE', [capsuleId]);
      await expect(requestWorkClaim(requesterDb, claim)).rejects.toThrow(/lock timeout|55P03/i);
      expect(await read()).toEqual({ state: {}, mirrors: 0, jobs: 0 });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    const queued = await requestWorkClaim(requesterDb, claim);
    expect(queued.queued).toBe(true);
    if (!queued.queued) throw new Error(queued.reason);
    expect(await read()).toMatchObject({
      state: { federatedClaim: { lastRequestId: queued.responseId } }, mirrors: 1, jobs: 1,
    });
  });

  it("rolls back the outbox, job, and projection when the last write fails", async () => {
    failProjection = true;
    await expect(requestWorkClaim(requesterDb, claim)).rejects.toThrow("fixture failure after projection write");
    expect(await read()).toEqual({ state: {}, mirrors: 0, jobs: 0 });
  });
});
