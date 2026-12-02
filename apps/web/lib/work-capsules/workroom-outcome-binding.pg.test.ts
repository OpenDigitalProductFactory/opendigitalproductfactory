import { randomUUID } from "node:crypto";
import type { Prisma } from "@dpf/db";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getWorkShape } from "@/lib/work-management/work-shapes";
import { createHandoffDependencyPostgresFixture } from "../../../../packages/db/src/handoff-dependency-postgres-fixture";
import { outcomeBindingOf, readOutcomeBindingSnapshot, readWorkroomContinuation } from "./workroom-continuation-read.server";

const isolated = vi.hoisted(() => ({ $transaction: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: isolated }));
vi.mock("@/lib/work-management/workroom-agent-access.server", () => ({
  resolveHumanWorkroomAccess: async () => ({ decision: { level: "content", reason: "fixture-admitted" } }),
}));

// BI-650E3B9A: the bound thread's tuple must come from one moment of the room and its item.
// Skips without a database (CI); runs in the local gate's isolated schema.
const configured = process.env.DATABASE_URL?.trim() ?? "";
const databaseUrl = process.env.DPF_JOBS_TEST_DATABASE_URL?.trim() || (() => {
  try { return /^\/dpf_local_ci_[01]$/.test(new URL(configured).pathname) ? configured : ""; }
  catch { return ""; }
})();
const describeDatabase = databaseUrl ? describe : describe.skip;
const schema = `dpf_handoff_dependency_${randomUUID().replaceAll("-", "")}`;

