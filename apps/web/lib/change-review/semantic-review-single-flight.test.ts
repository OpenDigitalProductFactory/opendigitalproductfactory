import { describe, expect, it, vi } from "vitest";
import { markTaskRunWorking } from "@/lib/observability/heartbeat";
import { createHash } from "node:crypto";
import { createSemanticReviewRequest } from "./semantic-review-request";
import { deriveSemanticReviewGateIdentity } from "@/lib/gates/gate-run-identity";

vi.mock("@/lib/observability/heartbeat", () => ({ markTaskRunWorking: vi.fn() }));

import {
  claimSemanticReviewSingleFlight,
  completeSemanticReviewSingleFlight,
  createPrismaSemanticReviewSingleFlightStore,
  type SemanticReviewRunRow,
  type SemanticReviewSingleFlightStore,
} from "./semantic-review-single-flight";

function memoryStore(): SemanticReviewSingleFlightStore & { rows: SemanticReviewRunRow[] } {
  const rows: SemanticReviewRunRow[] = [];
  return {
    rows,
    async list(repeatedPatternKey) {
      return rows
        .filter((row) => row.repeatedPatternKey === repeatedPatternKey)
        .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
        .slice(0, 10);
    },
    async find(taskRunId) {
      return rows.find((row) => row.taskRunId === taskRunId) ?? null;
    },
    async create(input) {
      await Promise.resolve();
      if (rows.some((row) => row.taskRunId === input.taskRunId)) {
        throw Object.assign(new Error("unique taskRunId"), { code: "P2002" });
      }
      const row: SemanticReviewRunRow = {
        ...input,
        status: "working",
        progressPayload: null,
        createdAt: new Date(Date.now() + rows.length),
      };
      rows.push(row);
      return row;
    },
    async update(taskRunId, update) {
      const row = rows.find((candidate) => candidate.taskRunId === taskRunId);
      if (!row) throw new Error(`missing ${taskRunId}`);
      Object.assign(row, update);
      return row;
    },
  };
}

const input = (gateKey = "a".repeat(64)) => ({
  gateKey,
  userId: "user-1",
  capsuleId: "WC-TEST",
  title: "Review immutable change",
  objective: "Review the exact committed delivery packet once.",
});

describe("Workroom boundary correction", () => {
  it("admits one corrected input for the original actor without replaying unchanged input", async () => {
    const store = memoryStore();
    const before = { ...input(), boundaryInput: { inputHash: "b".repeat(64), actorHash: "c".repeat(64) } };
    const first = await claimSemanticReviewSingleFlight(before, store, async () => false);
    const requestDigest = "d".repeat(64);
    await store.update(first.taskRunId, { status: "input-required", progressPayload: { semanticReview: {
      schemaVersion: 1, reason: "review-workroom-payload-boundary", requestDigest,
      boundaryCorrection: { requestDigest, ...before.boundaryInput },
    } } });
    const corrected = { ...before, boundaryInput: { ...before.boundaryInput, inputHash: "e".repeat(64) } };
    for (const refused of [before, { ...corrected, userId: "user-2" },
      { ...corrected, boundaryInput: { ...corrected.boundaryInput, actorHash: "f".repeat(64) } }]) {
      await expect(claimSemanticReviewSingleFlight(refused, store, async () => false))
        .resolves.toMatchObject({ disposition: "subscribed", taskRunId: first.taskRunId });
    }
    const outcomes = await Promise.all([corrected, corrected].map(value =>
      claimSemanticReviewSingleFlight(value, store, async () => false)));
    expect(outcomes.map(outcome => outcome.disposition).sort()).toEqual(["admitted", "subscribed"]);
    expect(outcomes[0]?.taskRunId).toBe(outcomes[1]?.taskRunId);
    expect(store.rows).toHaveLength(2);
  });

  it("does not replace an attempt lacking a bound no-dispatch proof", async () => {
    const store = memoryStore();
    const first = await claimSemanticReviewSingleFlight(input(), store, async () => false);
    await store.update(first.taskRunId, { status: "input-required", progressPayload: { semanticReview: {
      schemaVersion: 1, reason: "review-workroom-payload-boundary", requestDigest: "d".repeat(64),
    } } });
    const corrected = { ...input(), boundaryInput: { inputHash: "e".repeat(64), actorHash: "c".repeat(64) } };
    await expect(claimSemanticReviewSingleFlight(corrected, store, async () => false))
      .resolves.toMatchObject({ disposition: "subscribed", taskRunId: first.taskRunId });
    expect(store.rows).toHaveLength(1);
  });
});

