import { beforeEach, describe, expect, it, vi } from "vitest";
import { createResponseProducer } from "./response-producer";
import { GovernedInferenceDeadlineError } from "./governed-inference-deadline";
import type { RouteDecision } from "./types";
const mocks = vi.hoisted(() => ({ call: vi.fn(), disable: vi.fn(), updateAccount: vi.fn(), updateProfile: vi.fn(), refresh: vi.fn(), bearer: vi.fn(), markUnavailable: vi.fn(), learn: vi.fn().mockResolvedValue({ changed: true }), readAccount: vi.fn(), health: vi.fn(() => ({ unavailable: false })), disableAccount: vi.fn(async () => ({ disabled: true })) }));
vi.mock("./model-auth-eligibility", async (importOriginal) => ({ ...await importOriginal<typeof import("./model-auth-eligibility")>(), recordAuthEligibility: mocks.learn }));
vi.mock("@dpf/db", () => ({ prisma: {
  modelProvider: { findUnique: vi.fn(async () => ({ providerId: "openai", name: "OpenAI", authMethod: "api_key" })) },
  aiProviderConnection: { findUnique: mocks.readAccount, updateMany: mocks.updateAccount },
  modelProfile: { updateMany: mocks.updateProfile },
} }));
vi.mock("@/lib/ai-inference", () => {
  class InferenceError extends Error { constructor(message: string, public code: string, public providerId: string) { super(message); } }
  return { callProvider: mocks.call, InferenceError };
});
vi.mock("./provider-auto-disable", () => ({ autoDisableProvider: mocks.disable }));
vi.mock("./provider-account-auto-disable", () => ({ autoDisableProviderAccount: mocks.disableAccount }));
vi.mock("./rate-tracker", () => ({ recordRequest: vi.fn(), learnFromRateLimitResponse: vi.fn(), extractRetryAfterMs: vi.fn(), markEndpointUnavailable: mocks.markUnavailable, clearEndpointUnavailable: vi.fn(), getEndpointRuntimeState: mocks.health }));
vi.mock("./rate-recovery", () => ({ scheduleRecovery: vi.fn() }));
vi.mock("./loader", () => ({ invalidateRoutingLoaderCache: vi.fn() }));
vi.mock("./route-outcome", () => ({ recordRouteOutcome: vi.fn(async () => {}) }));
vi.mock("@/lib/ai-provider-internals", () => ({ autoDiscoverAndProfile: vi.fn(async () => {}), requestProviderCatalogRefresh: vi.fn(async () => {}), getProviderBearerToken: mocks.bearer }));
vi.mock("@/lib/provider-oauth", () => ({ refreshOAuthToken: mocks.refresh }));
import { InferenceError } from "@/lib/ai-inference";
import { callWithFallbackChain } from "./fallback";
import { accountExecutionVersion, ProviderAccountSelectionChangedError } from "./provider-account-candidates";
import { NativeCliExecutionUncertainError } from "./cli-owned-runner";
function account(connectionId: string) {
  return { connectionId, providerId: "openai", status: "active", authMethod: "api-key", executionChannel: "direct-api", accessibleModelIds: ["model"], modelsVerifiedAt: new Date("2026-10-14T00:00:00Z"), credentialEntryId: "owned", credentialEntry: { status: "ok" }, evidenceStatus: "unreviewed" };
}
function decision(): RouteDecision {
  const candidates = ["account-a", "account-b"].map((providerConnectionId, i) => ({ endpointId: `endpoint-${i}`, providerId: "openai", modelId: "model", providerConnectionId, providerConnectionVersion: accountExecutionVersion(account(providerConnectionId)), accountAuthMethod: "api_key", executionChannel: "direct-api", endpointName: "Model", fitnessScore: 1, dimensionScores: {}, costPerOutputMToken: null, excluded: false }));
  return { selectedEndpoint: "endpoint-0", selectedModelId: "model", reason: "test", fitnessScore: 1, fallbackChain: ["endpoint-1"], candidates, excludedCount: 0, excludedReasons: [], policyRulesApplied: [], taskType: "test", sensitivity: "public", timestamp: new Date() };
}
beforeEach(() => { vi.clearAllMocks(); mocks.readAccount.mockImplementation(async ({ where }) => account(where.connectionId)); mocks.call.mockResolvedValue({ content: "Completed", inputTokens: 1, outputTokens: 1, inferenceMs: 1 }); mocks.updateAccount.mockResolvedValue({ count: 1 }); mocks.updateProfile.mockResolvedValue({ count: 1 }); mocks.disable.mockResolvedValue({ attempt: 0 }); });
describe("fallback account isolation", () => {
  it("scopes pre-inference token exchange failures to their account instead of the shared provider", async () => {
    mocks.call.mockRejectedValueOnce(Object.assign(new InferenceError("Token exchange unavailable", "network", "openai"), { tokenExchangeConnectionId: "account-a" }));
    await expect(callWithFallbackChain(decision(), [], "")).resolves.toMatchObject({ providerConnectionId: "account-b" });
    expect(mocks.markUnavailable).toHaveBeenCalledWith("openai:account:account-a", "model", expect.any(String), expect.any(Number), expect.any(String));
    expect(mocks.updateAccount).not.toHaveBeenCalled();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    expect(mocks.disable).not.toHaveBeenCalled();
  });
  it("uses guarded forced renewal and preserves account configuration when renewal is temporarily unavailable", async () => {
    const routed = decision();
    for (const candidate of routed.candidates) {
      candidate.accountAuthMethod = "oauth2_authorization_code";
      candidate.providerConnectionVersion = accountExecutionVersion({ ...account(candidate.providerConnectionId!), authMethod: "oauth" });
    }
    mocks.readAccount.mockImplementation(async ({ where }) => ({ ...account(where.connectionId), authMethod: "oauth" }));
    mocks.call.mockRejectedValueOnce(new InferenceError("Token expired", "auth", "openai"));
    mocks.bearer.mockRejectedValueOnce(new InferenceError("Renewal temporarily unavailable", "transient", "openai"));
    mocks.refresh.mockResolvedValue({ error: "Legacy renewal must not run" });
    await expect(callWithFallbackChain(routed, [], "")).resolves.toMatchObject({ providerConnectionId: "account-b" });
    expect(mocks.bearer).toHaveBeenCalledWith("openai", "account-a", routed.candidates[0]!.providerConnectionVersion, { forceRefresh: true });
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.updateAccount).not.toHaveBeenCalled();
    expect(mocks.disable).not.toHaveBeenCalled();
  });
  it("replays full messages instead of transferring unbound provider response state to another account", async () => {
    const messages = [{ role: "user" as const, content: "Continue the saved task" }];
    await callWithFallbackChain(decision(), messages, "", undefined, undefined, "foreign-response");
    expect(mocks.call.mock.calls[0]![6]).toBeUndefined();
    expect(mocks.call.mock.calls[0]![2]).toEqual(messages);
  });
  it("reuses provider response state only with its proven originating account", async () => {
    await callWithFallbackChain(decision(), [], "", undefined, undefined, "owned-response", undefined, { previousResponseProviderConnectionId: "account-a" });
    expect(mocks.call.mock.calls[0]![6]).toBe("owned-response");
  });
  it("rebuilds after all account selections drift without recording an authentication failure", async () => {
    mocks.readAccount.mockImplementation(async ({ where }) => ({ ...account(where.connectionId), credentialEntryId: "replacement" }));
    await expect(callWithFallbackChain(decision(), [], "")).rejects.toBeInstanceOf(ProviderAccountSelectionChangedError);
    expect(mocks.call).not.toHaveBeenCalled();
    expect(mocks.updateAccount).not.toHaveBeenCalled();
  });
  it("stops fallback after an uncertain native operation so tool effects cannot be replayed", async () => {
    mocks.call.mockRejectedValueOnce(new NativeCliExecutionUncertainError("codex"));
    await expect(callWithFallbackChain(decision(), [], "")).rejects.toBeInstanceOf(NativeCliExecutionUncertainError);
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(mocks.updateAccount).not.toHaveBeenCalled();
  });
  it("refuses a stale account selection after credential replacement before calling the provider", async () => {
    mocks.readAccount.mockResolvedValueOnce({ ...account("account-a"), credentialEntryId: "replacement" });
    await callWithFallbackChain(decision(), [], "");
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(mocks.call.mock.calls[0]![5]).toMatchObject({ providerConnectionId: "account-b" });
  });
  it("tries a healthy sibling after account authentication fails without disabling the provider", async () => {
    mocks.call.mockRejectedValueOnce(new InferenceError("Account authentication failed", "auth", "openai"));
    await callWithFallbackChain(decision(), [], "");
    expect(mocks.call).toHaveBeenCalledTimes(2);
    expect(mocks.call.mock.calls[0]![5]).toMatchObject({ providerConnectionId: "account-a" });
    expect(mocks.call.mock.calls[1]![5]).toMatchObject({ providerConnectionId: "account-b" });
    expect(mocks.disable).not.toHaveBeenCalled();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });
  it("binds an authentication failure write to the credential that actually failed", async () => {
    mocks.call.mockRejectedValueOnce(new InferenceError("Expired authentication", "auth", "openai"));
    await callWithFallbackChain(decision(), [], "");
    // BI-0ADD46C3: through the recovering account disable, never a bare status write.
    expect(mocks.disableAccount).toHaveBeenCalledWith(expect.objectContaining({
      providerId: "openai", connectionId: "account-a", credentialEntryId: "owned", cause: "auth", source: "fallback-chain",
    }));
    expect(mocks.updateAccount).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: "unconfigured" } }));
  });
  it("switches off a billing-refused account through recovery, and keeps routing to its sibling (BI-0ADD46C3)", async () => {
    mocks.call.mockRejectedValueOnce(new InferenceError("Payment required", "billing", "openai"));
    await callWithFallbackChain(decision(), [], "");
    expect(mocks.call.mock.calls[1]![5]).toMatchObject({ providerConnectionId: "account-b" });
    expect(mocks.disableAccount).toHaveBeenCalledWith(expect.objectContaining({ connectionId: "account-a", cause: "billing", source: "fallback-chain" }));
    expect(mocks.updateAccount).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: "unconfigured" } }));
    expect(mocks.disable).not.toHaveBeenCalled();
  });
  it("removes refused access only from the selected account and preserves the shared model", async () => {
    mocks.call.mockRejectedValueOnce(new InferenceError("Model is unavailable to this account", "model_not_found", "openai"));
    await callWithFallbackChain(decision(), [], "");
    expect(mocks.call).toHaveBeenCalledTimes(2);
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    expect(mocks.updateAccount).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ connectionId: "account-a", providerId: "openai", credentialEntryId: "owned" }),
      data: { accessibleModelIds: [] },
    }));
  });
  it("does not turn an account-specific model refusal into a shared authentication rule", async () => {
    mocks.call.mockRejectedValueOnce(new InferenceError("Model is not supported when using this account", "model_not_found", "openai"));
    await callWithFallbackChain(decision(), [], "");
    expect(mocks.learn).not.toHaveBeenCalled();
    expect(mocks.call).toHaveBeenCalledTimes(2);
  });
});

