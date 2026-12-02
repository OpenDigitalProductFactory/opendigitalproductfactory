import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@dpf/db";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import { createReviewPostgresFixture } from "../test-support/review-postgres-fixture";
import { checkBoundReviewWriteExecution, lockBoundReviewEffect, readBoundReviewAuthorityTask, type BoundReviewScope } from "./backlog/initiative-readiness/bound-review-effect";
import { validInitiativeGateReceipt } from "./backlog/initiative-readiness/receipt-validation";
import { remoteTaskRequestDigest } from "./mcp-task-capacity-contract";
import { parseRemoteTaskSubmitParams } from "./mcp-task-submit-params";
import { reserveTerminalWriterReplay } from "./mcp-task-terminal-writer-recovery";
import { appendCapturedTaskArtifact, capturedTaskArtifactId } from "./shared/captured-effect-store";
import { captureTaskExecutionFence } from "./shared/task-execution-fence";
import { createInitiativeReviewTerminalToolPolicy } from "./tak/terminal-tool-policy";

// Explicit governed fixture URL only. All publication/readiness inputs are
// synthetic, no worker or provider is invoked, and no live data is read.
vi.mock("@dpf/db", async importOriginal => {
  const real = await importOriginal<typeof import("@dpf/db")>();
  return { ...real, prisma: new Proxy({}, {
    get() { throw new Error("Closed original admission must use the isolated fixture transaction"); },
  }) };
});
const url = process.env.DPF_SQL_TEST_DATABASE_URL ?? process.env.DPF_LOCAL_CI_TEST_DATABASE_URL;
const schema = `review_admit_${randomUUID().replaceAll("-", "")}`;
const tables = ["TaskRun", "TaskArtifact", "BacklogItem", "BacklogItemActivity", "AuthorizationDecisionLog", "CoworkerActionEnvelope"];
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const userId = "fixture-current-owner", agentId = "fixture-reviewer", taskRunId = "TR-fixture-closed-original";
const itemId = "BI-F1A2B3C4", writerToolName = "record_initiative_design_review", gate = "design-spec";
const artifactRef = { kind: "repo-blob-at-commit", repositoryFullName: "fixture/repository",
  commitSha: "a".repeat(40), providerBlobId: "b".repeat(40), path: "spec.md" } as const;
const parsed = parseRemoteTaskSubmitParams({ agentId, routeContext: "/build", title: "Fixture review",
  objective: "Assess source", prompt: "Assess source", riskClass: "bounded-write", collaborationKind: "handoff",
  idempotencyKey: "fixture-original", authorityScope: [`backlog-item:${itemId}`, "tool:read_source_at_version", `tool:${writerToolName}`],
  initiativeReviewBinding: { itemId, gate, writerToolName, artifactRef,
    workroomRef: { kind: "workroom-head", workroomId: "WC-FIXTURE", repositoryFullName: "fixture/repository",
      branchName: "fix/fixture", headSha: artifactRef.commitSha } } });
if (typeof parsed === "string" || !parsed.initiativeReviewBinding) throw new Error("Invalid review fixture");
const binding = parsed.initiativeReviewBinding;
const requestDigest = remoteTaskRequestDigest(parsed);
const terminalToolPolicy = createInitiativeReviewTerminalToolPolicy(writerToolName, ["read_source_at_version", writerToolName], artifactRef)!;
const claimAt = "2026-10-18T00:59:00.000Z", laterClaimAt = "2026-10-18T01:00:00.000Z";
const priorUncertainty = { schemaVersion: 1, kind: "execution-uncertain", settlement: "unknown" } as const;
const generation = (attempt: number, claimedAt: string) => ({ executionUncertainty: priorUncertainty,
  dispatch: { schemaVersion: 1, kind: "external-mcp-task", state: "claimed", attempt, claimedAt,
    eventId: `mcp-task-run:${taskRunId}:execute:${attempt}` } });
const originalProgress = generation(1, claimAt);
const originalFence = captureTaskExecutionFence(originalProgress, requestDigest)!;
const closureKind = "native-review-closure-v1", consumedKind = "native-review-successor-consumption-v1";
const namespace = "native-review";
const receiptId = "fixture-canonical-receipt", authorityDecisionId = "fixture-writer-allow";
const authoritySnapshot = { decision: "allow", effectiveHumanCapability: "manage_backlog",
  effectiveAgentGrant: "initiative_design_review", tokenScope: "write", organizationId: "platform",
  actionKey: writerToolName, policyVersion: "coworker-authority.v1" };
const fixtureReceipt = { schemaVersion: 1, receiptId, decision: "pass", gate, policyVersion: "initiative-readiness.v1",
  subject: { kind: "backlog-item", id: itemId }, artifactRef, artifactDigest: digest(artifactRef),
  artifactAuthorRef: "fixture-author", reviewerPrincipalId: userId, reviewerAgentId: agentId,
  authorityDecisionId, authoritySnapshot, reason: "Synthetic persisted result", findingRefs: [], resolvedFindingRefs: [] };

