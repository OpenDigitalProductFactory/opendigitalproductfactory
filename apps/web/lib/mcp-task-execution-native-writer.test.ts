// BI-2E479619: the executor's completion boundary must recognise a governed
// writer the Claude CLI ran natively through its MCP session. Today
// mcp-task-execution derives writerResult only from the loop's executedTools
// (:243), so terminalWriterSucceeded is false (:291), terminalWriterMissing is
// true (:293) and the run is parked with noncompliance
// "prose-without-required-writer" (:470) although the receipt exists.
//
// The agentic loop is stubbed to return exactly what it returns on the live
// install for a CLI reviewer turn. The ToolExecution and BacklogItem tables are
// in-memory fakes; the receipt lookup (mcp-task-review-outcome) runs for real.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  id: string; taskRunId: string; toolName: string; result: Record<string, unknown>;
  parameters?: Record<string, unknown>;
  success: boolean; executionMode: string; createdAt: Date;
};
const db = vi.hoisted(() => ({
  executions: [] as Row[],
  item: null as unknown,
  findModelConfig: vi.fn(),
  findTaskRun: vi.fn(),
  updateTaskRun: vi.fn(),
}));
const autonomous = vi.hoisted(() => ({ execute: vi.fn(), resolveAgent: vi.fn(), resolveTools: vi.fn() }));

function matches(value: unknown, condition: unknown): boolean {
  if (condition === undefined) return true;
  if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
    const c = condition as Record<string, unknown>;
    if ("in" in c) return (c["in"] as unknown[]).includes(value);
    if ("not" in c) return value !== c["not"];
    const t = value instanceof Date ? value.getTime() : Number.NaN;
    const at = (k: string) => (c[k] instanceof Date ? (c[k] as Date).getTime() : Date.parse(String(c[k])));
    if ("gte" in c && !(t >= at("gte"))) return false;
    if ("gt" in c && !(t > at("gt"))) return false;
    if ("lte" in c && !(t <= at("lte"))) return false;
    if ("lt" in c && !(t < at("lt"))) return false;
    return true;
  }
  return value === condition;
}
function findRows(args?: { where?: Record<string, unknown>; orderBy?: unknown }) {
  const where = args?.where ?? {};
  const rows = db.executions
    .filter((row) => Object.entries(where).every(([key, condition]) => matches((row as Record<string, unknown>)[key], condition)))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const order = JSON.stringify(args?.orderBy ?? "");
  return order.includes("desc") ? rows.reverse() : rows;
}

vi.mock("@dpf/db", () => ({
  prisma: {
    agentModelConfig: { findUnique: (...args: unknown[]) => db.findModelConfig(...args) },
    taskRun: {
      findUnique: (...args: unknown[]) => db.findTaskRun(...args),
      update: (...args: unknown[]) => db.updateTaskRun(...args),
      updateMany: (...args: unknown[]) => db.updateTaskRun(...args),
    },
    toolExecution: {
      findMany: vi.fn(async (args?: { where?: Record<string, unknown> }) => findRows(args)),
      findFirst: vi.fn(async (args?: { where?: Record<string, unknown> }) => findRows(args)[0] ?? null),
      count: vi.fn(async (args?: { where?: Record<string, unknown> }) => findRows(args).length),
    },
    backlogItem: { findUnique: vi.fn(async () => db.item) },
  },
}));
vi.mock("./backlog/initiative-readiness/parent-scope-inheritance", () => ({ loadInheritedInitiativeScope: vi.fn(async () => null) }));
vi.mock("./mcp-task-review-outcome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mcp-task-review-outcome")>();
  return { ...actual, loadTaskInitiativeReviewOutcome: vi.fn(actual.loadTaskInitiativeReviewOutcome) };
});
vi.mock("./mcp-task-review-sensitivity", () => ({ remoteReviewSensitivity: vi.fn(async (_p: unknown, _t: unknown, fallback: string) => fallback) }));
vi.mock("./pir-evidence-context", () => ({ loadPirEvidenceContext: vi.fn(async () => "") }));
vi.mock("@/lib/tak/autonomous-work-run", () => ({
  executeAutonomousAgenticLoop: (...args: unknown[]) => autonomous.execute(...args),
  resolveAutonomousWorkAgent: (...args: unknown[]) => autonomous.resolveAgent(...args),
  resolveAutonomousWorkTools: (...args: unknown[]) => autonomous.resolveTools(...args),
}));
vi.mock("@/lib/tak/task-records", () => ({ createTaskMessage: vi.fn() }));
vi.mock("./mcp/external-approval-location-lookup", () => ({ withTaskRunApprovalLocation: vi.fn(async (value: unknown) => value) }));

