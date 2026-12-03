import { randomUUID } from "node:crypto";
import { systemPromptWithInvestmentGuidance } from "./investment-guidance-prompt";
import { createResponseProducer, type ResponseProducer } from "../routing/response-producer";
// apps/web/lib/ai-inference.ts
// Shared inference module — plain server-only module (NOT "use server").
// Server actions in actions/*.ts can import from here freely.

import { prisma } from "@dpf/db";
import { transferLocalNativeContinuation } from "../routing/local-native-continuation";
import { getLocalThinkingBudgetEvidence } from "./dmr-runtime-config";
import { getOllamaBaseUrl } from "./ollama-url";
import { providerWorkspaceHeaders } from "./provider-workspace";
import { computeTokenCost, computeComputeCost } from "@/lib/ai-provider-types";
import {
  aiInferenceDuration,
  aiInferenceTokens,
  aiInferenceErrors,
  aiInferenceCostUsd,
  aiCacheCreationTokens,
  aiCacheReadTokens,
} from "@/lib/metrics";
import {
  getDecryptedCredential,
  getProviderExtraHeaders,
  getProviderBearerToken,
  isAnthropicProvider,
  ANTHROPIC_OAUTH_BETA_HEADERS,
} from "@/lib/ai-provider-internals";
import type { RoutedExecutionPlan } from "../routing/recipe-types";
import type { ChatMessage, ToolCallEntry } from "../routing/chat-message-types";
import { readEnabledRoutingProvider } from "./provider-routing-admission";
import { resolveDefaultExecutionAdapter } from "../routing/execution-plan";
import { getExecutionAdapter } from "../routing/execution-adapter-registry";
import { resolveExecutionAdapter } from "../routing/resolve-execution-adapter";
import {
  parseExecutionAdapterSelector,
  type ExecutionAdapterSelector,
} from "../routing/execution-adapter-types";
import { applyRequiredToolChoiceGuard } from "./terminal-writer-dispatch-guard";
import { writeAdapterTelemetry } from "../routing/adapter-telemetry-writer";
import { getCliPoolStatus } from "../routing/cli-pool-status";
import {
  clearProviderCapacityStatus,
  capacityAccountIdentity,
  recordProviderCapacityStatus,
} from "../routing/provider-capacity/store";
import { chatAdapter } from "../routing/chat-adapter";
import { responsesAdapter } from "../routing/responses-adapter";
import { reassessmentMessagesAdapter } from "../routing/reassessment-messages-adapter";
import "../routing/image-gen-adapter"; // EP-INF-009c: registers "image_gen" adapter
import "../routing/embedding-adapter"; // EP-INF-009c: registers "embedding" adapter
import "../routing/transcription-adapter"; // EP-INF-009c: registers "transcription" adapter
import "../routing/async-adapter"; // EP-INF-009d: registers "async" adapter
import "../routing/cli-adapter"; // anthropic-sub: registers "claude-cli" adapter
import "../routing/codex-cli-adapter"; // codex: registers "codex-cli" adapter
import {
  acquireInferenceSlot,
  currentInferenceOrigin,
  currentInferenceSignal,
  engineKeyForProvider,
} from "./inference-admission";
import { assertProviderDispatchCapacity } from "@/lib/routing/local-provider-capacity";
import { isLocalProviderId } from "@/lib/routing/provider-locality";
import { nativeCliTelemetryErrorClass } from "@/lib/routing/cli-owned-runner";
import { withLocalInferenceLock } from "@/lib/queue/resource-lane";
import { providerInferenceFetch, withInferenceCancellationFetch } from "./provider-inference-transport";
import { assertGovernedInferenceAuthority, currentGovernedInferenceDeadline } from "@/lib/routing/governed-inference-deadline";
import { InferenceError } from "../routing/inference-error";
import { accountAuthMethod, providerAccountExecutionBlock, ProviderAccountSelectionChangedError } from "../routing/provider-account-candidates";
import { assertReassessmentActive, assertReassessmentPlan, currentFiniteReassessmentExecution, refuseReassessmentExecution,
  runReassessmentEffect, validateReassessmentToolCalls } from "../routing/reassessment-execution-scope";
import { assertReassessmentQualificationCurrent, refreshReassessmentNativeRuntime } from "./reassessment-execution-qualification";
import { readReassessmentProviderAuthHeaders } from "./provider-account-credentials";
import { captureReassessmentHttpResponse, withReassessmentHttpTransport } from "./reassessment-http-capture";
import { reassessmentNativeMessagesFetch } from "./reassessment-native-runtime";

// ─── Types ───────────────────────────────────────────────────────────────────

