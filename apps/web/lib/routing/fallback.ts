import { bindRoutedReviewAttempt, ReviewDispatchBindingRefused, type ReviewAttemptObserver } from "./request-attempt-observer";
import { preserveResponseProducer, type ResponseProducer } from "./response-producer";
/**
 * EP-INF-001: Dispatch HTTP calls using the RouteDecision's endpoint selection
 * and fallback chain. Replaces callWithFailover's dispatch loop.
 */
import { callProvider, InferenceError } from "@/lib/ai-inference";
import { PreDispatchAllowanceRefusal } from "./inference-error";
import { markModelDegraded, runtimeCooldownFor } from "./fallback-runtime-health";
import { transferLocalNativeContinuation } from "./local-native-continuation";
import { GovernedInferenceDeadlineError, withInferenceAuthorityCheck } from "./governed-inference-deadline";
import { resolveLocalToolCeiling } from "./local-tool-ceiling";
import { resolveLocalToolFidelityCeiling } from "./local-tool-fidelity";
import type { ChatMessage, ToolCallEntry } from "./chat-message-types";
import type { AsyncOperationStartResult } from "./adapter-types";
import { prisma } from "@dpf/db";
import { accountRuntimeKey, providerAccountExecutionBlock, ProviderAccountSelectionChangedError } from "./provider-account-candidates";
import { NativeCliExecutionUncertainError } from "./cli-owned-runner";
import { inferenceRefusal, RouteChainExhaustedError, type RouteCandidateOutcome } from "./fallback-terminal-outcome";
import { conservativeQuotaScope } from "./provider-capacity/scopes";
import { accountAffinityKey, rememberAccountAffinity, reserveProviderAccount } from "./provider-account-allocation";
import type { RouteDecision } from "./types";
import type { RoutedExecutionPlan } from "./recipe-types";
export { buildFallbackPlan } from "./execution-plan";
import { buildFallbackPlan } from "./execution-plan";
import {
  recordRequest,
  learnFromRateLimitResponse,
  extractRetryAfterMs,
  markEndpointUnavailable,
  clearEndpointUnavailable,
} from "./rate-tracker";
import { scheduleRecovery } from "./rate-recovery";
import { isLocalProviderId } from "./provider-locality";
import {
  LocalProviderCapacityDeferredError,
} from "./local-provider-capacity";
import { invalidateRoutingLoaderCache } from "./loader";
import { isModelRefusalError, recordAuthEligibility } from "./model-auth-eligibility";
import { recordRouteOutcome } from "./route-outcome";
import { autoDiscoverAndProfile, requestProviderCatalogRefresh } from "@/lib/ai-provider-internals";
import { getErrorMessage } from "@/lib/shared/get-error-message";
import {
  ProviderReconciliationRequiredError,
  shouldDegradeModelForInterfaceDrift,
  shouldReconcileProviderAfterError,
} from "@/lib/inference/provider-reconciliation";
import {
  assertInferenceDispatchScreen,
  isEligibleForScreenedDispatch, tokenizedAttemptRefusal, throwIfOnlyProjectionRefusals, PROJECTION_ROUTE_REFUSAL,
  requiresInferenceDispatchScreen,
} from "./inference-dispatch-guard";
import {
  screenInferencePayload,
  type ScreenInferencePayloadInput,
} from "@/lib/inference/data-screening/screen-inference-payload";
import { assertReassessmentActive, assertReassessmentPlan, refuseReassessmentExecution } from "./reassessment-execution-scope";
import { isConfirmedReauthenticationRequired } from "@/lib/govern/oauth-renewal-errors";

type RouteOutcomeAttribution = {
  semanticReviewSettlement?: ReviewAttemptObserver;
  /** Provider-managed conversation state is bound to the account that created it. */
  previousResponseProviderConnectionId?: string;
  /** Request-scoped correlation shared by decision, attempts, outcomes, and usage. */
  traceId?: string | null;
  /** Router-owned journal shared across reconciliation rounds. */
  candidateOutcomes?: RouteCandidateOutcome[];
  agentId?: string | null;
  /**
   * Pre-allocated AgentMessage id for the assistant turn this call is part of.
   * Threaded into AdapterRunTelemetry rows so a thread's badge/cost rollups
   * can join telemetry → message without depending on row-creation ordering
   * (the AgentMessage row is persisted after the agentic loop returns, but
   * adapter rows are written inside each iteration).
   */
  agentMessageId?: string | null;
  /** FeatureBuild this call belongs to (BI-0A6B8B38 per-phase metering). */
  buildId?: string | null;
  /**
   * Coworker thread this call belongs to. The join key of the per-thread cost
   * ledger (BI-CCF1ACBB): AdapterRunTelemetry.threadId was NULL on every row
   * because nothing on this path carried it. Falls back to the MCP session's
   * threadId the same way agentId does.
   */
  threadId?: string | null;
};