vi.mock("./routing/native-review-closure.server", async importOriginal => {
  const actual = await importOriginal<typeof import("./routing/native-review-closure.server")>();
  return { ...actual, withNativeReviewLaunchCapture: vi.fn(actual.withNativeReviewLaunchCapture) };
});

import { executeRemoteTaskAttempt } from "./mcp-task-execution";
import { withNativeReviewLaunchCapture } from "./routing/native-review-closure.server";
import { TERMINAL_WRITER_MAX_ATTEMPTS } from "./mcp-task-terminal-writer-escalation";
import { EXECUTION_UNCERTAIN_MESSAGE } from "./shared/execution-uncertainty";
import { handleTasksCancel } from "./mcp/tasks-lifecycle";
import { projectRemoteTaskReplay } from "./mcp-task-replay-projection";
import { loadTaskInitiativeReviewOutcome } from "./mcp-task-review-outcome";
import { createTaskMessage } from "@/lib/tak/task-records";

const TASK_RUN_ID = "TR-MCP-NATIVE-6C272F7C1DAE";
const writerToolName = "record_initiative_design_review";
const RECEIPT_ID = "initiative-628e7bbd-ced2-4f4a-b2fc-0d82d36e42ae";
const artifactRef = {
  kind: "repo-blob-at-commit" as const,
  repositoryFullName: "OpenDigitalProductFactory/opendigitalproductfactory",
  commitSha: "95b30aa358dd8346534842e5a9ba667847235ee0",
  path: "docs/superpowers/specs/2026-10-07-approval-convergence-on-envelope-design.md",
  providerBlobId: "7f11b356a9dde0d33170504f5c023557c05d0495",
};
const binding = { writerToolName, itemId: "BI-C8EC05C9", gate: "design-spec" as const, artifactRef };
const parsed = {
  agentId: "AGT-WS-REVIEW",
  routeContext: "/platform/build",
  title: "Independent design-spec review",
  objective: "Review the immutable artifact.",
  prompt: "Read the source and record the governed design review.",
  idempotencyKey: "initiative-readiness:BI-C8EC05C9:design-spec:95b30aa",
  riskClass: "bounded-write" as const,
  authorityScope: ["backlog-item:BI-C8EC05C9", "tool:read_source_at_version", `tool:${writerToolName}`],
  collaborationKind: "handoff" as const,
  initiativeReviewBinding: binding,
};
const receipt = {
  schemaVersion: 1, receiptId: RECEIPT_ID, gate: "design-spec", decision: "pass",
  subject: { kind: "backlog-item", id: "BI-C8EC05C9" }, artifactRef, artifactDigest: "digest",
  reviewerPrincipalId: "reviewer", reviewerAgentId: "AGT-WS-REVIEW", artifactAuthorRef: "author",
  authorityDecisionId: "AUTH-1", authoritySnapshot: {}, findingRefs: [], resolvedFindingRefs: [], reason: "Reviewed.",
};
const PROSE_FAILURE = `The provider did not honor the required writer tool-call contract for ${writerToolName}. The same TaskRun remains resumable. No receipt was created.`;
// Exactly what executeAutonomousAgenticLoop returns today for a CLI reviewer
// turn whose tools all ran natively.
const liveCliLoopResult = () => ({
  content: PROSE_FAILURE, providerId: "anthropic-sub", modelId: "claude-opus-4-6",
  downgraded: false, downgradeMessage: null, totalInputTokens: 2000, totalOutputTokens: 400,
  executedTools: [], proposal: null,
  failure: { kind: "terminal-writer-missing", message: PROSE_FAILURE },
});

let seq = 0;
const row = (toolName: string, result: Record<string, unknown>, success: boolean): Row => ({
  id: `te-${++seq}`, taskRunId: TASK_RUN_ID, toolName, result, success,
  // Dated after the attempt starts: the executor folds rows created since then, and the
  // milliseconds between building a fixture and starting the run must not drop one.
  executionMode: "internal-mcp-session", createdAt: new Date(Date.now() + 60_000 + seq),
});
const nativeRead = () => row("read_source_at_version", {}, true);
const nativeWriterSuccess = () => row(writerToolName, {
  success: true, entityId: RECEIPT_ID, message: "design-spec receipt recorded for BI-C8EC05C9.", data: { receiptId: RECEIPT_ID },
}, true);
const nativeWriterRefused = () => row(writerToolName, {
  success: false, error: "CANONICAL_DESIGN_REQUIRED", message: "AC-CHAR has a malformed objective link.",
}, false);

