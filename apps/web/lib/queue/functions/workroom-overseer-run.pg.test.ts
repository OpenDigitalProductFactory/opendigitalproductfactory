import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPullRequestObservation } from "@/lib/contributor-change-lanes/pull-request-observation";
import { planOverseerDuty } from "@/lib/work-management/workroom-overseer-duty";
import { createOverseerEffects, loadOverseerRooms, toOverseerRoom } from "./workroom-overseer-run";

const store = vi.hoisted(() => ({
  updateWorkCapsuleStatus: vi.fn(async () => ({})),
  releaseWorkCapsuleScope: vi.fn(),
}));
vi.mock("@/lib/work-capsules/work-capsule-store", () => store);
vi.mock("@/lib/work-capsules/activity-events", () => ({ publishRecordedWorkCapsuleActivity: vi.fn() }));

const url = process.env.DPF_SQL_TEST_DATABASE_URL ?? process.env.DPF_LOCAL_CI_TEST_DATABASE_URL
  ?? (process.env.CI === "true" && process.env.GITHUB_ACTIONS === "true" ? process.env.DATABASE_URL : undefined);
const schema = "overseer_" + randomUUID().replaceAll("-", "");
const now = new Date("2026-10-27T00:00:00.000Z");
const repository = "example/repo";
const prUrl = "https://github.com/example/repo/pull/8";
const head = "b".repeat(40);
const mergedAt = new Date(+now - 60_000).toISOString();
const observation = createPullRequestObservation({ repositoryFullName: repository, number: 8, url: prUrl, title: "Delivered slice",
  headBranch: "fix/example", headSha: head, state: "merged", isDraft: false, mergeStateStatus: null,
  mergeCommitSha: "d".repeat(40), mergedAt, providerUpdatedAt: mergedAt, observedAt: now.toISOString() });
const inventory = { findFirst: async () => ({ snapshots: [{ payload: observation }] }) };
const item = { id: "item-row", itemId: "BI-EXAMPLE", status: "done", effortSize: "small" };
const room = { id: "new-room", capsuleId: "WC-EXAMPLE", title: "Delivery", status: "working", source: "external-adoption",
  executorKind: "build-studio", idempotencyKey: null, scopeClaims: [], workspaceState: {}, backlogItemId: item.itemId,
  leaseExpiresAt: null, lastSyncedAt: null, updatedAt: now, repositoryFullName: repository, headBranch: "fix/example",
  headSha: head, baseSha: "a".repeat(40), pullRequestNumber: 8, pullRequestUrl: prUrl, worktreePath: null, featureBuildId: null };

function queryWith(client: Client) {
  return async (parts: TemplateStringsArray, ...values: unknown[]) =>
    (await client.query(parts.reduce((sql, part, index) => sql + (index ? "$" + index : "") + part, ""), values)).rows;
}