describeDatabase("Workroom outcome binding snapshot — PostgreSQL", () => {
  let prisma: ReturnType<typeof createHandoffDependencyPostgresFixture>["prisma"];
  let pool: Pool;
  const shape = getWorkShape("dependency-advisory-watch")!;
  const scopeClaims = JSON.stringify([{ workShape: `${shape.key}@${shape.version}` }]);
  const drive = (runKey: string, lastCycleKey: string) =>
    JSON.stringify({ workroomDrive: { stageKey: "sweep", runKey, lastCycleKey } });
  type Read = (tx: Prisma.TransactionClient) => Promise<unknown>;
  const readCommitted = (read: Read) => prisma.$transaction(read, { isolationLevel: "ReadCommitted" });
  const advanceBinding = async (roomId: string, itemRowId: string) => {
    // The separate pool commits both edits atomically while the Prisma reader remains open.
    const updated = await pool.query(`
      WITH advanced_room AS (
        UPDATE "WorkCapsule" SET "workspaceState" = $1::jsonb WHERE id = $2 RETURNING id
      )
      UPDATE "BacklogItem" SET outcome = $3, "outcomeSource" = $4
      WHERE id = $5 AND EXISTS (SELECT 1 FROM advanced_room)
    `, [drive("run-B", "cycle-B"), roomId, "Outcome B.", "stated", itemRowId]);
    expect(updated.rowCount).toBe(1);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    // Structures only; no shared room or backlog row is copied.
    for (const table of ["WorkCapsule", "BacklogItem", "WorkCapsuleActivity"]) {
      await pool.query(`CREATE TABLE "${table}" (LIKE public."${table}" INCLUDING ALL)`);
    }
    prisma = createHandoffDependencyPostgresFixture(databaseUrl, schema).prisma;
    isolated.$transaction.mockImplementation(readCommitted);
    // LIKE copies the columns but leaves their enum types in public. Let the cloned
    // table apply its defaults instead of having Prisma cast enum inputs in this schema.
    await pool.query(`
      INSERT INTO "BacklogItem" (id, "itemId", title, status, type, outcome, "outcomeSource", "updatedAt")
      VALUES ($1, $2, 't', 'open', 'portfolio', $3, $4, now()), ($5, $6, 't', 'open', 'portfolio', NULL, NULL, now())
    `, ["item-row-1", "BI-T1", "Outcome A.", "stated", "item-row-2", "BI-T2"]);
    for (const [id, capsuleId, backlogItemId] of [["room-1", "WC-T1", "BI-T1"], ["room-2", "WC-T2", "item-row-1"],
      ["room-3", "WC-T3", null], ["room-4", "WC-T4", "BI-MISSING"], ["room-5", "WC-T5", "BI-T2"]] as const) {
      await pool.query(`
        INSERT INTO "WorkCapsule" (id, "capsuleId", title, objective, status, source, "backlogItemId",
          "scopeClaims", "workspaceState", "updatedAt")
        VALUES ($1, $2, 't', 'o', 'working', 'manual', $3, $4::jsonb, $5::jsonb, now())
      `, [id, capsuleId, backlogItemId, scopeClaims, drive("run-A", "cycle-A")]);
    }
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool?.end();
  });

  it("joins the bound item by semantic id or row id, and keeps an unclassified item unclassified", async () => {
    for (const roomId of ["room-1", "room-2"]) {
      const facts = await readOutcomeBindingSnapshot(prisma, roomId);
      expect(facts).toMatchObject({ itemId: "BI-T1", organizationId: null, outcome: "Outcome A.", outcomeSource: "stated" });
      expect(outcomeBindingOf(facts!)).toMatchObject({ organizationId: null,
        occurrence: { runKey: "run-A", cycleKey: "cycle-A" }, outcome: { itemId: "BI-T1" } });
    }
  });

  it("returns no outcome for an unbound room or a missing item, and nothing for an unknown room", async () => {
    expect(outcomeBindingOf((await readOutcomeBindingSnapshot(prisma, "room-3"))!).outcome).toBeNull();
    expect(outcomeBindingOf((await readOutcomeBindingSnapshot(prisma, "room-4"))!).outcome).toBeNull();
    expect(await readOutcomeBindingSnapshot(prisma, "room-unknown")).toBeNull();
  });

  it("shows why one statement is needed: two statements in one READ COMMITTED transaction see two moments", async () => {
    await readCommitted(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const earlier = await tx.workroom.findUnique({ where: { id: "room-1" }, select: { workspaceState: true } });
      await advanceBinding("room-1", "item-row-1");
      const snapshot = (await readOutcomeBindingSnapshot(tx, "room-1"))!;
      // The earlier statement still holds moment A; the snapshot is one coherent later moment B.
      expect((earlier!.workspaceState as { workroomDrive: { lastCycleKey: string } }).workroomDrive.lastCycleKey).toBe("cycle-A");
      expect(snapshot).toMatchObject({ outcome: "Outcome B." });
      expect(outcomeBindingOf(snapshot).occurrence).toMatchObject({ runKey: "run-B", cycleKey: "cycle-B" });
      // The read compares the two and refuses; a mixed A/B tuple is never returned.
      const mixed = outcomeBindingOf({ capsuleId: "WC-T1", drive: (earlier!.workspaceState as Record<string, unknown>).workroomDrive,
        itemId: snapshot.itemId, organizationId: snapshot.organizationId, outcome: "Outcome A.", outcomeSource: snapshot.outcomeSource });
      expect(JSON.stringify(mixed)).not.toBe(JSON.stringify(outcomeBindingOf(snapshot)));
    });
  });

  it("refuses the real continuation when the drive and outcome change between its PostgreSQL statements", async () => {
    const params = { capsuleId: "WC-T5", continuationMode: "bounded" };
    expect(await readWorkroomContinuation(params, "fixture-reader")).toMatchObject({
      success: true, data: { outcomeBinding: { occurrence: { runKey: "run-A", cycleKey: "cycle-A" } } },
    });
    isolated.$transaction.mockImplementationOnce((read: Read) => readCommitted(tx => read(new Proxy(tx, {
      get(target, key, receiver) {
        if (key !== "workroomActivity") return Reflect.get(target, key, receiver);
        return {
          findMany: async (args: Prisma.WorkroomActivityFindManyArgs) => {
            const activities = await target.workroomActivity.findMany(args);
            // The earlier room and item statements just finished. Run a real,
            // independent writer before the reader's next statement.
            await advanceBinding("room-5", "item-row-2");
            return activities;
          },
        };
      },
    }))));
    const result = await readWorkroomContinuation(params, "fixture-reader");
    expect(result).toMatchObject({ success: false, error: "continuation_stale" });
    expect(result).not.toHaveProperty("data");
    expect(await readWorkroomContinuation(params, "fixture-reader")).toMatchObject({
      success: true, data: { outcomeBinding: { occurrence: { runKey: "run-B", cycleKey: "cycle-B" } } },
    });
  });
});