function run(terminalWriterAttempt?: number) {
  return executeRemoteTaskAttempt({
    run: { id: "run-internal", taskRunId: TASK_RUN_ID, contextId: "thread-1" },
    threadId: "thread-1",
    token: { tokenId: "PAT", userId: "user-1", capability: "write", source: "pat" },
    userContext: { platformRole: "developer", isSuperuser: false } as never,
    parsed, idempotentReplay: false, capacityAttempt: 1, terminalWriterAttempt,
  });
}
function settledData() {
  const call = db.updateTaskRun.mock.calls.at(-1);
  return (call?.[0] as { data: { status: string; progressPayload: Record<string, unknown> } } | undefined)?.data;
}

const reviewTaskIdentity = { userId: "user-1", currentAgentId: parsed.agentId,
  a2aMetadata: { requestDigest: "9".repeat(64), initiativeReviewBinding: parsed.initiativeReviewBinding } };

beforeEach(() => {
  vi.clearAllMocks();
  seq = 0;
  db.executions = [];
  db.item = {
    id: "item", itemId: "BI-C8EC05C9", type: "product", workType: "feature", scopeKind: "platform", source: "user-request",
    activeBuild: null,
    activities: [{ id: RECEIPT_ID, kind: "initiative_gate_receipt", gateKey: "design_spec", recordedAt: new Date(), payload: receipt }],
  };
  db.findModelConfig.mockResolvedValue(null);
  db.findTaskRun.mockResolvedValue({ ...reviewTaskIdentity, status: "working", progressPayload: {}, updatedAt: new Date() });
  db.updateTaskRun.mockResolvedValue({ count: 1 });
  autonomous.resolveAgent.mockResolvedValue({ agentId: "AGT-WS-REVIEW", displayName: "Change Reviewer",
    systemPrompt: "Review independently.", sensitivity: "internal" });
  autonomous.resolveTools.mockResolvedValue({ tools: [], toolsForProvider: [], deferredTools: [] });
});

it("opens native launch capture for the exact claimed, bound review before the loop", async () => {
  db.item = { activities: [] };
  const claimedAt = "2026-10-18T00:59:00.000Z";
  db.findTaskRun.mockResolvedValue({ ...reviewTaskIdentity, status: "working", updatedAt: new Date(), progressPayload: {
    dispatch: { schemaVersion: 1, kind: "external-mcp-task", state: "claimed", eventId: "fixture-dispatch", claimedAt, attempt: 1 },
  } });
  autonomous.execute.mockResolvedValue(liveCliLoopResult());

  await run();

  expect(withNativeReviewLaunchCapture).toHaveBeenCalledOnce();
  expect(withNativeReviewLaunchCapture).toHaveBeenCalledWith({
    taskRunId: TASK_RUN_ID, taskRunRecordId: "run-internal", userId: "user-1",
    agentId: parsed.agentId, binding, executionFence: {
      schemaVersion: 1, requestDigest: reviewTaskIdentity.a2aMetadata.requestDigest,
      reservation: null, dispatchClaim: claimedAt, authorityDigest: null,
    },
  }, expect.any(Function));
  expect(autonomous.execute).toHaveBeenCalledOnce();
  expect(vi.mocked(withNativeReviewLaunchCapture).mock.invocationCallOrder[0])
    .toBeLessThan(autonomous.execute.mock.invocationCallOrder[0]!);
});

it("does not open native launch capture for an unclaimed, bound review", async () => {
  db.item = { activities: [] };
  db.findTaskRun.mockResolvedValue({ ...reviewTaskIdentity, status: "working", updatedAt: new Date(), progressPayload: {
    dispatch: { schemaVersion: 1, kind: "external-mcp-task", state: "requested", eventId: "fixture-dispatch", attempt: 1 },
  } });
  autonomous.execute.mockResolvedValue(liveCliLoopResult());

  await run();

  expect(autonomous.execute).toHaveBeenCalledOnce();
  expect(withNativeReviewLaunchCapture).not.toHaveBeenCalled();
});