// The opt-in SQL target holds only a new fixture schema for both clients.
describe.skipIf(!url)("Build Studio closeout on PostgreSQL", () => {
  let writer: Client;
  let acceptance: Client;
  beforeAll(async () => {
    writer = new Client({ connectionString: url, options: "-c statement_timeout=5000" });
    acceptance = new Client({ connectionString: url, options: "-c statement_timeout=5000" });
    await writer.connect();
    await acceptance.connect();
    await writer.query(` CREATE SCHEMA "${schema}"`);
    await Promise.all([writer, acceptance].map(client => client.query(` SET search_path = "${schema}"`)));
    await writer.query(`
      CREATE TABLE "BacklogItem" ("id" text PRIMARY KEY, "itemId" text, "status" text);
      CREATE TABLE "WorkCapsule" ("id" text PRIMARY KEY, "executorKind" text, "archivedAt" timestamptz,
        "status" text, "idempotencyKey" text, "scopeClaims" jsonb, "workspaceState" jsonb, "repositoryFullName" text,
        "pullRequestNumber" int, "pullRequestUrl" text, "headSha" text, "baseSha" text, "backlogItemId" text, "updatedAt" timestamptz, "headBranch" text);
    `);
    await writer.query('INSERT INTO "BacklogItem" VALUES ($1,$2,$3)', [item.id, item.itemId, item.status]);
    await insertRooms(room.id, 1, now, room.scopeClaims);
  });
  afterAll(async () => {
    try {
      if (writer && /^overseer_[a-f0-9]{32}$/.test(schema)) await writer.query(` DROP SCHEMA IF EXISTS "${schema}" CASCADE `);
    } finally {
      await Promise.all([writer?.end(), acceptance?.end()]);
    }
  });

  function insertRooms(prefix: string, count: number, time: Date, claims: unknown[], overrides: { head?: string; item?: string; pr?: number | null; branch?: string; url?: string | null } = {}) {
    return writer.query(`
      INSERT INTO "WorkCapsule"
      SELECT CASE WHEN $2::integer = 1 THEN $1 ELSE $1 || '-' || n END,
        'build-studio', NULL, 'working', NULL, $3::jsonb, $4::jsonb, $5, $11, $6, $7, $8, $9, $10, $12
      FROM generate_series(1, $2::integer) AS n
    `, [prefix, count, JSON.stringify(claims), JSON.stringify({}), repository,
      overrides.url === undefined ? (overrides.pr === null ? null : prUrl) : overrides.url,
      overrides.head ?? head, room.baseSha, overrides.item ?? item.itemId, time,
      overrides.pr === undefined ? 8 : overrides.pr, overrides.branch ?? room.headBranch]);
  }

  it("selects exact merged/done and nonterminal custody without filling the window with unsafe claims or other source", async () => {
    const earlier = new Date(+now - 1000);
    const claim = { kind: "path", value: "example.ts", intent: "edit", recordedAt: new Date(+now - 120_000).toISOString(),
      recordedByPrincipalId: "fixture-principal", releaseEpoch: "00000000-0000-4000-8000-000000000001" };
    await insertRooms("missing-generation", 201, earlier, [{ ...claim, releaseEpoch: undefined }]);
    await insertRooms("invalid-generation", 201, earlier, [{ ...claim, releaseEpoch: "not-a-generation" }]);
    await insertRooms("duplicate-ownership", 201, earlier, [claim, { ...claim, value: "\texample.ts " }]);
    await insertRooms("invalid-claim-time", 201, earlier, [{ ...claim, recordedAt: "2026-99-99T12:00:00Z" }]);
    await insertRooms("wrong-head", 201, earlier, [], { head: "f".repeat(40) });
    await insertRooms("wrong-pr", 201, earlier, [], { pr: 9 });
    await insertRooms("wrong-unbound-branch", 201, earlier, [], { pr: null, branch: "fix/other" });
    await insertRooms("partial-pr-binding", 201, earlier, [], { url: null });
    await insertRooms("post-merge-claim", 201, earlier, [{ ...claim, recordedAt: now.toISOString() }]);
    await writer.query('INSERT INTO "BacklogItem" VALUES ($1,$2,$3)', ["slice-row", "BI-SLICE", "awaiting-acceptance"]);
    await insertRooms("valid-generation", 1, now, [claim], { item: "BI-SLICE", pr: null });
    const select = vi.fn(async (_args: unknown) => []);
    await loadOverseerRooms({ $queryRaw: queryWith(writer), workroom: { findMany: select }, contributorInventorySyncRun: inventory } as never, [], now);
    expect(select).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { id: { in: [room.id, "valid-generation"] } },
    }));
  });

  it("can close an already settled room after its item becomes terminal and provider inventory ages out", async () => {
    await writer.query('UPDATE "WorkCapsule" SET "workspaceState" = $1::jsonb WHERE "id" = $2',
      [JSON.stringify({ exactMergedPrScope: observation }), room.id]);
    const selectedRoom = { ...room, workspaceState: { exactMergedPrScope: observation } };
    const findMany = vi.fn(async () => [selectedRoom]);
    const rooms = await loadOverseerRooms({ $queryRaw: queryWith(writer), workroom: { findMany },
      backlogItem: { findMany: async () => [item] } } as never, [], now);
    expect(findMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ where: { id: { in: [room.id] } } }));
    expect(planOverseerDuty(rooms, now)).toMatchObject([{ kind: "close", rule: "R1" }]);
  });

  it("lets acceptance hold the done item and take its room lock while closeout waits", async () => {
    const writerPid = (await writer.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const acceptancePid = (await acceptance.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const readback = toOverseerRoom(room, item, { deliveredSignal: null, pullRequestObservation: null }, true, { ...observation, state: "merged", mergedAt });
    const action = planOverseerDuty([readback], now)[0];
    if (action?.kind !== "close") throw new Error("Expected the closeout action");
    const tx = { $queryRaw: queryWith(writer), workroom: { findUnique: async () => room },
      workroomActivity: { create: async () => ({ id: "fixture-activity" }) } };
    const db = { $transaction: async (work: (t: typeof tx) => Promise<boolean>) => {
      await writer.query("BEGIN");
      try {
        const value = await work(tx);
        await writer.query("COMMIT");
        return value;
      } catch (error) {
        await writer.query("ROLLBACK");
        throw error;
      }
    } };
    await acceptance.query("BEGIN");
    // Match the two row locks in loadSmallAcceptanceContext.
    await acceptance.query('SELECT "id" FROM "BacklogItem" WHERE "id" = $1 FOR UPDATE', [item.id]);
    const close = createOverseerEffects(async () => db as never).close(action, now)
      .then(value => ({ value }), error => ({ error }));
    try {
      await vi.waitFor(async () => {
        const { rows } = await acceptance.query("SELECT pg_blocking_pids($1::int) AS blocking", [writerPid]);
        expect(rows[0].blocking).toContain(acceptancePid);
      }, { timeout: 1600, interval: 20 });
      await acceptance.query('SELECT "id" FROM "WorkCapsule" WHERE "id" = $1 FOR SHARE NOWAIT', [room.id]);
      await acceptance.query("COMMIT");
    } finally {
      await acceptance.query("ROLLBACK");
      await close;
    }
    expect(await close).toEqual({ value: true });
    expect(store.updateWorkCapsuleStatus).toHaveBeenCalledOnce();
    expect(store.releaseWorkCapsuleScope).not.toHaveBeenCalled();
  });
});
