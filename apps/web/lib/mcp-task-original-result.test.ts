import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";

const db = vi.hoisted(() => ({ task: vi.fn(), token: vi.fn(), agent: vi.fn(), room: vi.fn(), writers: vi.fn(), tools: vi.fn(), artifacts: vi.fn(), launches: vi.fn(), operations: vi.fn(), approvals: vi.fn(), activity: vi.fn(), item: vi.fn(), authority: vi.fn(), envelopes: vi.fn(), agentAccess: vi.fn(), humanAccess: vi.fn(), outcome: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: {
  taskRun: { findUnique: db.task }, mcpApiToken: { findUnique: db.token }, agent: { findUnique: db.agent, findFirst: db.agent }, workroom: { findUnique: db.room },
  toolExecution: { findMany: (args: { where: { toolName?: string } }) => args.where.toolName ? db.writers(args) : db.tools(args) },
  taskArtifact: { findMany: (args: { where: { name?: string } }) => args.where.name ? db.launches(args) : db.artifacts(args) },
  asyncInferenceOp: { findMany: db.operations },
  backlogItemActivity: { findUnique: db.activity }, backlogItem: { findUnique: db.item },
  authorizationDecisionLog: { findUnique: db.authority },
  coworkerActionEnvelope: { findMany: (args: { where: { taskRunId?: string } }) => args.where.taskRunId ? db.approvals(args) : db.envelopes(args) },
} }));
vi.mock("./work-management/workroom-agent-access.server", () => ({ resolveAgentWorkroomAccess: db.agentAccess, resolveHumanWorkroomAccess: db.humanAccess }));
vi.mock("./mcp-task-review-outcome", () => ({ loadInitiativeReviewOutcome: db.outcome }));
import { readOriginalReviewResult, ORIGINAL_REVIEW_RESULT_CHAR_CAP } from "./mcp-task-original-result";
import { deterministicExternalTaskRunId, remoteTaskRequestDigest } from "./mcp-task-capacity-contract";
import { boundReviewReceiptId } from "./backlog/initiative-readiness/bound-review-effect";
import { parseRemoteTaskSubmitParams } from "./mcp-task-submit-params";
import * as proofInventory from "./mcp-task-original-proof-inventory";
import { capturedTaskArtifactId } from "./shared/captured-effect-store";