export type InferenceResult = {
  responseProducer?: ResponseProducer;
  content: string;
  inputTokens: number;
  outputTokens: number;
  inferenceMs: number;
  asyncOperation?: import("../routing/adapter-types").AsyncOperationStartResult;
  toolCalls?: ToolCallEntry[];
  /** Responses API: chain subsequent calls with this ID for conversation state. */
  responseId?: string;
  /** True when the provider stopped at the output-token ceiling (BI-1D144CC1). */
  truncated?: boolean;
  /** Actual provider completion reason; never inferred from content or truncation. */
  finishReason?: string;
  /**
   * Verbatim provider response body (matches AdapterResult.raw). Optional —
   * adapters may leave it undefined when nothing useful exists beyond `content`.
   *
   * Populated for callers that need shape-specific fields the projected
   * InferenceResult doesn't expose. The transcription path (Voice Slice 1,
   * spec §6.5) reads `raw.segments[].avg_logprob` from Whisper-family
   * providers to normalize confidence to 0-1; chat callers can ignore it.
   */
  raw?: unknown;
};

// ─── Error Types ─────────────────────────────────────────────────────────────
// Defined in the leaf routing/inference-error and re-exported here (spec 2026-09-30
// §4.2): the adapters import the leaf, which keeps module load order acyclic.

export { InferenceError, classifyHttpError } from "../routing/inference-error";

// ─── Build Auth Headers ──────────────────────────────────────────────────────

async function buildAuthHeaders(
  providerId: string,
  authMethod: string | null,
  authHeader: string | null,
  connectionId?: string,
  expectedExecutionVersion?: string,
): Promise<Record<string, string>> {
  if (assertReassessmentActive()) return {
    ...getProviderExtraHeaders(providerId),
    ...await readReassessmentProviderAuthHeaders({ providerId, authMethod, authHeader,
      connectionId, expectedExecutionVersion }),
  };
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...getProviderExtraHeaders(providerId),
  };

  if (authMethod === "api_key") {
    const cred = connectionId ? await getDecryptedCredential(providerId, connectionId, expectedExecutionVersion) : await getDecryptedCredential(providerId);
    if (!cred?.secretRef || !authHeader) throw new InferenceError("No credential configured", "auth", providerId);
    Object.assign(headers, providerWorkspaceHeaders(providerId, cred.providerWorkspaceId));
    headers[authHeader] = authHeader === "Authorization" ? `Bearer ${cred.secretRef}` : cred.secretRef;
  } else if (authMethod === "oauth2_client_credentials") {
    const tokenResult = connectionId ? await getProviderBearerToken(providerId, connectionId, expectedExecutionVersion) : await getProviderBearerToken(providerId);
    if ("error" in tokenResult) throw new InferenceError(tokenResult.error, "auth", providerId);
    headers["Authorization"] = `Bearer ${tokenResult.token}`;
  } else if (authMethod === "oauth2_authorization_code") {
    const tokenResult = connectionId ? await getProviderBearerToken(providerId, connectionId, expectedExecutionVersion) : await getProviderBearerToken(providerId);
    if ("error" in tokenResult) throw new InferenceError(tokenResult.error, "auth", providerId);
    headers["Authorization"] = `Bearer ${tokenResult.token}`;
    if (isAnthropicProvider(providerId)) {
      headers["anthropic-beta"] = ANTHROPIC_OAUTH_BETA_HEADERS;
    }
  }
  // "none" auth (e.g., local Ollama) — no auth headers needed

  return headers;
}

async function readSelectedProviderAccount(providerId: string, modelId: string, plan: RoutedExecutionPlan) {
  if (plan.providerConnectionId === undefined) return null;
  if (!plan.providerConnectionId.trim()) throw new ProviderAccountSelectionChangedError(providerId, "Selected provider account identity is invalid");
  if (plan.providerId !== providerId || plan.modelId !== modelId) throw new ProviderAccountSelectionChangedError(providerId, "Selected provider account plan does not match the request");
  const [account, lifecycle] = await Promise.all([
    prisma.aiProviderConnection.findUnique({ where: { connectionId: plan.providerConnectionId, providerId },
      select: { id: true, connectionId: true, providerId: true, status: true, authMethod: true, executionChannel: true,
        credentialEntryId: true, credentialEntry: { select: { id: true, status: true, updatedAt: true, secretRef: true, clientSecret: true, cachedToken: true, refreshToken: true } },
        accessibleModelIds: true, modelsVerifiedAt: true, evidenceStatus: true, updatedAt: true, accountClass: true, supplierContractId: true, lastReviewedAt: true } }),
    prisma.modelProvider.findUnique({ where: { providerId }, select: { status: true } }),
  ]);
  const block = providerAccountExecutionBlock(account, plan);
  if (block) throw new ProviderAccountSelectionChangedError(providerId, block);
  if (!lifecycle || !["active", "degraded"].includes(lifecycle.status)) throw new ProviderAccountSelectionChangedError(providerId, "Provider account is not enabled for routing");
  return account;
}

