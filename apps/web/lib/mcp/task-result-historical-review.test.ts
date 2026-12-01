import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ task: vi.fn(), writeTask: vi.fn(), locateApproval: vi.fn(async (value: unknown) => value), token: vi.fn(), agent: vi.fn(), room: vi.fn(), writers: vi.fn(), tools: vi.fn(), artifacts: vi.fn(), operations: vi.fn(), approvals: vi.fn(), activity: vi.fn(), item: vi.fn(), authority: vi.fn(), envelopes: vi.fn(), agentAccess: vi.fn(), humanAccess: vi.fn(), outcome: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: {
  taskRun: { findUnique: db.task, updateMany: db.writeTask }, mcpApiToken: { findUnique: db.token }, agent: { findUnique: db.agent, findFirst: db.agent }, workroom: { findUnique: db.room },
  toolExecution: { findMany: (args: { where: { toolName?: string } }) => args.where.toolName ? db.writers(args) : db.tools(args) },
  taskArtifact: { findMany: db.artifacts }, asyncInferenceOp: { findMany: db.operations },
  backlogItemActivity: { findUnique: db.activity }, backlogItem: { findUnique: db.item },
  authorizationDecisionLog: { findUnique: db.authority },
  coworkerActionEnvelope: { findMany: (args: { where: { taskRunId?: string } }) => args.where.taskRunId ? db.approvals(args) : db.envelopes(args) },
} }));
vi.mock("../work-management/workroom-agent-access.server", () => ({ resolveAgentWorkroomAccess: db.agentAccess, resolveHumanWorkroomAccess: db.humanAccess }));
vi.mock("../mcp-task-review-outcome", () => ({ loadInitiativeReviewOutcome: db.outcome }));
import { readOriginalReviewResult } from "../mcp-task-original-result";
import { deterministicExternalTaskRunId, remoteTaskRequestDigest } from "../mcp-task-capacity-contract";
import { parseRemoteTaskSubmitParams } from "../mcp-task-submit-params";
import { handleTasksResult } from "./tasks-lifecycle";
vi.mock("./external-approval-location-lookup", () => ({ withTaskRunApprovalLocation: db.locateApproval }));

const at = new Date("2026-10-18T01:00:00Z");
const start = new Date("2026-10-18T00:59:00Z");
const scope = ["file_read", "backlog-item:BI-TEST", "tool:read_source_at_version", "tool:record_initiative_architecture_review"];
const raw = { agentId: "AGT-REVIEWER", routeContext: "/build", title: "Original review", objective: "Review the exact source", prompt: "Review the exact source",
  idempotencyKey: "original-review", riskClass: "bounded-write", collaborationKind: "handoff", authorityScope: scope,
  initiativeReviewBinding: { writerToolName: "record_initiative_architecture_review", itemId: "BI-TEST", gate: "architecture-review",
    artifactRef: { kind: "repo-blob-at-commit" as const, repositoryFullName: "org/repo", commitSha: "a".repeat(40), path: "docs/spec.md", providerBlobId: "b".repeat(40) },
    workroomRef: { kind: "workroom-head" as const, workroomId: "WC-TEST", repositoryFullName: "org/repo", branchName: "codex/original", headSha: "a".repeat(40) } } };
const parsed = parseRemoteTaskSubmitParams(raw);
if (typeof parsed === "string") throw Error(parsed);
const digest = remoteTaskRequestDigest(parsed);
const taskRunId = deterministicExternalTaskRunId("oauth-family:original", raw.idempotencyKey);
const row = { id: "task-row", taskRunId, userId: "human", threadId: "thread", contextId: "context", status: "input-required", createdAt: start, updatedAt: at,
  routeContext: raw.routeContext, title: raw.title, objective: raw.objective, currentAgentId: raw.agentId, authorityScope: scope,
  a2aMetadata: { trigger: "external-mcp", tokenSource: "oauth", tokenCapability: "write", apiTokenId: "origin-token", taskAuthorityKey: "oauth-family:original",
    idempotencyKey: raw.idempotencyKey, requestDigestVersion: 2, requestDigest: digest, riskClass: raw.riskClass, collaborationKind: "handoff",
    requestedAgentId: raw.agentId, initiativeReviewBinding: raw.initiativeReviewBinding },
  progressPayload: { terminalWriterWait: { schemaVersion: 1, kind: "missing-terminal-writer", writerToolName: raw.initiativeReviewBinding.writerToolName,
    resumeMode: "same-taskrun", attempt: 1, observedAt: at.toISOString(), dispatchContract: "receipt-verified" },
    dispatch: { schemaVersion: 1, kind: "external-mcp-task", state: "claimed", attempt: 1, eventId: `mcp-task-run:${taskRunId}:execute:1`, claimedAt: start.toISOString() },
    executionUncertainty: { schemaVersion: 1, kind: "execution-uncertain", settlement: "unknown", observedAt: at.toISOString(), providerId: "anthropic-sub",
      diagnostics: { exitCode: 1, signal: null, timedOut: false, outerProcessClosed: true, stdoutPresent: true, stderrPresent: true, childProcessClosure: "unverified" } } },
  messages: [{ parts: [{ text: raw.prompt }] }], user: { id: "human", isActive: true, isSuperuser: false, groups: [{ platformRole: { roleId: "developer" } }] } };
