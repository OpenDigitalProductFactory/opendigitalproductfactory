import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@dpf/db";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import { createReviewPostgresFixture } from "../test-support/review-postgres-fixture";
import { checkBoundReviewWriteExecution, findBoundReviewWinner, lockBoundReviewEffect,
  type BoundReviewScope } from "./backlog/initiative-readiness/bound-review-effect";
import { remoteTaskRequestDigest } from "./mcp-task-capacity-contract";
import { parseRemoteTaskSubmitParams } from "./mcp-task-submit-params";
import * as recovery from "./mcp-task-terminal-writer-recovery";
import { createTerminalWriterEscalation, TERMINAL_WRITER_MAX_ATTEMPTS } from "./mcp-task-terminal-writer-escalation";
import { readCurrentReassessmentContract } from "./mcp-task-reassessment-contract";
import { appendCapturedTaskArtifact, capturedTaskArtifactId } from "./shared/captured-effect-store";
import { REASSESSMENT_OWNER_VERSIONS, validateReassessmentRuntimeCompatibility,
  type ReassessmentRuntimeCompatibility } from "./shared/reassessment-owner-versions";
import { captureTaskExecutionFence, matchesTaskExecutionGeneration, type TaskExecutionFence } from "./shared/task-execution-fence";
import { createInitiativeReviewTerminalToolPolicy } from "./tak/terminal-tool-policy";

// The production admission entry owns its database and readers. Substitute only
// the fixture database and synthetic package observation, never caller ports.
const fixtureOwner = vi.hoisted(() => ({
  database: null as Awaited<ReturnType<typeof createReviewPostgresFixture>>["db"] | null,
}));
vi.mock("@dpf/db", async importOriginal => {
  const real = await importOriginal<typeof import("@dpf/db")>();
  return { ...real, prisma: new Proxy({}, {
    get(_target, key) {
      const database = fixtureOwner.database;
      if (!database) throw new Error("Closed original admission requires the isolated fixture database");
      const value = Reflect.get(database, key);
      return typeof value === "function" ? value.bind(database) : value;
    },
  }) };
});
vi.mock("./mcp-task-reassessment-contract", async importOriginal => {
  const real = await importOriginal<typeof import("./mcp-task-reassessment-contract")>();
  return { ...real, readCurrentReassessmentContract: vi.fn() };
});
vi.mock("./shared/reassessment-owner-versions", async importOriginal => {
  const real = await importOriginal<typeof import("./shared/reassessment-owner-versions")>();
  return { ...real, validateReassessmentRuntimeCompatibility: vi.fn(real.validateReassessmentRuntimeCompatibility) };
});
vi.mock("./backlog/initiative-readiness/bound-review-effect", async importOriginal => {
  const real = await importOriginal<typeof import("./backlog/initiative-readiness/bound-review-effect")>();
  return { ...real, findBoundReviewWinner: vi.fn(real.findBoundReviewWinner) };
});

const url = process.env.DPF_SQL_TEST_DATABASE_URL ?? process.env.DPF_LOCAL_CI_TEST_DATABASE_URL;
const schema = `review_admit_${randomUUID().replaceAll("-", "")}`;
const tables = ["TaskRun", "TaskArtifact", "BacklogItem", "BacklogItemActivity", "AuthorizationDecisionLog", "CoworkerActionEnvelope", "ToolExecution", "BuildStudioStallThreshold"];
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
const authorityScope = parsed.authorityScope ?? [];
const requestDigest = remoteTaskRequestDigest(parsed);
const terminalToolPolicy = createInitiativeReviewTerminalToolPolicy(writerToolName, ["read_source_at_version", writerToolName], artifactRef)!;
const claimAt = "2026-10-18T00:59:00.000Z", laterClaimAt = "2026-10-18T01:00:00.000Z";
const originalStartedAt = new Date(Date.now() - 15_000);
const watchdogSeconds = 900;
const priorUncertainty = { schemaVersion: 1, kind: "execution-uncertain", settlement: "unknown" } as const;
const generation = (attempt: number, claimedAt: string) => ({ executionUncertainty: priorUncertainty,
  dispatch: { schemaVersion: 1, kind: "external-mcp-task", state: "claimed", attempt, claimedAt,
    eventId: `mcp-task-run:${taskRunId}:execute:${attempt}` } });
