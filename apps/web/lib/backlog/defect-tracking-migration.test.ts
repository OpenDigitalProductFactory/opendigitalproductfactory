import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";

// Exercise the actual migration on an isolated in-process Postgres engine
// already pinned by the workspace's Prisma toolchain. Never connect to an
// installation database.
const dbRequire = createRequire(new URL("../../../../packages/db/package.json", import.meta.url));
const prismaRequire = createRequire(dbRequire.resolve("prisma/package.json"));
const devRequire = createRequire(prismaRequire.resolve("@prisma/dev"));
type DbFixture = {
  exec(sql: string): Promise<unknown>;
  query<T>(sql: string): Promise<{ rows: T[] }>;
  close(): Promise<void>;
};
const { PGlite } = devRequire("@electric-sql/pglite") as { PGlite: new () => DbFixture };
const migration = readFileSync(new URL(
  "../../../../packages/db/prisma/migrations/20261202010000_preserve_tracked_defects/migration.sql",
  import.meta.url,
), "utf8");

it("remembers all five defect sources across separate edits and retained-history loss", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE "BacklogItem" ("id" text PRIMARY KEY, "itemId" text UNIQUE, "workType" text,
        "source" text, "activeBuildId" text, "status" text DEFAULT 'open');
      CREATE TABLE "FeatureBuild" ("id" text PRIMARY KEY, "kind" text);
      CREATE TABLE "BacklogItemActivity" ("backlogItemId" text, "kind" text);
      CREATE TABLE "WorkCapsule" ("backlogItemId" text, "scopeClaims" jsonb, "featureBuildId" text);
      INSERT INTO "BacklogItem" ("id", "itemId", "workType", "source") VALUES
        ('oldBug', 'BI-OLD', 'bug', 'user-request'),
        ('oldShape', 'BI-OLD-SHAPE', 'feature', null);
      INSERT INTO "WorkCapsule" VALUES ('oldShape', '{"workShapeKey":"delivery-break-fix","workShapeVersion":"1.0.0"}', null);
    `);
    await db.exec(migration);
    await db.exec(`
      INSERT INTO "BacklogItem" ("id", "itemId", "workType", "source") VALUES
        ('newBug','BI-NEW','bug','user-request'),
        ('failure','BI-FAIL','feature','functional-test-failure'),
        ('declared','BI-DECL','feature',null), ('shaped','BI-SHAPED','feature',null),
        ('build','BI-BUILD','feature',null), ('clean','BI-CLEAN','feature',null);
      INSERT INTO "BacklogItemActivity" VALUES ('declared','break_fix_declared');
      INSERT INTO "WorkCapsule" VALUES ('BI-SHAPED','[{"workShape":"delivery-break-fix@1.0.0"}]',null);
      INSERT INTO "FeatureBuild" VALUES ('fix','feature');
      UPDATE "BacklogItem" SET "activeBuildId"='fix' WHERE "id"='build';
      UPDATE "FeatureBuild" SET "kind"='fix' WHERE "id"='fix';
      UPDATE "BacklogItem" SET "workType"='feature', "source"='user-request',
        "activeBuildId"=null;
      UPDATE "BacklogItem" SET "defectTracked"=false;
      DELETE FROM "BacklogItemActivity";
      DELETE FROM "WorkCapsule";
    `);
    const rows = (await db.query<{ id: string; defectTracked: boolean; status: string }>(
      'SELECT "id", "defectTracked", "status" FROM "BacklogItem" ORDER BY "id"',
    )).rows;
    expect(rows).toHaveLength(8);
    expect(rows.filter(row => row.defectTracked).map(row => row.id)).toEqual([
      "build", "declared", "failure", "newBug", "oldBug", "oldShape", "shaped",
    ]);
    expect(rows.every(row => row.status === "open")).toBe(true);
  } finally {
    await db.close();
  }
});