it("holds an uncertain native execution without creating a writer retry or losing prior evidence", async () => {
  db.item = { activities: [] };
  db.findTaskRun.mockResolvedValue({ ...reviewTaskIdentity, status: "working", progressPayload: { originalEvidence: "retained" }, updatedAt: new Date() });
  autonomous.execute.mockResolvedValue({ ...liveCliLoopResult(), failure: {
    kind: "execution-uncertain", message: "Existing execution needs reconciliation.",
    executionUncertainty: { schemaVersion: 1, kind: "execution-uncertain", settlement: "unknown", providerId: "anthropic-sub",
      rawOutput: "fake-private-output-that-must-not-persist" },
  } });
  const outcome = await run();
  expect(outcome).toMatchObject({ kind: "result", result: { taskRunId: TASK_RUN_ID,
    status: "input-required", resumable: false, requiresApproval: false, waitReason: "execution-uncertain",
    structuredContent: { error: "execution_uncertain", executionUncertainty: { settlement: "unknown", providerId: "anthropic-sub" } } } });
  expect(settledData()).toMatchObject({ status: "input-required", completedAt: null,
    progressPayload: { originalEvidence: "retained", executionUncertainty: {
      settlement: "unknown", providerId: "anthropic-sub", observedAt: expect.any(String) } } });
  expect(settledData()?.progressPayload).not.toHaveProperty("terminalWriterWait");
  expect(JSON.stringify(settledData())).not.toContain("fake-private-output");
  expect(autonomous.execute).toHaveBeenCalledTimes(1);
});

it("does not turn a claimed native review's rejected first page or generic cancellation into settlement proof", async () => {
  db.item = { activities: [] };
  const now = new Date();
  const dispatch = {
    schemaVersion: 1, kind: "external-mcp-task", state: "claimed",
    eventId: "test-review-dispatch", attempt: 1,
    requestedAt: now.toISOString(), claimedAt: now.toISOString(),
  };
  let current = {
    ...reviewTaskIdentity, taskRunId: TASK_RUN_ID, status: "working",
    progressPayload: { dispatch } as Record<string, unknown>, createdAt: now, updatedAt: now,
    completedAt: null as Date | null,
  };
  db.findTaskRun.mockImplementation(async () => current);
  db.updateTaskRun.mockImplementation(async ({ where, data }) => {
    if (where.taskRunId !== current.taskRunId || where.status !== current.status
      || where.updatedAt !== current.updatedAt) return { count: 0 };
    current = { ...current, ...data, updatedAt: new Date(current.updatedAt.getTime() + 1) };
    return { count: 1 };
  });
  autonomous.execute.mockImplementationOnce(async () => {
    const attempt = row("read_source_at_version", { success: false, error: "invalid_cursor" }, false);
    attempt.parameters = { path: artifactRef.path, version: artifactRef.commitSha, cursor: "invented-first-page" };
    db.executions.push(attempt);
    return liveCliLoopResult();
  });

  const outcome = await run();

  expect(autonomous.execute).toHaveBeenCalledOnce();
  expect(db.executions).toHaveLength(1);
  expect(outcome).toMatchObject({ result: { status: "input-required", resumable: false, requiresApproval: false,
    waitReason: "execution-uncertain", content: [{ type: "text", text: EXECUTION_UNCERTAIN_MESSAGE }] } });
  expect(current.progressPayload).toMatchObject({
    dispatch, terminalWriterWait: { kind: "missing-terminal-writer", attempt: 1 },
    executionUncertainty: { kind: "execution-uncertain", settlement: "unknown" },
  });
  const prior = structuredClone(current.progressPayload);
  expect(projectRemoteTaskReplay({ existing: current, requestMatches: true }))
    .toMatchObject({ result: { resumable: false, waitReason: "execution-uncertain" } });

  expect(await handleTasksCancel("user-1", { taskId: TASK_RUN_ID }))
    .toMatchObject({ kind: "ok", value: { status: "cancelled" } });
  expect(current.progressPayload).toEqual(prior);
  expect(projectRemoteTaskReplay({ existing: current, requestMatches: true }))
    .toMatchObject({ result: { status: "canceled", resumable: false } });
  expect(autonomous.execute).toHaveBeenCalledOnce();
});