const originalProgress = { ...generation(1, claimAt),
  terminalWriterWait: { schemaVersion: 1, kind: "missing-terminal-writer", writerToolName,
    resumeMode: "same-taskrun", attempt: 1, observedAt: claimAt },
  approvalEnvelopeId: "fixture-closed-approval", resourceWait: { kind: "capacity" },
  requiresApproval: true, deadlineAt: "2099-10-18T01:00:00.000Z",
};
const originalFence = captureTaskExecutionFence(originalProgress, requestDigest)!;
const closureKind = "native-review-closure-v1", consumedKind = "native-review-successor-consumption-v1";
const namespace = "native-review";
const receiptId = "fixture-canonical-receipt", authorityDecisionId = "fixture-writer-allow";
const subjectRowId = "fixture-subject-row", threadId = "fixture-thread";
// The canonical writer records content bytes, not the hash of the locator
// that authenticates the original closure proof.
const receiptContentDigest = `sha256:${createHash("sha256").update("fixture immutable review source bytes").digest("hex")}`;
const artifactAuthor = { digest: receiptContentDigest, authorPrincipalId: "fixture-author", authorAgentId: null };
const writerScope = (executionFence: TaskExecutionFence): BoundReviewScope => ({
  boundReviewTask: { taskRunId, requestDigest, executionFence },
  itemId, gate, actionKey: writerToolName, artifactRef, workroomRef: binding.workroomRef,
  reviewerUserId: userId, reviewerAgentId: agentId, authorityDecisionId,
});
const authoritySnapshot = { decision: "allow", effectiveHumanCapability: "manage_backlog",
  effectiveAgentGrant: "initiative_design_review", tokenScope: "write", organizationId: "platform",
  actionKey: writerToolName, policyVersion: "coworker-authority.v1" };
const fixtureReceipt = { schemaVersion: 1, receiptId, decision: "pass", gate, policyVersion: "initiative-readiness.v1",
  subject: { kind: "backlog-item", id: itemId }, artifactRef, artifactDigest: receiptContentDigest,
  artifactAuthorRef: "principal:fixture-author|agent:null", reviewerPrincipalId: userId, reviewerAgentId: agentId,
  authorityDecisionId, authoritySnapshot, reason: "Synthetic persisted result", findingRefs: [], resolvedFindingRefs: [] };

const currentCompatibility: ReassessmentRuntimeCompatibility = {
  schemaVersion: 1, sourceSha: "c".repeat(40), sourceContentHash: digest("source-content"),
  contractSha256: digest("contract"), configDigest: `sha256:${digest("config")}`,
  owners: {
    transport: { version: REASSESSMENT_OWNER_VERSIONS.transport, sourceSha256: digest("transport") },
    approval: { version: REASSESSMENT_OWNER_VERSIONS.approval, sourceSha256: digest("approval") },
    worker: { version: REASSESSMENT_OWNER_VERSIONS.worker, sourceSha256: digest("worker") },
    writer: { version: REASSESSMENT_OWNER_VERSIONS.writer, sourceSha256: digest("writer") },
  },
};
const mixedCompatibility: ReassessmentRuntimeCompatibility = { ...currentCompatibility, owners: {
  ...currentCompatibility.owners,
  writer: { version: REASSESSMENT_OWNER_VERSIONS.writer - 1, sourceSha256: digest("old-writer") },
} };

type Selection = { proofArtifactId: string; proofDigest: string };
type Admission = { kind: "admitted"; taskRunId: string; executionFence: TaskExecutionFence }
  | { kind: "existing-receipt"; receiptId: string }
  | { kind: "refused"; reason: string };
type ClosedOriginalInput = Parameters<typeof recovery.reserveTerminalWriterReplay>[0] & {
  target: { taskRunId: string; requestDigest: string; sourceDigest: string; expectedUpdatedAt: string; proof: Selection };
  currentOwner: { userId: string; agentId: string };
};

