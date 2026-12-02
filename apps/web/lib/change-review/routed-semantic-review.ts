import type { ReviewAttemptObserver } from "../routing/request-attempt-observer";
import { previewRoute, routeAndCall, type RouteAndCallOptions } from "@/lib/inference/routed-inference";
import { NoEligibleEndpointsError, WorkroomPayloadBoundaryError } from "@/lib/routing/inference-error";
import { CHANGE_REVIEWER_ROUTE_AGENT } from "@/lib/tak/change-reviewer-route";
import { parseSemanticReviewResponse, WORKROOM_PAYLOAD_BOUNDARY_REASON, type SemanticReviewResult } from "./semantic-change-review";
import { semanticReviewMinimumContextTokens, SEMANTIC_REVIEW_RESPONSE_RESERVE_TOKENS } from "./semantic-review-context-floor";
import { endpointIneligibleSummary } from "./semantic-review-evidence-budget";
import { readRoutingEligibility } from "@/lib/inference/routing-exclusion-buckets";
import type { SemanticChangeReviewDispatchContext } from "./semantic-change-review-operation";
import { INTERNAL_SEMANTIC_REVIEW_ROUTE, resolveSemanticReviewRoute, type SemanticReviewRoute, type ServerReadReviewArtifact } from "./semantic-review-source-sensitivity";
import {
  describeSpecialistCraftContexts,
  layerCraftOntoSpecialistPrompt,
  resolveSpecialistCraftContexts,
  type SpecialistCraftClient,
} from "./specialist-craft-context";

const SPECIALIST_SYSTEM_PROMPTS: Record<string, string> = {
  "AGT-903": "You are the UX Accessibility specialist. Review only accessibility and interaction risks grounded in the supplied committed diff.",
  "AGT-902": "You are the Data Governance specialist. Review only data-model, migration, privacy, retention, and governance risks grounded in the supplied committed diff.",
  "AGT-131": "You are the SBOM Management specialist. Review only dependency, provenance, license, and software-supply-chain risks grounded in the supplied committed diff.",
  "AGT-181": "You are the Architecture Guardrail specialist. Review only architectural alignment and boundary risks grounded in the supplied committed diff.",
};

function mergeReviewResults(results: SemanticReviewResult[]): SemanticReviewResult {
  const issues = results.flatMap((result) => result.issues);
  const criticals = issues.filter((issue) => issue.severity === "critical").length;
  const inconclusive = results.filter((result) => result.decision === "inconclusive");
  const parseDiagnostics = results.flatMap((result) => result.parseDiagnostics ?? []);
  const routingEligibility = results.flatMap(result => result.routingEligibility ?? []).slice(0, 5);
  return {
    decision: inconclusive.length > 0 ? "inconclusive" : criticals > 0 ? "fail" : "pass",
    issues,
    ...(routingEligibility.length ? { routingEligibility } : {}),
    ...(results[0]?.failureAnalysisReview ? { failureAnalysisReview: results[0].failureAnalysisReview } : {}),
    summary: inconclusive.length > 0
      ? `${inconclusive.length} required semantic review branch${inconclusive.length === 1 ? " was" : "es were"} inconclusive: ${inconclusive.map(result => result.summary.slice(0, 1_000)).join("; ")}`
      : results.length === 1
      ? results[0]!.summary
      : `${results.length} independent review branches completed; ${criticals} blocking finding${criticals === 1 ? "" : "s"}.`,
    ...(results.some((result) => result.parseError) ? { parseError: true as const } : {}),
    ...(parseDiagnostics.length > 0 ? { parseDiagnostics } : {}),
    ...(inconclusive.length > 0
      ? { inconclusiveReason: [...new Set(inconclusive.map((result) => result.inconclusiveReason ?? "review-branch-incomplete"))].join(",") }
      : {}),
  };
}

