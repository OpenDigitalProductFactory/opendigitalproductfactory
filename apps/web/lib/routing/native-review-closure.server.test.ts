import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureSharedNativeReviewLaunch, withNativeReviewLaunchCapture } from "./native-review-closure.server";

const fx = vi.hoisted(() => ({
  find: vi.fn(), create: vi.fn(), lock: vi.fn(), inspect: vi.fn(),
}));
vi.mock("@dpf/db", () => ({
  prisma: { $transaction: (work: (tx: unknown) => Promise<unknown>) =>
    work({ taskRun: { findUnique: fx.find }, $queryRaw: fx.lock, taskArtifact: { create: fx.create } }) },
}));
vi.mock("./native-review-container.server", () => ({ inspectSharedNativeReviewSandbox: fx.inspect }));

const binding = { itemId: "BI-FIXTURE", gate: "design-spec", artifactRef: {
  kind: "repo-blob-at-commit", repositoryFullName: "fixtures/review", commitSha: "a".repeat(40),
  path: "spec.md", providerBlobId: "b".repeat(40),
}, writerToolName: "record_initiative_design_review" } as const;
const claimedAt = "2026-10-18T00:59:00.000Z";
const requestDigest = "a".repeat(64);
const fence = { schemaVersion: 1, reservation: null, dispatchClaim: claimedAt, authorityDigest: null, requestDigest } as const;
const scope = { taskRunId: "TR-FIXTURE", taskRunRecordId: "row-1", userId: "review-user", agentId: "review-agent", binding, executionFence: fence };
const request = { providerId: "anthropic-sub", modelId: "model", plan: { providerConnectionId: "owner-id" },
  mcpSession: { taskRunId: scope.taskRunId, taskExecutionFence: fence, userId: scope.userId, agentId: scope.agentId,
    opaqueExtra: "never-serialize-this-field" } };
const containerId = "b".repeat(64);
const imageDigest = "sha256:" + "c".repeat(64);
const row = { id: scope.taskRunRecordId, userId: scope.userId, currentAgentId: scope.agentId, status: "working",
  a2aMetadata: { trigger: "external-mcp", requestDigest, initiativeReviewBinding: binding },
  progressPayload: { dispatch: { state: "claimed", claimedAt, attempt: 1 } } };
const capture = (input: Parameters<typeof captureSharedNativeReviewLaunch>[0] = request) => captureSharedNativeReviewLaunch(input, "claude-cli", "shared-sandbox");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  fx.find.mockResolvedValue(structuredClone(row));
  fx.create.mockResolvedValue({});
  fx.inspect.mockResolvedValue({ containerId, imageDigest });
});