describe("expired review readback", () => {
  it("admits a new explicit source head with the same tree while the old head is uncertain", async () => {
    const store = memoryStore();
    const keyFor = (sourceHeadSha: string) => deriveSemanticReviewGateIdentity({
      repository: "OpenDigitalProductFactory/opendigitalproductfactory", risk: "high",
      dispatchContractVersion: "fixture-v1",
      identity: { capsuleId: "WC-TEST", sourceHeadSha, baseTreeHash: "a".repeat(40), headTreeHash: "b".repeat(40),
        diffDigest: "c".repeat(64), policyVersion: "fixture-policy", reviewerVersion: "fixture-reviewer", specialistIds: [] },
    }).gateKey;
    const oldInput = input(keyFor("d".repeat(40)));
    const old = await claimSemanticReviewSingleFlight(oldInput, store, async () => false);
    await store.update(old.taskRunId, { status: "input-required", progressPayload: { semanticReview: {
      schemaVersion: 1, reason: "provider-outcome-uncertain", executionOutcome: "unknown",
    } } });
    await expect(claimSemanticReviewSingleFlight(oldInput, store, async () => false))
      .resolves.toMatchObject({ disposition: "subscribed", taskRunId: old.taskRunId });
    const fresh = await claimSemanticReviewSingleFlight(input(keyFor("e".repeat(40))), store, async () => false);
    expect(fresh).toMatchObject({ disposition: "admitted", attempt: 1 });
    expect(fresh.taskRunId).not.toBe(old.taskRunId);
    expect(await store.find(old.taskRunId)).toMatchObject({ status: "input-required" });
  });

  it("does not reuse an older pass when a newer review failed", async () => {
    const store = memoryStore();
    const first = await claimSemanticReviewSingleFlight(input(), store, async () => false);
    await completeSemanticReviewSingleFlight({ taskRunId: first.taskRunId, evidenceRecordId: "old-pass", resultClass: "pass" }, store);
    const second = await claimSemanticReviewSingleFlight(input(), store, async () => false);
    await store.update(second.taskRunId, { status: "failed", progressPayload: {} });
    const fresh = await claimSemanticReviewSingleFlight(input(), store, async () => true);
    expect(fresh).toMatchObject({ disposition: "admitted", attempt: 3 });
  });

  it.each(["failed", "canceled"] as const)("does not silently renew a native %s execution budget", async status => {
    const store = memoryStore();
    const first = await claimSemanticReviewSingleFlight(input(), store, async () => false);
    await store.update(first.taskRunId, { status, progressPayload: { semanticReview: {
      schemaVersion: 1, deadlineAt: "2000-01-01T00:00:00Z", successorAttempt: 1,
    } } });
    expect(await claimSemanticReviewSingleFlight(input(), store, async () => false)).toMatchObject({
      disposition: "subscribed", taskRunId: first.taskRunId,
    });
    expect(store.rows).toHaveLength(1);
  });

  it("joins the parked identity but reports expiration and required recovery", async () => {
    const store = memoryStore();
    const first = await claimSemanticReviewSingleFlight(input(), store, async () => false);
    await store.update(first.taskRunId, { status: "input-required", progressPayload: { semanticReview: {
      schemaVersion: 1, deadlineAt: "2000-01-01T00:00:00Z", recoveryAttempt: 1,
    } } });
    const replay = await claimSemanticReviewSingleFlight(input(), store, async () => false);
    expect(replay).toMatchObject({ disposition: "subscribed", taskRunId: first.taskRunId,
      recovery: { budget: "expired", executing: false } });
    expect(store.rows).toHaveLength(1);
  });
});

describe("semantic review TaskRun adapter", () => {
  const durablePacket = () => createSemanticReviewRequest({
    surface: "external", authorSurface: "codex-desktop", artifactType: "code-change",
    title: "Review exact diff", artifact: "exact diff\n", verificationEvidence: "Focused tests pass",
    changedFiles: ["apps/web/lib/example.ts"],
    identity: { capsuleId: "WC-TEST", baseTreeHash: "a".repeat(40), headTreeHash: "b".repeat(40),
      diffDigest: createHash("sha256").update("exact diff\n").digest("hex"), specialistIds: [] },
  }, { userId: "user-1", agentId: null, apiTokenId: "token-1", authSource: "pat" });

  it.each(["user", "capsule", "digest", "gate"])("refuses a mismatched %s before writing the durable admission", async (mismatch) => {
    const packet = durablePacket();
    if (mismatch === "digest") packet.digest = "0".repeat(64);
    const taskRun = { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), create: vi.fn() };
    const store = createPrismaSemanticReviewSingleFlightStore({ taskRun }, { packet });
    await expect(store.create({ ...input(), taskRunId: "TR-GATE-TEST",
      repeatedPatternKey: `gate:${packet.gateKey}`, gateKey: mismatch === "gate" ? "a".repeat(64) : packet.gateKey, attempt: 1,
      ...(mismatch === "user" ? { userId: "other-user" } : {}),
      ...(mismatch === "capsule" ? { capsuleId: "WC-OTHER" } : {}),
    })).rejects.toThrow(/packet binding/i);
    expect(taskRun.create).not.toHaveBeenCalled();
  });

  it("atomically persists the immutable packet and queue intent before execution", async () => {
    const packet = durablePacket();
    const taskRun = {
      findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(),
      create: vi.fn().mockImplementation(async ({ data }) => ({ ...data, createdAt: new Date() })),
    };
    const store = createPrismaSemanticReviewSingleFlightStore({ taskRun } as never, { packet } as never);
    const row = await store.create({ ...input(packet.gateKey), taskRunId: "TR-GATE-TEST", repeatedPatternKey: `gate:${packet.gateKey}`, attempt: 1 });
    expect(taskRun.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      status: "submitted",
      artifacts: { create: expect.objectContaining({ parts: [{ kind: "data", data: packet }] }) },
      progressPayload: expect.objectContaining({ semanticReview: expect.objectContaining({ state: "pending", requestDigest: packet.digest }) }),
    }) }));
    expect(row.status).toBe("submitted");
    expect(taskRun.create.mock.calls[0]![0].data.artifacts.create).not.toHaveProperty("taskRunId");
    expect(markTaskRunWorking).not.toHaveBeenCalled();
  });

  it("uses the indexed repeated-pattern lookup with a bounded attempt window", async () => {
    const taskRun = {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    };
    const store = createPrismaSemanticReviewSingleFlightStore({ taskRun } as never);

    await store.list(`gate:${"a".repeat(64)}`);

    expect(taskRun.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { repeatedPatternKey: `gate:${"a".repeat(64)}` },
      orderBy: { createdAt: "desc" },
      take: 10,
    }));
  });
});