const at = new Date("2026-10-18T01:00:00Z");
const start = new Date("2026-10-18T00:59:00Z");
const scope = ["file_read", "backlog-item:BI-TEST", "tool:read_source_at_version", "tool:record_initiative_design_review"];
const raw = { agentId: "AGT-REVIEWER", routeContext: "/build", title: "Original review", objective: "Review the exact source", prompt: "Review the exact source",
  idempotencyKey: "original-review", riskClass: "bounded-write", collaborationKind: "handoff", authorityScope: scope,
  initiativeReviewBinding: { writerToolName: "record_initiative_design_review", itemId: "BI-TEST", gate: "design-spec",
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
const receiptId = boundReviewReceiptId({ boundReviewTask: { taskRunId, requestDigest: digest }, actionKey: raw.initiativeReviewBinding.writerToolName,
  itemId: "BI-TEST", gate: "design-spec", artifactRef: raw.initiativeReviewBinding.artifactRef,
  reviewerUserId: "human", reviewerAgentId: raw.agentId, authorityDecisionId: "AUTH-1" }, "artifact-digest")!;
const receipt = { schemaVersion: 1, receiptId, policyVersion: "initiative-readiness.v1", gate: "design-spec", decision: "fail", subject: { kind: "backlog-item", id: "BI-TEST" },
  artifactRef: raw.initiativeReviewBinding.artifactRef, artifactDigest: "artifact-digest", artifactAuthorRef: "principal-author", reviewerPrincipalId: "principal-reviewer",
  reviewerAgentId: raw.agentId, authorityDecisionId: "AUTH-1", authoritySnapshot: { decision: "allow", effectiveHumanCapability: "manage_backlog", effectiveAgentGrant: "initiative_design_review",
    tokenScope: "write", organizationId: "platform", actionKey: raw.initiativeReviewBinding.writerToolName, policyVersion: "coworker-authority.v1" },
  reason: "Private reviewer explanation", findingRefs: ["finding-1"], resolvedFindingRefs: [] };
const writer = { id: "writer-1", taskRunId, userId: "human", agentId: raw.agentId, threadId: "thread", toolName: raw.initiativeReviewBinding.writerToolName,
  success: true, executionMode: "internal-mcp-session", createdAt: new Date("2026-10-18T00:59:40Z"), result: { success: true, data: { receiptId }, message: "Private native output" } };
const authority = { decisionId: "AUTH-1", decision: "allow", actionKey: raw.initiativeReviewBinding.writerToolName, organizationId: null,
  rationale: { taskRunId }, policyVersion: "coworker-authority.v1" };

beforeEach(() => {
  vi.resetAllMocks(); db.task.mockResolvedValue(structuredClone(row)); db.token.mockResolvedValue({ userId: "human", agentId: "AGT-AUTHOR" });
  db.agent.mockResolvedValue({ status: "active", archived: false, toolGrants: [{ grantKey: "backlog_read" }], toolGrantRevocations: [] });
  db.authority.mockResolvedValue(structuredClone(authority)); db.envelopes.mockResolvedValue([]);
  db.room.mockResolvedValue({ id: "room-row", backlogItemId: "BI-TEST", repositoryFullName: "org/repo", headBranch: "codex/original", headSha: "a".repeat(40) });
  db.agentAccess.mockResolvedValue({ decision: { level: "content" } }); db.humanAccess.mockResolvedValue({ decision: { level: "content" } });
  db.writers.mockResolvedValue([]); db.activity.mockResolvedValue({ id: receiptId, recordedAt: writer.createdAt, payload: structuredClone(receipt) });
  db.tools.mockResolvedValue([]); db.artifacts.mockResolvedValue([]); db.launches.mockResolvedValue([]);
  db.operations.mockResolvedValue([]); db.approvals.mockResolvedValue([]);
  db.outcome.mockResolvedValue({ receiptId, gate: "design-spec", decision: "fail", artifactRef: raw.initiativeReviewBinding.artifactRef });
});

const launchKind = "native-review-launch-v1";
const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const sourceDigest = hash(parsed.initiativeReviewBinding!.artifactRef);
const nextReservation = "2026-10-18T00:59:20.000Z";
const nextDispatch = "2026-10-18T00:59:25.000Z";
function launch(ordinal = 1, generation = 1) {
  const executionFence = { schemaVersion: 1, reservation: generation === 2 ? nextReservation : null,
    dispatchClaim: generation === 2 ? nextDispatch : start.toISOString(), authorityDigest: null, requestDigest: digest };
  const manifestDigest = hash({ sourceDigest, executionFence });
  return {
    id: "capture-" + ordinal, taskRunId: row.id, name: launchKind, producerAgentId: row.currentAgentId, producerNodeId: null,
    createdAt: new Date(generation === 2 ? "2026-10-18T00:59:30Z" : "2026-10-18T00:59:15Z"),
    artifactId: capturedTaskArtifactId({ namespace: "native-review", taskRunId, manifestDigest, kind: launchKind, key: ordinal }),
    metadata: { schemaVersion: 1, manifestDigest },
    parts: [{ type: launchKind, mimeType: "application/json", data: {
      schemaVersion: 1, kind: launchKind, phase: "reserved-before-preparation", ordinal, dispatchAttempt: generation, executionFence, sourceDigest,
      routeDigest: "d".repeat(64), adapter: "claude-cli", runtime: {
        kind: "shared-docker-exec", closureQualified: false, containerId: "e".repeat(64), imageDigest: "sha256:" + "f".repeat(64),
      }, providerUsage: "unknown", providerCost: "unknown", refreshEffects: "unknown",
    } }],
  };
}

describe("original native qualification readback", () => {
  const resumed = { ...row, progressPayload: { ...row.progressPayload, resumeReservedAt: nextReservation,
    terminalWriterWait: { ...row.progressPayload.terminalWriterWait, attempt: 2 },
    dispatch: { ...row.progressPayload.dispatch, attempt: 2, eventId: `mcp-task-run:${taskRunId}:execute:2`, claimedAt: nextDispatch } } };
  it("shows a matching resumed generation while preserving the canceled hold", async () => {
    db.task.mockResolvedValue({ ...resumed, status: "canceled" });
    db.launches.mockResolvedValue([launch(2, 2)]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown", replayAllowed: false,
      nativeQualification: { status: "unqualified", reason: "shared-docker-exec", launchCount: 1, canceled: true,
        waitReason: "execution-uncertain", settlement: "unknown" } });
  });

  it("withholds mixed evidence containing a valid earlier generation even if the current row also exists", async () => {
    db.task.mockResolvedValue(resumed);
    db.launches.mockResolvedValue([launch(), launch(2, 2)]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown",
      nativeQualification: { status: "unknown", reason: "capture-binding-mismatch", settlement: "unknown" } });
  });

  it.each(["earlier", "malformed"])("refuses a %s embedded fence even when every other field matches the resumed generation", async kind => {
    db.task.mockResolvedValue(resumed);
    const entry = launch(2, 2);
    const originalFence = launch().parts[0]!.data.executionFence;
    entry.parts[0]!.data.executionFence = kind === "earlier" ? originalFence : { ...entry.parts[0]!.data.executionFence, schemaVersion: 2 };
    db.launches.mockResolvedValue([entry]);
    expect(await readOriginalReviewResult(input)).toMatchObject({
      nativeQualification: { status: "unknown", reason: "capture-binding-mismatch", settlement: "unknown" },
    });
  });

  it("withholds launch evidence when the persisted generation races the snapshot", async () => {
    db.task.mockResolvedValueOnce(row).mockResolvedValueOnce(resumed);
    db.launches.mockResolvedValue([launch()]);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", reason: "original-snapshot-changed", replayAllowed: false });
    expect(result).not.toHaveProperty("nativeQualification");
  });

  it.each(["input-required", "canceled"])("shows shared reservations as unqualified and preserves the %s execution hold", async status => {
    db.task.mockResolvedValue({ ...structuredClone(row), status });
    db.launches.mockResolvedValue([launch(), launch(2)]);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({
      classification: "unknown", replayAllowed: false,
      nativeQualification: { schemaVersion: 1, status: "unqualified", reason: "shared-docker-exec",
        settlement: "unknown", launchCount: 2, canceled: status === "canceled", waitReason: "execution-uncertain" },
    });
    expect(JSON.stringify(result)).not.toContain(launch().parts[0]!.data.runtime.containerId);
    expect(JSON.stringify(result)).not.toContain(launch().artifactId);
    expect(db.launches).toHaveBeenCalledTimes(2);
    expect(db.launches).toHaveBeenCalledWith(expect.objectContaining({ where: { taskRunId: row.id, name: launchKind }, take: 9 }));
  });

  it("reports no observed capture without mistaking it for no start", async () => {
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown", replayAllowed: false,
      nativeQualification: { status: "unknown", reason: "capture-not-observed", settlement: "unknown", waitReason: "execution-uncertain" } });
  });

  it("labels a historical read without capture as unsupported provenance", async () => {
    db.room.mockResolvedValue({ id: "room-row", backlogItemId: "BI-TEST", repositoryFullName: "org/repo",
      headBranch: "codex/original", headSha: "c".repeat(40) });
    expect(await readOriginalReviewResult({ ...input, allowHistoricalRead: true })).toMatchObject({
      sourceState: "historical", classification: "unknown", replayAllowed: false,
      nativeQualification: { status: "unknown", reason: "unsupported-historical-provenance", settlement: "unknown" },
    });
  });

  it.each(["wrong task", "wrong producer", "wrong generation", "wrong source", "wrong key",
    "malformed shape", "shared claims closure", "offline fixture", "duplicate ordinal"])(
    "withholds launch evidence for %s", async reason => {
      const entry = launch();
      const data = entry.parts[0]!.data;
      if (reason === "wrong task") entry.taskRunId = "other-task";
      if (reason === "wrong producer") entry.producerAgentId = "AGT-OTHER";
      if (reason === "wrong generation") data.dispatchAttempt = 2;
      if (reason === "wrong source") data.sourceDigest = "c".repeat(64);
      if (reason === "wrong key") entry.artifactId = "different-artifact";
      if (reason === "malformed shape") entry.parts[0]!.mimeType = "text/plain";
      if (reason === "shared claims closure") data.runtime.closureQualified = true;
      if (reason === "offline fixture") Object.assign(data, { kind: "native-review-offline-container-observation-v1" });
      db.launches.mockResolvedValue(reason === "duplicate ordinal" ? [entry, { ...entry, id: "another-row" }] : [entry]);
      const result = await readOriginalReviewResult(input);
      expect(result).toMatchObject({ classification: "unknown", replayAllowed: false,
        nativeQualification: { status: "unknown", reason: "capture-binding-mismatch", settlement: "unknown" } });
      expect(result?.nativeQualification).not.toHaveProperty("launchCount");
    });

  it("does not combine two different capture snapshots", async () => {
    db.launches.mockResolvedValueOnce([launch()]).mockResolvedValueOnce([launch(), launch(2)]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ replayAllowed: false,
      nativeQualification: { status: "unknown", reason: "capture-changed", settlement: "unknown" } });
  });

  it("preserves a canonical receipt when capture evidence is unavailable", async () => {
    db.writers.mockResolvedValue([writer]);
    db.launches.mockRejectedValue(new Error("private capture storage diagnostic"));
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "receipt-complete", receipt: { receiptId }, replayAllowed: false,
      nativeQualification: { status: "unknown", reason: "capture-unavailable", settlement: "unknown" } });
    expect(JSON.stringify(result)).not.toContain("private capture storage diagnostic");
  });

  it("does not expose partial evidence when the bounded read overflows", async () => {
    db.launches.mockResolvedValue(Array.from({ length: 9 }, (_, i) => launch(i + 1)));
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", replayAllowed: false,
      nativeQualification: { status: "unknown", reason: "capture-over-budget", settlement: "unknown" } });
    expect(result?.nativeQualification).not.toHaveProperty("launchCount");
  });

  it("does not read launch evidence for an unauthorized caller", async () => {
    expect(await readOriginalReviewResult({ ...input, userId: "different-user" })).not.toHaveProperty("nativeQualification");
    expect(db.launches).not.toHaveBeenCalled();
  });
});

