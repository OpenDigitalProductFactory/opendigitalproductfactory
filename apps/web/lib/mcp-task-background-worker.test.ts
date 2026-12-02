import { parseInitiativeReviewBinding } from "./mcp-task-review-contract";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  findTask: vi.fn(),
  findProjection: vi.fn(),
  findToken: vi.fn(),
  findHuman: vi.fn(),
  findConsent: vi.fn(),
  claim: vi.fn(),
  update: vi.fn(),
  findWriter: vi.fn(),
  findEnvelope: vi.fn(),
}));
const execution = vi.hoisted(() => ({ run: vi.fn() }));
const recovery = vi.hoisted(() => ({ submit: vi.fn(), revalidate: vi.fn() }));
const durableInference = vi.hoisted(() => ({ admit: vi.fn() }));
const asyncRuntime = vi.hoisted(() => ({ cancel: vi.fn(), enqueue: vi.fn() }));
const events = vi.hoisted(() => ({ emit: vi.fn() }));

vi.mock("@dpf/db", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => db.findHuman(...args) },
    authorityBinding: { findUnique: (...args: unknown[]) => db.findConsent(...args) },
    taskRun: {
      findUnique: (...args: unknown[]) => db.findTask(...args),
      findFirst: (...args: unknown[]) => db.findProjection(...args),
      updateMany: (...args: unknown[]) => db.claim(...args),
      update: (...args: unknown[]) => db.update(...args),
    },
    mcpApiToken: { findFirst: (...args: unknown[]) => db.findToken(...args) },
    toolExecution: { findFirst: (...args: unknown[]) => db.findWriter(...args) },
    coworkerActionEnvelope: { findFirst: (...args: unknown[]) => db.findEnvelope(...args) },
  },
}));
vi.mock("./mcp-task-execution", () => ({
  executeRemoteTaskAttempt: (...args: unknown[]) => execution.run(...args),
}));
vi.mock("./mcp-task-review-recovery", () => ({
  revalidateReviewExecutionAuthority: (...args: unknown[]) => recovery.revalidate(...args),
}));
vi.mock("./mcp-task-submit", () => ({
  submitRemoteCoworkerTask: (...args: unknown[]) => recovery.submit(...args),
}));
vi.mock("./mcp-task-durable-inference-runtime", () => ({
  admitDurableInferenceTask: (...args: unknown[]) => durableInference.admit(...args),
}));
vi.mock("@/lib/inference/async-operation-runtime", () => ({
  requestPrismaAuthorizedAsyncOperationCancellation: (...args: unknown[]) =>
    asyncRuntime.cancel(...args),
  enqueuePrismaAsyncOperationWake: (...args: unknown[]) => asyncRuntime.enqueue(...args),
}));
vi.mock("@/lib/tak/agent-event-bus", () => ({
  agentEventBus: { emit: (...args: unknown[]) => events.emit(...args) },
}));

import {
  executePersistedRemoteTask,
  reconstructPersistedRemoteTask,
} from "./mcp-task-background-worker";
import * as backgroundDispatch from "./mcp-task-background-dispatch";
import { remoteTaskRequestDigest } from "./mcp-task-capacity-contract";
import { DURABLE_INFERENCE_TASK_RECIPE_ID } from "./mcp-task-durable-inference-contract";