async function prepareBranches(prompt: string, context: SemanticChangeReviewDispatchContext,
  craftDb: SpecialistCraftClient | undefined, resolveRoute: typeof defaultResolveRoute) {
  if (context.specialistIds.some(id => !Object.hasOwn(SPECIALIST_SYSTEM_PROMPTS, id))) {
    throw new Error("unsupported-required-specialist");
  }
  // Capacity belongs to the actual provider dispatch, including every fallback
  // through callProvider. A local reservation must not veto an eligible remote
  // review before routing has selected its provider.
  // BI-39C7D449: each specialist reasons from its OWN craft corpus. The
  // persona still sets the branch's scope; the corpus supplies the doctrine
  // that scope is judged against. Fail-open — an unmapped agent or an empty
  // corpus runs the persona alone, exactly as before.
  const craft = await resolveSpecialistCraftContexts({
    db: craftDb ?? (await loadCraftClient()),
    agentIds: context.specialistIds,
    query: prompt,
  }).catch(() => ({ promptBlocks: new Map<string, string>(), contexts: [] }));
  if (craft.contexts.length > 0) {
    console.info(`[semantic-review] specialist craft: ${describeSpecialistCraftContexts(craft.contexts)}`);
  }
  // BI-9F620FE1: the Workroom dictates the type of work. A platform room is
  // public source and routes like Build Studio's code turns; an unknown room
  // keeps "internal", and a confidential room stays confidential.
  // BI-FC94F754: the room's repository record travels with the review, so the
  // payload screen classifies the diff by that repository's visibility.
  // BI-3D5AC133: a diff the server read is published text when the public forge serves it.
  const route = await resolveRoute(context.capsuleId, context.serverRead)
    .catch(() => INTERNAL_SEMANTIC_REVIEW_ROUTE);

  return [
    {
      agentId: "change-reviewer",
      displayName: "Change Reviewer",
      systemPrompt: CHANGE_REVIEWER_ROUTE_AGENT.systemPrompt,
    },
    ...[...new Set(context.specialistIds)].flatMap((agentId) => {
      const systemPrompt = SPECIALIST_SYSTEM_PROMPTS[agentId];
      return systemPrompt
        ? [{
            agentId,
            displayName: agentId,
            systemPrompt: layerCraftOntoSpecialistPrompt(systemPrompt, craft.promptBlocks.get(agentId)),
          }]
        : [];
    }),
  ].map(branch => {
    const minimumContext = semanticReviewMinimumContextTokens({ systemPrompt: branch.systemPrompt, userPrompt: prompt });
    const options: RouteAndCallOptions = {
      taskType: "build-review",
      workroomPayloadCeiling: route.workroomPayloadCeiling,
      budgetClass: context.strategyProfile === "economy" ? "balanced" : "quality_first",
      modelTier: "robust",
      // BI-47ACE2C7: this call attaches no tools, so it must not assert a
      // caller-level tool-use requirement — that excluded the long-context
      // route purely on its `supportsToolUse=false` profile. `routeAndCall`
      // still infers the requirement from `options.tools`, so a future
      // tool-bearing review is unaffected. The context floor is likewise
      // derived from the request actually sent rather than an unrelated flat
      // 32,000, which excluded the local 24,576-token reviewer.
      agentMinimumContextTokens: minimumContext,
      activityContract: {
        activityId: `semantic-review:${branch.agentId}`,
        parentRef: {},
        activityClass: "critique",
        title: "Review committed change",
        distributionShape: "edge",
        riskClass: "high",
        // The transport returns completion text. The caller validates its JSON
        // below; requiring a provider-enforced schema would filter real routes.
        successShape: "text",
        contextPolicy: "work-case-packet",
        tokenEnvelope: {
          maxInputTokens: minimumContext - SEMANTIC_REVIEW_RESPONSE_RESERVE_TOKENS,
          maxOutputTokens: SEMANTIC_REVIEW_RESPONSE_RESERVE_TOKENS,
          compression: "none",
        },
        evaluationPolicy: { evaluator: "review", minimumSignal: "review-passed" },
        requestContractHints: { taskType: "build-review" },
      },
      ...(route.sourceCodeProvenance ? { sourceCodeProvenance: route.sourceCodeProvenance } : {}),
      // BI-D95E97B1: the room's server-read binding lets the screen tokenize
      // protected brief values for a subscription route; review never restores them.
      ...(route.projection ? { responseRehydration: route.projection } : {}),
      agentId: branch.agentId,
      agentDisplayName: branch.displayName,
      effort: context.strategyProfile === "document-authority" ? "max" : "high",
      interactionMode: "sync",
      // Review parses a completed response; token streaming is not required.
      requiresStreaming: false,
    };
    return { ...branch, sensitivity: route.sensitivity, options };
  });
}

