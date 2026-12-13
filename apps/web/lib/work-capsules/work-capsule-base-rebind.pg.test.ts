/** Real Prisma delegates and transaction semantics, on the disposable jobs/local-CI database only. */
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../../packages/db/generated/client/client";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adoptWorktree } from "./adopt-worktree-handler";
import type { CapsuleDb } from "./work-capsule-store-types";

vi.mock("@/lib/portal-context/invalidation", () => ({ revalidatePortalContext: vi.fn() }));
vi.mock("@/lib/workroom-runtime/room-setup-effects.server", () => ({ oweRoomSetup: vi.fn(), kickRoomSetup: vi.fn() }));

const slotUrl = process.env.DATABASE_URL?.trim() ?? "";
const ciSlot = (() => { try { return /^\/dpf_local_ci_[01]$/.test(new URL(slotUrl).pathname) ? slotUrl : ""; } catch { return ""; } })();
const databaseUrl = process.env.DPF_JOBS_TEST_DATABASE_URL?.trim() || ciSlot;
const schema = `dpf_base_rebind_${randomUUID().replaceAll("-", "")}`;
const roomTable = `"${schema}"."WorkCapsule"`;
const activityTable = `"${schema}"."WorkCapsuleActivity"`;
const head = "a".repeat(40), oldBase = "b".repeat(40), newBase = "c".repeat(40);
const params = {
  title: "Stacked child", objective: "Land on main", repositoryFullName: "example/platform",
  headBranch: "fix/child", worktreePath: "/test/child", executorKind: "codex-desktop", sessionRef: "session-1",
  baseBranch: "main", baseSha: newBase, headSha: head,
};

describe.skipIf(!databaseUrl)("base rebind through the Prisma PostgreSQL transaction", () => {
  let pool: Pool, prisma: PrismaClient;
  const run = (verifyBaseAncestry: () => Promise<boolean> = async () => true, client: unknown = prisma) => adoptWorktree({
    db: client as CapsuleDb, userId: "user-1", context: undefined, params,
    bindingReader: { backlogItem: { findFirst: async () => null } },
    resolveActor: async () => ({ userId: "user-1", agentId: null, principalId: "owner" }), verifyBaseAncestry,
  });
  const read = () => prisma.workroom.findUniqueOrThrow({ where: { capsuleId: "WC-PG" } });

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 1 });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
    const columns = (kind: string, names: string) => names.split(/\s+/).map(name => `"${name}" ${kind}`).join(", ");
    await pool.query(`
      CREATE TABLE ${roomTable} (
        id TEXT PRIMARY KEY, "capsuleId" TEXT UNIQUE NOT NULL,
        ${columns("TEXT", "title objective status source executorKind executorRef backlogItemId epicId workItemId featureBuildId taskRunId gitPromotionCandidateId changePromotionId decisionScope portfolioRole servedPersona activityKind repositoryFullName baseBranch baseSha headBranch headSha worktreePath pullRequestUrl sandboxProviderId sandboxId contributionMode branchTaxonomy idempotencyKey leaseHolderPrincipalId createdByPrincipalId requestedByPrincipalId")},
        ${columns("JSONB", "outcomeAnchor servesPortfolioRoles dependsOnPortfolioRoles scopeClaims workspaceState verificationState providerRequirements promotionPolicy")},
        ${columns("TIMESTAMP(3)", "createdAt updatedAt lastSyncedAt leaseExpiresAt archivedAt")},
        "pullRequestNumber" INTEGER, "activitySequence" INTEGER DEFAULT 0,
        "coordinatorDecisionGeneration" INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE ${activityTable} (
        id TEXT PRIMARY KEY, "workCapsuleId" TEXT NOT NULL REFERENCES ${roomTable}(id),
        kind TEXT NOT NULL, summary TEXT NOT NULL, payload JSONB NOT NULL,
        "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
        "recordedById" TEXT, "recordedByAgentId" TEXT, "toolExecutionId" TEXT,
        "commandScopeKey" TEXT, "commandKey" TEXT, sequence INTEGER
      );
    `);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    if (pool) {
      try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await pool.end(); }
    }
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE ${activityTable}, ${roomTable}`);
    await pool.query(`
      INSERT INTO ${roomTable} (id, "capsuleId", title, objective, status, source, "contributionMode",
        "repositoryFullName", "headBranch", "headSha", "baseBranch", "baseSha", "worktreePath", "executorKind",
        "executorRef", "leaseHolderPrincipalId", "leaseExpiresAt", "createdAt", "updatedAt", "scopeClaims",
        "outcomeAnchor", "servesPortfolioRoles", "dependsOnPortfolioRoles", "workspaceState",
        "verificationState", "providerRequirements", "promotionPolicy")
      VALUES ('row-1', 'WC-PG', 'Child', 'Land on main', 'ready', 'external-adoption', 'private',
        $1, $2, $3, 'fix/parent', $4, $5, 'codex-desktop', 'session-1', 'owner', $6::timestamp,
        now(), now(), '[{"workShape":"delivery-break-fix@1.0.0"}]', '{}', '[]', '[]', '{}', '{}', '[]', '{}')
    `, [params.repositoryFullName, params.headBranch, head, oldBase, params.worktreePath,
      new Date(Date.now() + 300_000).toISOString()]);
  });

  it("commits the base and its audit row together using the real generated Prisma update", async () => {
    const before = await read();
    expect(await run()).toMatchObject({ success: true, entityId: "WC-PG" });
    expect(await read()).toMatchObject({ id: before.id, headSha: head, scopeClaims: before.scopeClaims,
      baseBranch: "main", baseSha: newBase, leaseExpiresAt: before.leaseExpiresAt });
    expect(await prisma.workroomActivity.findMany()).toMatchObject([{ kind: "adopted",
      payload: { previousBaseBranch: "fix/parent", previousBaseSha: oldBase, baseSha: newBase } }]);
  });

  it("maps a real failed compare-and-set to a stale-room refusal and journals nothing", async () => {
    const winner = "d".repeat(40);
    const result = await run(async () => {
      await pool.query(`UPDATE ${roomTable} SET "baseSha" = $1 WHERE "capsuleId" = $2`, [winner, "WC-PG"]);
      return true;
    });
    expect(result).toMatchObject({ success: false, error: "base_rebind_refused", data: { reason: "room_changed" } });
    expect(await read()).toMatchObject({ baseBranch: "fix/parent", baseSha: winner, headSha: head });
    expect(await prisma.workroomActivity.count()).toBe(0);
  });

  it("rolls back the real room and audit writes if the transaction fails after the insert", async () => {
    const client = prisma.$extends({ query: { workroomActivity: {
      async create({ args, query }) {
        await query(args);
        throw new Error("injected failure after audit insert");
      },
    } } });
    await expect(run(undefined, client)).rejects.toThrow("injected failure after audit insert");
    expect(await read()).toMatchObject({ baseBranch: "fix/parent", baseSha: oldBase, headSha: head });
    expect(await prisma.workroomActivity.count()).toBe(0);
  });
});