it("does not escalate a held native original at the final writer attempt", async () => {
  db.item = { activities: [] };
  db.findTaskRun.mockResolvedValue({ ...reviewTaskIdentity, status: "working", updatedAt: new Date(), progressPayload: {
    dispatch: { schemaVersion: 1, kind: "external-mcp-task", state: "claimed",
      eventId: "final-writer-dispatch", attempt: 1, claimedAt: new Date().toISOString() },
  } });
  autonomous.execute.mockResolvedValue(liveCliLoopResult());

  const outcome = await run(TERMINAL_WRITER_MAX_ATTEMPTS);

  expect(outcome).toMatchObject({ result: { status: "input-required", waitReason: "execution-uncertain", resumable: false } });
  expect(outcome).not.toHaveProperty("result.structuredContent");
  const progress = settledData()?.progressPayload;
  expect(progress).toMatchObject({ terminalWriterWait: { attempt: TERMINAL_WRITER_MAX_ATTEMPTS },
    executionUncertainty: { settlement: "unknown" } });
  expect(progress).not.toHaveProperty("terminalWriterEscalation");
});

it("refuses a queued attempt whose admitted generation already contains uncertainty", async () => {
  db.item = { activities: [] };
  db.findTaskRun.mockResolvedValue({ ...reviewTaskIdentity, status: "working", progressPayload: {
    executionUncertainty: { schemaVersion: 1, settlement: "unknown" },
  }, updatedAt: new Date() });
  autonomous.execute.mockResolvedValue(liveCliLoopResult());
  expect(await run()).toMatchObject({ result: { status: "working", resumable: false, waitReason: "execution-uncertain",
    progressPayload: { executionUncertainty: { settlement: "unknown" } } } });
  expect(autonomous.execute).not.toHaveBeenCalled();
  expect(db.updateTaskRun).not.toHaveBeenCalled();
});

it("retains admitted read-risk progress when the native execution becomes uncertain", async () => {
  db.item = { activities: [] };
  db.findTaskRun.mockResolvedValue({ ...reviewTaskIdentity, status: "working", progressPayload: { originalEvidence: "read-checkpoint" } });
  autonomous.execute.mockResolvedValue({ ...liveCliLoopResult(), failure: { kind: "execution-uncertain", message: "Unknown effects." } });
  await executeRemoteTaskAttempt({ run: { id: "run-internal", taskRunId: TASK_RUN_ID, contextId: "thread-1" },
    threadId: "thread-1", token: { tokenId: "PAT", userId: "user-1", capability: "write", source: "pat" },
    userContext: { platformRole: "developer", isSuperuser: false } as never,
    parsed: { ...parsed, riskClass: "read" }, idempotentReplay: false, capacityAttempt: 1 });
  expect(settledData()?.progressPayload).toMatchObject({ originalEvidence: "read-checkpoint",
    executionUncertainty: { settlement: "unknown" } });
});

it("does not overwrite cancellation when parking a queued uncertain execution", async () => {
  db.item = { activities: [] };
  const progressPayload = { executionUncertainty: { schemaVersion: 1, settlement: "unknown" } };
  db.findTaskRun.mockResolvedValueOnce({ ...reviewTaskIdentity, status: "working", progressPayload })
    .mockResolvedValue({ ...reviewTaskIdentity, status: "canceled", progressPayload });
  db.updateTaskRun.mockResolvedValue({ count: 0 });
  expect(await run()).toMatchObject({ result: { status: "canceled", resumable: false } });
  expect(autonomous.execute).not.toHaveBeenCalled();
});