const rejection = { schemaVersion: 1, error: "PACKET_INVALID", message: "Fix the objective link.", observedAt: at.toISOString() };
function rejectedRow(status = row.status) {
  return { ...row, status, progressPayload: { dispatch: row.progressPayload.dispatch,
    terminalWriterWait: { ...row.progressPayload.terminalWriterWait, writerRejection: { ...rejection, privateField: "private-wait-data" } },
  } };
}

describe("original review read-only evidence collection", () => {
  it.each(["input-required", "canceled"])("reports the original missing-writer checkpoint as an observation, not closure (%s)", async status => {
    db.task.mockResolvedValue({ ...structuredClone(row), status });
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({
      classification: "unknown", readOnly: true, replayAllowed: false,
      terminalWriterWaitObservation: {
        source: "TaskRun.progressPayload.terminalWriterWait",
        recordedAt: at.toISOString(),
        facts: { kind: "missing-terminal-writer", writerToolName: writer.toolName,
          writerAttempt: 1, dispatchAttempt: 1, settlement: "unknown" },
      },
    });
  });

  it.each(["writer audited", "dispatch not claimed", "writer rejected", "capacity deferred"])(
    "does not project a missing writer observation when %s", async condition => {
      const value = structuredClone(row);
      if (condition === "writer audited") db.writers.mockResolvedValue([{ ...writer, success: false, result: { success: false } }]);
      if (condition === "dispatch not claimed") value.progressPayload.dispatch.state = "requested";
      if (condition === "writer rejected") Object.assign(value.progressPayload.terminalWriterWait, { writerRejection: rejection });
      if (condition === "capacity deferred") Object.assign(value.progressPayload.terminalWriterWait, { capacityDeferred: "capacity" });
      db.task.mockResolvedValue(value);

      const result = await readOriginalReviewResult(input);
      expect(result).toMatchObject({ classification: "unknown", readOnly: true, replayAllowed: false });
      expect(result).not.toHaveProperty("terminalWriterWaitObservation");
    },
  );

  it("does not report a writer wait whose observation predates its claimed generation", async () => {
    const value = structuredClone(row);
    value.progressPayload.terminalWriterWait.observedAt = new Date(start.getTime() - 1).toISOString();
    db.task.mockResolvedValue(value);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", replayAllowed: false });
    expect(result).not.toHaveProperty("terminalWriterWaitObservation");
  });

  it("returns the exact current rejection through the original read without exposing private payloads", async () => {
    db.task.mockResolvedValue(rejectedRow());
    db.writers.mockResolvedValue([{ ...writer, success: false, result: { success: false, message: "private-writer-data" } }]);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ readOnly: true, replayAllowed: false });
    expect(result?.terminalWriterRejection).toEqual({
      error: "terminal_writer_rejected", writerToolName: writer.toolName, attempt: 1,
      writerRejection: { error: rejection.error, message: rejection.message },
      action: "fix-packet-and-resume",
    });
    for (const privateText of [raw.prompt, raw.idempotencyKey, "private-writer-data", "private-wait-data"]) {
      expect(JSON.stringify(result)).not.toContain(privateText);
    }
  });

  it("retains a bounded amendment correction on an uncertain original without advertising replay", async () => {
    const value = structuredClone(rejectedRow());
    const correction = { expectedCurrentBaselineId: "baseline-a", requiredStatementIds: ["AC-1", "AC-2", "AC-3", "AC-4"],
      missingStatementIds: ["AC-3", "AC-4"] };
    const binding = { ...raw.initiativeReviewBinding, gate: "spec-approval", expectedCurrentBaselineId: "baseline-a" };
    const request = parseRemoteTaskSubmitParams({ ...raw, initiativeReviewBinding: binding });
    if (typeof request === "string") throw Error(request);
    const requestDigest = remoteTaskRequestDigest(request);
    Object.assign(value.a2aMetadata, { initiativeReviewBinding: binding, requestDigest });
    const executionUncertainty = { schemaVersion: 1, kind: "execution-uncertain", settlement: "unknown" };
    Object.assign(value.progressPayload, { executionUncertainty });
    Object.assign(value.progressPayload.terminalWriterWait.writerRejection, { error: "supersession-dispositions-invalid", approvalCorrection: correction });
    db.task.mockResolvedValue(value);
    db.writers.mockResolvedValue([{ ...writer, success: false, result: { success: false, error: "supersession-dispositions-invalid", data: correction } }]);
    const read = () => readOriginalReviewResult({ ...input, expected: { ...input.expected, requestDigest } });
    expect(await read()).toMatchObject({
      classification: "unknown", replayAllowed: false,
      terminalWriterRejection: { action: "reconcile-approval-correction", approvalCorrection: correction },
    });
    // The native writer can leave its audit before the worker can save a wait.
    db.task.mockResolvedValue({ ...value, progressPayload: {
      dispatch: value.progressPayload.dispatch, executionUncertainty,
    } });
    expect(await read()).toMatchObject({
      classification: "unknown", replayAllowed: false, binding: { writerAttempt: null },
      terminalWriterRejection: { attempt: null, action: "reconcile-approval-correction", approvalCorrection: correction },
    });
  });

  it("preserves fitting original evidence when JSON escaping pushes the rejection over budget", async () => {
    db.writers.mockResolvedValue([{ ...writer, success: false, result: { success: false } }]);
    db.task.mockResolvedValue(rejectedRow());
    const base = await readOriginalReviewResult(input);
    expect(base?.binding).toBeDefined();
    expect(base?.observations).not.toHaveLength(0);
    const value = rejectedRow();
    value.progressPayload.terminalWriterWait.writerRejection.message = String.fromCharCode(34, 92).repeat(2_500);
    db.task.mockResolvedValue(value);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({
      reason: "original-execution-proof-incomplete", replayAllowed: false,
      binding: base?.binding, observations: base?.observations,
      terminalWriterRejectionUnavailable: "budget",
    });
    expect(result).not.toHaveProperty("terminalWriterRejection");
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(ORIGINAL_REVIEW_RESULT_CHAR_CAP);
  });

  it("does not return a stale rejection after the task leaves the hold", async () => {
    db.task.mockResolvedValue(rejectedRow("completed"));
    expect(await readOriginalReviewResult(input)).not.toHaveProperty("terminalWriterRejection");
  });

  it.each(["docs/spec.md", "docs/spec-aa.md"])("preserves fitting base receipts at the auxiliary budget boundary (%s)", async path => {
    const binding = { ...raw.initiativeReviewBinding, artifactRef: { ...raw.initiativeReviewBinding.artifactRef, path } };
    const request = parseRemoteTaskSubmitParams({ ...raw, initiativeReviewBinding: binding });
    if (typeof request === "string") throw Error(request);
    const requestDigest = remoteTaskRequestDigest(request);
    const boundReceiptId = boundReviewReceiptId({ boundReviewTask: { taskRunId, requestDigest }, actionKey: binding.writerToolName,
      itemId: binding.itemId, gate: "design-spec", artifactRef: binding.artifactRef,
      reviewerUserId: "human", reviewerAgentId: raw.agentId, authorityDecisionId: "AUTH-1" }, "artifact-digest")!;
    const value = structuredClone(row);
    Object.assign(value.a2aMetadata, { requestDigest, initiativeReviewBinding: binding });
    db.activity.mockResolvedValue({ id: boundReceiptId, recordedAt: writer.createdAt,
      payload: { ...receipt, receiptId: boundReceiptId, artifactRef: binding.artifactRef } });
    db.outcome.mockResolvedValue({ receiptId: boundReceiptId, gate: binding.gate, decision: "fail", artifactRef: binding.artifactRef });
    Object.assign(value.progressPayload, {
      executionUncertaintyResolution: { schemaVersion: 1, reviewReceiptId: boundReceiptId, artifactRef: binding.artifactRef,
        prior: { executionUncertainty: value.progressPayload.executionUncertainty, terminalWriterWait: value.progressPayload.terminalWriterWait } },
      resourceWait: { schemaVersion: 1, kind: "provider-capacity", failureKind: "capacity", resumeMode: "same-taskrun",
        attempt: 5, observedAt: at.toISOString(), nextAttemptAt: at.toISOString() },
    });
    db.task.mockResolvedValue(value);
    for (let count = 1; count <= 8; count++) {
      db.writers.mockResolvedValue(Array.from({ length: count }, (_, i) => ({ ...writer, id: `writer-${i}`,
        result: { success: true, data: { receiptId: boundReceiptId } } })));
      // The inventory is optional. Omitting only this auxiliary value measures
      // the unchanged original reader's base response through every real fence.
      const omit = vi.spyOn(proofInventory, "reconcileOriginalProofInventory").mockReturnValue(undefined as never);
      const readInput = { ...input, expected: { ...input.expected, requestDigest } };
      const base = await readOriginalReviewResult(readInput);
      omit.mockRestore();
      const augmented = await readOriginalReviewResult(readInput);
      if (base?.classification === "receipt-complete") {
        expect(augmented?.classification).toBe("receipt-complete");
        expect(augmented?.receipt).toEqual(base.receipt);
        expect(augmented?.observations).toEqual(base.observations);
      }
      if (count === 7) {
        expect(JSON.stringify(base).length).toBe(path === "docs/spec.md" ? 7961 : 7964);
        if (path === "docs/spec.md") expect(augmented).toMatchObject({ proofInventoryUnavailable: "budget" });
        else expect(augmented).not.toHaveProperty("proofInventoryUnavailable");
        expect(augmented).not.toHaveProperty("proofInventory");
      }
      if (count === 8) expect(augmented).toMatchObject({ classification: "unknown", reason: "original-result-over-budget" });
      expect(JSON.stringify(augmented).length).toBeLessThanOrEqual(ORIGINAL_REVIEW_RESULT_CHAR_CAP);
    }
  });
  it("reports bounded task-linked records without treating empty inventories as complete effect proof", async () => {
    db.tools.mockResolvedValue([{ id: "tool-observation", taskRunId, userId: "human", createdAt: start }]);
    db.approvals.mockResolvedValue([{ id: "approval-observation", taskRunId, delegatingUserId: "human", createdAt: start }]);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", replayAllowed: false, proofInventory: {
      schemaVersion: 1, status: "observed", captureComplete: false, settlement: "unknown",
      counts: { taskArtifacts: 0, toolExecutions: 1, approvalEnvelopes: 1, asyncOperations: 0 },
      missingEvidence: expect.arrayContaining([expect.objectContaining({ code: "original-launch-membership" })]),
    } });
    expect(db.artifacts).toHaveBeenCalledWith(expect.objectContaining({ where: { taskRunId: "task-row" } }));
    expect(db.operations).toHaveBeenCalledWith(expect.objectContaining({ where: { taskRunId: "task-row" } }));
    expect(db.tools).toHaveBeenCalledWith(expect.objectContaining({ where: { taskRunId } }));
    expect(db.approvals).toHaveBeenCalledWith(expect.objectContaining({ where: { taskRunId } }));
    expect(db.tools).toHaveBeenCalledWith(expect.objectContaining({ take: 9,
      select: expect.not.objectContaining({ parameters: true, result: true }) }));
  });

  it("withholds a changing approval inventory while retaining the original uncertainty", async () => {
    db.approvals.mockResolvedValueOnce([]).mockResolvedValue([
      { id: "late-approval", taskRunId, delegatingUserId: "human", createdAt: at },
    ]);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", replayAllowed: false,
      proofInventory: { status: "changed", captureComplete: false, settlement: "unknown" } });
    expect(result?.proofInventory).not.toHaveProperty("counts");
    expect(result?.observations.some(value => value.source === "TaskRun.progressPayload.executionUncertainty")).toBe(true);
  });

  it("keeps a genuine canonical receipt separate from an unavailable auxiliary inventory", async () => {
    db.writers.mockResolvedValue([writer]);
    db.artifacts.mockRejectedValue(new Error("private storage diagnostic"));
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "receipt-complete", receipt: { receiptId }, replayAllowed: false,
      proofInventory: { status: "unavailable", captureComplete: false, settlement: "unknown" } });
    expect(result?.proofInventory).not.toHaveProperty("counts");
    expect(JSON.stringify(result)).not.toContain("private storage diagnostic");
  });

  it("rejects printable inventory completion claims instead of trusting stored task text", async () => {
    db.task.mockResolvedValue({ ...row, progressPayload: { ...row.progressPayload,
      proofInventory: { captureComplete: true, settlement: "verified", counts: { toolExecutions: 0 } } } });
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown", replayAllowed: false,
      proofInventory: { status: "observed", captureComplete: false, settlement: "unknown" } });
  });

  it("preserves original native observations but leaves unverified children unknown", async () => {
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", readOnly: true, replayAllowed: false,
      binding: { requestDigest: digest, attempt: 1 }, missingProof: expect.arrayContaining(["authoritative-child-closure"]) });
    expect(result?.observations).toEqual(expect.arrayContaining([expect.objectContaining({ source: "TaskRun.progressPayload.executionUncertainty", recordedAt: at.toISOString(),
      facts: expect.objectContaining({ childProcessClosure: "unverified", outerProcessClosed: true }) })]));
    expect(JSON.stringify(result)).not.toContain(raw.prompt);
  });

  it("preserves a native budget refusal without converting it to a verdict or replay permission", async () => {
    const value = structuredClone(row);
    Object.assign(value.progressPayload.executionUncertainty.diagnostics, { terminalResult: {
      status: "error", type: "result", subtype: "error_max_budget_usd", isError: true, hint: "quota",
    } });
    db.task.mockResolvedValue(value);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", replayAllowed: false });
    expect(result?.observations).toEqual(expect.arrayContaining([expect.objectContaining({
      source: "TaskRun.progressPayload.executionUncertainty", facts: expect.objectContaining({
        terminalStatus: "error", terminalSubtype: "error_max_budget_usd", childProcessClosure: "unverified",
      }),
    })]));
    expect(result).not.toHaveProperty("receipt");
  });

  it("returns the genuine checkpoint-bound receipt outcome without healing or removing uncertainty", async () => {
    db.writers.mockResolvedValue([writer]);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "receipt-complete", receipt: { receiptId, gate: "design-spec", decision: "fail" }, replayAllowed: false });
    expect(result?.observations.some(value => value.source === "TaskRun.progressPayload.executionUncertainty")).toBe(true);
    expect(result?.observations).toEqual(expect.arrayContaining([expect.objectContaining({ source: "ToolExecution", facts: expect.objectContaining({ id: "writer-1" }), digest: expect.stringMatching(/^[a-f0-9]{64}$/) })]));
    expect(JSON.stringify(result)).not.toMatch(/Private native output|Private reviewer explanation/);
    expect(db.outcome).toHaveBeenCalledWith(expect.objectContaining({ itemId: "BI-TEST" }), receiptId);
  });

  it.each(["owner", "actor", "room", "revoked", "scope", "agent-grant"])("returns no protected provenance after %s denial", async failure => {
    db.task.mockResolvedValue(rejectedRow());
    if (failure === "owner") db.task.mockResolvedValue({ ...rejectedRow(), userId: "other" });
    if (failure === "actor") db.token.mockResolvedValue({ userId: "human", agentId: "AGT-OTHER" });
    if (failure === "room" || failure === "revoked") db.agentAccess.mockResolvedValue({ decision: { level: "none" } });
    if (failure === "agent-grant") db.agent.mockResolvedValue({ status: "active", archived: false, toolGrants: [], toolGrantRevocations: [] });
    const result = await readOriginalReviewResult(failure === "scope" ? { ...input, tokenGrantScopes: [] } : input);
    expect(result).toMatchObject({ classification: "unknown", observations: [] });
    expect(result).not.toHaveProperty("terminalWriterRejection");
    expect(result).not.toHaveProperty("binding"); expect(result).not.toHaveProperty("receipt"); expect(db.writers).not.toHaveBeenCalled();
    expect(db.tools).not.toHaveBeenCalled(); expect(db.artifacts).not.toHaveBeenCalled();
    expect(db.approvals).not.toHaveBeenCalled(); expect(db.operations).not.toHaveBeenCalled();
  });

  it("uses canonical persisted grants and honors a revocation tombstone even while the grant row remains", async () => {
    db.agent.mockResolvedValue({ toolGrants: [{ grantKey: "backlog_read" }], toolGrantRevocations: [{ grantKey: "backlog_read" }], status: "active", archived: false });
    db.writers.mockResolvedValue([writer]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown", observations: [] });
    expect(db.writers).not.toHaveBeenCalled();
  });

  it("reads a canonical authority owner's grants for an admitted execution alias", async () => {
    db.token.mockResolvedValue({ userId: "human", agentId: "AGT-EXT-CODEX" });
    db.agent.mockImplementation(async ({ where }) => where.agentId === "AGT-EXT-CODEX"
      ? { toolGrants: [{ grantKey: "backlog_read" }], toolGrantRevocations: [], status: "active", archived: false }
      : { toolGrants: [], toolGrantRevocations: [], status: "active", archived: false });
    db.writers.mockResolvedValue([writer]);
    expect(await readOriginalReviewResult({ ...input, actingAgentId: "external-codex" })).toMatchObject({ classification: "receipt-complete" });
    expect(db.agent).toHaveBeenCalledWith(expect.objectContaining({ where: { agentId: "AGT-EXT-CODEX" }, include: { toolGrants: true, toolGrantRevocations: true } }));
  });

  it("does not reinterpret an unbound external assistant as the human owner", async () => {
    db.writers.mockResolvedValue([writer]);
    expect(await readOriginalReviewResult({ ...input, actingAgentId: null })).toMatchObject({ classification: "unknown", observations: [] });
    expect(db.humanAccess).not.toHaveBeenCalled(); expect(db.writers).not.toHaveBeenCalled();
  });

  it.each(["wait-schema", "wait-attempt", "wait-nonrecord", "dispatch-nonrecord", "resume-marker", "claim-marker"])("refuses a present malformed %s checkpoint even with a genuine writer receipt", async failure => {
    const value = structuredClone(row);
    if (failure === "wait-schema") value.progressPayload.terminalWriterWait.schemaVersion = 2;
    if (failure === "wait-attempt") value.progressPayload.terminalWriterWait.attempt = 0;
    if (failure === "wait-nonrecord") (value.progressPayload as Record<string, unknown>).terminalWriterWait = "malformed";
    if (failure === "dispatch-nonrecord") (value.progressPayload as Record<string, unknown>).dispatch = "malformed";
    if (failure === "resume-marker") (value.progressPayload as Record<string, unknown>).resumeReservedAt = "malformed";
    if (failure === "claim-marker") value.progressPayload.dispatch.claimedAt = "malformed";
    db.task.mockResolvedValue(value); db.writers.mockResolvedValue([writer]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown", observations: [] });
    expect(db.outcome).not.toHaveBeenCalled();
  });

  it("reads a genuine legacy UUID receipt through its exact independently recorded authority task link", async () => {
    const legacyId = "initiative-a69b8865-6964-4f9e-8edc-274c0cbfc98e";
    db.writers.mockResolvedValue([{ ...writer, result: { success: true, data: { receiptId: legacyId } } }]);
    db.activity.mockResolvedValue({ id: legacyId, recordedAt: writer.createdAt, payload: { ...receipt, receiptId: legacyId } });
    db.outcome.mockResolvedValue({ receiptId: legacyId, gate: "design-spec", decision: "fail", artifactRef: raw.initiativeReviewBinding.artifactRef });
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "receipt-complete", receipt: { receiptId: legacyId } });
    expect(db.authority).toHaveBeenCalledWith(expect.objectContaining({ where: { decisionId: "AUTH-1" } }));
  });

  it("accepts the canonical approval-envelope authority carrier without inventing a direct task link", async () => {
    db.authority.mockResolvedValue({ ...authority, rationale: {} }); db.envelopes.mockResolvedValue([{ taskRunId }]);
    db.writers.mockResolvedValue([writer]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "receipt-complete" });
  });

  it.each(["stable", "legacy"])("requires exact authority evidence for %s receipts", async identity => {
    const id = identity === "stable" ? receiptId : "initiative-a69b8865-6964-4f9e-8edc-274c0cbfc98e";
    db.writers.mockResolvedValue([{ ...writer, result: { success: true, data: { receiptId: id } } }]);
    db.activity.mockResolvedValue({ id, recordedAt: writer.createdAt, payload: { ...receipt, receiptId: id } });
    db.outcome.mockResolvedValue({ receiptId: id, gate: "design-spec", decision: "fail", artifactRef: raw.initiativeReviewBinding.artifactRef });
    for (const evidence of [null, { ...authority, rationale: {} }, { ...authority, rationale: { taskRunId: "TR-OTHER" } },
      { ...authority, actionKey: "record_initiative_security_review" }, { ...authority, organizationId: "org-foreign" },
      { ...authority, policyVersion: "other-policy" }, { ...authority, decision: "deny" }]) {
      db.authority.mockResolvedValue(evidence);
      expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown" });
    }
    db.authority.mockResolvedValue(authority); db.envelopes.mockResolvedValue([{ taskRunId: "TR-OTHER" }]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown" });
  });

  it("matches an organization receipt to the authoritative decision's recorded organization", async () => {
    db.writers.mockResolvedValue([writer]); db.authority.mockResolvedValue({ ...authority, organizationId: "org-1" });
    db.activity.mockResolvedValue({ id: receiptId, recordedAt: writer.createdAt, payload: { ...receipt, authoritySnapshot: { ...receipt.authoritySnapshot, organizationId: "org-1" } } });
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "receipt-complete" });
  });

  it("preserves archived native uncertainty and writer checkpoint after genuine receipt healing", async () => {
    const value = structuredClone(row);
    const progress: Record<string, unknown> = value.progressPayload;
    progress.executionUncertaintyResolution = { schemaVersion: 1, reviewReceiptId: receiptId, artifactRef: raw.initiativeReviewBinding.artifactRef,
      prior: { executionUncertainty: progress.executionUncertainty, terminalWriterWait: progress.terminalWriterWait, terminalWriterEscalation: null } };
    delete progress.executionUncertainty; delete progress.terminalWriterWait;
    value.status = "completed"; db.task.mockResolvedValue(value); db.writers.mockResolvedValue([writer]);
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "receipt-complete", receipt: { receiptId }, replayAllowed: false,
      binding: { writerAttempt: null, dispatchAttempt: 1 } });
    expect(result?.observations).toEqual(expect.arrayContaining([expect.objectContaining({
      source: "TaskRun.progressPayload.executionUncertaintyResolution.prior.executionUncertainty", recordedAt: at.toISOString(),
      facts: expect.objectContaining({ childProcessClosure: "unverified", outerProcessClosed: true }),
    }), expect.objectContaining({ source: "TaskRun.progressPayload.executionUncertaintyResolution.prior.terminalWriterWait", facts: expect.objectContaining({ writerAttempt: 1, historical: true }) })]));
  });

  it.each(["artifact", "receipt", "schema", "checkpoint", "native-schema", "writer", "observed-at"])("keeps contradictory %s healing history unknown despite a genuine writer receipt", async failure => {
    const value = structuredClone(row);
    const resolution = { schemaVersion: 1, reviewReceiptId: receiptId, artifactRef: { ...raw.initiativeReviewBinding.artifactRef },
      prior: { executionUncertainty: value.progressPayload.executionUncertainty, terminalWriterWait: { ...value.progressPayload.terminalWriterWait }, terminalWriterEscalation: null } };
    if (failure === "artifact") resolution.artifactRef.providerBlobId = "c".repeat(40);
    if (failure === "receipt") resolution.reviewReceiptId = "other-receipt";
    if (failure === "schema") resolution.schemaVersion = 2;
    if (failure === "checkpoint") resolution.prior.terminalWriterWait.attempt = 0;
    if (failure === "native-schema") resolution.prior.executionUncertainty.schemaVersion = 2;
    if (failure === "writer") resolution.prior.terminalWriterWait.writerToolName = "record_initiative_security_review";
    if (failure === "observed-at") resolution.prior.terminalWriterWait.observedAt = "invalid";
    (value.progressPayload as Record<string, unknown>).executionUncertaintyResolution = resolution;
    db.task.mockResolvedValue(value); db.writers.mockResolvedValue([writer]);
    const result = await readOriginalReviewResult(input);
    expect(result?.classification).toBe("unknown"); expect(result).not.toHaveProperty("receipt");
  });

  it.each(["digest", "task", "reviewer", "writer", "artifact", "checkpoint", "attempt"])("refuses mismatched %s binding", async failure => {
    const value = structuredClone(row);
    if (failure === "digest") value.a2aMetadata.requestDigest = "f".repeat(64);
    if (failure === "task") value.taskRunId = "TR-OTHER";
    if (failure === "reviewer") value.currentAgentId = "AGT-OTHER";
    if (failure === "writer") value.progressPayload.terminalWriterWait.writerToolName = "record_initiative_security_review";
    if (failure === "artifact") value.a2aMetadata.initiativeReviewBinding.artifactRef.providerBlobId = "c".repeat(40);
    if (failure === "checkpoint") value.updatedAt = new Date(at.getTime() + 1);
    if (failure === "attempt") value.progressPayload.terminalWriterWait.attempt = 2;
    db.task.mockResolvedValue(value);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown" });
    expect(db.outcome).not.toHaveBeenCalled();
  });

  it.each(["task", "writer", "reviewer", "owner", "old-attempt", "late", "receipt", "artifact"])("never accepts a %s writer/receipt substitute", async failure => {
    const value = structuredClone(writer);
    if (failure === "task") value.taskRunId = "TR-OTHER";
    if (failure === "writer") value.toolName = "record_initiative_security_review";
    if (failure === "reviewer") value.agentId = "AGT-OTHER";
    if (failure === "owner") value.userId = "other";
    if (failure === "old-attempt") value.createdAt = new Date(start.getTime() - 1);
    if (failure === "late") value.createdAt = new Date(at.getTime() + 1);
    if (failure === "receipt") value.result.data.receiptId = "another-receipt";
    if (failure === "artifact") db.outcome.mockResolvedValue(null);
    db.writers.mockResolvedValue([value]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown" });
  });

  it("rejects printable child closure and absent writer records as settlement proof", async () => {
    const value = structuredClone(row);
    (value.progressPayload.executionUncertainty.diagnostics as Record<string, unknown>).childProcessClosure = "verified";
    (value.progressPayload as Record<string, unknown>).nativeDispatch = { dispatched: false, childClosure: "verified" };
    db.task.mockResolvedValue(value);
    const result = await readOriginalReviewResult(input);
    expect(result?.classification).toBe("unknown");
    expect(JSON.stringify(result)).not.toContain('"childProcessClosure":"verified"');
  });

  it("labels a legacy diagnostic's checkpoint timestamp without inventing its observation time", async () => {
    const value = structuredClone(row);
    delete (value.progressPayload.executionUncertainty as Record<string, unknown>).observedAt;
    db.task.mockResolvedValue(value);
    expect((await readOriginalReviewResult(input))?.observations).toEqual(expect.arrayContaining([expect.objectContaining({
      source: "TaskRun.progressPayload.executionUncertainty", recordedAt: at.toISOString(), facts: expect.objectContaining({ observedAtMissing: true, childProcessClosure: "unverified" }),
    })]));
  });

  it("does not confuse queue dispatch attempts with bounded writer attempts", async () => {
    const value = structuredClone(row); value.progressPayload.dispatch.attempt = 3;
    value.progressPayload.dispatch.eventId = `mcp-task-run:${taskRunId}:execute:3`;
    db.task.mockResolvedValue(value); db.writers.mockResolvedValue([writer]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "receipt-complete", binding: { dispatchAttempt: 3, writerAttempt: 1 } });
  });

  it("does not relabel another task's queue event as this original native dispatch", async () => {
    const value = structuredClone(row); value.progressPayload.dispatch.eventId = "mcp-task-run:TR-OTHER:execute:1";
    db.task.mockResolvedValue(value); db.writers.mockResolvedValue([writer]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown", observations: [] });
    expect(db.writers).not.toHaveBeenCalled();
  });

  it("queries the current checkpoint window so prior writer history cannot shadow its genuine receipt", async () => {
    db.writers.mockResolvedValue([writer]);
    expect((await readOriginalReviewResult(input))?.classification).toBe("receipt-complete");
    expect(db.writers).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      taskRunId, toolName: raw.initiativeReviewBinding.writerToolName, createdAt: { gte: start },
    }) }));
  });

  it("invalidates concurrent checkpoint reconciliation", async () => {
    db.writers.mockResolvedValue([writer]);
    db.task.mockResolvedValueOnce(structuredClone(row)).mockResolvedValue({ ...row, status: "completed", updatedAt: new Date(at.getTime() + 1) });
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown", reason: "original-snapshot-changed", observations: [] });
  });

  it("invalidates writer effects arriving during collection without advancing the TaskRun", async () => {
    db.writers.mockResolvedValueOnce([]).mockResolvedValue([writer]);
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown", reason: "original-snapshot-changed" });
  });

  it("rechecks current room authority after evidence collection", async () => {
    db.writers.mockResolvedValue([writer]); db.agentAccess.mockResolvedValueOnce({ decision: { level: "content" } }).mockResolvedValue({ decision: { level: "none" } });
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", observations: [] }); expect(result).not.toHaveProperty("binding");
    expect(result).not.toHaveProperty("proofInventory");
  });

  it("withholds collected evidence if the acting coworker's read grant is revoked", async () => {
    db.writers.mockResolvedValue([writer]);
    db.agent.mockResolvedValueOnce({ status: "active", archived: false, toolGrants: [{ grantKey: "backlog_read" }], toolGrantRevocations: [] }).mockResolvedValue({ status: "active", archived: false, toolGrants: [], toolGrantRevocations: [] });
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", observations: [] }); expect(result).not.toHaveProperty("receipt");
  });

  it("preserves a real capacity refusal as an observation without authorizing another attempt", async () => {
    db.task.mockResolvedValue({ ...row, progressPayload: { ...row.progressPayload, resourceWait: { schemaVersion: 1, kind: "provider-capacity", failureKind: "capacity",
      resumeMode: "same-taskrun", attempt: 5, observedAt: at.toISOString(), nextAttemptAt: at.toISOString() } } });
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", replayAllowed: false });
    expect(result?.observations).toEqual(expect.arrayContaining([expect.objectContaining({ source: "TaskRun.progressPayload.resourceWait", facts: expect.objectContaining({ failureKind: "capacity", attempt: 5 }) })]));
  });

  it("refuses overflowing evidence rather than returning a successful-looking partial receipt", async () => {
    db.writers.mockResolvedValue(Array.from({ length: 9 }, (_, i) => ({ ...writer, id: `writer-${i}` })));
    const result = await readOriginalReviewResult(input);
    expect(result).toMatchObject({ classification: "unknown", reason: "original-result-over-budget", observations: [] });
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(ORIGINAL_REVIEW_RESULT_CHAR_CAP);
  });

  it("keeps non-review tasks untouched while malformed review metadata stays closed", async () => {
    db.task.mockResolvedValue({ ...row, a2aMetadata: {} }); expect(await readOriginalReviewResult(input)).toBeNull();
    db.task.mockResolvedValue({ ...row, a2aMetadata: { initiativeReviewBinding: {} } });
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown" });
  });

  it.each(["classification", "research"])("leaves ordinary %s initiative evidence on its existing task result path", async gate => {
    db.task.mockResolvedValue({ ...row, a2aMetadata: { ...row.a2aMetadata, initiativeReviewBinding: {
      ...raw.initiativeReviewBinding, writerToolName: "record_initiative_evidence", gate,
    } } });
    expect(await readOriginalReviewResult(input)).toBeNull(); expect(db.writers).not.toHaveBeenCalled();
  });

  it("does not fall back to ordinary task readback for a changed dependency disposition binding", async () => {
    db.task.mockResolvedValue({ ...row, a2aMetadata: { ...row.a2aMetadata, initiativeReviewBinding: {
      ...raw.initiativeReviewBinding, writerToolName: "record_initiative_evidence", gate: "dependency-disposition",
    } } });
    expect(await readOriginalReviewResult(input)).toMatchObject({ classification: "unknown", replayAllowed: false });
    expect(db.writers).not.toHaveBeenCalled();
  });
});