const defaultResolveRoute = (capsuleId: string | undefined, serverRead?: ServerReadReviewArtifact) =>
  resolveSemanticReviewRoute(capsuleId, {}, serverRead);

/** Router-only check: no provider completion, branch checkpoint, or review verdict. */
export async function previewRoutedSemanticReview(prompt: string, context: SemanticChangeReviewDispatchContext) {
  const branches = await prepareBranches(prompt, context, undefined, defaultResolveRoute);
  return Promise.all(branches.map(async ({ agentId, sensitivity, systemPrompt, options }) => {
    const request = { agentId, sensitivity, minContextTokens: options.agentMinimumContextTokens,
      maxOutputTokens: options.activityContract?.tokenEnvelope.maxOutputTokens };
    try {
      const { decision, contract } = await previewRoute([{ role: "user", content: prompt }], sensitivity,
        { ...options, screeningSystemPrompt: systemPrompt }, "fresh");
      const screen = decision.inferenceDataScreenReceipt;
      return { ...request, sensitivity: contract.sensitivity, residencyPolicy: contract.residencyPolicy ?? "any_enabled",
        minContextTokens: contract.minContextTokens, minimumCapabilities: contract.minimumCapabilities ?? {},
        ...(screen ? { screening: { declaredSensitivity: sensitivity,
          sourceVisibility: options.sourceCodeProvenance?.visibility ?? null,
          measuredSensitivity: screen.measuredSensitivity, routeEffect: screen.routeEffect,
          transformation: screen.transformation, maskAttemptReason: screen.maskAttemptReason ?? null } } : {}),
        selectedEndpoint: decision.selectedEndpoint, excludedCount: decision.excludedCount,
        endpoints: decision.candidates.map(candidate => ({
          endpointId: candidate.endpointId, providerId: candidate.providerId, modelId: candidate.modelId,
          accountId: candidate.providerConnectionId ?? null, excluded: candidate.excluded,
          reason: candidate.excludedReason ?? null,
        })),
        reason: decision.selectedEndpoint ? null : "no-eligible-endpoint",
      };
    } catch (error) {
      if (error instanceof WorkroomPayloadBoundaryError) {
        return { ...request, sensitivity: error.sensitivity, selectedEndpoint: null,
          excludedCount: 0, endpoints: [], reason: WORKROOM_PAYLOAD_BOUNDARY_REASON };
      }
      if (error instanceof NoEligibleEndpointsError && error.excludedCount === 0) {
        return { ...request, sensitivity: error.eligibility?.sensitivity ?? sensitivity,
          residencyPolicy: error.eligibility?.residencyPolicy, selectedEndpoint: null,
          excludedCount: 0, endpoints: [], reason: "no-active-endpoint-manifests" };
      }
      throw error;
    }
  }));
}