describe("BI-2E479619 executor recognises a natively executed terminal writer", () => {
  it("fixture sanity: the receipt lookup already resolves this TaskRun's native writer row to the persisted pass", async () => {
    db.executions.push(nativeRead(), nativeWriterSuccess());
    await expect(loadTaskInitiativeReviewOutcome(TASK_RUN_ID, binding)).resolves.toMatchObject({ receiptId: RECEIPT_ID, decision: "pass" });
  });

  it("AC-2: a native writer that persisted a passing receipt completes the run; executedToolCount counts the native calls", async () => {
    autonomous.execute.mockImplementation(async () => {
      db.executions.push(nativeRead(), nativeRead(), nativeRead(), nativeWriterSuccess());
      return liveCliLoopResult();
    });

    const outcome = await run();

    expect(outcome).toMatchObject({ kind: "result", result: { status: "completed", executedToolCount: 4 } });
    const data = settledData();
    expect(data?.status).toBe("completed");
    expect(data?.progressPayload).not.toHaveProperty("terminalWriterWait");
    expect(data?.progressPayload).toMatchObject({ executedToolCount: 4, reviewOutcome: { receiptId: RECEIPT_ID, decision: "pass" } });
    expect(vi.mocked(createTaskMessage)).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ executedToolCount: 4 }),
    }));
  });

  it("AC-3: consults loadTaskInitiativeReviewOutcome(taskRunId, binding) before classifying missing-terminal-writer; a persisted receipt wins", async () => {
    // The receipt was minted by an EARLIER attempt on this TaskRun, so this
    // attempt's records (and its native fold) cannot see the writer; only the
    // persisted-receipt guard can.
    db.executions.push({ ...nativeWriterSuccess(), createdAt: new Date(Date.now() - 10 * 60 * 1000) });
    autonomous.execute.mockResolvedValue(liveCliLoopResult());

    const outcome = await run();

    expect(loadTaskInitiativeReviewOutcome).toHaveBeenCalledWith(TASK_RUN_ID, binding);
    expect(autonomous.execute, "a verified earlier assessment must not run inference again").not.toHaveBeenCalled();
    const text = JSON.stringify(outcome);
    expect(text).not.toContain("No receipt was created");
    expect(text).not.toContain("prose-without-required-writer");
    expect(outcome).toMatchObject({ result: { status: "completed", structuredContent: { receiptId: RECEIPT_ID } } });
    expect(JSON.stringify(settledData()?.progressPayload ?? {})).not.toContain("No receipt was created");
  });

  it("keeps a refused native writer not-complete (the ...9B1B37904AC1 shape)", async () => {
    db.executions.push(nativeRead(), nativeWriterRefused());
    db.item = { ...(db.item as Record<string, unknown>), activities: [] };
    autonomous.execute.mockResolvedValue(liveCliLoopResult());

    const outcome = await run();

    expect(outcome).toMatchObject({ result: { status: "input-required" } });
    expect(settledData()?.status).toBe("input-required");
    expect(settledData()?.progressPayload).not.toHaveProperty("reviewOutcome");
  });

  it("labels a refused native writer as a writer refusal, not prose noncompliance, and carries its error to the summary", async () => {
    db.executions.push(nativeRead(), nativeWriterRefused());
    db.item = { ...(db.item as Record<string, unknown>), activities: [] };
    autonomous.execute.mockResolvedValue(liveCliLoopResult());

    await run();

    const progress = settledData()!.progressPayload as { summary: string; executedToolCount: number;
      terminalWriterWait: Record<string, unknown> };
    expect(progress.terminalWriterWait).not.toHaveProperty("noncompliance");
    expect(progress.terminalWriterWait).toMatchObject({ writerRejection: { error: "CANONICAL_DESIGN_REQUIRED" } });
    expect(progress.summary).toContain("AC-CHAR has a malformed objective link.");
    expect(progress.summary).not.toContain("did not honor the required writer tool-call contract");
    expect(progress.executedToolCount).toBe(2);
  });
});

it("holds the claimed native review before the loop if launch capture cannot be loaded", async () => {
  const loadCapture = vi.fn(() => { throw new Error("fixture capture module unavailable"); });
  vi.doMock("./routing/native-review-closure.server", loadCapture);
  try {
    db.item = { activities: [] };
    const claimedAt = "2026-10-18T00:59:00.000Z";
    db.findTaskRun.mockResolvedValue({ ...reviewTaskIdentity, status: "working", updatedAt: new Date(), progressPayload: {
      dispatch: { schemaVersion: 1, kind: "external-mcp-task", state: "claimed", eventId: "fixture-dispatch", claimedAt, attempt: 1 },
    } });
    autonomous.execute.mockResolvedValue(liveCliLoopResult());

    expect(await run()).toMatchObject({ result: {
      status: "input-required", waitReason: "execution-uncertain", resumable: false,
      content: [{ type: "text", text: EXECUTION_UNCERTAIN_MESSAGE }],
    } });
    expect(loadCapture).toHaveBeenCalledOnce();
    expect(autonomous.execute).not.toHaveBeenCalled();
    const progress = settledData()?.progressPayload;
    expect(progress).toMatchObject({ dispatch: { claimedAt, attempt: 1 }, executionUncertainty: { settlement: "unknown" } });
    expect(progress).not.toHaveProperty("terminalWriterWait");
    expect(JSON.stringify(progress)).not.toContain("fixture capture module unavailable");
  } finally {
    vi.doUnmock("./routing/native-review-closure.server");
  }
});