describe("semantic review single-flight", () => {
  it.each(["stalled", "quiescing", "paused-for-upgrade", "paused-for-upgrade-forced"] as const)(
    "subscribes to %s without silently authorizing a new review attempt", async (status) => {
      const store = memoryStore();
      const admitted = await claimSemanticReviewSingleFlight(input(), store, async () => false);
      Object.assign(store.rows[0]!, { status });
      const repeated = await claimSemanticReviewSingleFlight(input(), store, async () => false);
      expect(repeated).toMatchObject({ disposition: "subscribed", taskRunId: admitted.taskRunId });
      expect(store.rows).toHaveLength(1);
    },
  );

  it("admits one executor and subscribes a concurrent caller to the same TaskRun", async () => {
    const store = memoryStore();
    const [left, right] = await Promise.all([
      claimSemanticReviewSingleFlight(input(), store, async () => false),
      claimSemanticReviewSingleFlight(input(), store, async () => false),
    ]);

    expect([left.disposition, right.disposition].sort()).toEqual(["admitted", "subscribed"]);
    expect(left.taskRunId).toBe(right.taskRunId);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]?.repeatedPatternKey).toBe(`gate:${"a".repeat(64)}`);
  });

  it("reuses completed evidence without creating or dispatching another attempt", async () => {
    const store = memoryStore();
    const admitted = await claimSemanticReviewSingleFlight(input(), store, async () => false);
    await completeSemanticReviewSingleFlight({
      taskRunId: admitted.taskRunId,
      evidenceRecordId: "EXT-1",
      resultClass: "pass",
    }, store);

    const reused = await claimSemanticReviewSingleFlight(
      input(),
      store,
      async (evidenceRecordId) => evidenceRecordId === "EXT-1",
    );

    expect(reused).toEqual(expect.objectContaining({
      disposition: "reused",
      taskRunId: admitted.taskRunId,
      evidenceRecordId: "EXT-1",
    }));
    expect(store.rows).toHaveLength(1);
  });

  it("creates one new attempt when terminal evidence is missing or stale", async () => {
    const store = memoryStore();
    const first = await claimSemanticReviewSingleFlight(input(), store, async () => false);
    await completeSemanticReviewSingleFlight({
      taskRunId: first.taskRunId,
      evidenceRecordId: "EXT-STALE",
      resultClass: "pass",
    }, store);

    const [left, right] = await Promise.all([
      claimSemanticReviewSingleFlight(input(), store, async () => false),
      claimSemanticReviewSingleFlight(input(), store, async () => false),
    ]);

    expect([left.disposition, right.disposition].sort()).toEqual(["admitted", "subscribed"]);
    expect(left.taskRunId).toBe(right.taskRunId);
    expect(left.taskRunId).not.toBe(first.taskRunId);
    expect(store.rows).toHaveLength(2);
  });

  it("does not coalesce different immutable gate keys", async () => {
    const store = memoryStore();
    const left = await claimSemanticReviewSingleFlight(input("a".repeat(64)), store, async () => false);
    const right = await claimSemanticReviewSingleFlight(input("b".repeat(64)), store, async () => false);

    expect(left.disposition).toBe("admitted");
    expect(right.disposition).toBe("admitted");
    expect(left.taskRunId).not.toBe(right.taskRunId);
    expect(store.rows).toHaveLength(2);
  });

  it("rejects an invalid gate key before writing a TaskRun", async () => {
    const store = memoryStore();

    await expect(claimSemanticReviewSingleFlight(input("bad"), store, async () => false))
      .rejects.toThrow(/gate key/i);
    expect(store.rows).toHaveLength(0);
  });
});