describe("BI-346EF529 request-bound review dispatch", () => {
  const review = { taskRunId: "TR-REVIEW", taskNodeId: "TN-REVIEW",
    requestDigest: "a".repeat(64), generation: "generation-1" };
  const route = () => ({ ...decision(), fallbackChain: [] });
  it("awaits the exact durable binding before the first provider effect", async () => {
    let binding: unknown;
    const bindAttempt = vi.fn(async (attempt: unknown) => {
      await Promise.resolve();
      binding = attempt;
    });
    let bindingAtEffect: unknown;
    mocks.call.mockImplementationOnce(async (...args) => {
      bindingAtEffect = binding;
      const responseProducer = createResponseProducer({ attemptId: args[8].boundReviewAttemptId,
        providerId: "openai", modelId: "model", content: "completed" });
      return { content: "completed", responseProducer, responseId: "upstream-response-1", inputTokens: 1, outputTokens: 1, inferenceMs: 1 };
    });
    const observeAttempt = vi.fn(async () => {});
    await callWithFallbackChain(route(), [], "system", undefined, undefined, undefined, undefined,
      { traceId: "review-trace", semanticReviewSettlement: { review, bindAttempt, observeAttempt } });
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(bindingAtEffect).toMatchObject({ ...review, traceId: "review-trace", providerId: "openai",
      providerConnectionId: "account-a", modelId: "model" });
    expect(observeAttempt).toHaveBeenCalledWith(bindingAtEffect, { state: "completed", responseId: "upstream-response-1" });
  });

  it("makes no provider call when critical binding fails", async () => {
    const bindAttempt = vi.fn().mockRejectedValue(new Error("binding-store-unavailable"));
    await expect(callWithFallbackChain(route(), [], "system", undefined, undefined, undefined, undefined,
      { traceId: "review-trace", semanticReviewSettlement: { review, bindAttempt } })).rejects.toThrow("binding-store-unavailable");
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it("records a known unavailable route as not-dispatched", async () => {
    mocks.health.mockReturnValueOnce({ unavailable: true });
    const bindAttempt = vi.fn(async () => {});
    await expect(callWithFallbackChain(route(), [], "system", undefined, undefined, undefined, undefined,
      { traceId: "review-trace", semanticReviewSettlement: { review, bindAttempt } })).rejects.toThrow();
    expect(bindAttempt).toHaveBeenCalledWith(expect.objectContaining({ providerConnectionId: "account-a" }),
      { state: "not-dispatched", reason: "route-unavailable" });
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it("does not enter fallback when a socket closes without proof", async () => {
    mocks.call.mockRejectedValueOnce(new Error("closed socket"));
    const bindAttempt = vi.fn(async () => {});
    const observeAttempt = vi.fn(async () => {});
    await expect(callWithFallbackChain(decision(), [], "system", undefined, undefined, undefined, undefined,
      { traceId: "review-trace", semanticReviewSettlement: { review, bindAttempt, observeAttempt } })).rejects.toThrow("closed socket");
    expect(bindAttempt).toHaveBeenCalledWith(expect.objectContaining({ providerConnectionId: "account-a" }),
      { state: "unknown", reason: "provider-observation-unavailable" });
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(observeAttempt).not.toHaveBeenCalled();
  });
});

describe("bound review completion and interrupted delivery", () => {
  function sink() {
    const review = { taskRunId: "task", taskNodeId: "node", requestDigest: "a".repeat(64), generation: "g" };
    const bindAttempt = vi.fn(async () => {});
    const observeAttempt = vi.fn(async () => {});
    const dispatch = (signal?: AbortSignal) => callWithFallbackChain(decision(), [], "system",
      undefined, undefined, undefined, undefined,
      { traceId: "trace", semanticReviewSettlement: { review, bindAttempt, observeAttempt } }, undefined, signal);
    return { bindAttempt, observeAttempt, dispatch };
  }

  it.each([
    ["truncated", { content: "partial", truncated: true }],
    ["empty", { content: "" }],
    ["producer-unverified", { content: "unverified" }],
  ])("settles returned %s output without making it usable as a verdict", async (kind, output) => {
    const { observeAttempt, dispatch } = sink();
    mocks.call.mockResolvedValueOnce(output);
    const response = await dispatch();
    const id = mocks.call.mock.calls[0]![8].boundReviewAttemptId;
    expect(response.truncated).toBe(true);
    expect(observeAttempt).toHaveBeenCalledWith(expect.objectContaining({ attemptId: id }),
      { state: "completed", responseId: id, kind });
  });

  it("records early caller abort as not-dispatched", async () => {
    const controller = new AbortController();
    const { bindAttempt, observeAttempt, dispatch } = sink();
    bindAttempt.mockImplementationOnce(async () => controller.abort(new Error("early abort")));
    await expect(dispatch(controller.signal)).rejects.toThrow("early abort");
    expect(observeAttempt).toHaveBeenCalledWith(expect.anything(), { state: "not-dispatched", reason: "pre-dispatch-refusal" });
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it.each([
    ["timeout", new GovernedInferenceDeadlineError("deadline-exhausted")],
    ["client-only-abort", new Error("client aborted")],
  ])("records %s after dispatch without inferring cancellation", async (reason, error) => {
    const controller = new AbortController();
    const { observeAttempt, dispatch } = sink();
    mocks.call.mockImplementationOnce(async () => { controller.abort(error); throw error; });
    await expect(dispatch(controller.signal)).rejects.toThrow(error.message);
    expect(observeAttempt).toHaveBeenCalledWith(expect.anything(), { state: "unknown", reason });
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });

  it("writes a late response once without starting a fallback after caller abort", async () => {
    const controller = new AbortController();
    const { bindAttempt, observeAttempt, dispatch } = sink();
    mocks.call.mockImplementationOnce(async (...args) => {
      controller.abort();
      await Promise.resolve();
      return { content: "late", responseId: "late-id",
        responseProducer: createResponseProducer({ attemptId: args[8].boundReviewAttemptId, providerId: "openai", modelId: "model", content: "late" }) };
    });
    await dispatch(controller.signal);
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(bindAttempt).toHaveBeenCalledTimes(1);
    expect(observeAttempt).toHaveBeenCalledExactlyOnceWith(expect.anything(), { state: "completed", responseId: "late-id" });
  });

  it("already has durable UNKNOWN evidence at the dispatch boundary before a lost executor can report", async () => {
    const { bindAttempt, observeAttempt, dispatch } = sink();
    mocks.call.mockImplementationOnce(async () => {
      expect(bindAttempt).toHaveBeenCalledWith(expect.anything(), { state: "unknown", reason: "provider-observation-unavailable" });
      throw new Error("simulated process lost after send");
    });
    await expect(dispatch()).rejects.toThrow("process lost");
    expect(observeAttempt).not.toHaveBeenCalled();
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
});