const params = {
  agentId: "AGT-WS-REVIEW",
  routeContext: "/build/work/WC-48A3D214",
  title: "Review immutable design",
  objective: "Review BI-2014236E.",
  prompt: "Read the immutable design and record the governed result.",
  idempotencyKey: "review:BI-2014236E:013883a8",
  riskClass: "bounded-write" as const,
  threadId: null,
  authorityScope: ["tool:read_source_at_version"],
  collaborationKind: "handoff" as const,
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "task-row-1",
    taskRunId: "TR-MCP-ASYNC",
    userId: "user-1",
    threadId: "thread-1",
    contextId: "thread-1",
    status: "submitted",
    updatedAt: new Date("2026-08-31T04:00:00.000Z"),
    routeContext: params.routeContext,
    title: params.title,
    objective: params.objective,
    currentAgentId: params.agentId,
    authorityScope: params.authorityScope,
    progressPayload: {
      dispatch: {
        schemaVersion: 1,
        kind: "external-mcp-task",
        state: "enqueued",
        eventId: "mcp-task-run:TR-MCP-ASYNC:execute:v1",
        attempt: 1,
        requestedAt: "2026-08-31T04:00:00.000Z",
      },
    },
    a2aMetadata: {
      idempotencyKey: params.idempotencyKey,
      requestDigest: remoteTaskRequestDigest(params),
      requestDigestVersion: 2,
      riskClass: params.riskClass,
      apiTokenId: "token-1",
      tokenSource: "pat",
      tokenCapability: "write",
      requestedAgentId: params.agentId,
      requestedThreadId: null,
      collaborationKind: params.collaborationKind,
      initiativeReviewBinding: null,
    },
    messages: [{ parts: [{ type: "message", text: params.prompt }] }],
    user: {
      id: "user-1",
      isActive: true,
      isSuperuser: false,
      groups: [{ platformRole: { roleId: "developer" } }],
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  recovery.revalidate.mockResolvedValue(true);
  db.findHuman.mockResolvedValue({ isActive: true, isSuperuser: true, groups: [] });
  db.findConsent.mockResolvedValue(null);
  db.findTask.mockResolvedValue(row());
  db.findProjection.mockResolvedValue({
    status: "working",
    updatedAt: new Date("2026-08-31T04:00:00.001Z"),
    progressPayload: {
      dispatch: row().progressPayload.dispatch,
      durableInference: {
        schemaVersion: 1,
        recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        state: "admitting",
        attempt: 1,
      },
    },
  });
  db.findToken.mockResolvedValue({ id: "token-1", capability: "write" });
  db.findWriter.mockResolvedValue(null);
  db.findEnvelope.mockResolvedValue(null);
  recovery.submit.mockResolvedValue({ kind: "result", result: { taskRunId: "TR-MCP-ASYNC", status: "completed" } });
  db.claim.mockResolvedValue({ count: 1 });
  db.update.mockResolvedValue({});
  execution.run.mockResolvedValue({
    kind: "result",
    result: { taskRunId: "TR-MCP-ASYNC", status: "completed" },
  });
  durableInference.admit.mockResolvedValue({
    asyncOperationId: "async-op-1",
    recipeId: "recipe-row-1",
  });
  asyncRuntime.cancel.mockResolvedValue({ operationId: "async-op-1" });
  asyncRuntime.enqueue.mockResolvedValue(undefined);
});

