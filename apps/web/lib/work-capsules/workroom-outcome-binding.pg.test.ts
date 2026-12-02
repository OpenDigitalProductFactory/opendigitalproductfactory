import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHandoffDependencyPostgresFixture } from "../../../../packages/db/src/handoff-dependency-postgres-fixture";
import { outcomeBindingOf, readOutcomeBindingSnapshot } from "./workroom-continuation-read.server";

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
  const drive = (runKey: string, lastCycleKey: string) => JSON.stringify({ workroomDrive: { runKey, lastCycleKey } });

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    // Structures only; no shared room or backlog row is copied.
    for (const table of ["WorkCapsule", "BacklogItem"]) {
      await pool.query(`CREATE TABLE "${table}" (LIKE public."${table}" INCLUDING ALL)`);
    }
    prisma = createHandoffDependencyPostgresFixture(databaseUrl, schema).prisma;
    await prisma.backlogItem.create({ data: { id: "item-row-1", itemId: "BI-T1", title: "t", status: "open", type: "portfolio",
      organizationId: null, outcome: "Outcome A.", outcomeSource: "stated" } });
    await prisma.backlogItem.create({ data: { id: "item-row-2", itemId: "BI-T2", title: "t", status: "open", type: "portfolio",
      outcome: null } });
    for (const [id, capsuleId, backlogItemId] of [["room-1", "WC-T1", "BI-T1"], ["room-2", "WC-T2", "item-row-1"],
      ["room-3", "WC-T3", null], ["room-4", "WC-T4", "BI-MISSING"]] as const) {
      await prisma.workroom.create({ data: { id, capsuleId, title: "t", objective: "o", source: "test", backlogItemId,
        workspaceState: JSON.parse(drive("run-A", "cycle-A")) } });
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
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const earlier = await tx.workroom.findUnique({ where: { id: "room-1" }, select: { workspaceState: true } });
      // Another session commits a drive advance and an outcome edit between the two reads.
      await pool.query(`UPDATE "WorkCapsule" SET "workspaceState" = $1::jsonb WHERE id = 'room-1'`, [drive("run-B", "cycle-B")]);
      await pool.query(`UPDATE "BacklogItem" SET outcome = 'Outcome B.' WHERE id = 'item-row-1'`);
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
});