export interface FallbackResult {
  responseProducer?: ResponseProducer;
  providerId: string;
  providerConnectionId?: string;
  quotaScopeKey?: string;
  modelId: string;
  content: string;
  toolCalls: ToolCallEntry[];
  tokenUsage?: { inputTokens: number; outputTokens: number };
  // BI-105E8A1E: the adapter's measured wall-clock latency, carried through to
  // metering so the `compute` cost model (watts × time) can price local
  // inference. Optional because a screened/stub path may not measure it.
  inferenceMs?: number;
  /** Typed provider start handle preserved across the fallback projection. */
  asyncOperation?: AsyncOperationStartResult;
  downgraded: boolean;
  /** Distinguishes a failed dispatch from a configured route that was ineligible. */
  downgradeReason: "provider-unavailable" | "not-eligible" | null;
  downgradeMessage: string | null;
  responseId?: string;
  /** True when the provider stopped at the output-token ceiling (BI-1D144CC1). */
  truncated?: boolean;
  /** Policy-safe router receipt; never includes prompts or model output. */
  routingEvidence?: import("./provider-suitability/openrouter-policy").OpenRouterRoutingEvidence;
}

/**
 * Execute an inference call using the RouteDecision's selected endpoint,
 * falling back through the chain on failure.
 */