describe("native review launch provenance (not a closure record)", () => {
  it("leaves ordinary launches alone outside the bound review executor", async () => {
    await expect(capture()).resolves.toBe("shared-sandbox");
    expect(fx.inspect).not.toHaveBeenCalled();
    expect(fx.create).not.toHaveBeenCalled();
  });

  it("locks and appends generation-bound launch identity before returning an immutable target", async () => {
    expect(await withNativeReviewLaunchCapture(scope, () => capture())).toBe(containerId);
    expect(fx.lock.mock.invocationCallOrder[0]).toBeLessThan(fx.find.mock.invocationCallOrder[0]!);
    const saved = fx.create.mock.calls[0]?.[0].data;
    expect(saved).toMatchObject({ artifactId: expect.stringMatching(/^ta-native-review-[a-f0-9]{64}$/), taskRunId: row.id,
      producerAgentId: scope.agentId, name: "native-review-launch-v1", parts: [expect.objectContaining({ data: expect.objectContaining({
        schemaVersion: 1, kind: "native-review-launch-v1", ordinal: 1, dispatchAttempt: 1, executionFence: fence,
        sourceDigest: expect.stringMatching(/^[a-f0-9]{64}$/), phase: "reserved-before-preparation",
        runtime: { kind: "shared-docker-exec", closureQualified: false, containerId, imageDigest },
      }) })] });
    expect(JSON.stringify(saved)).not.toContain("never-serialize-this-field");
    expect(JSON.stringify(saved)).not.toContain("owner-id");
  });

  it.each(["generation", "canceled", "source", "binding", "actor", "owner", "record", "trigger"] as const)("retains no artifact for a displaced %s", async condition => {
    const displaced = structuredClone(row);
    if (condition === "generation") displaced.progressPayload.dispatch.claimedAt = "2026-10-18T01:00:01.000Z";
    if (condition === "canceled") displaced.status = "canceled";
    if (condition === "source") displaced.a2aMetadata = { ...displaced.a2aMetadata, requestDigest: "c".repeat(64) };
    if (condition === "actor") displaced.currentAgentId = "other-agent";
    if (condition === "owner") displaced.userId = "other-user";
    if (condition === "record") displaced.id = "other-row";
    if (condition === "trigger") displaced.a2aMetadata.trigger = "other-trigger";
    if (condition === "binding") Object.assign(displaced.a2aMetadata, { initiativeReviewBinding: { ...binding, itemId: "BI-OTHER" } });
    fx.find.mockResolvedValue(displaced);
    await expect(withNativeReviewLaunchCapture(scope, () => capture())).rejects.toThrow("native-review-launch-displaced");
    expect(fx.create).not.toHaveBeenCalled();
  });

  it.each([
    ["task", { taskRunId: "TR-FOREIGN" }],
    ["user", { userId: "other-user" }],
    ["agent", { agentId: "other-agent" }],
    ["generation", { taskExecutionFence: { ...fence, dispatchClaim: "2026-10-18T01:00:01.000Z" } }],
  ] as const)("refuses a mismatched adapter %s before inspecting the runtime", async (_condition, override) => {
    await expect(withNativeReviewLaunchCapture(scope, () => capture({ ...request,
      mcpSession: { ...request.mcpSession, ...override },
    }))).rejects.toThrow("native-review-launch-context-mismatch");
    expect(fx.inspect).not.toHaveBeenCalled();
    expect(fx.lock).not.toHaveBeenCalled();
  });

  it.each([
    { ...fence, dispatchClaim: null },
    { ...fence, requestDigest: null },
    { ...fence, schemaVersion: 2 },
  ])("refuses an incomplete or malformed scoped fence before inspecting: %j", async rawFence => {
    await expect(withNativeReviewLaunchCapture({ ...scope, executionFence: rawFence as typeof fence },
      () => capture({ ...request, mcpSession: { ...request.mcpSession, taskExecutionFence: rawFence as typeof fence } }),
    )).rejects.toThrow("native-review-launch-context-mismatch");
    expect(fx.inspect).not.toHaveBeenCalled();
    expect(fx.create).not.toHaveBeenCalled();
  });

  it("retains no artifact if the generation advances before the locked read", async () => {
    const inspection = deferred<{ containerId: string; imageDigest: string }>();
    fx.inspect.mockReturnValueOnce(inspection.promise);
    await withNativeReviewLaunchCapture(scope, async () => {
      const pending = capture();
      expect(fx.inspect).toHaveBeenCalledOnce();
      expect(fx.lock).not.toHaveBeenCalled();
      fx.find.mockResolvedValueOnce({ ...row,
        progressPayload: { dispatch: { state: "claimed", claimedAt: "2026-10-18T01:00:01.000Z", attempt: 2 } },
      });
      inspection.resolve({ containerId, imageDigest });
      await expect(pending).rejects.toThrow("native-review-launch-displaced");
      expect(fx.lock).toHaveBeenCalledOnce();
      expect(fx.create).not.toHaveBeenCalled();
    });
  });

  it("refuses late capture from a descendant of a closed launch capture scope", async () => {
    const { promise, resolve } = deferred<void>();
    const { late } = await withNativeReviewLaunchCapture(scope, async () => ({
      late: promise.then(() => capture()),
    }));

    resolve();

    await expect(late).rejects.toThrow("native-review-launch-context-mismatch");
    expect(fx.inspect).not.toHaveBeenCalled();
    expect(fx.lock).not.toHaveBeenCalled();
    expect(fx.create).not.toHaveBeenCalled();
  });

  it("refuses capture if the scope closes while the runtime inspection is in flight", async () => {
    const { promise, resolve } = deferred<{ containerId: string; imageDigest: string }>();
    fx.inspect.mockReturnValueOnce(promise);
    const { pending } = await withNativeReviewLaunchCapture(scope, async () => ({ pending: capture() }));
    expect(fx.inspect).toHaveBeenCalledOnce();

    resolve({ containerId, imageDigest });

    await expect(pending).rejects.toThrow("native-review-launch-displaced");
    expect(fx.create).not.toHaveBeenCalled();
  });

  it("refuses an unavailable runtime without performing any launch preparation", async () => {
    fx.inspect.mockRejectedValueOnce(new Error("native-review-sandbox-identity-unavailable"));
    const prepare = vi.fn();
    await expect(withNativeReviewLaunchCapture(scope, async () => {
      await capture();
      await prepare();
    })).rejects.toThrow("native-review-sandbox-identity-unavailable");
    expect(prepare).not.toHaveBeenCalled();
    expect(fx.create).not.toHaveBeenCalled();
  });

  it("does not upsert or reuse a duplicate launch reservation", async () => {
    const prepare = vi.fn();
    await withNativeReviewLaunchCapture(scope, () => capture());
    fx.create.mockRejectedValueOnce(Object.assign(new Error("duplicate"), { code: "P2002" }));
    await expect(withNativeReviewLaunchCapture(scope, async () => {
      await capture();
      await prepare();
    })).rejects.toThrow("native-review-launch-capture-failed");
    expect(fx.create.mock.calls[0]?.[0].data.artifactId).toBe(fx.create.mock.calls[1]?.[0].data.artifactId);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("retains distinct finite native turns inside one admitted worker", async () => {
    await withNativeReviewLaunchCapture(scope, async () => { await capture(); await capture(); });
    expect(fx.create.mock.calls.map(([entry]) => entry.data.parts[0].data.ordinal)).toEqual([1, 2]);
    expect(fx.create.mock.calls[0]?.[0].data.artifactId).not.toBe(fx.create.mock.calls[1]?.[0].data.artifactId);
  });
});
