// BI-D95E97B1: production-path semantic review over a subscription CLI route.
//
// Drives the real review dispatcher, the real Workroom route resolver (its DB
// and forge reads injected), the real payload screen and mask, the real request
// contract, V2 pipeline and fallback chain, and captures the provider adapter
// boundary (`callProvider`). Every value is synthetic.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  callProvider: vi.fn(),
  loadEndpointManifests: vi.fn(),
  getLocalOnlyInference: vi.fn(),
  modelProviderFindUnique: vi.fn(),
  connectionFindUnique: vi.fn(),
}));

vi.mock("@dpf/db", () => ({
  prisma: new Proxy({
    modelProvider: { findUnique: mocks.modelProviderFindUnique },
    aiProviderConnection: { findUnique: mocks.connectionFindUnique, updateMany: vi.fn() },
    modelProfile: { updateMany: vi.fn(async () => ({ count: 0 })), update: vi.fn() },
    agentActionProposal: { findMany: vi.fn(async () => []) },
    executionRecipe: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? new Proxy({}, { get: (_t, op: string) => {
    throw new Error(`unmocked prisma.${key}.${op}`);
  } }) }),
}));
vi.mock("@/lib/ai-inference", async () => {
  const errors = await vi.importActual<typeof import("@/lib/routing/inference-error")>("@/lib/routing/inference-error");
  return { callProvider: mocks.callProvider, InferenceError: errors.InferenceError, logTokenUsage: vi.fn() };
});
vi.mock("@/lib/routing/loader", () => ({
  loadEndpointManifests: mocks.loadEndpointManifests,
  loadPolicyRules: vi.fn(async () => []),
  loadOverrides: vi.fn(async () => []),
  loadTaskRequirement: vi.fn(async () => null),
  invalidateRoutingLoaderCache: vi.fn(),
  persistRouteDecision: vi.fn(async () => "route-log"),
  persistFailedRouteDecision: vi.fn(),
  updateProviderSuitabilityReceipt: vi.fn(),
}));
vi.mock("@/lib/inference/local-only", () => ({
  getLocalOnlyInference: mocks.getLocalOnlyInference,
  getLocalOnlyInferenceFresh: mocks.getLocalOnlyInference,
}));
vi.mock("@/lib/golden-triangle/dispatch", () => ({ resolveDispatchPosture: vi.fn(async () => null) }));
vi.mock("@/lib/routing/provider-suitability/runtime", () => ({
  prepareProviderSuitabilityRuntime: vi.fn(async ({ contract }: { contract: unknown }) => ({ contract, suitability: null })),
  attachProviderSuitabilityReceipt: vi.fn(),
  applyObservedRouterEvidence: vi.fn(),
}));
vi.mock("@/lib/routing/activity-harness-approval-source", () => ({ loadApprovedActivityHarnessOverrides: vi.fn(async () => []) }));
vi.mock("@/lib/inference/routed-token-usage", () => ({
  persistRoutedTokenUsage: vi.fn(async () => undefined),
  persistAcceptedRoutedTokenUsage: vi.fn(async () => undefined),
  routedContextKey: vi.fn(() => null),
}));
vi.mock("@/lib/routing/route-outcome", () => ({ recordRouteOutcome: vi.fn(async () => undefined) }));
vi.mock("@/lib/routing/model-auth-eligibility", () => ({ isModelRefusalError: vi.fn(() => false), recordAuthEligibility: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai-provider-internals", () => ({ autoDiscoverAndProfile: vi.fn(async () => undefined), requestProviderCatalogRefresh: vi.fn(async () => undefined) }));
vi.mock("@/lib/routing/provider-capacity/snapshots", () => ({ loadProviderCapacitySnapshots: vi.fn(async () => new Map()) }));

import { makeEndpoint } from "@/lib/routing/__fixtures__/pipeline-v2-fixtures";
import { accountExecutionVersion } from "@/lib/routing/provider-account-candidates";
import { InferenceError, NoEligibleEndpointsError } from "@/lib/routing/inference-error";
import type { EndpointManifest } from "@/lib/routing/types";
import { dispatchRoutedSemanticReview } from "./routed-semantic-review";
import { resolveSemanticReviewRoute, type ServerReadReviewArtifact } from "./semantic-review-source-sensitivity";
import { semanticReviewEligibilityBlocked, isSemanticReviewCapacityReason } from "./semantic-review-recovery-policy";

const PROTECTED = "reviewer.synthetic@example.test";
const DIFF = [
  "diff --git a/apps/web/lib/example.ts b/apps/web/lib/example.ts",
  "--- a/apps/web/lib/example.ts",
  "+++ b/apps/web/lib/example.ts",
  "@@ -1 +1 @@",
  "-export const answer = 41;",
  "+export const answer = 42;",
].join("\n");
const TREE = { base: "a".repeat(40), head: "b".repeat(40) };
const serverRead: ServerReadReviewArtifact = {
  artifact: DIFF, baseSha: "1".repeat(40), headSha: "2".repeat(40),
  baseTreeHash: TREE.base, headTreeHash: TREE.head,
};
const PROMPT = `Review this committed change.\n\n${DIFF}\n\nBRIEF:\nThe change owner can be reached at ${PROTECTED} for questions.`;
const PASS = JSON.stringify({ decision: "pass", issues: [], summary: "Synthetic review passed.",
  failureAnalysisReview: { adequate: true, rationale: "Synthetic failure analysis is adequate for this change." } });

type Room = { scopeClaims: unknown; backlogItemId: string | null; repositoryFullName: string | null;
  capsuleId?: string; archivedAt?: Date | null; requestedByPrincipalId?: string | null; createdByPrincipalId?: string | null };
const PUBLIC_ROOM: Room = { scopeClaims: [], backlogItemId: "BI-SYNTHETIC", repositoryFullName: "synthetic-org/synthetic-repo",
  capsuleId: "WC-SYNTHETIC", archivedAt: null, requestedByPrincipalId: "PRN-SYNTHETIC-OWNER", createdByPrincipalId: "PRN-SYNTHETIC-CREATOR" };

function routeFor(room: Room | null, ceiling = "public") {
  return (capsuleId: string | undefined, read?: ServerReadReviewArtifact) => resolveSemanticReviewRoute(capsuleId, {
    readRoom: async () => room,
    ceiling: async () => ceiling,
    visibility: async () => "public",
    servedTree: async (_repo, sha) => sha === serverRead.baseSha ? TREE.base : sha === serverRead.headSha ? TREE.head : null,
  }, read);
}

type Account = { connectionId: string; providerId: string; status: string; authMethod: string; executionChannel: string;
  credentialEntryId: string; credentialEntry: { status: string; updatedAt: Date }; accessibleModelIds: string[];
  modelsVerifiedAt: Date; evidenceStatus: string; accountClass: string; supplierContractId: null; lastReviewedAt: null; updatedAt: Date };
const accounts = new Map<string, Account>();
function account(connectionId: string, providerId: string, modelId: string, authMethod: string, executionChannel: string): Account {
  const row: Account = { connectionId, providerId, status: "active", authMethod, executionChannel, credentialEntryId: `cred-${connectionId}`,
    credentialEntry: { status: "ok", updatedAt: new Date(0) }, accessibleModelIds: [modelId], modelsVerifiedAt: new Date(0),
    evidenceStatus: "operator-attested", accountClass: "regular", supplierContractId: null, lastReviewedAt: null, updatedAt: new Date(0) };
  accounts.set(connectionId, row);
  return row;
}
function cloudEndpoint(id: string, providerId: string, modelId: string, authMethod: string, executionChannel: string,
  extra: Partial<EndpointManifest> = {}): EndpointManifest {
  const row = account(`conn-${id}`, providerId, modelId, authMethod, executionChannel);
  return makeEndpoint({ id, providerId, modelId, name: id, providerConnectionId: row.connectionId,
    providerConnectionVersion: accountExecutionVersion(row as never), accountAuthMethod: authMethod, executionChannel,
    sensitivityClearance: ["public", "internal", "development"], supportsStreaming: false,
    reasoning: 95, codegen: 95, toolFidelity: 95, instructionFollowing: 95, structuredOutput: 95, conversational: 95, contextRetention: 95,
    maxContextTokens: 400_000, maxOutputTokens: 64_000, ...extra });
}
const subscription = () => cloudEndpoint("subscription-cli", "anthropic-sub", "synthetic-sub-model", "oauth2_authorization_code", "subscription-cli",
  { costPerOutputMToken: 5 });
// Cheaper on paper, so a projection floor, not ranking, must exclude it.
const directApi = () => cloudEndpoint("direct-api", "anthropic", "synthetic-api-model", "api_key", "direct-api",
  { costPerOutputMToken: 0.5, pricing: { inputPerMToken: 0.1, outputPerMToken: 0.5 } as never });
// OAuth subscription account served over the HTTP `responses` adapter: labelled
// subscription-cli by the default connection, but not a CLI transport.
const chatgptHttp = () => cloudEndpoint("chatgpt-http", "chatgpt", "synthetic-chatgpt-model", "oauth2_authorization_code", "subscription-cli",
  { costPerOutputMToken: 0.1, pricing: { inputPerMToken: 0.01, outputPerMToken: 0.1 } as never });
const local = () => makeEndpoint({ id: "local-runtime", providerId: "local", modelId: "synthetic-local-model", name: "local",
  providerTier: "bundled", sensitivityClearance: ["public", "internal", "development", "confidential", "restricted"],
  supportsStreaming: false, maxContextTokens: 400_000, maxOutputTokens: 64_000, costPerOutputMToken: 0 });

const context = { strategyProfile: "high-assurance", reviewerId: "change-reviewer", specialistIds: [],
  surface: "external", capsuleId: "WC-SYNTHETIC", serverRead } as const;
const noCraft = { } as never;

function wire(): string {
  return JSON.stringify(mocks.callProvider.mock.calls.map(call => call.slice(0, 5)));
}

beforeEach(() => {
  vi.clearAllMocks();
  accounts.clear();
  mocks.getLocalOnlyInference.mockResolvedValue(false);
  mocks.modelProviderFindUnique.mockImplementation(async ({ where }: { where: { providerId: string } }) =>
    ({ providerId: where.providerId, name: where.providerId, authMethod: "oauth2_authorization_code" }));
  mocks.connectionFindUnique.mockImplementation(async ({ where }: { where: { connectionId: string } }) => accounts.get(where.connectionId) ?? null);
  mocks.callProvider.mockImplementation(async (providerId: string, modelId: string) => ({
    content: PASS, toolCalls: [], inputTokens: 10, outputTokens: 10, inferenceMs: 5, providerId, modelId,
  }));
});

describe("production-path review on a subscription CLI route (BI-D95E97B1)", () => {
  it("AC-1: sends only allowed text and placeholders to the subscription CLI adapter and returns the normal review result", async () => {
    mocks.loadEndpointManifests.mockResolvedValue([subscription(), directApi(), local()]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await dispatchRoutedSemanticReview(PROMPT, { ...context, specialistIds: [] }, undefined, noCraft, routeFor(PUBLIC_ROOM));
    const logged = JSON.stringify(log.mock.calls);
    log.mockRestore();

    expect(result).toMatchObject({ decision: "pass", issues: [] });
    expect(mocks.callProvider).toHaveBeenCalledTimes(1);
    expect(mocks.callProvider.mock.calls[0]![0]).toBe("anthropic-sub");
    // The plan the adapter receives is a CLI transport, not an HTTP adapter.
    const attemptPlan = mocks.callProvider.mock.calls[0]![5] as { executionAdapter?: unknown } | undefined;
    expect(attemptPlan?.executionAdapter).toBe("claude-cli");
    // No post-screen additions ride a projection.
    expect(mocks.callProvider.mock.calls[0]![8]).toMatchObject({ projected: true });
    const sent = wire();
    expect(sent).not.toContain(PROTECTED);
    expect(sent).toContain("export const answer = 42;");
    expect(sent).toMatch(/BRIEF:\\nThe change owner can be reached at \S+ for questions\./);
    expect(logged).not.toContain(PROTECTED);
  });

  it("AC-3: never selects or falls back to a direct-API account; with no subscription route the work is held before dispatch", async () => {
    mocks.loadEndpointManifests.mockResolvedValue([directApi()]);
    const result = await dispatchRoutedSemanticReview(PROMPT, { ...context }, undefined, noCraft, routeFor(PUBLIC_ROOM));
    expect(mocks.callProvider).not.toHaveBeenCalled();
    expect(result).toMatchObject({ decision: "inconclusive", inconclusiveReason: "review-endpoint-ineligible",
      routingEligibility: [expect.objectContaining({ exclusions: [{ bucket: "projection-route", count: 1 }] })] });
  });

  it("AC-3: an OAuth subscription account on an HTTP adapter never carries the projection", async () => {
    mocks.loadEndpointManifests.mockResolvedValue([chatgptHttp(), subscription(), directApi()]);
    await dispatchRoutedSemanticReview(PROMPT, { ...context }, undefined, noCraft, routeFor(PUBLIC_ROOM));
    expect(mocks.callProvider.mock.calls.map(call => call[0])).toEqual(["anthropic-sub"]);
    mocks.callProvider.mockClear();
    mocks.loadEndpointManifests.mockResolvedValue([chatgptHttp()]);
    const held = await dispatchRoutedSemanticReview(PROMPT, { ...context }, undefined, noCraft, routeFor(PUBLIC_ROOM));
    expect(mocks.callProvider).not.toHaveBeenCalled();
    expect(held).toMatchObject({ inconclusiveReason: "review-endpoint-ineligible",
      routingEligibility: [expect.objectContaining({ exclusions: [{ bucket: "projection-route", count: 1 }] })] });
  });

  it("AC-3: a plan that swaps the subscription CLI for an HTTP adapter is refused before the attempt", async () => {
    mocks.loadEndpointManifests.mockResolvedValue([subscription()]);
    const fallback = await vi.importActual<typeof import("@/lib/routing/fallback")>("@/lib/routing/fallback");
    const routed = await import("@/lib/inference/routed-inference");
    // Capture the real routed decision, then replay it with an HTTP plan.
    let captured: Parameters<typeof fallback.callWithFallbackChain> | null = null;
    const spy = vi.spyOn(await import("@/lib/routing/fallback"), "callWithFallbackChain")
      .mockImplementation(async (...args) => { captured = args; throw new Error("captured"); });
    await routed.routeAndCall([{ role: "user", content: PROMPT }], "", "development", {
      taskType: "build-review", requiresStreaming: false, responseRehydration: (await routeFor(PUBLIC_ROOM)("WC-SYNTHETIC", serverRead)).projection,
      sourceCodeProvenance: (await routeFor(PUBLIC_ROOM)("WC-SYNTHETIC", serverRead)).sourceCodeProvenance,
    }).catch(() => null);
    spy.mockRestore();
    expect(captured).not.toBeNull();
    const [decision, messages, systemPrompt, tools, plan, ...rest] = captured!;
    expect(decision.inferenceDataScreenReceipt?.transformation).toBe("tokenized");
    const refusal = await fallback.callWithFallbackChain(decision, messages, systemPrompt, tools,
      { ...(plan ?? {}), executionAdapter: "chat" } as never, ...rest).catch((error: unknown) => error);
    expect(mocks.callProvider).not.toHaveBeenCalled();
    // A typed, proven-not-dispatched hold, not a provider failure.
    expect(refusal).toBeInstanceOf(NoEligibleEndpointsError);
    expect(refusal).toMatchObject({ providerDispatch: "not-started", chainDispatchFree: true,
      eligibility: { exclusions: [{ bucket: "projection-route", count: 1 }] } });
  });

  it("AC-3: a failed subscription attempt does not fall back to a direct-API account", async () => {
    mocks.loadEndpointManifests.mockResolvedValue([subscription(), directApi()]);
    mocks.callProvider.mockRejectedValue(new InferenceError("synthetic outage", "provider_error", "anthropic-sub", 500));
    await dispatchRoutedSemanticReview(PROMPT, { ...context }, undefined, noCraft, routeFor(PUBLIC_ROOM));
    expect(mocks.callProvider.mock.calls.map(call => call[0])).not.toContain("anthropic");
  });

  it.each([
    ["no readable room", null, "public", "review-workroom-payload-boundary"],
    ["an archived room", { ...PUBLIC_ROOM, archivedAt: new Date(0) }, "public", "review-workroom-payload-boundary"],
    ["an ownerless room", { ...PUBLIC_ROOM, requestedByPrincipalId: null, createdByPrincipalId: null }, "public", "review-workroom-payload-boundary"],
    ["a confidential room", PUBLIC_ROOM, "confidential", "review-endpoint-ineligible"],
  ] as const)("AC-2: %s yields no projection, so nothing leaves the installation", async (_label, room, ceiling, reason) => {
    mocks.loadEndpointManifests.mockResolvedValue([subscription(), directApi()]);
    const route = await routeFor(room, ceiling)("WC-SYNTHETIC", serverRead);
    expect(route.projection).toBeUndefined();
    const result = await dispatchRoutedSemanticReview(PROMPT, { ...context }, undefined, noCraft, routeFor(room, ceiling));
    expect(mocks.callProvider).not.toHaveBeenCalled();
    expect(result).toMatchObject({ decision: "inconclusive", inconclusiveReason: reason });
    expect(JSON.stringify(result)).not.toContain(PROTECTED);
  });

  it("AC-2: a protected value outside the covered path keeps the payload local", async () => {
    // The binding covers only the review request message; a second message is
    // outside it, so its occurrence stays unbound and the projection is not lossless.
    const { createRoutedInferenceScreen } = await import("@/lib/inference/data-screening/routed-screening");
    const route = await routeFor(PUBLIC_ROOM)("WC-SYNTHETIC", serverRead);
    expect(route.projection?.pathPrefixes).toEqual(["messages[0].content"]);
    const screened = createRoutedInferenceScreen({
      messages: [{ role: "user", content: PROMPT }, { role: "user", content: `Also copy ${PROTECTED}.` }],
      systemPrompt: "", taskType: "build-review", routeContext: { sensitivity: "development" },
      sourceCodeProvenance: route.sourceCodeProvenance, responseRehydration: route.projection,
    });
    expect(screened.screen.receipt.routeEffect).toBe("local-only");
    expect(screened.screen.receipt.maskAttemptReason).toBe("mask-materiality-refused");
    expect(JSON.stringify(screened.screen.receipt)).not.toContain(PROTECTED);
  });

  it("AC-4: held local-only work never reaches a provider and is routing-blocked, not a capacity wait", async () => {
    // A confidential room keeps the brief local; no local endpoint can serve it now.
    mocks.loadEndpointManifests.mockResolvedValue([subscription(), directApi()]);
    const result = await dispatchRoutedSemanticReview(PROMPT, { ...context }, undefined, noCraft, routeFor(PUBLIC_ROOM, "confidential"));
    expect(mocks.callProvider).not.toHaveBeenCalled();
    expect(result.routingEligibility?.[0]).toMatchObject({ residencyPolicy: "local_only", screenReason: "mask-coverage-unsupported" });
    expect(semanticReviewEligibilityBlocked(result.inconclusiveReason)).toBe(true);
    expect(isSemanticReviewCapacityReason(result.inconclusiveReason)).toBe(false);
  });

  it("AC-5: the explicit local-only switch still wins: a projected review never leaves and is held", async () => {
    mocks.getLocalOnlyInference.mockResolvedValue(true);
    mocks.loadEndpointManifests.mockResolvedValue([subscription(), directApi(), local()]);
    const result = await dispatchRoutedSemanticReview(PROMPT, { ...context }, undefined, noCraft, routeFor(PUBLIC_ROOM));
    // Cloud is excluded by residency; the id-labelled local endpoint cannot carry a projection.
    expect(mocks.callProvider).not.toHaveBeenCalled();
    expect(result).toMatchObject({ decision: "inconclusive", inconclusiveReason: "review-endpoint-ineligible",
      routingEligibility: [expect.objectContaining({ residencyPolicy: "local_only" })] });
  });
});
