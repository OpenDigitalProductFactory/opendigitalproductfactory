import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttemptEvidence, ReviewAttempt } from "../routing/request-attempt-observer";
const mock = vi.hoisted(() => ({ findUnique: vi.fn(), updateMany: vi.fn(), tx: vi.fn(), dbNull: Symbol("DbNull") }));
vi.mock("@dpf/db", () => ({ prisma: { $transaction: mock.tx }, Prisma: { DbNull: mock.dbNull } }));
import { reviewAttemptObserver } from "./semantic-review-attempt-store";

const attempt: ReviewAttempt = { attemptId: "attempt", taskRunId: "task", taskNodeId: "node",
  requestDigest: "a".repeat(64), generation: "generation", sourceHeadSha: "b".repeat(40),
  traceId: "trace", providerId: "provider", providerConnectionId: "conn", modelId: "model" };
const unknown = { state: "unknown", reason: "provider-observation-unavailable" } satisfies AttemptEvidence;
let persisted: Record<string, unknown> | null;
const fence = vi.fn(async () => {});
const observer = () => reviewAttemptObserver(attempt, "executor", fence);
beforeEach(() => {
  vi.clearAllMocks();
  persisted = null;
  mock.tx.mockImplementation(fn => fn({ taskNode: mock }));
  mock.findUnique.mockImplementation(async () => ({
    routeDecision: structuredClone(persisted), requestContract: { requestDigest: attempt.requestDigest, generation: attempt.generation },
  }));
  mock.updateMany.mockImplementation(async ({ where, data }) => {
    if (JSON.stringify(where.routeDecision.equals === mock.dbNull ? null : where.routeDecision.equals) !== JSON.stringify(persisted)) return { count: 0 };
    persisted = structuredClone(data.routeDecision);
    return { count: 1 };
  });
});

describe("request-scoped synchronous provider evidence", () => {
  it("persists unknown across a new observer and never uses health as proof", async () => {
    await observer().bindAttempt(attempt, unknown);
    expect(persisted).toMatchObject({ semanticReviewSettlement: { attempts: [{ ...attempt, evidence: unknown, executorRef: "executor" }] } });
    await expect(observer().observeAttempt!({ ...attempt, providerConnectionId: "another" },
      { state: "completed", responseId: "res" })).rejects.toThrow("binding-mismatch");
    expect(persisted).toMatchObject({ semanticReviewSettlement: { attempts: [{ evidence: unknown }] } });
  });
  it("fences dispatch, but accepts a late authenticated terminal observation without a dispatch fence", async () => {
    await observer().bindAttempt(attempt, unknown);
    expect(fence).toHaveBeenCalledTimes(1);
    await observer().observeAttempt!(attempt, { state: "cancelled", acknowledgementId: "ack" });
    expect(persisted).toMatchObject({ semanticReviewSettlement: { attempts: [{ evidence: { state: "cancelled", acknowledgementId: "ack" } }] } });
    expect(fence).toHaveBeenCalledTimes(1);
  });
  it("records only an exact fenced Codex launch locator and does not settle the attempt", async () => {
    const store = observer();
    await store.bindAttempt(attempt, unknown);
    const ref = { sandboxContainer: "fixture-sandbox", runnerSlug: "codex-conv-123-abc" };
    await expect(store.bindCliLaunch!({ ...attempt, attemptId: "other-attempt" }, ref)).rejects.toThrow("binding-mismatch");
    await store.bindCliLaunch!(attempt, ref);
    expect(fence).toHaveBeenCalledTimes(3);
    expect(persisted).toMatchObject({ semanticReviewSettlement: { attempts: [{ executorRef: "executor", cliLaunchRef: ref, evidence: unknown }] } });
    await expect(store.bindCliLaunch!(attempt, ref)).rejects.toThrow("cli-launch-binding-mismatch");
  });
  it("first concurrent terminal proof wins and a conflicting proof refuses", async () => {
    const store = observer();
    await store.bindAttempt(attempt, unknown);
    const outcomes = await Promise.allSettled([
      store.observeAttempt!(attempt, { state: "completed", responseId: "res" }),
      store.observeAttempt!(attempt, { state: "cancelled", acknowledgementId: "ack" }),
    ]);
    expect(outcomes.filter(o => o.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter(o => o.status === "rejected")).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ message: "semantic-review-attempt-settlement-mismatch" }) }),
    ]);
  });
});
