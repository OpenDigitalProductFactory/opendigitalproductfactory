import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@dpf/db", () => ({
  prisma: {
    modelProvider: { findUnique: vi.fn(), update: vi.fn() },
    modelProfile: { updateMany: vi.fn(async () => ({ count: 1 })) },
  },
}));

vi.mock("@/lib/ai-inference", async () => ({
  callProvider: vi.fn(),
  InferenceError: (await import("./inference-error")).InferenceError,
}));
vi.mock("./provider-auto-disable", () => ({ autoDisableProvider: vi.fn(async () => undefined) }));
vi.mock("./rate-tracker", () => ({
  recordRequest: vi.fn(),
  learnFromRateLimitResponse: vi.fn(),
  extractRetryAfterMs: vi.fn(),
  markEndpointUnavailable: vi.fn(),
  clearEndpointUnavailable: vi.fn(),
  getEndpointRuntimeState: vi.fn(() => ({ unavailable: false })),
}));
vi.mock("./rate-recovery", () => ({ scheduleRecovery: vi.fn() }));
vi.mock("./loader", () => ({ invalidateRoutingLoaderCache: vi.fn() }));
vi.mock("@/lib/ai-provider-internals", () => ({ autoDiscoverAndProfile: vi.fn(async () => undefined) }));
vi.mock("./route-outcome", () => ({ recordRouteOutcome: vi.fn(() => Promise.resolve()) }));

import { callProvider } from "@/lib/ai-inference";
import { prisma } from "@dpf/db";
import { callWithFallbackChain } from "./fallback";
import { InferenceError } from "./inference-error";
import { AgentAllowanceExhaustedError } from "@/lib/inference/budget-gate";
import { withProviderReconciliationRetry } from "@/lib/inference/provider-reconciliation";
import { LocalProviderCapacityDeferredError } from "./local-provider-capacity";
import { RouteChainExhaustedError, type RouteCandidateOutcome } from "./fallback-terminal-outcome";
import * as dispatchGuard from "./inference-dispatch-guard";
import { NativeCliExecutionUncertainError } from "./cli-owned-runner";
import { recordRouteOutcome } from "./route-outcome";
import { getEndpointRuntimeState } from "./rate-tracker";
import type { RouteDecision, SensitivityLevel } from "./types";

const mockCallProvider = vi.mocked(callProvider);
const mockProviderLookup = vi.mocked(prisma.modelProvider.findUnique);

// BI-CCF1ACBB: the per-thread cost ledger joins AdapterRunTelemetry on threadId,
// which was NULL on every row because this chain never forwarded it.
// callProvider's attribution argument is positional index 8.
function decision(): RouteDecision {
  return {
    selectedEndpoint: "prov1-endpoint",
    selectedModelId: "model1",
    reason: "test",
    fitnessScore: 1,
    fallbackChain: [],
    candidates: [{
      endpointId: "prov1-endpoint", providerId: "prov1", modelId: "model1",
      endpointName: "Provider 1", fitnessScore: 1, dimensionScores: {},
      costPerOutputMToken: null, excluded: false,
    }],
    excludedCount: 0,
    excludedReasons: [],
    policyRulesApplied: [],
    taskType: "sync.triage",
    sensitivity: "internal" as SensitivityLevel,
    timestamp: new Date(),
  };
}

const ok = { content: "hello", inputTokens: 1, outputTokens: 1, inferenceMs: 1 };
const messages = [{ role: "user" as const, content: "hi" }];

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mockProviderLookup.mockResolvedValue({ providerId: "prov1", name: "Provider 1" } as never);
  mockCallProvider.mockResolvedValue(ok as never);
});

afterEach(() => vi.useRealTimers());

describe("callWithFallbackChain thread attribution (BI-CCF1ACBB)", () => {
  it("forwards outcomeAttribution.threadId into callProvider's attribution", async () => {
    await callWithFallbackChain(decision(), messages, "system", undefined, undefined, undefined, undefined,
      { agentId: "agt_1", agentMessageId: "msg_1", threadId: "thread-1" });

    expect(mockCallProvider.mock.calls[0]?.[8]).toMatchObject({
      agentId: "agt_1", agentMessageId: "msg_1", threadId: "thread-1",
    });
  });

  it("falls back to the MCP session's threadId, as it already does for agentId", async () => {
    await callWithFallbackChain(decision(), messages, "system", undefined, undefined, undefined,
      { userId: "user-1", agentId: "agt_1", threadId: "thread-from-session" },
      { agentMessageId: "msg_1" });

    expect(mockCallProvider.mock.calls[0]?.[8]).toMatchObject({ agentId: "agt_1", threadId: "thread-from-session" });
  });

  it("passes null, never undefined, when no caller knows the thread", async () => {
    await callWithFallbackChain(decision(), messages, "system");

    expect(mockCallProvider.mock.calls[0]?.[8]).toMatchObject({ threadId: null });
  });
});