describe.skipIf(!url)("explicit closed original review admission on PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof createReviewPostgresFixture>>;
  let receiptReads: number;
  beforeAll(async () => { fixture = await createReviewPostgresFixture({ url: url!, schema, tables }); });
  afterAll(async () => { await fixture?.close(); });
  beforeEach(async () => {
    await fixture.pool.query(`TRUNCATE ${tables.map(table => `"${table}"`).join(",")}`);
    receiptReads = 0;
    await fixture.db.backlogItem.create({ data: { id: "fixture-subject-row", itemId, title: "Synthetic subject", status: "open", type: "product" } });
    await fixture.db.authorizationDecisionLog.create({ data: { decisionId: authorityDecisionId, actorType: "agent",
      actorRef: agentId, policyVersion: authoritySnapshot.policyVersion, actionKey: writerToolName,
      decision: "allow", rationale: { taskRunId } } });
    await fixture.db.taskRun.create({ data: { taskRunId, userId, currentAgentId: agentId, status: "input-required",
      threadId: "fixture-thread", contextId: "fixture-context", title: "Synthetic held review", objective: "Assess source",
      a2aMetadata: json({ trigger: "external-mcp", requestDigestVersion: 2, requestDigest, initiativeReviewBinding: binding }),
      progressPayload: json(originalProgress) } });
  });

  const original = () => fixture.db.taskRun.findUniqueOrThrow({ where: { taskRunId } });
  const consumption = () => fixture.db.taskArtifact.findMany({ where: { name: consumedKind } });

  async function seedClosure(row: Awaited<ReturnType<typeof original>>) {
    const prior = { dispatchAttempt: 1, fenceDigest: digest(originalFence) };
    const data = { schemaVersion: 1, kind: closureKind, taskRunId, userId, agentId, requestDigest,
      sourceDigest: digest(artifactRef), prior, executionFence: originalFence,
      // This is isolated fixture evidence, not authorization for live inference.
      closure: "ended-without-receipt", coverage: "complete", effects: "reconciled-and-fenced",
      providerUsage: "unknown", providerCost: "unknown" };
    const proofDigest = digest(data);
    const identity = { namespace, taskRunId, manifestDigest: proofDigest, kind: closureKind, key: prior };
    await appendCapturedTaskArtifact(fixture.db, { ...identity, taskRunRecordId: row.id, agentId, data,
      metadata: { schemaVersion: 1, manifestDigest: proofDigest } });
    return { proofArtifactId: capturedTaskArtifactId(identity), proofDigest, prior };
  }

  async function readFixtureReceipt(tx: Prisma.TransactionClient) {
    receiptReads++;
    const row = await tx.backlogItemActivity.findUnique({ where: { id: receiptId } });
    if (!row || !validInitiativeGateReceipt(row.payload, { receiptId, gate, subject: { kind: "backlog-item", id: itemId } })) return null;
    if (await readBoundReviewAuthorityTask(tx, authorityDecisionId, { actionKey: writerToolName }, null, authoritySnapshot) !== taskRunId) return null;
    return { receiptId, gate, decision: fixtureReceipt.decision };
  }

  type ClosedOriginalProof = Awaited<ReturnType<typeof seedClosure>>;
  function attempt(existing: Awaited<ReturnType<typeof original>>, proof: ClosedOriginalProof, deployment: "current" | "mixed" = "current") {
    // Proposed internal explicit-lane context. Existing reservation ignores
    // this context and correctly remains fail-closed. The tests pin what the
    // guarded branch must do after design approval, without calling the worker.
    if (typeof parsed === "string") throw new Error(parsed);
    const input = { existing, parsed, terminalToolPolicy, closedOriginal: {
      target: { taskRunId, requestDigest, expectedUpdatedAt: existing.updatedAt.toISOString() },
      currentOwner: { userId, agentId }, proof,
      db: fixture.db, readCanonicalReceipt: readFixtureReceipt,
      readDeploymentFence: () => ({ complete: deployment === "current", transport: 2, approval: 2, worker: 2, writer: deployment === "current" ? 2 : 1 }),
    } };
    return reserveTerminalWriterReplay(input);
  }

  /** Observe the exact wait rather than guessing at scheduling from sleeps. */
  async function waitsForTaskLock(pending: Promise<unknown>) {
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });
    const until = Date.now() + 2_000;
    while (!settled && Date.now() < until) {
      const result = await fixture.pool.query("SELECT pid FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND query LIKE '%TaskRun%FOR UPDATE%'", [schema]);
      if (result.rowCount) return true;
      await new Promise(done => setTimeout(done, 10));
    }
    return false;
  }

  it("admits one concurrent winner and consumes one exact proof on the same TaskRun", async () => {
    const row = await original(), proof = await seedClosure(row);
    const outcomes = await Promise.all([attempt(row, proof), attempt(row, proof)]);
    expect(outcomes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "admitted", taskRunId })]));
    expect(outcomes.filter(result => result && "kind" in result && result.kind === "admitted")).toHaveLength(1);
    const expectedId = capturedTaskArtifactId({ namespace, taskRunId, manifestDigest: proof.proofDigest, kind: consumedKind, key: proof.prior });
    expect(await consumption()).toEqual([expect.objectContaining({ artifactId: expectedId, taskRunId: row.id })]);
    expect(await fixture.db.taskRun.count()).toBe(1);
    expect(await original()).toMatchObject({ status: "working", a2aMetadata: row.a2aMetadata });
  });

  it("locks the TaskRun before reading receipt or consuming proof", async () => {
    const row = await original(), proof = await seedClosure(row);
    const blocker = await fixture.pool.connect();
    let pending: ReturnType<typeof attempt> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query('SELECT "id" FROM "TaskRun" WHERE "taskRunId"=$1 FOR UPDATE', [taskRunId]);
      pending = attempt(row, proof);
      expect(await waitsForTaskLock(pending)).toBe(true);
      expect(receiptReads).toBe(0);
      expect(await consumption()).toHaveLength(0);
      await blocker.query("COMMIT");
      expect(await pending).toMatchObject({ kind: "admitted" });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending?.catch(() => undefined);
    }
  });

  it("reads envelope evidence without taking an envelope write lock", async () => {
    const row = await original(), proof = await seedClosure(row);
    const blocker = await fixture.pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query('LOCK TABLE "CoworkerActionEnvelope" IN EXCLUSIVE MODE');
      await expect(attempt(row, proof)).resolves.toMatchObject({ kind: "admitted" });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
  });

  it("prefers the canonical receipt from a writer that commits before releasing the TaskRun lock", async () => {
    const row = await original(), proof = await seedClosure(row);
    const writer = await fixture.pool.connect();
    let pending: ReturnType<typeof attempt> | undefined;
    try {
      await writer.query("BEGIN");
      // The canonical writer takes this compatible lock before subject publication.
      await writer.query('SELECT "id" FROM "TaskRun" WHERE "taskRunId"=$1 FOR SHARE', [taskRunId]);
      pending = attempt(row, proof);
      const waited = await waitsForTaskLock(pending);
      await writer.query('INSERT INTO "BacklogItemActivity" ("id","backlogItemId","kind","gateKey","summary","payload") VALUES ($1,$2,$3,$4,$5,$6)',
        [receiptId, "fixture-subject-row", "initiative_gate_receipt", gate, "Synthetic exact receipt", JSON.stringify(fixtureReceipt)]);
      await writer.query("COMMIT");
      expect(await pending).toMatchObject({ kind: "existing-receipt", receiptId });
      expect(waited).toBe(true);
      expect(await consumption()).toHaveLength(0);
      expect(await original()).toMatchObject({ status: row.status, progressPayload: row.progressPayload });
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
      await pending?.catch(() => undefined);
    }
  });

  it("leaves the old bound writer unable to publish after a successful reservation", async () => {
    const row = await original(), proof = await seedClosure(row);
    expect(await attempt(row, proof)).toMatchObject({ kind: "admitted" });
    const scope: BoundReviewScope = { boundReviewTask: { taskRunId, requestDigest, executionFence: originalFence },
      itemId, gate, actionKey: writerToolName, artifactRef, workroomRef: binding.workroomRef,
      reviewerUserId: userId, reviewerAgentId: agentId, authorityDecisionId };
    await fixture.db.$transaction(async tx => {
      const locked = await lockBoundReviewEffect(tx, scope, null);
      expect(locked.refusal).toBeNull();
      expect(await checkBoundReviewWriteExecution(scope, locked.execution, tx)).toMatchObject({ code: "AUTHORIZATION_DENIED" });
    });
    expect(await fixture.db.backlogItemActivity.count()).toBe(0);
  });

  it("refuses earlier-generation proof even at the newly read checkpoint", async () => {
    const row = await original(), proof = await seedClosure(row);
    const changed = await fixture.db.taskRun.update({ where: { taskRunId }, data: { progressPayload: json(generation(2, laterClaimAt)) } });
    await expect(attempt(changed, proof)).resolves.toMatchObject({ kind: "refused", reason: "original-review-proof-stale" });
    expect(await consumption()).toHaveLength(0);
    expect(await original()).toMatchObject({ status: changed.status, progressPayload: changed.progressPayload });
  });

  it("refuses a mixed writer deployment before proof consumption or admission", async () => {
    const row = await original(), proof = await seedClosure(row);
    await expect(attempt(row, proof, "mixed")).resolves.toMatchObject({ kind: "refused", reason: "original-review-deployment-fence-closed" });
    expect(await consumption()).toHaveLength(0);
    expect(await original()).toMatchObject({ status: row.status, progressPayload: row.progressPayload });
  });
});