export async function callWithFallbackChain(
  decision: RouteDecision,
  messages: ChatMessage[],
  systemPrompt: string,
  tools?: Array<Record<string, unknown>>,
  plan?: RoutedExecutionPlan,
  previousResponseId?: string,
  mcpSession?: import("./adapter-types").AdapterMcpSession,
  outcomeAttribution?: RouteOutcomeAttribution,
  screeningInput?: ScreenInferencePayloadInput,
  cancellation?: AbortSignal,
): Promise<FallbackResult> {
  cancellation?.throwIfAborted();
  if (!decision.selectedEndpoint) {
    throw new Error(
      `No endpoint available for ${decision.taskType}: ${decision.reason}`,
    );
  }
  revalidateDispatchScreen(decision, screeningInput, messages, systemPrompt, tools);
  const requireScreenedCandidates = requiresInferenceDispatchScreen(decision);

  // Build chain from RouteDecision — resolve actual providerId from candidate traces
  const resolveEntry = (endpointId: string) => {
    const candidate = decision.candidates.find(c => c.endpointId === endpointId);
    if (requireScreenedCandidates && !isEligibleForScreenedDispatch(decision, candidate)) {
      return null;
    }
    const eligibleCandidate = candidate && !candidate.excluded ? candidate : undefined;
    return {
      endpointId,
      providerId: eligibleCandidate?.providerId ?? endpointId,
      ...(eligibleCandidate?.providerConnectionId ? { providerConnectionId: eligibleCandidate.providerConnectionId, providerConnectionVersion: eligibleCandidate.providerConnectionVersion, accountAuthMethod: eligibleCandidate.accountAuthMethod, executionChannel: eligibleCandidate.executionChannel } : {}),
      modelId: eligibleCandidate?.modelId ?? "",
    };
  };

  const selectedEntry = resolveEntry(decision.selectedEndpoint!);
  if (!selectedEntry) {
    throw new Error(
      `No eligible screened endpoint available for ${decision.taskType}: ${decision.reason}`,
    );
  }
  // Override modelId with the authoritative value from the decision
  selectedEntry.modelId = decision.selectedModelId!;
  const reassessment = assertReassessmentActive();
  if (reassessment) {
    if (!plan) return refuseReassessmentExecution("reassessment-plan-required");
    assertReassessmentPlan({ providerId: selectedEntry.providerId, modelId: selectedEntry.modelId, plan, tools });
    if (plan.providerConnectionId !== selectedEntry.providerConnectionId || plan.providerConnectionVersion !== selectedEntry.providerConnectionVersion) {
      return refuseReassessmentExecution("reassessment-selected-account-changed");
    }
  }

  // Get fallback entries from the candidates in the decision trace
  const fallbackEntries = decision.fallbackChain
    .map(epId => resolveEntry(epId))
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const allEntries = reassessment ? [selectedEntry] : [selectedEntry, ...fallbackEntries];

  // Deduplicate using composite key (providerId + modelId)
  const seen = new Set<string>();
  const chain = allEntries.filter(e => {
    const key = `${e.providerId}::${e.providerConnectionId ?? "legacy-default"}::${e.modelId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // `code` is the provider's typed error (rate_limit, overloaded, ...) so the dead-end
  // classifier does not have to guess from wording (BI-D25F867D).
  const attempts: Array<{ endpointId: string; error: string; code?: string }> = [];
  const candidateOutcomes = outcomeAttribution?.candidateOutcomes ?? [];
  const reconciledProviders = new Set<string>();
  const capacityDeferrals: LocalProviderCapacityDeferredError[] = [];
  const allowanceRefusals: PreDispatchAllowanceRefusal[] = []; // BI-F3B6713F: the platform's own paid allowance refused; no endpoint is at fault
  const changedAccounts: ProviderAccountSelectionChangedError[] = [];
  let rateLimitRetried = false;
  let overloadRetried = false;
  let transientRetried = false;
  let authRefreshRetried = false;
  let selectedAdapterCannotEnforceRequiredTerminalWriter = false;
  const agentId = outcomeAttribution?.agentId?.trim() || mcpSession?.agentId?.trim() || null;
  const traceId = outcomeAttribution?.traceId?.trim() || decision.traceId?.trim() || null;
  const agentMessageId = outcomeAttribution?.agentMessageId?.trim() || null;
  const buildId = outcomeAttribution?.buildId?.trim() || null;
  const threadId = outcomeAttribution?.threadId?.trim() || mcpSession?.threadId?.trim() || null;

  // Local fallback tool fidelity uses the same measured ceiling as coworker
  // attachment (BI-A8BFEFCE). Resolve lazily because the DB-backed ceiling is
  // needed only when an ordinary call reaches a local fallback with tools.
  const attachedToolCount = tools?.length ?? 0;
  let cachedLocalToolCeiling: number | null = null;
  const resolveLocalFallbackCeiling = async (): Promise<number> => {
    if (cachedLocalToolCeiling === null) {
      const measured = await resolveLocalToolFidelityCeiling().catch(() => null);
      cachedLocalToolCeiling = resolveLocalToolCeiling(measured);
    }
    return cachedLocalToolCeiling;
  };

  for (let i = 0; i < chain.length; i++) {
    cancellation?.throwIfAborted();
    const entry = chain[i]!;
    const observe = (refusalClass: string, providerDispatch: RouteCandidateOutcome["providerDispatch"] = "not-started") => {
      candidateOutcomes.push({ providerId: entry.providerId, modelId: entry.modelId, refusalClass, providerDispatch });
    };

    if (i > 0 && entry.providerId === "local" && attachedToolCount > 0) {
      const localToolCeiling = await resolveLocalFallbackCeiling();
      if (attachedToolCount > localToolCeiling) {
        console.log(
          `[callWithFallbackChain] Skipping local fallback (${attachedToolCount} tools > ${localToolCeiling} threshold for small local models)`,
        );
        observe("local-tool-ceiling");
        // Message shape is parsed by inference-dead-ends.ts to report the exact
        // count back to the operator — keep "<n> tools exceeds threshold".
        attempts.push({
          endpointId: entry.providerId,
          error: `skipped local fallback: ${attachedToolCount} tools exceeds threshold for small local models`,
        });
        continue;
      }
    }

    // Backoff between fallback attempts to avoid cascading rate limits.
    // First attempt (i=0) runs immediately; subsequent attempts wait with
    // exponential backoff + jitter: ~500ms, ~1.5s, ~3.5s, ...
    if (i > 0) {
      const baseMs = 500 * Math.pow(2, i - 1);
      const jitterMs = Math.random() * 300;
      await new Promise(r => setTimeout(r, baseMs + jitterMs));
    }

    const observer = outcomeAttribution?.semanticReviewSettlement;
    const review = observer ? await bindRoutedReviewAttempt(observer, entry, traceId) : null;
    if (review?.unavailable) { observe("route-unavailable"); attempts.push({ endpointId: entry.endpointId, error: "selected review route unavailable before dispatch" }); continue; }

    // Look up the provider row to get its display name for downgrade messages
    // and its auth method (so an auth error on a refreshable OAuth provider can
    // be self-healed rather than permanently disabling the provider).
    const provider = await prisma.modelProvider.findUnique({
      where: { providerId: entry.providerId },
      select: { providerId: true, name: true, authMethod: true },
    });

    const account = entry.providerConnectionId ? await prisma.aiProviderConnection.findUnique({
      where: { connectionId: entry.providerConnectionId, providerId: entry.providerId },
      select: { connectionId: true, providerId: true, status: true, authMethod: true, executionChannel: true,
        credentialEntryId: true, credentialEntry: { select: { status: true, updatedAt: true } },
        accessibleModelIds: true, modelsVerifiedAt: true, evidenceStatus: true, updatedAt: true, accountClass: true, supplierContractId: true, lastReviewedAt: true },
    }) : null;
    const accountBlock = providerAccountExecutionBlock(account, entry);
    if (accountBlock) {
      if (review) await review.refused();
      if (reassessment) return refuseReassessmentExecution("reassessment-selected-account-changed", accountBlock);
      observe("provider-account-selection-changed");
      attempts.push({ endpointId: entry.endpointId, error: accountBlock });
      changedAccounts.push(new ProviderAccountSelectionChangedError(entry.providerId, accountBlock));
      continue;
    }

    if (!provider) {
      if (review) await review.refused();
      if (reassessment) return refuseReassessmentExecution("reassessment-selected-provider-unavailable");
      observe("provider-unavailable");
      attempts.push({ endpointId: entry.providerId, error: "provider not found in database" });
      continue;
    }

    const projectionRefusal = tokenizedAttemptRefusal(decision, entry.providerId, (i === 0 && plan ? plan : buildFallbackPlan(entry, decision, tools, plan)).executionAdapter); if (projectionRefusal) { if (review) await review.refused(); observe(PROJECTION_ROUTE_REFUSAL); attempts.push({ endpointId: entry.endpointId, error: projectionRefusal, code: PROJECTION_ROUTE_REFUSAL }); continue; } // BI-D95E97B1
    const releaseAccount = reserveProviderAccount(entry);
    let enteredProvider = false;
    try {
      // A retry or fallback can happen well after routing. Re-screen the actual
      // dispatch payload at every provider attempt so route-time evidence cannot
      // be replayed after payload or policy-version drift.
      revalidateDispatchScreen(decision, screeningInput, messages, systemPrompt, tools);
      const entryPlan =
        i === 0 && plan
          ? plan
          : buildFallbackPlan(entry, decision, tools, plan);

      if (review) cancellation?.throwIfAborted();
      const result = await withInferenceAuthorityCheck(async () => {
        revalidateDispatchScreen(decision, screeningInput, messages, systemPrompt, tools);
        return true;
      }, () => {
        if (review) enteredProvider = true;
        return callProvider(
        entry.providerId,
        entry.modelId,
        messages,
        systemPrompt,
        tools,
        entryPlan,
        i === 0 && (outcomeAttribution?.previousResponseProviderConnectionId
          ? outcomeAttribution.previousResponseProviderConnectionId === entry.providerConnectionId
          : !entry.providerConnectionId || entry.providerConnectionId === `provider-default-${entry.providerId}`)
          ? previousResponseId : undefined,
        mcpSession,
        { traceId, agentId, agentMessageId, buildId, threadId,
          ...(review ? { boundReviewAttemptId: review.attemptId, bindReviewCliLaunch: review.bindCliLaunch } : {}),
          projected: decision.inferenceDataScreenReceipt?.transformation === "tokenized" },
      ); });

      const reviewResponseUnusable = review ? await review.completed(result) : false;

      // EP-INF-004: Record successful request for rate tracking
      recordRequest(entry.providerId, entry.modelId,
        (result.inputTokens ?? 0) + (result.outputTokens ?? 0));

      // Routing-resilience Slice A: a success closes any open runtime circuit
      // for this endpoint — it is demonstrably reachable again.
      clearEndpointUnavailable(entry.providerId, entry.modelId);
      rememberAccountAffinity(accountAffinityKey(agentId, threadId), entry);
      if (entry.providerConnectionId) clearEndpointUnavailable(accountRuntimeKey(entry.providerId, entry.providerConnectionId), entry.modelId);

      // EP-INF-006: Record route outcome (fire-and-forget)
      recordRouteOutcome({
        traceId,
        providerId: entry.providerId,
        ...(entry.providerConnectionId ? { providerConnectionId: entry.providerConnectionId, quotaScopeKey: conservativeQuotaScope(entry.providerId) } : {}),
        modelId: entry.modelId,
        recipeId: i === 0 ? (plan?.recipeId ?? null) : null,
        contractFamily: plan?.contractFamily ?? decision.taskType,
        taskType: decision.taskType,
        agentId,
        latencyMs: result.inferenceMs,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        costUsd: null,
        schemaValid: null,
        toolSuccess: result.toolCalls ? true : null,
        fallbackOccurred: i > 0,
      }).catch((err) => console.error("[outcome] Failed to record:", err));

      const preferenceMiss =
        decision.preferenceResolution?.fallbackUsed === true;
      const unavailablePreference =
        decision.preferenceResolution?.unavailable[0] ?? null;
      const capabilityFallback = i > 0
        && selectedAdapterCannotEnforceRequiredTerminalWriter;
      const downgradeReason = i > 0
        ? capabilityFallback ? "not-eligible" : "provider-unavailable"
        : preferenceMiss
          ? "not-eligible"
          : null;
      const downgraded = downgradeReason !== null;
      const raw = result.raw && typeof result.raw === "object"
        ? result.raw as Record<string, unknown>
        : null;
      const routingEvidence = raw?.openRouterRoutingEvidence;
      return transferLocalNativeContinuation<FallbackResult>(result, {
        providerId: entry.providerId,
        ...(entry.providerConnectionId ? { providerConnectionId: entry.providerConnectionId, quotaScopeKey: conservativeQuotaScope(entry.providerId) } : {}),
        modelId: entry.modelId,
        content: result.content,
        responseProducer: preserveResponseProducer(result.responseProducer, result.content, entry),
        toolCalls: result.toolCalls ?? [],
        tokenUsage:
          result.inputTokens !== undefined || result.outputTokens !== undefined
            ? { inputTokens: result.inputTokens, outputTokens: result.outputTokens }
            : undefined,
        inferenceMs: result.inferenceMs,
        ...(result.asyncOperation !== undefined && {
          asyncOperation: result.asyncOperation,
        }),
        truncated: reviewResponseUnusable || result.truncated,
        downgraded,
        downgradeReason,
        downgradeMessage: downgraded
          ? capabilityFallback
            ? `The selected AI adapter cannot enforce this task's required governed writer. Using ${provider.name} instead.`
            : preferenceMiss
            ? unavailablePreference
              ? `Preferred ${unavailablePreference.kind} "${unavailablePreference.value}" is unavailable. Using ${provider.name} instead.`
              : `A configured AI routing preference is unavailable. Using ${provider.name} instead.`
            : `Switched to ${provider.name} after the preferred endpoint was unavailable.`
          : null,
        responseId: result.responseId,
        ...(routingEvidence && typeof routingEvidence === "object"
          ? { routingEvidence: routingEvidence as import("./provider-suitability/openrouter-policy").OpenRouterRoutingEvidence }
          : {}),
      });
    } catch (e) {
      if (review) {
        // #7335: a returned HTTP error is not proof of no native execution.
        // Record only local gates whose typed errors precede adapter admission.
        const refused = !enteredProvider || e instanceof ReviewDispatchBindingRefused || e instanceof LocalProviderCapacityDeferredError
          || e instanceof PreDispatchAllowanceRefusal || e instanceof ProviderAccountSelectionChangedError;
        await (refused ? review.refused() : review.failed(e, cancellation));
        throw e;
      }
      if (reassessment) throw e;
      let accountRenewalUnavailable = false;
      // A caller deadline is not provider failure and cannot authorize a retry.
      cancellation?.throwIfAborted();
      if (e instanceof GovernedInferenceDeadlineError) throw e;
      if (e instanceof ProviderAccountSelectionChangedError) {
        observe("provider-account-selection-changed");
        changedAccounts.push(e);
        attempts.push({ endpointId: entry.providerId, error: e.message });
        continue;
      }
      if (e instanceof LocalProviderCapacityDeferredError) {
        observe("capacity");
        capacityDeferrals.push(e);
        attempts.push({ endpointId: entry.providerId, error: e.reason, code: "capacity" });
        continue;
      }
      if (e instanceof PreDispatchAllowanceRefusal) {
        observe(e.code);
        allowanceRefusals.push(e);
        attempts.push({ endpointId: entry.providerId, error: e.message, code: e.code });
        continue;
      }
      const errMsg = getErrorMessage(e);
      const errCode = e && typeof e === "object" && typeof (e as { code?: unknown }).code === "string"
        ? (e as { code: string }).code : undefined;
      attempts.push({ endpointId: entry.providerId, error: errMsg, ...(errCode ? { code: errCode } : {}) });
      // BI-7F2FBDA3: a provider refusing THIS model under THIS account is a
      // fact about the catalog, not about the request. Learn it (benched for a
      // day, audited), drop the loader cache so the next route excludes it, and
      // ask for an on-demand re-discovery so the successor is known before 03:10.
      if (e instanceof NativeCliExecutionUncertainError) {
        observe("native-execution-uncertain", "unknown");
        throw e;
      }
      if (e instanceof InferenceError) {
        const refusal = inferenceRefusal(e);
        observe(refusal.refusalClass, refusal.providerDispatch);
      } else observe("unclassified", "unknown");
      if (!entry.providerConnectionId && isModelRefusalError(errMsg)) {
        await recordAuthEligibility(prisma, {
          providerId: entry.providerId,
          modelId: entry.modelId,
          authMethod: provider.authMethod,
          supported: false,
          source: "runtime-refusal",
          reason: errMsg.slice(0, 200),
        }).catch((err: unknown) =>
          console.warn(`[callWithFallbackChain] could not record refusal for ${entry.providerId}/${entry.modelId}: ${getErrorMessage(err)}`),
        );
        invalidateRoutingLoaderCache();
        void requestProviderCatalogRefresh({
          providerId: entry.providerId,
          reason: `provider refused ${entry.modelId}: ${errMsg.slice(0, 120)}`,
        });
      }
      if (e instanceof InferenceError && e.code === "required_terminal_writer_not_enforceable") {
        if (i === 0) selectedAdapterCannotEnforceRequiredTerminalWriter = true;
        console.info(`[callWithFallbackChain] ${entry.providerId} adapter cannot enforce the required terminal writer; trying the next candidate.`);
        continue;
      }
      console.warn(`[callWithFallbackChain] ${entry.providerId} failed: ${errMsg}`);

      if (e instanceof InferenceError) {
        let failure = e;
        // EP-INF-004: Record the failed request too
        recordRequest(entry.providerId, entry.modelId);

        if (failure.tokenExchangeConnectionId) {
          accountRenewalUnavailable = true;
        } else if (failure.code === "rate_limit") {
          // EP-INF-004: Learn from response headers if available
          learnFromRateLimitResponse(entry.providerId, entry.modelId, failure.headers);

          // Wait-and-retry: if this is the selected (pinned) endpoint,
          // wait for the rate limit to clear instead of falling through
          // to an incompatible provider. Max 2 retries with backoff.
          const retryMs = extractRetryAfterMs(failure.headers) ?? 30_000;
          const isSelectedEndpoint = i === 0;
          // A LOCAL pool check that refused before the call left the process is
          // not an upstream 429: nothing was asked of the provider, and the
          // reset is wall-clock, so waiting here cannot make it answer sooner.
          // The pool check throws precisely to cause fallback, and honouring
          // the wait defeated it — the review lane spent its whole 300s budget
          // sleeping on a saturated codex pool while a healthy provider sat at
          // index 1, and every governed review ended `missing-terminal-writer`
          // with the model never bound (BI-52C6FE5A).
          //
          // Skipping the wait is only correct when somewhere else can serve the
          // call. On a single-provider install the saturated pool IS the whole
          // chain, and the wait is the only recovery there is — dropping it
          // there would turn a 30s delay into an immediate hard failure. So the
          // skip is conditional on an untried entry actually existing.
          const hasUntriedAlternative = i < chain.length - 1;
          const skipWaitForLocalPool = failure.localPoolExhausted === true && hasUntriedAlternative;
          if (isSelectedEndpoint && !rateLimitRetried && !skipWaitForLocalPool) {
            rateLimitRetried = true;
            const waitMs = Math.min(retryMs, 60_000);
            console.log(`[callWithFallbackChain] Rate limited on pinned provider ${entry.providerId}. Waiting ${waitMs / 1000}s before retry...`);
            await new Promise(r => setTimeout(r, waitMs));
            // Retry the same entry by decrementing i
            i--;
            continue;
          }

          // EP-INF-004: Degrade the specific MODEL, not the provider
          if (!entry.providerConnectionId) await markModelDegraded(entry.providerId, entry.modelId, "rate_limit");

          // EP-INF-004: Schedule auto-recovery
          if (!entry.providerConnectionId) scheduleRecovery(entry.providerId, entry.modelId);

        } else if (failure.code === "overloaded") {
          // 529 is transient — retry once on the pinned endpoint before degrading.
          // Overload clears in seconds to minutes; 15 s is a safe conservative wait.
          if (i === 0 && !overloadRetried) {
            overloadRetried = true;
            console.log(`[callWithFallbackChain] Provider ${entry.providerId} overloaded (529). Waiting 15s before retry...`);
            await new Promise(r => setTimeout(r, 15_000));
            i--;
            continue;
          }
          await markModelDegraded(entry.providerId, entry.modelId, "overload");
          scheduleRecovery(entry.providerId, entry.modelId);

        } else if (failure.code === "transient") {
          // 5xx / 408 are transient server-side errors — retry once on the pinned
          // endpoint with a shorter wait (10 s) before degrading and falling through.
          if (i === 0 && !transientRetried) {
            transientRetried = true;
            console.log(`[callWithFallbackChain] Transient error (${failure.statusCode}) from ${entry.providerId}. Waiting 10s before retry...`);
            await new Promise(r => setTimeout(r, 10_000));
            i--;
            continue;
          }
          await markModelDegraded(entry.providerId, entry.modelId, `transient_${failure.statusCode ?? "5xx"}`);
          scheduleRecovery(entry.providerId, entry.modelId);

        } else if (failure.code === "billing") {
          // 402: billing lapse is account-level and permanent until fixed.
          // Disable the entire provider — same treatment as auth failure.
          //
          // EXCEPT local serving engines (BI-F4D3B9E9): DMR/Ollama have no
          // billing account, so a "billing"-classified response is an
          // interface anomaly (reload race, proxy hiccup, misread body).
          // Disabling the provider turns a per-request glitch into a
          // workforce-wide outage on a local-first install — degrade the
          // model with a recovery probe instead.
          if (isLocalProviderId(entry.providerId)) {
            console.warn(
              `[callWithFallbackChain] ${failure.code}-classified error from LOCAL provider ${entry.providerId} — ` +
                `local engines have no billing/credentials; degrading the model instead of disabling the provider.`,
            );
            await markModelDegraded(entry.providerId, entry.modelId, `local_${failure.code}_misclassification`);
            scheduleRecovery(entry.providerId, entry.modelId);
          } else if (entry.providerConnectionId && account) {
            await (await import("./provider-account-auto-disable")).autoDisableProviderAccount({ providerId: entry.providerId, connectionId: entry.providerConnectionId, credentialEntryId: account.credentialEntryId, updatedAt: account.updatedAt, cause: "billing", source: "fallback-chain", detail: failure.message?.slice(0, 160) }).catch((err) => console.error(`[callWithFallbackChain] failed to switch off ${entry.providerConnectionId} after billing error:`, err)); // BI-0ADD46C3: recorded and recovered, like the provider path
          } else {
          // BI-D28A4F55: recorded as automatic and recovered on its own.
          const { autoDisableProvider } = await import("./provider-auto-disable");
          await autoDisableProvider({ providerId: entry.providerId, cause: "billing", source: "fallback-chain", detail: failure.message?.slice(0, 160) })
            .catch((err) =>
              console.error(`[callWithFallbackChain] failed to disable ${entry.providerId} after billing error:`, err),
            );
          }

        } else if (failure.code === "request_too_large") {
          // 413: falling through to the next provider won't help — the same
          // messages will be sent. Throw immediately so the agentic loop can
          // surface a specific "start a new thread" message.
          throw new Error(
            `REQUEST_TOO_LARGE: ${entry.providerId} rejected the request as too large (413). ` +
            `Start a new thread to reduce context size.`,
          );

        } else if (failure.code === "model_not_found") {
          if (entry.providerConnectionId && account) {
            // A scoped refusal proves an entitlement gap, not catalog retirement.
            await prisma.aiProviderConnection.updateMany({
              where: { connectionId: entry.providerConnectionId, providerId: entry.providerId,
                credentialEntryId: account.credentialEntryId, accessibleModelIds: { equals: account.accessibleModelIds },
                status: { in: ["active", "degraded"] } },
              data: { accessibleModelIds: account.accessibleModelIds.filter(model => model !== entry.modelId) },
            });
            invalidateRoutingLoaderCache();
          } else {
          // EP-INF-004: Retire the specific model, not the provider
          await prisma.modelProfile
            .updateMany({
              where: { providerId: entry.providerId, modelId: entry.modelId },
              data: {
                modelStatus: "retired",
                retiredAt: new Date(),
                retiredReason: "model_not_found from provider",
              },
            })
            .catch((err) =>
              console.error(
                `[callWithFallbackChain] failed to retire ${entry.providerId}/${entry.modelId}:`,
                err,
              ),
            );

          if (shouldReconcileProviderAfterError(failure.code, failure.message)) {
            await autoDiscoverAndProfile(entry.providerId).then(() => {
              reconciledProviders.add(entry.providerId);
            }).catch((err) =>
              console.error(
                `[callWithFallbackChain] failed to reconcile ${entry.providerId} after model_not_found:`,
                err,
              ),
            );
          }
          }

        } else if (failure.code === "auth") {
          // Renew the selected account once. Temporary renewal failure cannot
          // revoke its configuration or a sibling's usable credentials.
          // Local engines carry no credentials; their auth response is an
          // interface anomaly handled by the existing recovery probe.
          if (isLocalProviderId(entry.providerId)) {
            console.warn(
              `[callWithFallbackChain] auth-classified error from LOCAL provider ${entry.providerId} — ` +
                `local engines have no credentials; degrading the model instead of disabling the provider.`,
            );
            await markModelDegraded(entry.providerId, entry.modelId, "local_auth_misclassification");
            scheduleRecovery(entry.providerId, entry.modelId);
          } else {
          const isOAuth = entry.accountAuthMethod?.startsWith("oauth2") ?? (provider.authMethod?.startsWith("oauth2") ?? false);
          let signInRefused = false; // BI-A53C594E: only a refused sign-in leaves routing
          if (isOAuth && !authRefreshRetried) {
            authRefreshRetried = true;
            let refreshed: { token: string } | { error: string } | undefined;
            try {
              if (entry.providerConnectionId) {
          const { getProviderBearerToken } = await import("@/lib/ai-provider-internals");
                refreshed = await getProviderBearerToken(entry.providerId, entry.providerConnectionId, entry.providerConnectionVersion, { forceRefresh: true });
              } else {
                const { refreshOAuthToken } = await import("@/lib/provider-oauth");
                refreshed = await refreshOAuthToken(entry.providerId);
              }
            } catch (renewalError) {
              cancellation?.throwIfAborted();
              if (renewalError instanceof ProviderAccountSelectionChangedError) {
                changedAccounts.push(renewalError);
                continue;
              }
              if (!(renewalError instanceof InferenceError) || !["transient", "network", "overloaded", "rate_limit", "provider_error"].includes(renewalError.code)) throw renewalError;
              failure = renewalError;
              accountRenewalUnavailable = true;
            }
            if (refreshed && "token" in refreshed) {
              console.log(
                `[callWithFallbackChain] Auth error on OAuth provider ${entry.providerId}; refreshed token, retrying once before disabling.`,
              );
              i--;
              continue;
            }
            if (refreshed && "error" in refreshed) {
              signInRefused = isConfirmedReauthenticationRequired(refreshed.error);
              console.warn(`[callWithFallbackChain] Auth error on OAuth provider ${entry.providerId}; token refresh failed (${refreshed.error}). ${signInRefused ? "Sign-in refused; disabling." : "Keeping it; background renewal retries."}`);
            }
          }
          // Non-OAuth provider, refresh failed, or refresh-retry already
          // attempted: disable the provider — as an automatic disable that
          // schedules its own recovery (BI-D28A4F55), not a permanent one.
          if (accountRenewalUnavailable || (isOAuth && !signInRefused)) {
            console.info("[callWithFallbackChain] Account renewal is temporarily unavailable; trying another eligible account.");
          } else if (entry.providerConnectionId && account) {
            await (await import("./provider-account-auto-disable")).autoDisableProviderAccount({ providerId: entry.providerId, connectionId: entry.providerConnectionId, credentialEntryId: account.credentialEntryId, updatedAt: account.updatedAt, cause: "auth", source: "fallback-chain", detail: failure.message?.slice(0, 160) }).catch((err) => console.error(`[callWithFallbackChain] failed to switch off ${entry.providerConnectionId} after auth error:`, err)); // BI-0ADD46C3: recorded and recovered, like the provider path
          } else {
            const { autoDisableProvider } = await import("./provider-auto-disable");
            await autoDisableProvider({ providerId: entry.providerId, cause: "auth", source: "fallback-chain", detail: failure.message?.slice(0, 160) })
            .catch((err) =>
              console.error(
                `[callWithFallbackChain] failed to mark ${entry.providerId} disabled:`,
                err,
              ),
            );
          }
          }
        } else if (shouldDegradeModelForInterfaceDrift(failure.code, failure.message)) {
          await markModelDegraded(entry.providerId, entry.modelId, "interface drift");

          if (shouldReconcileProviderAfterError(failure.code, failure.message)) {
            autoDiscoverAndProfile(entry.providerId).catch((err) =>
              console.error(
                `[callWithFallbackChain] failed to reconcile ${entry.providerId} after interface drift:`,
                err,
              ),
            );
          }
        }

        // Routing-resilience Slice A: open the runtime circuit for this endpoint.
        // Reached only when the endpoint is actually failing over (the retry
        // `continue` paths above exit first), so a single endpoint contributes at
        // most one wait per turn; subsequent agentic-loop iterations re-run the
        // routing pipeline, which now skips this cooled-down endpoint (spec D1).
        // Process-local + auto-expiring; does NOT mutate ModelProvider.status.
        const cooldown = runtimeCooldownFor(failure);
        markEndpointUnavailable(
          accountRenewalUnavailable || ["auth", "billing", "model_not_found"].includes(failure.code) ? accountRuntimeKey(entry.providerId, entry.providerConnectionId) : entry.providerId,
          entry.modelId,
          cooldown.reason,
          cooldown.ms,
          failure.message,
        );
        // Bust the request-scoped loader cache on this cooldown mutation too, so
        // the candidate-pool health change is reflected immediately. (The skip
        // itself is enforced by routeEndpointV2 reading the live circuit state per
        // iteration, not by the manifests — this keeps the cached inputs honest.)
        invalidateRoutingLoaderCache();

        // EP-INF-006: Record error outcome (fire-and-forget)
        recordRouteOutcome({
          traceId,
          providerId: entry.providerId,
          ...(entry.providerConnectionId ? { providerConnectionId: entry.providerConnectionId, quotaScopeKey: conservativeQuotaScope(entry.providerId) } : {}),
          modelId: entry.modelId,
          recipeId: i === 0 ? (plan?.recipeId ?? null) : null,
          contractFamily: plan?.contractFamily ?? decision.taskType,
          taskType: decision.taskType,
          agentId,
          latencyMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: null,
          schemaValid: false,
          toolSuccess: false,
          fallbackOccurred: i > 0,
          providerErrorCode: failure.code,
        }).catch((err) => console.error("[outcome] Failed to record error:", err));
      }
    } finally {
      releaseAccount();
    }
  }

  if (changedAccounts.length > 0) throw changedAccounts.at(-1)!;

  const allRefused = (kind: string) => candidateOutcomes.every(attempt => attempt.refusalClass === kind
    && attempt.providerDispatch === "not-started");
  if (capacityDeferrals.length && allRefused("capacity")) throw capacityDeferrals.at(-1)!;
  if (allowanceRefusals.length && allRefused("daily-allowance-used")) throw allowanceRefusals.at(-1)!;
  if (allRefused(PROJECTION_ROUTE_REFUSAL)) throwIfOnlyProjectionRefusals(decision, attempts, chain.length);

  if (reconciledProviders.size > 0) {
    throw new ProviderReconciliationRequiredError(reconciledProviders, attempts);
  }

  throw new RouteChainExhaustedError(decision.taskType, attempts, candidateOutcomes,
    // Keep both the remote failure history and a typed local capacity reason.
    // A mixed chain is not a local-only outage, but its deferred candidate must
    // remain distinguishable from a provider failure to recovery callers.
    capacityDeferrals.length || allowanceRefusals.length ? { cause: capacityDeferrals.at(-1) ?? allowanceRefusals.at(-1) } : undefined,
  );
}

function revalidateDispatchScreen(decision: RouteDecision, screeningInput: ScreenInferencePayloadInput | undefined,
  messages: ChatMessage[], systemPrompt: string, tools: Array<Record<string, unknown>> | undefined): void {
  const receipt = screeningInput ? screenInferencePayload({ ...screeningInput, messages, systemPrompt, tools }).receipt : undefined;
  assertInferenceDispatchScreen(decision, receipt);
}