async function resolveExecutionBaseUrl(
  providerId: string,
  provider: { authMethod: string | null; baseUrl: string | null; endpoint: string | null },
): Promise<string | null> {
  if (providerId === "local") return getOllamaBaseUrl({ ...provider, providerId });
  // Route codex through the ChatGPT backend (flat-rate subscription billing).
  // The Responses API SSE parser now handles function call events.
  if (providerId === "codex" && provider.authMethod === "oauth2_authorization_code") {
    const chatgptProvider = await prisma.modelProvider.findUnique({
      where: { providerId: "chatgpt" },
      select: { baseUrl: true, endpoint: true },
    });
    return chatgptProvider?.baseUrl ?? chatgptProvider?.endpoint ?? "https://chatgpt.com/backend-api";
  }
  return provider.baseUrl ?? provider.endpoint;
}

// ─── Tool Call Extraction & Message Formatting ──────────────────────────────
// Pure helpers, defined in the leaf routing/provider-message-format.

export {
  extractAnthropicToolCalls,
  extractOpenAIToolCalls,
  extractTextualToolCalls,
  formatMessageForAnthropic,
  formatMessageForOpenAI,
  formatMessageForResponses,
} from "../routing/provider-message-format";

/** The capture boundary wraps the actual transport, so adapter retries consume starts. */
function reassessmentFetch(fetchImpl: typeof fetch, plan: RoutedExecutionPlan,
  tools?: Array<Record<string, unknown>>): typeof fetch {
  if (!assertReassessmentActive()) return fetchImpl;
  return async (input, init) => {
    const context = assertReassessmentPlan({ providerId: plan.providerId, modelId: plan.modelId, plan, tools });
    if (!context) return refuseReassessmentExecution("reassessment-context-missing");
    if (init?.method !== "POST" || typeof init.body !== "string" || !(typeof input === "string" || input instanceof URL)) {
      return refuseReassessmentExecution("reassessment-transport-not-qualified");
    }
    const body = JSON.parse(init.body) as Record<string, unknown>;
    const generation = body.generationConfig as Record<string, unknown> | undefined;
    const limits = [body.max_tokens, body.max_output_tokens, body.max_completion_tokens, generation?.maxOutputTokens]
      .filter(value => value !== undefined);
    if (!limits.length || limits.some(value => typeof value !== "number" || !Number.isSafeInteger(value)
      || value <= 0 || value > context.qualification.bounds.maxOutputTokens)) {
      return refuseReassessmentExecution("reassessment-provider-output-unbounded");
    }
    const expected = tools?.map(tool => (tool.function as { name?: unknown } | undefined)?.name ?? tool.name).sort();
    const names = Array.isArray(body.tools) ? body.tools.flatMap((tool: Record<string, unknown>) => {
      if (Array.isArray(tool.functionDeclarations) && Object.keys(tool).length === 1) {
        return tool.functionDeclarations.map((declaration: { name?: unknown }) => declaration.name);
      }
      if (tool.type !== undefined && tool.type !== "function") return [null];
      return [(tool.function as { name?: unknown } | undefined)?.name ?? tool.name];
    }).sort() : [];
    if (names.length !== 2 || expected?.length !== 2 || names.some((name, index) => typeof name !== "string" || name !== expected[index])) {
      return refuseReassessmentExecution("reassessment-provider-tools-changed");
    }
    await assertReassessmentQualificationCurrent(context.qualification);
    const url = new URL(input.toString());
    if (url.username || url.password || url.search || url.hash) return refuseReassessmentExecution("reassessment-transport-not-qualified");
    return runReassessmentEffect({ kind: "provider", name: `${plan.providerId}/${plan.modelId}`,
      input: { providerId: plan.providerId, modelId: plan.modelId, providerConnectionId: plan.providerConnectionId,
        url: `${url.origin}${url.pathname}`, method: "POST", body, bodyUtf8: init.body } },
    () => {
      // Capture reservation and current-config reads consume the original
      // window; neither can restart its HTTP cancellation allowance.
      const remaining = Date.parse(context.deadlineAt) - Date.now();
      if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > 2_147_483_647) {
        return refuseReassessmentExecution("reassessment-deadline-exhausted");
      }
      const deadline = AbortSignal.timeout(remaining);
      return fetchImpl(input, { ...init, redirect: "error", signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
    },
    captureReassessmentHttpResponse);
  };
}

// ─── callProvider ────────────────────────────────────────────────────────────

export async function callProvider(
  providerId: string,
  modelId: string,
  messages: ChatMessage[],
  systemPrompt: string,
  tools?: Array<Record<string, unknown>>,
  plan?: RoutedExecutionPlan,
  previousResponseId?: string,
  mcpSession?: import("@/lib/routing/adapter-types").AdapterMcpSession,
  attribution?: {
    traceId?: string | null;
    /** ID already reserved by a durable review attempt binding. */
    boundReviewAttemptId?: string;
    bindReviewCliLaunch?: (ref: import("../routing/request-attempt-observer").ReviewCliLaunchRef) => Promise<void>;
    agentId?: string | null;
    threadId?: string | null;
    skillId?: string | null;
    agentMessageId?: string | null;
    buildId?: string | null;
    /** The payload is a tokenized projection (BI-D95E97B1): no post-screen additions. */
    projected?: boolean;
  },
): Promise<InferenceResult> {
  currentInferenceSignal()?.throwIfAborted();
  await assertGovernedInferenceAuthority(currentInferenceSignal());
  currentInferenceSignal()?.throwIfAborted();
  // Resolve adapter enforceability before capacity or budget accounting. A
  // plan/adapter capability miss is not a provider request and must not consume
  // budget, wait on host capacity, or mutate provider health through fallback.
  let effectivePlan: RoutedExecutionPlan = plan ?? {
    providerId,
    modelId,
    recipeId: null,
    contractFamily: "unknown",
    executionAdapter: resolveDefaultExecutionAdapter(providerId),
    maxTokens: 4096,
    providerSettings: {},
    toolPolicy: (tools?.length ?? 0) > 0 ? { toolChoice: "auto" } : {},
    responsePolicy: {},
  };
  const reassessment = assertReassessmentPlan({ providerId, modelId, plan: effectivePlan, tools });
  const finite = currentFiniteReassessmentExecution();
  if ((reassessment?.qualification.budgetConfiguration?.configuredPerTaskLimit ?? 0) > 0 && !finite) return refuseReassessmentExecution("reassessment-finite-execution-unproven");
  const executionAdapterRaw = effectivePlan.executionAdapter;
  let selector: ExecutionAdapterSelector | null;
  try {
    selector = parseExecutionAdapterSelector(executionAdapterRaw);
  } catch (e) {
    if (typeof executionAdapterRaw !== "string") throw e;
    selector = null;
  }
  if (selector?.kind === "claude-code-cli" && messages.some(message => Array.isArray(message.content) && message.content.some(block => block.type === "image_url"))) {
    // Local transport refusal: no provider request or health mutation occurred.
    throw new Error("image_input_transport_unavailable: Claude CLI cannot deliver supplied pixels; select an image-capable transport");
  }
  let providedImageHashes:string[]|null=null;
  if(mcpSession?.recordImageInputDelivery&&messages.some(m=>Array.isArray(m.content)&&m.content.some(b=>b.type==="image_url"))){
    const {codexImageInput}=await import("../routing/codex-image-input"),{createHash}=await import("node:crypto");
    providedImageHashes=codexImageInput(messages,"/tmp/unused-input-hash").images.map(i=>createHash("sha256").update(Buffer.from(i.base64,"base64")).digest("hex"));
  }
  const isCliAdapter = selector !== null
    && (selector.kind === "claude-code-cli" || selector.kind === "codex-cli");
  if (reassessment && (selector ? !selector.kind.startsWith("http-") : executionAdapterRaw !== "responses")) {
    return refuseReassessmentExecution("reassessment-requires-in-process-HTTP");
  }
  if (reassessment && (effectivePlan.providerSettings.providerTools !== undefined
    || effectivePlan.providerSettings.thinking_budget_tokens !== undefined || !finite && effectivePlan.localThinkingBudgetEvidence !== undefined)) {
    return refuseReassessmentExecution("reassessment-hidden-tools-or-runtime-probe");
  }
  // Required tool choice on an adapter that cannot force it: refuse, or — for a
  // bound terminal writer reachable through a governed MCP session — dispatch
  // under the receipt-verified contract (BI-C35576A9). See the guard module.
  const guard = applyRequiredToolChoiceGuard({
    plan: effectivePlan,
    selector,
    tools,
    providerId,
    hasGovernedMcpSession: Boolean(mcpSession),
  });
  if (guard.kind === "refuse") throw new InferenceError(guard.message, guard.code, providerId);
  effectivePlan = guard.plan;

  // Host capacity is a dispatch constraint, not a routing hint. Enforce it at
  // the shared adapter boundary so direct, agentic, evaluation and fallback
  // callers cannot start a local model while governed local CI owns the host.
  // Revalidate an older routing selection before waiting for or using local capacity.
  // Transcription uses its registry adapter and has no model-routing connection.
  const needsModelConnection = executionAdapterRaw !== "transcription";
  const selectedAccount = needsModelConnection ? await readSelectedProviderAccount(providerId, modelId, effectivePlan) : null;
  const capacityAccount = selectedAccount ? capacityAccountIdentity(selectedAccount) : undefined;
  const localProvider = needsModelConnection && (!selectedAccount || isLocalProviderId(providerId)) ? await readEnabledRoutingProvider(providerId) : null;
  // 0. EP-COST-001 Phase 2 — pre-call budget gate.
  // Only paid calls are governed: a local engine or a flat-rate subscription
  // costs nothing extra, so it is never refused here (BI-F3B6713F). The
  // owner-set installation allowance decides when recorded; the registry
  // per-agent cap is the fallback. A paid provider with no recorded price is
  // charged an estimate in logTokenUsage, so the allowance sees it. A used allowance throws
  // AgentAllowanceExhaustedError, which routing skips without penalising the
  // endpoint. Any other gate failure is swallowed: the gate never breaks inference.
  if (attribution?.agentId && !reassessment) {
    try {
      const { AgentAllowanceExhaustedError, checkAgentBudgetFromRegistry, classifyProviderSpend, writeBudgetEvent } = await import("@/lib/inference/budget-gate");
      const budget = await classifyProviderSpend(providerId) === "free" ? null : await checkAgentBudgetFromRegistry(attribution.agentId);

      if (budget?.status === "rejected") {
        void writeBudgetEvent({
          agentId: attribution.agentId,
          eventKind: "rejected",
          actualTokens: budget.actualTokens,
          limitTokens: budget.limitTokens,
          modelId,
          providerId,
        });
        throw new AgentAllowanceExhaustedError({ agentId: attribution.agentId, budget });
      }

      if (budget && (budget.status === "warning_95" || budget.status === "warning_80")) {
        console.warn(
          "[budget-gate] Agent approaching daily paid allowance:",
          { agentId: attribution.agentId, ratioPercent: budget.ratioPercent, status: budget.status, governedBy: budget.governedBy },
        );
        if (budget.status === "warning_95") {
          void writeBudgetEvent({
            agentId: attribution.agentId,
            eventKind: "warning_95",
            actualTokens: budget.actualTokens,
            limitTokens: budget.limitTokens,
            modelId,
            providerId,
          });
        }
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AgentAllowanceExhaustedError") throw err;
      console.warn("[budget-gate] Budget check failed (non-fatal):", { agentId: attribution.agentId }, err);
    }
  }

  // An exclusive host reservation refuses promptly; ordinary local runner
  // contention waits for admission below. Recheck the reservation at dispatch.
  await assertProviderDispatchCapacity(providerId);

  // 1. Resolve provider (DB lookup + auth headers)
  const provider = localProvider ?? await prisma.modelProvider.findUnique({ where: { providerId } });
  if (!provider) throw new InferenceError("Provider not found", "provider_error", providerId);

  // CLI adapters (anthropic-sub, codex) resolve their own auth and spawn CLI
  // binaries — they do not need HTTP base URL or auth headers.
  // EP-COST Phase 4: consult CliPoolStatus before dispatching a CLI-backed call.
  // If the pool is known-exhausted (resetAt is in the future), throw rate_limit
  // so routed-inference.ts falls back to the next provider in the priority list
  // rather than firing into an already-saturated CLI pool.
  if (isCliAdapter && selector !== null) {
    const cliAdapterType = selector.kind === "claude-code-cli" ? "claude-cli" : "codex-cli";
    const poolState = await getCliPoolStatus(cliAdapterType, plan?.providerConnectionId ? { providerId, providerConnectionId: plan.providerConnectionId } : undefined);
    if (poolState?.isExhausted) {
      const waitSecs = poolState.secondsUntilReset ?? "unknown";
      throw new InferenceError(
        `${cliAdapterType} pool exhausted — resets in ~${waitSecs}s (EP-COST pool check)`,
        "rate_limit",
        providerId,
        undefined,
        undefined,
        undefined,
        undefined,
        true, // localPoolExhausted — fall through, do not wait on this endpoint
      );
    }
  }

  const baseUrl = isCliAdapter ? "cli://local" : await resolveExecutionBaseUrl(providerId, provider);
  if (!baseUrl) throw new InferenceError("No base URL configured", "provider_error", providerId);
  const headers = isCliAdapter ? {} : await buildAuthHeaders(providerId, selectedAccount ? accountAuthMethod(selectedAccount.authMethod) : provider.authMethod, provider.authHeader, effectivePlan.providerConnectionId, effectivePlan.providerConnectionVersion);

  // 3. Dispatch to adapter (instrumented for Prometheus metrics)
  const adapter =
    finite ? reassessmentMessagesAdapter : reassessment ? executionAdapterRaw === "responses" ? responsesAdapter : chatAdapter
    : selector !== null
      ? await resolveExecutionAdapter(selector, effectivePlan.capabilityRequirements)
      : getExecutionAdapter(executionAdapterRaw as string);
  const endTimer = aiInferenceDuration.startTimer({ provider: providerId, model: modelId, agent: "unknown" });
  const telemetryStartedAt = new Date();
  const telemetryAttemptId = attribution?.boundReviewAttemptId ?? randomUUID();
  // Phase A7: telemetry kind derived from the structured selector when
  // present; legacy-string paths land as "legacy:<adapter>" so analytics can
  // distinguish unrouted traffic from structured-selector traffic.
  const telemetryAdapterKind =
    selector !== null
      ? selector.kind
      : `legacy:${typeof executionAdapterRaw === "string" ? executionAdapterRaw : "unknown"}`;
  // Local HTTP and sandbox inference share the one compute:local-inference
  // ResourceLane. Remote providers retain the multi-slot provider semaphore.
  // Keeping these paths disjoint prevents local HTTP from holding one admission
  // slot while it waits on another queue.
  const origin = currentInferenceOrigin();
  let releaseInferenceSlot: (() => void) | null = null;
  let result;
  let investment: import("../routing/adapter-telemetry-writer").InvestmentAttemptSnapshot | null = null;
  let investmentGuidance = "";
  const parentFetch = providerId === "local" ? currentGovernedInferenceDeadline()?.localFetch : undefined;
  const actualFetch = parentFetch ? withInferenceCancellationFetch(parentFetch) : providerInferenceFetch;
  try {
    const execute = async () => {
      await assertProviderDispatchCapacity(providerId);
      if (!isLocalProviderId(providerId)) {
        const { assertLocalGpuFree } = await import("@/lib/inference/host-gpu-admission");
        await assertLocalGpuFree({ providerId, modelId });
      }
      // Queued work has not started inference yet. A disable during admission
      // invalidates its earlier selection before any provider bytes are sent.
      if (needsModelConnection) {
        if (selectedAccount) await readSelectedProviderAccount(providerId, modelId, effectivePlan);
        if (!selectedAccount || isLocalProviderId(providerId)) await readEnabledRoutingProvider(providerId);
      }
      if (attribution?.buildId) {
        const { loadBuildInvestmentContext, UNRESOLVED_INVESTMENT_GUIDANCE } = await import("../portfolio/investment-balance-server");
        const context = await loadBuildInvestmentContext(prisma, attribution.buildId).catch(() => ({ snapshot: null, guidance: UNRESOLVED_INVESTMENT_GUIDANCE }));
        investment = context.snapshot;
        investmentGuidance = context.guidance;
      }
      await assertGovernedInferenceAuthority(currentInferenceSignal());
      currentInferenceSignal()?.throwIfAborted();
      if (reassessment) await assertReassessmentQualificationCurrent(reassessment.qualification);
      if (finite) await refreshReassessmentNativeRuntime(finite.qualification, actualFetch);
      return adapter.execute({
        providerId,
        modelId,
        plan: effectivePlan,
        provider: { baseUrl, headers },
        readLocalThinkingBudgetEvidence: getLocalThinkingBudgetEvidence,
        fetchImpl: finite ? reassessmentNativeMessagesFetch(effectivePlan, tools) : reassessmentFetch(actualFetch, effectivePlan, tools),
        messages,
        systemPrompt: systemPromptWithInvestmentGuidance(systemPrompt, investmentGuidance, attribution),
        tools,
        previousResponseId,
        mcpSession,
        ...(attribution?.bindReviewCliLaunch ? { bindReviewCliLaunch: attribution.bindReviewCliLaunch } : {}),
      });
    };
    if (isLocalProviderId(providerId)) {
      const admitted = () => withLocalInferenceLock(execute, { modelId, origin,
        signal: currentInferenceSignal(currentGovernedInferenceDeadline()?.signal) });
      result = finite ? await withReassessmentHttpTransport({ fetchImpl: actualFetch,
        assertCurrent: () => assertReassessmentQualificationCurrent(finite.qualification) }, admitted) : await admitted();
    } else {
      releaseInferenceSlot = await acquireInferenceSlot(engineKeyForProvider(providerId), origin, {
        providerId,
        modelId,
        signal: currentInferenceSignal(currentGovernedInferenceDeadline()?.signal),
      });
      result = await execute();
    }
    validateReassessmentToolCalls(result.toolCalls);
    // Receipt persistence cannot authorize another provider call after actual inference.
    if (providedImageHashes && mcpSession?.recordImageInputDelivery) await mcpSession.recordImageInputDelivery({sha256:providedImageHashes,providerId,modelId,adapterKind:selector?.kind??String(executionAdapterRaw)}).catch(()=>console.warn("[image-input] delivery receipt unavailable; specialist completion remains held"));
    endTimer();
  } catch (err) {
    endTimer();
    const cancelled = currentInferenceSignal()?.aborted && err === currentInferenceSignal()?.reason;
    const errorType = cancelled ? "cancelled" : err instanceof InferenceError ? err.code
      : nativeCliTelemetryErrorClass(err) ?? "unknown";
    aiInferenceErrors.inc({ provider: providerId, error_type: errorType });
    // Phase A7: telemetry write before re-throw. Fire-and-forget — the writer
    // swallows its own errors so we never mask the original throw.
    const finishedAt = new Date();
    void writeAdapterTelemetry({
      id: telemetryAttemptId,
      investment,
      traceId: attribution?.traceId ?? undefined,
      adapterKind: telemetryAdapterKind,
      adapterVersion: selector?.version ?? "unknown",
      providerId,
      modelId,
      executionMode: "single",
      startedAt: telemetryStartedAt,
      finishedAt,
      durationMs: finishedAt.getTime() - telemetryStartedAt.getTime(),
      status: "error",
      errorClass: errorType,
      httpStatus: err instanceof InferenceError ? err.statusCode : undefined,
      refusalReason: err instanceof InferenceError
        ? (err.rawBody ?? err.message)
        : (err instanceof Error ? err.message : undefined),
      agentId: attribution?.agentId ?? undefined,
      threadId: attribution?.threadId ?? undefined,
      buildId: attribution?.buildId ?? undefined,
      skillId: attribution?.skillId ?? undefined,
      agentMessageId: attribution?.agentMessageId ?? undefined,
    });
    if (err instanceof InferenceError && err.capacity && (!selectedAccount || capacityAccount || localProvider)) {
      void recordProviderCapacityStatus({
        providerId,
        ...(capacityAccount ? { account: capacityAccount } : {}),
        classification: err.capacity,
        source: "api",
        rawSnippet: err.rawBody ?? err.message,
      }).catch((capacityErr) => {
        console.warn("[ai-inference] Failed to record provider capacity:", capacityErr);
      });
    }
    throw err;
  } finally {
    releaseInferenceSlot?.();
  }

  if (!selectedAccount || capacityAccount || localProvider) void clearProviderCapacityStatus({ providerId, source: "api", ...(capacityAccount ? { account: capacityAccount } : {}) }).catch((capacityErr) => {
    console.warn("[ai-inference] Failed to clear provider capacity:", capacityErr);
  });

  // 4. Record token and cost metrics
  aiInferenceTokens.inc({ provider: providerId, model: modelId, direction: "input" }, result.usage.inputTokens);
  aiInferenceTokens.inc({ provider: providerId, model: modelId, direction: "output" }, result.usage.outputTokens);
  if (result.usage.cacheCreationInputTokens) {
    aiCacheCreationTokens.inc({ provider: providerId, model: modelId }, result.usage.cacheCreationInputTokens);
  }
  if (result.usage.cacheReadInputTokens) {
    aiCacheReadTokens.inc({ provider: providerId, model: modelId }, result.usage.cacheReadInputTokens);
  }

  // Phase A7: success-path telemetry row. Fire-and-forget so a DB outage
  // can't break the user's reply.
  const telemetryFinishedAt = new Date();
  void writeAdapterTelemetry({
    id: telemetryAttemptId,
    investment,
    traceId: attribution?.traceId ?? undefined,
    adapterKind: telemetryAdapterKind,
    adapterVersion: selector?.version ?? "unknown",
    providerId,
    modelId,
    executionMode: "single",
    startedAt: telemetryStartedAt,
    finishedAt: telemetryFinishedAt,
    durationMs: telemetryFinishedAt.getTime() - telemetryStartedAt.getTime(),
    status: "success",
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    cacheCreationInputTokens: result.usage.cacheCreationInputTokens,
    cachedInputTokens: result.usage.cacheReadInputTokens,
    toolCallsTotal: result.toolCalls.length,
    agentId: attribution?.agentId ?? undefined,
    threadId: attribution?.threadId ?? undefined,
    buildId: attribution?.buildId ?? undefined,
    skillId: attribution?.skillId ?? undefined,
    agentMessageId: attribution?.agentMessageId ?? undefined,
  });

  // 5. Map AdapterResult → InferenceResult
  return transferLocalNativeContinuation<InferenceResult>(result, {
    content: result.text,
    responseProducer: result.asyncOperation ? undefined : createResponseProducer({ attemptId: telemetryAttemptId, providerId, modelId, content: result.text }),
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    inferenceMs: result.inferenceMs,
    ...(result.asyncOperation !== undefined && { asyncOperation: result.asyncOperation }),
    ...(result.toolCalls.length > 0 && { toolCalls: result.toolCalls }),
    responseId: result.responseId,
    truncated: result.truncated ?? false,
    ...(result.finishReason !== undefined && { finishReason: result.finishReason }),
    // Adapters may set result.raw (e.g. transcription adapter for Whisper
    // verbose_json segments). Passed through verbatim; undefined when absent.
    ...(result.raw !== undefined && { raw: result.raw }),
  });
}

// ─── Token Usage Logging ─────────────────────────────────────────────────────

/**
 * A paid provider with no recorded price is never free (BI-F3B6713F). Estimate
 * from what the install knows: the model's profiled price, else the platform's
 * conservative $3/MTok blended rate, so the owner's paid AI allowance sees it.
 */
const ESTIMATED_BLENDED_PER_MTOKEN = 3;

async function estimatedTokenRates(providerId: string, modelId: string | undefined): Promise<{ input: number; output: number }> {
  if (modelId) {
    const profile = await prisma.modelProfile.findUnique({
      where: { providerId_modelId: { providerId, modelId } },
      select: { inputPricePerMToken: true, outputPricePerMToken: true },
    }).catch(() => null);
    if (profile?.inputPricePerMToken != null && profile.outputPricePerMToken != null) {
      return { input: profile.inputPricePerMToken, output: profile.outputPricePerMToken };
    }
  }
  return { input: ESTIMATED_BLENDED_PER_MTOKEN, output: ESTIMATED_BLENDED_PER_MTOKEN };
}

/** The estimated cost of a subscription-covered call; null when no plan with a recorded fee covers the provider. */
async function subscriptionCallCostUsd(providerId: string, tokens: number): Promise<number | null> {
  try {
    const { subscriptionEstimateForProvider } = await import("@/lib/finance/subscription-cost-estimator.server");
    const { estimatedCallCostUsd } = await import("@/lib/finance/subscription-cost-estimator");
    return estimatedCallCostUsd(await subscriptionEstimateForProvider(providerId), tokens);
  } catch (err) {
    console.warn("[ai-inference] Subscription cost estimate unavailable; using the provider price:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function logTokenUsage(input: {
  traceId?: string | null;
  agentId: string;
  providerId: string;
  providerConnectionId?: string;
  quotaScopeKey?: string;
  contextKey: string;
  inputTokens: number;
  outputTokens: number;
  inferenceMs?: number;
  /** Used only to estimate a cost when the provider has no recorded price; not stored. */
  modelId?: string;
}): Promise<void> {
  const { modelId, ...row } = input;
  const provider = await prisma.modelProvider.findUnique({ where: { providerId: input.providerId } });

  let costUsd = 0;
  if (provider) {
    if (provider.costModel === "compute" && input.inferenceMs !== undefined) {
      costUsd = computeComputeCost(
        input.inferenceMs,
        provider.computeWatts ?? 150,
        provider.electricityRateKwh ?? 0.12,
      );
    } else if (provider.costModel !== "compute") {
      // A subscription is not free: a call on a plan with a recorded fee is
      // charged its share of the fee at the effective-cost estimate
      // (BI-F98BBE4F). Portfolio budgets see it; the daily paid allowance does
      // not count it (budget-gate, WWMD DI-223FEAA53080).
      const subscriptionCost = await subscriptionCallCostUsd(input.providerId, input.inputTokens + input.outputTokens);
      // Any cost model other than compute is paid to the budget gate, so it is
      // priced or estimated here, never recorded as $0.
      if (subscriptionCost !== null) {
        costUsd = subscriptionCost;
      } else {
        const rates = provider.inputPricePerMToken != null && provider.outputPricePerMToken != null
          ? { input: provider.inputPricePerMToken, output: provider.outputPricePerMToken }
          : await estimatedTokenRates(input.providerId, modelId);
        costUsd = computeTokenCost(input.inputTokens, input.outputTokens, rates.input, rates.output);
      }
    }
  }
  // Record cost metric for Prometheus
  if (costUsd > 0) {
    aiInferenceCostUsd.inc({ provider: input.providerId }, costUsd);
  }

  await prisma.tokenUsage.create({
    data: {
      traceId:      row.traceId ?? null,
      agentId:      row.agentId,
      providerId:   row.providerId,
      ...(row.providerConnectionId ? { recordedProviderConnectionRef: row.providerConnectionId, quotaScopeKey: row.quotaScopeKey ?? null } : {}),
      contextKey:   row.contextKey,
      inputTokens:  row.inputTokens,
      outputTokens: row.outputTokens,
      ...(row.inferenceMs !== undefined && { inferenceMs: row.inferenceMs }),
      costUsd,
    },
  });
}