/** Execute the governed Change Reviewer plus content-scoped specialist branches. */
export async function dispatchRoutedSemanticReview(
  prompt: string,
  context: SemanticChangeReviewDispatchContext,
  runBranch: (agentId: string, execute: (observer?: ReviewAttemptObserver) => Promise<SemanticReviewResult>) => Promise<SemanticReviewResult>
    = (_agentId, execute) => execute(),
  // BI-39C7D449: injectable so tests need no Prisma. Defaults to the live
  // client inside the function, not here, so importing this module does not
  // pull in the database client.
  craftDb?: SpecialistCraftClient,
  resolveRoute: (capsuleId: string | undefined, serverRead?: ServerReadReviewArtifact) => Promise<SemanticReviewRoute>
    = defaultResolveRoute,
): Promise<SemanticReviewResult> {
  if (context.specialistIds.some((id) => !Object.hasOwn(SPECIALIST_SYSTEM_PROMPTS, id))) {
    return { decision: "inconclusive", issues: [],
      summary: "A required specialist has no supported dispatch definition.",
      inconclusiveReason: "unsupported-required-specialist" };
  }
  const branches = await prepareBranches(prompt, context, craftDb, resolveRoute);
  const settled = await Promise.allSettled(branches.map((branch) => runBranch(branch.agentId, async (observer) => {
    const response = await routeAndCall([{ role: "user", content: prompt }], branch.systemPrompt,
      branch.sensitivity, observer ? { ...branch.options, semanticReviewSettlement: observer } : branch.options);
    if (response.truncated) return {
      decision: "inconclusive" as const, issues: [],
      summary: "The provider stopped before the review response was complete.",
      inconclusiveReason: "review-response-truncated",
    };
    const result = parseSemanticReviewResponse(response.content);
    return {
      ...result,
      ...(result.parseDiagnostics ? { parseDiagnostics: result.parseDiagnostics.map(
        diagnostic => ({ ...diagnostic, agentId: branch.agentId }),
      ) } : {}),
    };
  })));

  let rejected = 0;
  const completed = settled.flatMap((branch, index): SemanticReviewResult[] => {
    const agentId = branches[index]!.agentId;
    if (branch.status === "fulfilled") return [{ ...branch.value, ...(branch.value.decision === "inconclusive"
      ? { summary: `${agentId}: ${branch.value.summary}` } : {}) }];
    if (branch.reason instanceof WorkroomPayloadBoundaryError && branch.reason.providerDispatch === "not-started") {
      return [{ decision: "inconclusive", issues: [], summary: `${agentId}: ${branch.reason.message}`,
        inconclusiveReason: WORKROOM_PAYLOAD_BOUNDARY_REASON }];
    }
    // BI-D95E97B1: a typed refusal proven before dispatch is a held route, not
    // a capacity or transport failure. Same shape the background owner records,
    // so recovery classifies it routing-blocked and never queues it for capacity.
    const eligibility = branch.reason instanceof NoEligibleEndpointsError && branch.reason.providerDispatch === "not-started"
      ? readRoutingEligibility(branch.reason.eligibility) : null;
    if (eligibility) {
      return [{ decision: "inconclusive", issues: [], summary: `${agentId}: ${endpointIneligibleSummary([eligibility])}`,
        inconclusiveReason: "review-endpoint-ineligible", routingEligibility: [eligibility] }];
    }
    rejected++;
    return [];
  });
  // A rejected branch used to vanish without a trace: FB-D671B016 reported
  // "capacity" for a day while every branch was refused routing because the
  // captured diff was 1.6 MB of unrelated changes. Name each failure.
  settled.forEach((branch, index) => {
    if (branch.status === "rejected") {
      const reason = branch.reason instanceof Error ? branch.reason.message : String(branch.reason);
      console.warn(`[semantic-review] branch ${branches[index]?.agentId ?? index} did not complete: ${reason.slice(0, 300)}`);
    }
  });
  if (rejected > 0) {
    completed.push({
      decision: "inconclusive",
      issues: [],
      summary: `${rejected} required semantic review branch${rejected === 1 ? "" : "es"} did not complete.`,
      inconclusiveReason: "review-branch-capacity-or-transport-failure",
    });
  }
  return mergeReviewResults(completed);
}

/**
 * The live client, imported lazily so this module stays importable (and
 * testable) without the database client being constructed.
 */
async function loadCraftClient(): Promise<SpecialistCraftClient> {
  const { prisma } = await import("@dpf/db");
  return prisma as unknown as SpecialistCraftClient;
}