describe("build-review route exhaustion", () => {
  it("types exhaustion after every unbound candidate refuses admission", async () => {
    const route = decision();
    route.taskType = "build-review";
    route.fallbackChain = ["prov2-endpoint"];
    route.candidates.push({
      ...route.candidates[0]!, endpointId: "prov2-endpoint", providerId: "prov2", modelId: "model2",
    });
    mockProviderLookup.mockResolvedValueOnce({ providerId: "prov1", name: "Provider 1" } as never)
      .mockResolvedValueOnce({ providerId: "prov2", name: "Provider 2" } as never);
    mockCallProvider.mockRejectedValueOnce(new InferenceError("Authentication refused", "auth", "prov1", 401))
      .mockRejectedValueOnce(new InferenceError("Payment required", "billing", "prov2", 402));

    const failure = callWithFallbackChain(route, messages, "system", undefined, undefined, undefined,
      undefined, { traceId: "trace-build-review" }).catch((error: unknown) => error);
    await vi.runAllTimersAsync();

    expect(mockCallProvider).toHaveBeenCalledTimes(2);
    expect(recordRouteOutcome).toHaveBeenNthCalledWith(1, expect.objectContaining({
      traceId: "trace-build-review", providerId: "prov1", modelId: "model1", providerErrorCode: "auth",
    }));
    expect(recordRouteOutcome).toHaveBeenNthCalledWith(2, expect.objectContaining({
      traceId: "trace-build-review", providerId: "prov2", modelId: "model2", providerErrorCode: "billing",
    }));
    expect(await failure).toMatchObject({ providerDispatch: "not-started", candidateOutcomes: [
      { providerId: "prov1", modelId: "model1", refusalClass: "auth", providerDispatch: "not-started" },
      { providerId: "prov2", modelId: "model2", refusalClass: "billing", providerDispatch: "not-started" },
    ] });
  });

  it("keeps an earlier ambiguous attempt unknown even when the internal retry is refused", async () => {
    mockCallProvider.mockRejectedValueOnce(new InferenceError("server lost response", "transient", "prov1", 500))
      .mockRejectedValueOnce(new InferenceError("Authentication refused", "auth", "prov1", 401));
    const failure = callWithFallbackChain(decision(), messages, "system").catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(mockCallProvider).toHaveBeenCalledTimes(2);
    expect(await failure).toMatchObject({ providerDispatch: "unknown", candidateOutcomes: [
      { refusalClass: "transient", providerDispatch: "unknown" },
      { refusalClass: "auth", providerDispatch: "not-started" },
    ] });
  });

  it.each(["capacity", "allowance", "projection"] as const)(
    "keeps reconciliation exhaustion unknown after a %s-only second round", async refusalKind => {
      const route = { ...decision(), taskType: "build-review" };
      const candidateOutcomes: RouteCandidateOutcome[] = [];
      // Discovery can reconcile an ambiguous model-not-found hint, which is
      // not a typed HTTP refusal. The second round cannot erase that history.
      mockCallProvider.mockRejectedValueOnce(new InferenceError("candidate changed", "model_not_found", "prov1"));
      const projection = refusalKind === "projection" ? vi.spyOn(dispatchGuard, "tokenizedAttemptRefusal")
        .mockReturnValueOnce(null).mockReturnValueOnce("tokenized projection exceeds the transport boundary") : undefined;
      if (refusalKind === "capacity") mockCallProvider.mockRejectedValueOnce(new LocalProviderCapacityDeferredError("local-runner-busy"));
      if (refusalKind === "allowance") mockCallProvider.mockRejectedValueOnce(new AgentAllowanceExhaustedError({ agentId: "change-reviewer",
        budget: { status: "rejected", actualTokens: 101, limitTokens: 100, ratioPercent: 101, governedBy: "agent-cap" } }));
      const onReconciliation = vi.fn();
      const refusalClass = { capacity: "capacity", allowance: "daily-allowance-used", projection: dispatchGuard.PROJECTION_ROUTE_REFUSAL }[refusalKind];
      try {
        const error = await withProviderReconciliationRetry(() =>
          callWithFallbackChain(route, messages, "system", undefined, undefined, undefined, undefined, { candidateOutcomes }),
        onReconciliation).catch((failure: unknown) => failure);
        expect(onReconciliation).toHaveBeenCalledOnce();
        expect(mockCallProvider).toHaveBeenCalledTimes(refusalKind === "projection" ? 1 : 2);
        expect(error).toBeInstanceOf(RouteChainExhaustedError);
        expect(error).toMatchObject({ message: expect.stringContaining("All endpoints failed for build-review"),
          providerDispatch: "unknown", candidateOutcomes: [
            { refusalClass: "model_not_found", providerDispatch: "unknown" },
            { refusalClass, providerDispatch: "not-started" },
          ],
        });
      } finally { projection?.mockRestore(); }
    });

  it("does not certify a text-only CLI quota hint", async () => {
    mockCallProvider.mockRejectedValue(new InferenceError("CLI quota 429", "rate_limit", "prov1"));
    const failure = callWithFallbackChain(decision(), messages, "system").catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await failure).toMatchObject({ providerDispatch: "unknown", candidateOutcomes: [
      { refusalClass: "rate_limit", providerDispatch: "unknown" },
      { refusalClass: "rate_limit", providerDispatch: "unknown" },
    ] });
  });

  it("does not let a later HTTP refusal certify an unobserved adapter retry", async () => {
    mockCallProvider.mockRejectedValueOnce(Object.assign(new InferenceError("Authentication refused", "auth", "prov1", 401),
      { earlierAttemptMayHaveBeenAccepted: true }));
    await expect(callWithFallbackChain(decision(), messages, "system")).rejects.toMatchObject({
      providerDispatch: "unknown", candidateOutcomes: [{ refusalClass: "auth", providerDispatch: "unknown" }],
    });
  });

  it("does not count an allowance error name without the actual allowance refusal", async () => {
    mockCallProvider.mockRejectedValueOnce(Object.assign(new Error("unverified"), { name: "AgentAllowanceExhaustedError" }));
    await expect(callWithFallbackChain(decision(), messages, "system")).rejects.toMatchObject({
      providerDispatch: "unknown", candidateOutcomes: [{ refusalClass: "unclassified", providerDispatch: "unknown" }],
    });
  });

  it("stops without converting a native CLI uncertainty to a refusal", async () => {
    const uncertain = new NativeCliExecutionUncertainError("prov1");
    mockCallProvider.mockRejectedValueOnce(uncertain);
    await expect(callWithFallbackChain(decision(), messages, "system")).rejects.toBe(uncertain);
    expect(mockCallProvider).toHaveBeenCalledTimes(1);
  });
});