describe("persisted remote TaskRun worker", () => {
  it("passes the acquired dispatch identity into execution", async () => {
    db.findTask.mockResolvedValue(row());
    await executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" });
    const claimed = db.claim.mock.calls.at(-1)?.[0]?.data?.progressPayload?.dispatch;
    expect(claimed.claimedAt).toEqual(expect.any(String));
    expect(execution.run).toHaveBeenCalledWith(expect.objectContaining({
      expectedReservation: null,
      expectedDispatchClaim: claimed.claimedAt,
    }));
  });
  it.each(["active", "revoked-client", "missing-client", "wrong-kind", "revoked-consent", "missing-binding", "disabled-human"])("revalidates OAuth %s before dispatch", async state => {
    const original = row();
    if (state === "disabled-human") db.findHuman.mockResolvedValue({ isActive: false });
    db.findTask.mockResolvedValue({ ...original, a2aMetadata: { ...original.a2aMetadata, tokenSource: "oauth" } });
    db.findToken.mockResolvedValue({ id: "token-1", capability: "write", userId: "user-1",
      authorityBindingId: state === "revoked-consent" ? "binding" : null, oauthClientId: "client",
      resource: "https://dpf.example/api/mcp/v1", publicScopes: ["dpf.work"], kind: state === "wrong-kind" ? "oauth_refresh" : "oauth_access",
      revokedAt: null, expiresAt: new Date(Date.now() + 60_000),
      oauthClient: state === "missing-client" ? null : { registrationKind: state === "missing-binding" ? "dcr" : "credentials", revokedAt: state === "revoked-client" ? new Date() : null } });
    const result = await executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" });
    if (state === "active") expect(execution.run).toHaveBeenCalledOnce();
    else {
      expect(result).toMatchObject({ status: "failed", error: "authorization_revoked" });
      expect(execution.run).not.toHaveBeenCalled();
    }
  });

  it("resumes a missing reviewer receipt from its persisted request without a client", async () => {
    const binding = {
      writerToolName: "record_initiative_design_review", itemId: "BI-2014236E", gate: "design",
      artifactRef: { kind: "repo-blob-at-commit" as const, repositoryFullName: "org/repo",
        commitSha: "a".repeat(40), path: "docs/spec.md", providerBlobId: "b".repeat(40) },
    };
    const reviewParams = { ...params, initiativeReviewBinding: binding,
      authorityScope: [...params.authorityScope, `tool:${binding.writerToolName}`, `backlog-item:${binding.itemId}`] };
    const original = row();
    db.findTask.mockResolvedValue(row({
      status: "input-required", authorityScope: reviewParams.authorityScope,
      progressPayload: { terminalWriterWait: { schemaVersion: 1, kind: "missing-terminal-writer",
        writerToolName: binding.writerToolName, resumeMode: "same-taskrun", attempt: 1,
        noncompliance: "prose-without-required-writer", dispatchContract: "receipt-verified",
        observedAt: "2026-08-31T04:00:00.000Z" } },
      a2aMetadata: { ...original.a2aMetadata, trigger: "external-mcp", initiativeReviewBinding: binding,
        requestDigest: remoteTaskRequestDigest(reviewParams) },
    }));
    await executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" });
    expect(recovery.submit).toHaveBeenCalledWith(expect.objectContaining({ params: reviewParams }));
    expect(execution.run).not.toHaveBeenCalled();
  });
  it.each([
    ["input-required", "native-gate"], ["input-required", "revoked-token"], ["input-required", "disabled-human"],
    ["submitted", "native-gate"], ["submitted", "revoked-token"], ["submitted", "disabled-human"],
  ])("heals a recorded receipt for %s despite %s without further execution", async (status, refusal) => {
    const original = row();
    const binding = parseInitiativeReviewBinding({ itemId: "BI-TEST", gate: "architecture-review", writerToolName: "record_initiative_architecture_review",
      artifactRef: { kind: "repo-blob-at-commit", repositoryFullName: "org/repo", commitSha: "a".repeat(40), path: "docs/design.md", providerBlobId: "b".repeat(40) },
      workroomRef: { kind: "workroom-head", workroomId: "WC-TEST", repositoryFullName: "org/repo", branchName: "fix/test", headSha: "a".repeat(40) } })!;
    const metadata = { ...original.a2aMetadata, trigger: "external-mcp", tokenSource: "oauth", taskAuthorityKey: "oauth-family:original",
      initiativeReviewBinding: binding, requestDigest: remoteTaskRequestDigest({ ...params, initiativeReviewBinding: binding }) };
    db.findTask.mockResolvedValue(row({ status, a2aMetadata: metadata,
      progressPayload: { reviewExecutionAuthority: {
        schemaVersion: 1, tokenId: "token-current", userId: "user-1", actingAgentId: "coworker-1",
        originTokenId: metadata.apiTokenId, requestDigest: metadata.requestDigest,
        expectedPriorUpdatedAt: original.updatedAt.toISOString(), recordedAt: new Date().toISOString(),
      } },
    }));
    db.findToken.mockResolvedValue({ id: "token-current", capability: "write", userId: "user-1",
      authorityBindingId: null, oauthClientId: "client", resource: "https://dpf.example/api/mcp/v1",
      publicScopes: ["dpf.work"], kind: "oauth_access", revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000), oauthClient: { registrationKind: "credentials", revokedAt: null } });
    if (refusal === "revoked-token") db.findToken.mockResolvedValue(null);
    if (refusal === "disabled-human") db.findHuman.mockResolvedValue({ isActive: false });
    // The native gate is satisfied by the receipt; it no longer authorizes a new review.
    recovery.revalidate.mockResolvedValue(false);
    const heal = vi.spyOn(backgroundDispatch, "healParkedReviewFromReceipt").mockResolvedValue(true);
    try {
      await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
        .resolves.toMatchObject({ status: "completed", idempotentReplay: true });
      expect(heal).toHaveBeenCalledOnce();
      expect(db.findToken).not.toHaveBeenCalled();
      expect(db.findHuman).not.toHaveBeenCalled();
      expect(recovery.revalidate).not.toHaveBeenCalled();
      expect(recovery.submit).not.toHaveBeenCalled();
      expect(execution.run).not.toHaveBeenCalled();
    } finally { heal.mockRestore(); }
  });
  it("reconstructs the exact execution packet from server-owned persisted state", () => {
    const reconstructed = reconstructPersistedRemoteTask(row());

    expect(reconstructed).toMatchObject({
      ok: true,
      data: {
        run: { id: "task-row-1", taskRunId: "TR-MCP-ASYNC" },
        token: { tokenId: "token-1", userId: "user-1", capability: "write", source: "pat" },
        userContext: { userId: "user-1", platformRole: "developer", platformRoles: ["developer"], isSuperuser: false },
        parsed: params,
      },
    });
  });

  it("reconstructs a long request from its complete durable objective", () => {
    const objective = `Review the complete remote request packet. ${"evidence ".repeat(150)}`.trim();
    const durableParams = { ...params, objective };
    const reconstructed = reconstructPersistedRemoteTask(row({
      objective: objective.slice(0, 1_000),
      a2aMetadata: {
        ...row().a2aMetadata,
        requestObjective: objective,
        requestDigest: remoteTaskRequestDigest(durableParams),
      },
    }));

    expect(objective.length).toBeGreaterThan(1_000);
    expect(reconstructed).toMatchObject({
      ok: true,
      data: { parsed: { objective } },
    });
  });

  it("fails closed when the complete durable objective does not match the request digest", () => {
    const objective = `Review the complete remote request packet. ${"evidence ".repeat(150)}`.trim();
    const reconstructed = reconstructPersistedRemoteTask(row({
      objective: objective.slice(0, 1_000),
      a2aMetadata: {
        ...row().a2aMetadata,
        requestObjective: `${objective} tampered`,
        requestDigest: remoteTaskRequestDigest({ ...params, objective }),
      },
    }));

    expect(reconstructed).toEqual({
      ok: false,
      code: "request_digest_mismatch",
      message: "Persisted remote task request does not match its immutable digest.",
    });
  });

  it("fails closed when a present durable objective is not valid text", () => {
    const reconstructed = reconstructPersistedRemoteTask(row({
      a2aMetadata: {
        ...row().a2aMetadata,
        requestObjective: { unexpected: true },
      },
    }));

    expect(reconstructed).toEqual({
      ok: false,
      code: "persisted_request_invalid",
      message: "Persisted remote task request objective is invalid.",
    });
  });

  it("fails closed when persisted request bytes no longer match the immutable digest", () => {
    const reconstructed = reconstructPersistedRemoteTask(row({
      messages: [{ parts: [{ type: "message", text: "changed prompt" }] }],
    }));

    expect(reconstructed).toEqual({
      ok: false,
      code: "request_digest_mismatch",
      message: "Persisted remote task request does not match its immutable digest.",
    });
  });

  it("lets only one duplicate queue delivery claim and execute the TaskRun", async () => {
    db.claim.mockResolvedValue({ count: 0 });

    const result = await executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" });

    expect(result).toEqual({ status: "duplicate", taskRunId: "TR-MCP-ASYNC" });
    expect(execution.run).not.toHaveBeenCalled();
  });

  it("routes the closed durable-inference mode only from the persisted background worker", async () => {
    const durableParams = { ...params, riskClass: "read" as const, recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID };
    db.findTask.mockResolvedValueOnce(row({
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));

    const result = await executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" });

    expect(durableInference.admit).toHaveBeenCalledWith({
      taskRunId: "TR-MCP-ASYNC",
      requestKey: params.idempotencyKey,
      requestDigest: remoteTaskRequestDigest(durableParams),
      prompt: params.prompt,
      userId: "user-1",
      agentId: params.agentId,
      threadId: "thread-1",
      routeContext: params.routeContext,
      recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
    });
    expect(execution.run).not.toHaveBeenCalled();
    expect(db.claim).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ taskRunId: "TR-MCP-ASYNC", status: "working" }),
      data: expect.objectContaining({
        progressPayload: expect.objectContaining({
          durableInference: expect.objectContaining({
            state: "admitted",
            asyncOperationId: "async-op-1",
            routingRecipeId: "recipe-row-1",
          }),
        }),
      }),
    }));
    expect(result).toEqual({
      status: "working",
      taskRunId: "TR-MCP-ASYNC",
      asyncOperationId: "async-op-1",
    });
  });

  it("reconciles a restarted durable admission on the same TaskRun and operation identity", async () => {
    const durableParams = { ...params, riskClass: "read" as const, recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID };
    db.findTask.mockResolvedValueOnce(row({
      status: "working",
      progressPayload: {
        dispatch: row().progressPayload.dispatch,
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
          state: "admitting",
          attempt: 1,
        },
      },
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toMatchObject({ asyncOperationId: "async-op-1" });
    expect(durableInference.admit).toHaveBeenCalledTimes(1);
    expect(execution.run).not.toHaveBeenCalled();
  });

  it("reconciles a quiesced pre-operation admission after the queue gate clears", async () => {
    const durableParams = {
      ...params,
      riskClass: "read" as const,
      recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
    };
    db.findTask.mockResolvedValueOnce(row({
      status: "quiescing",
      progressPayload: {
        dispatch: row().progressPayload.dispatch,
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
          state: "admitting",
          attempt: 1,
        },
      },
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toMatchObject({ status: "working", asyncOperationId: "async-op-1" });
    expect(db.claim).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: "quiescing" }),
      data: expect.objectContaining({ status: "working" }),
    }));
    expect(durableInference.admit).toHaveBeenCalledTimes(1);
    expect(execution.run).not.toHaveBeenCalled();
  });

  it("honors a persisted cancellation intent before retrying provider admission", async () => {
    const durableParams = {
      ...params,
      riskClass: "read" as const,
      recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
    };
    db.findTask.mockResolvedValueOnce(row({
      status: "working",
      progressPayload: {
        dispatch: row().progressPayload.dispatch,
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
          state: "admitting",
          attempt: 1,
          cancellationRequestedAt: "2026-09-04T13:58:00.000Z",
        },
      },
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toEqual({ status: "canceled", taskRunId: "TR-MCP-ASYNC" });
    expect(db.claim).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: "working" }),
      data: expect.objectContaining({
        status: "canceled",
        progressPayload: expect.objectContaining({
          durableInference: expect.objectContaining({ state: "cancelled-before-admission" }),
        }),
      }),
    }));
    expect(durableInference.admit).not.toHaveBeenCalled();
    expect(execution.run).not.toHaveBeenCalled();
  });

  it("preserves a cancellation that wins during admission and cancels the newly bound operation", async () => {
    const durableParams = {
      ...params,
      riskClass: "read" as const,
      recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
    };
    db.findTask.mockResolvedValueOnce(row({
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));
    db.findProjection.mockResolvedValueOnce({
      status: "working",
      updatedAt: new Date("2026-08-31T04:00:00.002Z"),
      progressPayload: {
        dispatch: { state: "claimed" },
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
          state: "admitting",
          attempt: 1,
          cancellationRequestedAt: "2026-08-31T04:00:00.001Z",
        },
      },
    });

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toMatchObject({
        status: "working",
        asyncOperationId: "async-op-1",
        cancellationRequested: true,
      });
    expect(db.claim).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ updatedAt: new Date("2026-08-31T04:00:00.002Z") }),
      data: expect.objectContaining({
        progressPayload: expect.objectContaining({
          durableInference: expect.objectContaining({
            state: "admitted",
            cancellationRequestedAt: "2026-08-31T04:00:00.001Z",
            asyncOperationId: "async-op-1",
          }),
        }),
      }),
    }));
    expect(asyncRuntime.cancel).toHaveBeenCalledWith({
      target: { kind: "task-run", taskRunId: "TR-MCP-ASYNC" },
      actor: { userId: "user-1", agentId: null, principalId: null, isSuperuser: false },
      requestKey: params.idempotencyKey,
    });
    expect(asyncRuntime.enqueue).toHaveBeenCalledWith("async-op-1");
  });

  it("recovers a lost first wake from the durable admitted projection without re-admitting", async () => {
    const durableParams = {
      ...params,
      riskClass: "read" as const,
      recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
    };
    db.findTask.mockResolvedValueOnce(row({
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        requestDigestVersion: 2,
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));
    db.findProjection.mockResolvedValueOnce({
      status: "working",
      updatedAt: new Date("2026-08-31T04:00:00.002Z"),
      progressPayload: {
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
          state: "admitted",
          attempt: 1,
          asyncOperationId: "async-op-1",
          routingRecipeId: "recipe-row-1",
        },
      },
    });

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toMatchObject({ idempotentReplay: true, asyncOperationId: "async-op-1" });
    expect(asyncRuntime.enqueue).toHaveBeenCalledWith("async-op-1");
    expect(db.claim).toHaveBeenCalledTimes(1);
  });

  it("does not reopen a TaskRun when a terminal transition wins the post-admission race", async () => {
    const durableParams = { ...params, riskClass: "read" as const, recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID };
    db.findTask.mockResolvedValue(row({
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));
    db.findProjection.mockResolvedValueOnce({
      status: "completed",
      updatedAt: new Date("2026-08-31T04:00:00.002Z"),
      progressPayload: {
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
          state: "admitted",
          attempt: 1,
          asyncOperationId: "async-op-1",
          routingRecipeId: "recipe-row-1",
        },
      },
    });

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toEqual({
        status: "completed",
        taskRunId: "TR-MCP-ASYNC",
        asyncOperationId: "async-op-1",
        idempotentReplay: true,
      });
    expect(db.update).not.toHaveBeenCalled();
  });

  it("returns the persisted operation identity without re-admitting a duplicate worker delivery", async () => {
    const durableParams = { ...params, riskClass: "read" as const, recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID };
    db.findTask.mockResolvedValueOnce(row({
      status: "working",
      progressPayload: {
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
          state: "admitted",
          attempt: 1,
          asyncOperationId: "async-op-1",
          routingRecipeId: "recipe-row-1",
        },
      },
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toEqual({
        status: "working",
        taskRunId: "TR-MCP-ASYNC",
        asyncOperationId: "async-op-1",
        idempotentReplay: true,
      });
    expect(durableInference.admit).not.toHaveBeenCalled();
    expect(db.claim).not.toHaveBeenCalled();
  });

  it("does not let a revoked credential rewrite a terminal durable TaskRun", async () => {
    const durableParams = {
      ...params,
      riskClass: "read" as const,
      recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
    };
    db.findTask.mockResolvedValueOnce(row({
      status: "completed",
      progressPayload: {
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
          state: "admitted",
          attempt: 1,
          asyncOperationId: "async-op-1",
          routingRecipeId: "recipe-row-1",
          providerState: "completed",
        },
      },
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));
    db.findToken.mockResolvedValueOnce(null);

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toEqual({
        status: "completed",
        taskRunId: "TR-MCP-ASYNC",
        idempotentReplay: true,
      });
    expect(db.findToken).not.toHaveBeenCalled();
    expect(db.claim).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(asyncRuntime.enqueue).not.toHaveBeenCalled();
  });

  it("wakes an admitted durable operation before revalidating an expired credential", async () => {
    const durableParams = {
      ...params,
      riskClass: "read" as const,
      recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
    };
    db.findTask.mockResolvedValueOnce(row({
      status: "working",
      progressPayload: {
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
          state: "admitted",
          attempt: 1,
          asyncOperationId: "async-op-1",
          routingRecipeId: "recipe-row-1",
        },
      },
      a2aMetadata: {
        ...row().a2aMetadata,
        requestDigest: remoteTaskRequestDigest(durableParams),
        riskClass: "read",
        durableInference: {
          schemaVersion: 1,
          recipeId: DURABLE_INFERENCE_TASK_RECIPE_ID,
        },
      },
    }));
    db.findToken.mockResolvedValueOnce(null);

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toEqual({
        status: "working",
        taskRunId: "TR-MCP-ASYNC",
        asyncOperationId: "async-op-1",
        idempotentReplay: true,
      });
    expect(db.findToken).not.toHaveBeenCalled();
    expect(db.claim).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(asyncRuntime.enqueue).toHaveBeenCalledWith("async-op-1");
  });

  it("does not settle a credential failure after another worker advances the TaskRun", async () => {
    db.findToken.mockResolvedValueOnce(null);
    db.claim.mockResolvedValueOnce({ count: 0 });

    await expect(executePersistedRemoteTask({ taskRunId: "TR-MCP-ASYNC" }))
      .resolves.toEqual({ status: "duplicate", taskRunId: "TR-MCP-ASYNC" });
    expect(db.claim).toHaveBeenCalledWith({
      where: {
        taskRunId: "TR-MCP-ASYNC",
        status: "submitted",
        updatedAt: new Date("2026-08-31T04:00:00.000Z"),
      },
      data: expect.objectContaining({
        status: "failed",
        progressPayload: expect.objectContaining({ errorCode: "authorization_revoked" }),
      }),
    });
    expect(db.update).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });
});