const input = { taskRunId, userId: "human", actingAgentId: "AGT-AUTHOR", tokenGrantScopes: ["backlog_read"], expected: { requestDigest: digest, updatedAt: at.toISOString() } };

const actor = { actingAgentId: input.actingAgentId, tokenGrantScopes: input.tokenGrantScopes };
const params = { taskId: taskRunId, requestDigest: digest };
const advancedRoom = { id: "room-row", backlogItemId: raw.initiativeReviewBinding.itemId,
  repositoryFullName: "org/repo", headBranch: "codex/original", headSha: "c".repeat(40) };
const denied = { reason: "current-original-owner-content-access-required", observations: [], replayAllowed: false };

beforeEach(() => {
  vi.clearAllMocks();
  db.task.mockResolvedValue(row); db.token.mockResolvedValue({ userId: "human", agentId: actor.actingAgentId });
  db.agent.mockResolvedValue({ status: "active", archived: false, toolGrants: [{ grantKey: "backlog_read" }], toolGrantRevocations: [] });
  db.room.mockResolvedValue(advancedRoom); db.agentAccess.mockResolvedValue({ decision: { level: "content" } });
  for (const read of [db.writers, db.tools, db.artifacts, db.operations, db.approvals]) read.mockResolvedValue([]);
});

describe("bounded original initiative review history", () => {
  it("reads the original attempt after a head move without exposing approval or replay", async () => {
    const result = await handleTasksResult("human", params, actor);
    expect(result).toMatchObject({ kind: "ok", value: { structuredContent: {
      resumable: false, requiresApproval: false, originalResult: {
        sourceState: "historical", readOnly: true, replayAllowed: false,
        binding: { requestDigest: digest, artifactRef: raw.initiativeReviewBinding.artifactRef },
        observations: expect.arrayContaining([expect.objectContaining({ source: "TaskRun.progressPayload.dispatch" })]),
      },
    } } });
    expect(db.locateApproval).not.toHaveBeenCalled();
    expect(db.writeTask).not.toHaveBeenCalled();
  });

  it("keeps implicit-digest and internal readbacks exact-current", async () => {
    expect(await handleTasksResult("human", { taskId: taskRunId }, actor)).toMatchObject({
      kind: "ok", value: { structuredContent: { originalResult: denied } },
    });
    expect(await readOriginalReviewResult(input)).toMatchObject(denied);
  });

  it.each([
    { backlogItemId: "BI-DIFFERENT" },
    { repositoryFullName: "org/different" },
    { headBranch: "fix/different" },
    { headSha: "not-a-commit" },
  ])("rejects a foreign or malformed current room (%j)", async (change) => {
    db.room.mockResolvedValue({ ...advancedRoom, ...change });
    expect(await handleTasksResult("human", params, actor)).toMatchObject({
      kind: "ok", value: { structuredContent: { originalResult: denied } },
    });
    expect(db.writeTask).not.toHaveBeenCalled();
  });

  it("does not disclose original evidence for a different request digest", async () => {
    const result = await handleTasksResult("human", { ...params, requestDigest: "d".repeat(64) }, actor);
    expect(result).toMatchObject({ kind: "ok", value: { structuredContent: {
      originalResult: { classification: "unknown", observations: [], replayAllowed: false },
    } } });
    expect(db.writeTask).not.toHaveBeenCalled();
  });

  it("withholds evidence when room content access is revoked during collection", async () => {
    db.agentAccess.mockResolvedValueOnce({ decision: { level: "content" } })
      .mockResolvedValueOnce({ decision: { level: "none" } });
    expect(await handleTasksResult("human", params, actor)).toMatchObject({
      kind: "ok", value: { structuredContent: { originalResult: denied } },
    });
    expect(db.writers).toHaveBeenCalled();
    expect(db.writeTask).not.toHaveBeenCalled();
  });

  it("requires the original human and coworker plus present content access", async () => {
    expect(await handleTasksResult("different-human", params, actor)).toMatchObject({ kind: "forbidden" });
    expect(await handleTasksResult("human", params, { ...actor, actingAgentId: "AGT-OTHER" })).toMatchObject({
      kind: "ok", value: { structuredContent: { originalResult: denied } },
    });
    db.agentAccess.mockResolvedValue({ decision: { level: "none" } });
    expect(await handleTasksResult("human", params, actor)).toMatchObject({
      kind: "ok", value: { structuredContent: { originalResult: denied } },
    });
  });
});