describe("bound synchronous review refusal proof", () => {
  const observer = () => ({
    review: { taskRunId: "run-1", taskNodeId: "review-1", requestDigest: "request", generation: "generation" },
    bindAttempt: vi.fn<import("./request-attempt-observer").ReviewAttemptObserver["bindAttempt"]>(async () => undefined),
    observeAttempt: vi.fn(async () => undefined),
  });

  it("types an exhausted native route when all bound candidates were refused before entry", async () => {
    const settlement = observer();
    vi.mocked(getEndpointRuntimeState).mockReturnValueOnce({ unavailable: true });
    await expect(callWithFallbackChain(decision(), messages, "system", undefined, undefined, undefined, undefined,
      { traceId: "bound-trace", semanticReviewSettlement: settlement })).rejects.toMatchObject({
      name: "RouteChainExhaustedError", providerDispatch: "not-started",
      candidateOutcomes: [{ providerId: "prov1", modelId: "model1", refusalClass: "route-unavailable", providerDispatch: "not-started" }],
    });
    expect(settlement.bindAttempt).toHaveBeenCalledWith(expect.objectContaining({ traceId: "bound-trace", taskNodeId: "review-1" }),
      { state: "not-dispatched", reason: "route-unavailable" });
    expect(mockCallProvider).not.toHaveBeenCalled();
  });

  it.each(["capacity", "allowance"] as const)("settles the bound attempt only for a typed %s admission gate", async kind => {
    const settlement = observer();
    const error = kind === "capacity" ? new LocalProviderCapacityDeferredError("local-runner-busy")
      : new AgentAllowanceExhaustedError({ agentId: "change-reviewer",
        budget: { status: "rejected", actualTokens: 101, limitTokens: 100, ratioPercent: 101, governedBy: "agent-cap" } });
    mockCallProvider.mockRejectedValueOnce(error);
    await expect(callWithFallbackChain(decision(), messages, "system", undefined, undefined, undefined, undefined,
      { traceId: "bound-trace", semanticReviewSettlement: settlement })).rejects.toBe(error);
    expect(settlement.bindAttempt).toHaveBeenCalledWith(expect.objectContaining({ taskNodeId: "review-1", traceId: "bound-trace" }),
      expect.objectContaining({ state: "unknown" }));
    expect(settlement.observeAttempt).toHaveBeenCalledWith(settlement.bindAttempt.mock.calls[0]?.[0],
      { state: "not-dispatched", reason: "pre-dispatch-refusal" });
    expect(mockCallProvider).toHaveBeenCalledOnce();
  });

  it.each([[401, "auth"], [402, "billing"], [429, "rate_limit"]] as const)(
    "keeps a bound HTTP %i response unknown without falling through", async (status, code) => {
      const settlement = observer();
      const route = decision();
      route.fallbackChain = ["prov2-endpoint"];
      route.candidates.push({ ...route.candidates[0]!, endpointId: "prov2-endpoint", providerId: "prov2", modelId: "model2" });
      const error = new InferenceError("No qualified non-effect receipt", code, "prov1", status);
      mockCallProvider.mockRejectedValueOnce(error);
      const result = callWithFallbackChain(route, messages, "system", undefined, undefined, undefined, undefined,
        { traceId: "bound-trace", semanticReviewSettlement: settlement }).catch((failure: unknown) => failure);
      await vi.runAllTimersAsync();
      expect(await result).toBe(error);
      expect(settlement.bindAttempt).toHaveBeenCalledOnce();
      expect(settlement.observeAttempt).not.toHaveBeenCalled();
      expect(mockCallProvider).toHaveBeenCalledOnce();
    });
});