// Keep Node's crypto import exercised so a future test fixture can compare the
// digest independently without adding a second ad-hoc hash implementation.
void createHash;

it("reconstructs separately recorded recovery authority while preserving the original request digest", () => {
  const binding = parseInitiativeReviewBinding({ itemId: "BI-TEST", gate: "architecture-review", writerToolName: "record_initiative_architecture_review",
    artifactRef: { kind: "repo-blob-at-commit", repositoryFullName: "org/repo", commitSha: "a".repeat(40), path: "docs/design.md", providerBlobId: "b".repeat(40) },
    workroomRef: { kind: "workroom-head", workroomId: "WC-TEST", repositoryFullName: "org/repo", branchName: "fix/test", headSha: "a".repeat(40) } })!;
  const original = row();
  const digest = remoteTaskRequestDigest({ ...params, initiativeReviewBinding: binding } as never);
  original.a2aMetadata = { ...original.a2aMetadata, tokenSource: "oauth", taskAuthorityKey: "oauth-family:old",
    initiativeReviewBinding: binding, requestDigest: digest } as never;
  original.progressPayload = { reviewExecutionAuthority: { schemaVersion: 1, tokenId: "current-token", userId: "user-1",
    actingAgentId: "AGT-EXT-CODEX", requestDigest: digest, originTokenId: "token-1",
    expectedPriorUpdatedAt: original.updatedAt.toISOString(), recordedAt: new Date().toISOString() } } as never;
  const result = reconstructPersistedRemoteTask(original);
  expect(result.ok ? null : result).toBeNull();
  expect(result).toMatchObject({ ok: true, data: { token: { tokenId: "current-token", source: "oauth" },
    parsed: { initiativeReviewBinding: binding } } });
  expect(original.a2aMetadata.apiTokenId).toBe("token-1");
  const invalid = reconstructPersistedRemoteTask({ ...original, progressPayload: { reviewExecutionAuthority: { tokenId: "forged" } } });
  expect(invalid).toMatchObject({ ok: false, code: "persisted_request_invalid" });
});