describe.skipIf(!url)("explicit closed original review admission on PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof createReviewPostgresFixture>>;
  beforeAll(async () => {
    fixture = await createReviewPostgresFixture({ url: url!, schema, tables });
    fixtureOwner.database = fixture.db;
  });
  afterAll(async () => {
    fixtureOwner.database = null;
    await fixture?.close();
  });
  beforeEach(async () => {
    vi.mocked(findBoundReviewWinner).mockClear();
    vi.mocked(validateReassessmentRuntimeCompatibility).mockClear();
    vi.mocked(readCurrentReassessmentContract).mockReset().mockResolvedValue(currentCompatibility);
    await fixture.pool.query(`TRUNCATE ${tables.map(table => `"${table}"`).join(",")}`);
    await fixture.db.backlogItem.create({ data: { id: subjectRowId, itemId, title: "Synthetic subject", status: "open", type: "product" } });
    await fixture.db.authorizationDecisionLog.create({ data: { decisionId: authorityDecisionId, actorType: "agent",
      actorRef: agentId, policyVersion: authoritySnapshot.policyVersion, actionKey: writerToolName,
      decision: "allow", rationale: { taskRunId } } });
    await fixture.db.buildStudioStallThreshold.create({ data: {
      scope: "default", heartbeatTimeoutSeconds: 60, totalPhaseTimeoutSeconds: watchdogSeconds,
    } });
    await fixture.db.taskRun.create({ data: { taskRunId, userId, currentAgentId: agentId, status: "input-required",
      startedAt: originalStartedAt, threadId, contextId: "fixture-context", title: "Synthetic held review", objective: "Assess source", authorityScope,
      a2aMetadata: json({ trigger: "external-mcp", requestDigestVersion: 2, requestDigest, initiativeReviewBinding: binding }),
      progressPayload: json(originalProgress) } });
  });

  const original = () => fixture.db.taskRun.findUniqueOrThrow({ where: { taskRunId } });
  const consumption = () => fixture.db.taskArtifact.findMany({ where: { name: consumedKind } });
  type Original = Awaited<ReturnType<typeof original>>;

  async function seedClosure(row: Original, overrides: {
    persist?: boolean;
    storedDigest?: string;
    data?: Partial<Record<"coverage" | "effects" | "requestDigest" | "sourceDigest", string>>;
  } = {}) {
    const prior = { dispatchAttempt: 1, fenceDigest: digest(originalFence) };
    const data = { schemaVersion: 1, kind: closureKind, taskRunId, userId, agentId, requestDigest,
      sourceDigest: digest(artifactRef), prior, executionFence: originalFence,
      // Synthetic evidence only. It cannot authorize live inference.
      closure: "ended-without-receipt", coverage: "complete", effects: "reconciled-and-fenced",
      providerUsage: "unknown", providerCost: "unknown", ...overrides.data };
    const proofDigest = digest(data);
    const identity = { namespace, taskRunId, manifestDigest: proofDigest, kind: closureKind, key: prior };
    if (overrides.persist !== false) await appendCapturedTaskArtifact(fixture.db, { ...identity,
      taskRunRecordId: row.id, agentId, data,
      metadata: { schemaVersion: 1, manifestDigest: overrides.storedDigest ?? proofDigest } });
    return { proofArtifactId: capturedTaskArtifactId(identity), proofDigest, prior };
  }

  const consumptionId = (proof: Awaited<ReturnType<typeof seedClosure>>) =>
    capturedTaskArtifactId({ namespace, taskRunId, manifestDigest: proof.proofDigest, kind: consumedKind, key: proof.prior });

  function attempt(existing: Original, proof: Selection, overrides: {
    checkpoint?: string;
    owner?: ClosedOriginalInput["currentOwner"];
  } = {}): Promise<Admission | null> {
    if (typeof parsed === "string") throw new Error(parsed);
    const input: ClosedOriginalInput = { existing, parsed, terminalToolPolicy,
      target: { taskRunId, requestDigest, sourceDigest: digest(artifactRef),
        expectedUpdatedAt: overrides.checkpoint ?? existing.updatedAt.toISOString(),
        proof: { proofArtifactId: proof.proofArtifactId, proofDigest: proof.proofDigest } },
      currentOwner: overrides.owner ?? { userId, agentId } };
    // The sibling is deliberately absent at the red checkpoint. Exercise the
    // unchanged baseline refusal until it is built, without widening its type.
    const { reserveClosedOriginalReview } = { ...recovery } as typeof recovery & {
      reserveClosedOriginalReview?: (request: ClosedOriginalInput) => Promise<Admission>;
    };
    return reserveClosedOriginalReview
      ? reserveClosedOriginalReview(input)
      : recovery.reserveTerminalWriterReplay({ existing, parsed, terminalToolPolicy }).then(baseline => {
        if (baseline !== null) throw new Error("Legacy replay must not admit a held original");
        return baseline;
      });
  }

  async function expectNoAdmission(pending: Promise<Admission | null>, before: Original, expected: Admission) {
    const result = await pending;
    expect.soft(result).toEqual(expected);
    expect.soft(await consumption()).toHaveLength(0);
    expect.soft(await original()).toEqual(before);
    expect(await fixture.db.taskRun.count()).toBe(1);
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
    expect(outcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "admitted", taskRunId }),
      { kind: "refused", reason: "original-review-proof-already-consumed" },
    ]));
    expect(outcomes.filter(result => result && "kind" in result && result.kind === "admitted")).toHaveLength(1);
    const ledger = await consumption();
    expect(ledger).toEqual([expect.objectContaining({ artifactId: consumptionId(proof), taskRunId: row.id })]);
    expect(await fixture.db.taskRun.count()).toBe(1);
    const winner = await original();
    expect(winner).toMatchObject({ status: "working", a2aMetadata: row.a2aMetadata });
    const admitted = outcomes.find(result => result?.kind === "admitted");
    expect(admitted?.executionFence).toEqual(captureTaskExecutionFence(winner.progressPayload, requestDigest));
    await expect(attempt(row, proof, { owner: { userId: "fixture-other-owner", agentId } }))
      .resolves.toEqual({ kind: "refused", reason: "original-review-owner-changed" });
    await expect(attempt(row, proof)).resolves.toEqual({ kind: "refused", reason: "original-review-proof-already-consumed" });
    expect(await original()).toEqual(winner);
    expect(await consumption()).toEqual(ledger);
    expect(await fixture.db.taskRun.count()).toBe(1);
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
      expect(findBoundReviewWinner).not.toHaveBeenCalled();
      expect(await consumption()).toHaveLength(0);
      await blocker.query("COMMIT");
      expect(await pending).toMatchObject({ kind: "admitted" });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending?.catch(() => undefined);
    }
  });

  it("reads a receipt's linked envelope without a subject or envelope write lock", async () => {
    const row = await original(), proof = await seedClosure(row);
    // The envelope is the only way the real receipt owner can bind this
    // persisted receipt to this TaskRun. A direct rationale link would mask it.
    await fixture.db.authorizationDecisionLog.update({ where: { decisionId: authorityDecisionId }, data: { rationale: {} } });
    await fixture.db.coworkerActionEnvelope.create({ data: {
      id: "fixture-linked-envelope", coworkerAgentId: agentId, delegatingUserId: userId, threadId, taskRunId,
      manifestActionId: writerToolName, argsJson: {}, rationale: "Synthetic exact review link",
      status: "executed", authorityDecisionId,
    } });
    await fixture.db.backlogItemActivity.create({ data: {
      id: receiptId, backlogItemId: subjectRowId, kind: "initiative_gate_receipt", gateKey: "design_spec",
      summary: "Synthetic exact receipt", payload: json(fixtureReceipt),
    } });
    const blocker = await fixture.pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query('LOCK TABLE "BacklogItem", "CoworkerActionEnvelope" IN EXCLUSIVE MODE');
      // Control: the real receipt reader can complete and finds the linked
      // envelope while EXCLUSIVE is held (plain SELECT is compatible).
      const control = await fixture.db.$transaction(tx =>
        findBoundReviewWinner(tx, writerScope(originalFence), artifactAuthor, subjectRowId, null, userId));
      expect(control).toMatchObject({ ok: true, receipt: { receiptId } });
      vi.mocked(findBoundReviewWinner).mockClear();
      await expectNoAdmission(attempt(row, proof), row, { kind: "existing-receipt", receiptId });
      expect(findBoundReviewWinner).toHaveBeenCalledTimes(1);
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
      const readsBeforeCommit = vi.mocked(findBoundReviewWinner).mock.calls.length;
      await writer.query('INSERT INTO "BacklogItemActivity" ("id","backlogItemId","kind","gateKey","summary","payload") VALUES ($1,$2,$3,$4,$5,$6)',
        [receiptId, "fixture-subject-row", "initiative_gate_receipt", gate, "Synthetic exact receipt", JSON.stringify(fixtureReceipt)]);
      await writer.query("COMMIT");
      await expectNoAdmission(pending, row, { kind: "existing-receipt", receiptId });
      expect(waited).toBe(true);
      expect(readsBeforeCommit).toBe(0);
      expect(findBoundReviewWinner).toHaveBeenCalledExactlyOnceWith(expect.any(Object),
        expect.objectContaining({ boundReviewTask: expect.objectContaining({ taskRunId, requestDigest }) }),
        expect.objectContaining({ digest: receiptContentDigest, authorPrincipalId: "fixture-author", authorAgentId: null }),
        subjectRowId, null, userId);
      expect(receiptContentDigest).not.toBe(`sha256:${digest(artifactRef)}`);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
      await pending?.catch(() => undefined);
    }
  });

  it.each(["competing", "unreadable"] as const)("fails closed for %s exact receipt evidence", async mode => {
    const row = await original(), proof = await seedClosure(row);
    const createReceipt = (id: string, payload: unknown) => fixture.db.backlogItemActivity.create({ data: {
      id, backlogItemId: subjectRowId, kind: "initiative_gate_receipt", gateKey: "design_spec",
      summary: "Synthetic exact receipt", payload: json(payload),
    } });
    if (mode === "competing") {
      await createReceipt(receiptId, fixtureReceipt);
      const competingId = "fixture-competing-receipt";
      await createReceipt(competingId, { ...fixtureReceipt, receiptId: competingId,
        artifactDigest: `sha256:${digest("different recorded contents")}` });
    } else {
      await createReceipt(receiptId, { ...fixtureReceipt, artifactDigest: null });
    }
    await expectNoAdmission(attempt(row, proof), row, { kind: "refused", reason: "original-review-receipt-unreadable" });
  });

  it("lets the admitted fence write and displaces the old bound fence on the same locked row", async () => {
    const row = await original(), proof = await seedClosure(row);
    const admitted = await attempt(row, proof);
    expect(admitted).toMatchObject({ kind: "admitted", taskRunId });
    if (admitted?.kind !== "admitted") throw new Error("Expected the preceding admission assertion to narrow the result");
    const { executionFence } = admitted;
    const successor = await original();
    expect(successor.status).toBe("working");
    expect(successor.a2aMetadata).toEqual(row.a2aMetadata);
    expect(executionFence).not.toEqual(originalFence);
    expect(executionFence).toEqual(captureTaskExecutionFence(successor.progressPayload, requestDigest));
    expect(executionFence.reservation).toEqual(expect.any(String));
    expect(executionFence.reservation).not.toBe(originalFence.reservation);
    expect.soft(admitted).toMatchObject({ terminalWriterAttempt: 2 });
    expect.soft(successor.startedAt).toEqual(originalStartedAt);
    expect(successor.progressPayload).toEqual({
      deadlineAt: originalProgress.deadlineAt, requiresApproval: false,
      resumeReservedAt: executionFence.reservation,
      closedOriginalRecovery: { proofArtifactId: proof.proofArtifactId, proofDigest: proof.proofDigest,
        consumptionArtifactId: consumptionId(proof), prior: proof.prior, priorProgress: originalProgress },
    });
    for (const key of ["dispatch", "terminalWriterWait", "approvalEnvelopeId", "resourceWait", "executionUncertainty"]) {
      expect(successor.progressPayload).not.toHaveProperty(key);
    }
    expect(executionFence.dispatchClaim).toBeNull();
    expect(matchesTaskExecutionGeneration(successor.progressPayload, originalFence)).toBe(false);
    await fixture.db.$transaction(async tx => {
      const current = writerScope(executionFence);
      const locked = await lockBoundReviewEffect(tx, current, null);
      expect(locked.refusal).toBeNull();
      expect(locked.execution?.progressPayload).toEqual(successor.progressPayload);
      await expect(checkBoundReviewWriteExecution(current, locked.execution, tx)).resolves.toBeNull();
      await expect(checkBoundReviewWriteExecution(writerScope(originalFence), locked.execution, tx))
        .resolves.toMatchObject({ code: "AUTHORIZATION_DENIED" });
    });
    expect(await fixture.db.backlogItemActivity.count()).toBe(0);
  });

  const unsupportedCheckpoint = { kind: "refused", reason: "original-review-unsupported-checkpoint" } as const;

  it("refuses a stored escalation even when the writer counter alone is below the limit", async () => {
    const held = await fixture.db.taskRun.update({ where: { taskRunId }, data: {
      progressPayload: json({ ...originalProgress, terminalWriterEscalation: createTerminalWriterEscalation({
        writerToolName, attempt: 1, code: "terminal_writer_context_truncated", observedAt: claimAt,
      }) }),
    } });
    const proof = await seedClosure(held);
    await expectNoAdmission(attempt(held, proof), held, unsupportedCheckpoint);
  });

  it.each([TERMINAL_WRITER_MAX_ATTEMPTS, TERMINAL_WRITER_MAX_ATTEMPTS + 1])(
    "refuses a held counter of %i even without a stored escalation", async attemptCount => {
      const held = await fixture.db.taskRun.update({ where: { taskRunId }, data: {
        progressPayload: json({ ...originalProgress, terminalWriterWait: { ...originalProgress.terminalWriterWait, attempt: attemptCount } }),
      } });
      const proof = await seedClosure(held);
      await expectNoAdmission(attempt(held, proof), held, unsupportedCheckpoint);
    });

  it("refuses a held original whose writer count is not recorded", async () => {
    const held = await fixture.db.taskRun.update({ where: { taskRunId }, data: {
      progressPayload: json(generation(1, claimAt)),
    } });
    const proof = await seedClosure(held);
    await expectNoAdmission(attempt(held, proof), held, unsupportedCheckpoint);
  });

  it.each([
    { prior: 2, deferral: undefined, next: 3 },
    { prior: 2, deferral: "capacity", next: 2 },
  ])("returns attempt $next in the execution input field for prior $prior and deferral $deferral", async ({ prior, deferral, next }) => {
    const held = await fixture.db.taskRun.update({ where: { taskRunId }, data: {
      progressPayload: json({ ...originalProgress, terminalWriterWait: {
        ...originalProgress.terminalWriterWait, attempt: prior, ...(deferral ? { capacityDeferred: deferral } : {}),
      } }),
    } });
    const proof = await seedClosure(held);
    await expect(attempt(held, proof)).resolves.toMatchObject({ kind: "admitted", taskRunId, terminalWriterAttempt: next });
  });

  it("refuses a watchdog window spent from the original TaskRun start", async () => {
    const held = await fixture.db.taskRun.update({ where: { taskRunId }, data: {
      startedAt: new Date(Date.now() - (watchdogSeconds + 1) * 1_000),
    } });
    const proof = await seedClosure(held);
    await expectNoAdmission(attempt(held, proof), held, unsupportedCheckpoint);
  });

  const proofRefusals = [
    { label: "the proof artifact is absent", options: { persist: false }, reason: "original-review-proof-not-found" },
    { label: "the stored digest differs", options: { storedDigest: digest("different-digest") }, reason: "original-review-proof-digest-mismatch" },
    { label: "stored capability coverage is incomplete", options: { data: { coverage: "partial" } }, reason: "original-review-proof-incomplete" },
    { label: "stored effects are not reconciled and fenced", options: { data: { effects: "unknown" } }, reason: "original-review-proof-incomplete" },
    { label: "the proof names another requestDigest", options: { data: { requestDigest: digest("different-request") } }, reason: "original-review-proof-binding-mismatch" },
    { label: "the proof names another sourceDigest", options: { data: { sourceDigest: digest("different-source") } }, reason: "original-review-proof-binding-mismatch" },
  ] satisfies { label: string; options: NonNullable<Parameters<typeof seedClosure>[1]>; reason: string }[];

  it.each(proofRefusals)("refuses and leaves the TaskRun unchanged when $label", async ({ options, reason }) => {
    const row = await original(), proof = await seedClosure(row, options);
    await expectNoAdmission(attempt(row, proof), row, { kind: "refused", reason });
  });

  it("refuses earlier-generation proof even at the newly read checkpoint", async () => {
    const row = await original(), proof = await seedClosure(row);
    const changed = await fixture.db.taskRun.update({ where: { taskRunId }, data: { progressPayload: json(generation(2, laterClaimAt)) } });
    await expectNoAdmission(attempt(changed, proof), changed, { kind: "refused", reason: "original-review-proof-stale" });
  });

  it.each([
    { changed: "owner", owner: { userId: "fixture-other-owner", agentId } },
    { changed: "agent", owner: { userId, agentId: "fixture-other-agent" } },
  ])("refuses when the current $changed differs from the TaskRun", async ({ owner }) => {
    const row = await original(), proof = await seedClosure(row);
    await expectNoAdmission(attempt(row, proof, { owner }), row, { kind: "refused", reason: "original-review-owner-changed" });
  });

  it.each([
    { changed: "requestDigest", metadata: { requestDigest: digest("new-accepted-request") }, reason: "original-review-request-changed" },
    { changed: "source", metadata: { initiativeReviewBinding: { ...binding, artifactRef: { ...artifactRef, providerBlobId: "d".repeat(40) } } },
      reason: "original-review-source-changed" },
  ])("refuses unchanged proof when the accepted $changed changed", async ({ metadata, reason }) => {
    const row = await original(), proof = await seedClosure(row);
    const changed = await fixture.db.taskRun.update({ where: { taskRunId }, data: {
      a2aMetadata: json({ ...(row.a2aMetadata as Prisma.JsonObject), ...metadata }),
    } });
    await expectNoAdmission(attempt(changed, proof), changed, { kind: "refused", reason });
  });

  it("refuses a changed stored scope even when the immutable digest did not move", async () => {
    const row = await original(), proof = await seedClosure(row);
    const changed = await fixture.db.taskRun.update({ where: { taskRunId }, data: {
      authorityScope: authorityScope.filter(scope => scope !== `tool:${writerToolName}`),
    } });
    await expectNoAdmission(attempt(changed, proof), changed, { kind: "refused", reason: "original-review-scope-changed" });
  });

  it("refuses a stale expectedUpdatedAt even when proof and execution generation are unchanged", async () => {
    const row = await original(), proof = await seedClosure(row);
    const changed = await fixture.db.taskRun.update({ where: { taskRunId }, data: {
      updatedAt: new Date(row.updatedAt.getTime() + 1_000),
    } });
    expect(captureTaskExecutionFence(changed.progressPayload, requestDigest)).toEqual(originalFence);
    await expectNoAdmission(attempt(row, proof, { checkpoint: row.updatedAt.toISOString() }), changed,
      { kind: "refused", reason: "original-review-checkpoint-stale" });
  });

  it("refuses a canceled original without fresh explicit cancellation-specific authority", async () => {
    const row = await original(), proof = await seedClosure(row);
    const canceled = await fixture.db.taskRun.update({ where: { taskRunId }, data: { status: "canceled" } });
    await expectNoAdmission(attempt(canceled, proof), canceled, { kind: "refused", reason: "original-review-status-ineligible" });
  });

  it("refuses a successful writer ToolExecution with no authenticated receipt", async () => {
    const row = await original(), proof = await seedClosure(row);
    await fixture.db.toolExecution.create({ data: {
      threadId, agentId, userId, taskRunId, toolName: writerToolName, executionMode: "mcp",
      parameters: {}, result: { success: true }, success: true,
    } });
    await expectNoAdmission(attempt(row, proof), row, { kind: "refused", reason: "original-review-writer-effect-unreconciled" });
  });

  it("refuses through the canonical compatibility validator for a mixed writer deployment", async () => {
    const row = await original(), proof = await seedClosure(row);
    vi.mocked(readCurrentReassessmentContract).mockResolvedValue(mixedCompatibility);
    await expectNoAdmission(attempt(row, proof), row, { kind: "refused", reason: "original-review-deployment-fence-closed" });
    const compatibility = vi.mocked(validateReassessmentRuntimeCompatibility);
    const call = compatibility.mock.calls.findIndex(([value]) => value === mixedCompatibility);
    expect(call).toBeGreaterThanOrEqual(0);
    expect(compatibility.mock.results[call]).toMatchObject({
      type: "throw", value: { code: "reassessment-compatibility-unproven" },
    });
  });
});
