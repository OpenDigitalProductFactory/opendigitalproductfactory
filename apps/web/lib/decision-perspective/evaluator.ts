import {
  computeMaterialDecidability,
  resolveProfileMaterial,
} from "./material";

/**
 * Confidence a consult must reach before it may recommend rather than escalate.
 * Named because BI-5843CD9C measures material ceilings against it — an inline
 * 0.7 cannot be compared to anything.
 */
const RECOMMENDATION_BAND = 0.7;
import { createDecisionInteractionId, findExistingDecisionInteraction, persistDecisionInteraction } from "./persistence";
import { decisionAllowsStep, decisionEscalationMessage, withDecisionEscalation } from "./decision-escalation";
import type { DecisionDeclarations } from "@/lib/govern/authority/escalation-gate";
import { getErrorMessage } from "@/lib/shared/get-error-message";
import { MARK_DPF_PLATFORM_PROFILE } from "./default-profile";
import { resolveOrganizationDecisionMaterial } from "./organization-guidance";
import { resolveGateRecommendedOptionId } from "./option-recommendation";
import type { AlignmentCorpora } from "./alignment-criteria";
import { applyConstitutionalAlignment } from "./constitutional-alignment-application";
import { getRecentOverrideCount } from "./override-count";
import { resolveGateDecisionAgentId } from "@/lib/decision/decision-shadow-ledger-bridge";
import { contentAwareDirectionalOutcome } from "./directional-outcome";

// Re-exported for existing importers; owned by ./override-count (BI-ACF0D6D4).
export { RECENT_OVERRIDE_WINDOW_DAYS } from "./override-count";
import {
  RISK_PENALTY,
  delegatedRiskLimit,
  hasPrincipleConflict,
  orderedProfileChain,
  riskWithin,
  scoreProfileCoverage,
  summarizeFreshness,
} from "./coverage-scoring";
import type {
  DecisionPerspectiveEvaluationInput,
  DecisionPerspectiveEvaluationResult,
  DecisionPerspectiveProfile,
  DecisionDomainClass,
  DecisionGateKey,
  DecisionRiskTier,
  DecisionScoredOption,
  PerspectiveMaterial,
  PerspectiveMaterialScore,
  DecisionEvidenceItem,
} from "./types";

export { scorePerspectiveMaterial } from "./material";


export function evaluateDecisionPerspective(
  input: DecisionPerspectiveEvaluationInput,
): DecisionPerspectiveEvaluationResult {
  const chain = orderedProfileChain(input.profile, input.fallbackProfiles);
  const resolvedProfileChain = chain.map((profile) => profile.profileId);
  const recentOverrideCount = input.recentOverrideCount ?? 0;
  const coverageByProfile = chain.map((profile) =>
    scoreProfileCoverage({
      profile,
      materials: input.materials,
      questionDomain: input.questionDomain,
      riskTier: input.riskTier,
      recentOverrideCount,
      relevanceByMaterialId: input.relevanceByMaterialId,
    }),
  );
  const selectedCoverage = coverageByProfile.find((coverage) => coverage.confidence > 0);

  if (!selectedCoverage) {
    return {
      outcomeType: "defer",
      selectedProfileId: input.profile.profileId,
      fallbackProfileId: null,
      profileVersionId: input.profile.currentVersion.versionId,
      confidenceBefore: 0,
      confidenceAfter: 0,
      confidenceScore: 0,
      coverageGap: true,
      principleConflict: false,
      domainClass: input.questionDomain,
      resolvedProfileChain,
      materialCount: 0,
      freshnessDistribution: { current: 0, stale: 0, superseded: 0, contradicted: 0 },
      riskTier: input.riskTier,
      question: input.question,
      options: input.options,
      scoredOptions: input.scoredOptions,
      recommendedOptionId: null,
      rationale:
        "Decision perspective coverage gap: no active profile or fallback profile has applicable, non-contradicted material for this domain.",
      materialScores: coverageByProfile.flatMap((coverage) => coverage.materialScores),
      sources: [],
      gapReason: "no-applicable-material",
    };
  }

  const selectedProfile = selectedCoverage.profile;
  const confidence = selectedCoverage.confidence;
  const principleConflict = hasPrincipleConflict(selectedCoverage.applicableMaterials);
  const fallbackProfileId =
    selectedProfile.profileId === input.profile.profileId ? null : selectedProfile.profileId;
  const sources = selectedCoverage.applicableMaterials
    .map((material) => {
      const score = selectedCoverage.materialScores.find(
        (entry) => entry.materialId === material.materialId,
      );
      return score && score.effectiveWeight > 0
        ? {
          materialId: material.materialId,
          sourceType: material.sourceType,
          summary: material.summary,
          effectiveWeight: score.effectiveWeight,
        }
        : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

  // BI-5843CD9C: report whether this material COULD have recommended, not only
  // what it decided. An escalation from weighed evidence and an escalation from
  // an unreachable ceiling look identical without this.
  const decidability = computeMaterialDecidability({
    materials: selectedCoverage.applicableMaterials,
    riskPenalty: RISK_PENALTY[input.riskTier],
    recommendationBand: RECOMMENDATION_BAND,
  });

  const baseResult = {
    decidability,
    selectedProfileId: selectedProfile.profileId,
    fallbackProfileId,
    profileVersionId: selectedProfile.currentVersion.versionId,
    confidenceBefore: confidence,
    confidenceAfter: confidence,
    confidenceScore: confidence,
    coverageGap: false,
    principleConflict,
    domainClass: input.questionDomain,
    resolvedProfileChain,
    materialCount: selectedCoverage.applicableMaterials.length,
    freshnessDistribution: summarizeFreshness(selectedCoverage.materialScores),
    riskTier: input.riskTier,
    question: input.question,
    options: input.options,
    scoredOptions: input.scoredOptions,
    // Computed one level up in evaluatePerspectiveGate, once the outcomeType
    // below is known — this evaluator is synchronous and the commandment
    // lookup is not.
    recommendedOptionId: null,
    ...(selectedCoverage.contentAware
      ? {
          alignmentScore: selectedCoverage.alignmentScore,
          stanceAlignment: selectedCoverage.stanceAlignment,
          relevanceMethod: input.relevanceMethod,
        }
      : {}),
    materialScores: selectedCoverage.materialScores,
    sources,
  };

  // ── Content-aware directional outcome (WWWD, BI-7E1F128A) ────────────────────
  // The org's OWN recorded stance is its standing decision for this class, so a
  // clear, relevant stance governs — instead of every medium-risk business call
  // bouncing back to the owner. Declining is inherently safe (saying "no" to an
  // off-mission idea), so a relevant `oppose` stance recommends declining at any
  // non-critical risk; approving carries consequence, so a `support` stance
  // governs at low/medium risk but a high-risk approval still escalates.
  const directional = contentAwareDirectionalOutcome({
    baseResult,
    selectedCoverage,
    selectedProfile,
    confidence,
    input: { riskTier: input.riskTier, relevanceMethod: input.relevanceMethod },
  });
  if (directional) return directional;


  if (principleConflict) {
    return {
      ...baseResult,
      outcomeType: "escalate",
      rationale:
        "Principle conflict detected for this decision class. Escalate to the accountable resolver and capture the owner resolution as candidate profile material.",
    };
  }

  // BI-7FFFBEE3 (operator rule 2026-10-07): the delegated policy bounds the risk
  // a decision may proceed at; there is no hard-coded tier that goes to a person.
  // Beyond the policy's limit the decision escalates, and says which limit.
  const policy = selectedProfile.autonomyPolicy;
  const maxRiskForRecommendation = policy.maxRiskForRecommendation ?? "medium";
  const delegatedLimit = delegatedRiskLimit(policy);
  if (!riskWithin(input.riskTier, delegatedLimit)) {
    return {
      ...baseResult,
      outcomeType: "escalate",
      rationale:
        `Escalate: ${input.riskTier} risk exceeds the delegated policy of ${selectedProfile.profileId} `
        + `(maxRiskForArbitration=${policy.maxRiskForArbitration}${policy.allowArbitration ? "" : ", arbitration off"}; `
        + `maxRiskForRecommendation=${maxRiskForRecommendation}).`,
      policyLimitExceeded: true,
    };
  }

  if (confidence < selectedProfile.autonomyPolicy.minimumConfidenceForRecommendation) {
    return {
      ...baseResult,
      outcomeType: "escalate",
      rationale:
        `Escalate because profile confidence ${confidence} is below the recommendation threshold ${selectedProfile.autonomyPolicy.minimumConfidenceForRecommendation}.`,
      gapReason: "material-below-confidence",
    };
  }

  if (confidence < 0.4) {
    return {
      ...baseResult,
      outcomeType: "escalate",
      rationale:
        `Escalate because profile confidence ${confidence} is below the minimum decision threshold.`,
      gapReason: "material-below-confidence",
    };
  }

  if (confidence < RECOMMENDATION_BAND) {
    // Distinguish "more or better material would help" from "this material can
    // never clear the band". Both escalate; only one is worth acting on by
    // authoring more, and conflating them sends operators to do the one thing
    // that cannot work.
    return {
      ...baseResult,
      outcomeType: "escalate",
      ...(decidability.canReachRecommendation
        ? {
            gapReason: "material-below-confidence" as const,
            rationale:
              `Escalate because profile confidence ${confidence} is below the recommendation band of ${RECOMMENDATION_BAND}.`,
          }
        : {
            gapReason: "ceiling-below-recommendation-band" as const,
            rationale:
              `Escalate because this material cannot reach the recommendation band at ${input.riskTier} risk: its ceiling is ${decidability.ceiling} against a band of ${RECOMMENDATION_BAND}. ${decidability.remedy ?? ""}`.trim(),
          }),
    };
  }

  if (
    selectedProfile.autonomyPolicy.allowArbitration
    && riskWithin(input.riskTier, selectedProfile.autonomyPolicy.maxRiskForArbitration)
    && confidence >= selectedProfile.autonomyPolicy.minimumConfidenceForArbitration
  ) {
    return {
      ...baseResult,
      outcomeType: "arbitrate",
      rationale:
        `Arbitrate and continue because profile confidence is ${confidence}, risk is ${input.riskTier}, and the autonomy policy allows arbitration at this risk tier.`,
    };
  }

  if (confidence < policy.minimumConfidenceForArbitration && input.riskTier !== "low") {
    return {
      ...baseResult,
      outcomeType: "escalate",
      rationale:
        `Escalate: profile confidence ${confidence} is below the delegated policy's `
        + `minimumConfidenceForArbitration=${policy.minimumConfidenceForArbitration} for a ${input.riskTier}-risk decision `
        + `(${selectedProfile.profileId}).`,
    };
  }

  return {
    ...baseResult,
    outcomeType: "recommend",
    rationale:
      `Recommend a direction with profile confidence ${confidence}; arbitration is not authorized for this risk and confidence combination.`,
  };
}

export interface GateEvaluator {
  (input: DecisionPerspectiveEvaluationInput): DecisionPerspectiveEvaluationResult;
}

export type DecisionGateCaller = {
  client?: string | null;
  apiTokenId?: string | null;
  authSource?: string | null;
  agentId?: string | null;
  threadId?: string | null;
} | null;

type PerspectiveGateBuild = {
  buildId: string;
  planReview: { decision: string; summary: string | null } | null;
  deliberationSummary: {
    plan?: {
      deliberationRunId: string;
      evidenceQuality: string;
      rationaleSummary: string;
    } | null;
  } | null;
};

export function errorClass(error: unknown): string {
  return error instanceof Error && error.name ? error.name : "UnknownError";
}

export function errorMessage(error: unknown): string {
  return getErrorMessage(error);
}

function planDeliberationRunId(build: PerspectiveGateBuild): string | null {
  return build.deliberationSummary?.plan?.deliberationRunId ?? null;
}

/**
 * Lead with the companion's account of why it holds no usable organization
 * guidance (BI-1B165D02), keeping the routed message that says what happens next.
 */
function withGuidanceNotice(resolved: unknown, message: string): string {
  const guidance = (resolved as { organizationGuidance?: { notice?: unknown } } | undefined)?.organizationGuidance;
  return typeof guidance?.notice === "string" ? `${guidance.notice} ${message}` : message;
}

export function failClosedEvaluation(input: {
  profile: DecisionPerspectiveProfile;
  question: string;
  options: string[];
  domainClass: DecisionDomainClass;
  riskTier: DecisionRiskTier;
  error: unknown;
  resolvedProfileChain: string[];
  isWwwd?: boolean;
}): DecisionPerspectiveEvaluationResult {
  const className = errorClass(input.error);
  const isWwwd = input.isWwwd ?? false;
  const rationale = isWwwd
    ? `WWWD evaluation fault: ${className}. Caller risk and declarations determine the review route.`
    : `WWMD evaluation fault: ${className}. Caller risk and declarations determine the review route.`;

  return {
    outcomeType: "escalate",
    selectedProfileId: input.profile.profileId,
    evaluationFault: true,
    fallbackProfileId: null,
    profileVersionId: input.profile.currentVersion.versionId,
    confidenceBefore: 0,
    confidenceAfter: 0,
    confidenceScore: 0,
    coverageGap: false,
    principleConflict: false,
    domainClass: input.domainClass,
    resolvedProfileChain: input.resolvedProfileChain,
    materialCount: 0,
    freshnessDistribution: { current: 0, stale: 0, superseded: 0, contradicted: 0 },
    riskTier: input.riskTier,
    question: input.question,
    options: input.options,
    rationale,
    materialScores: [],
    sources: [],
    gapReason: "material-below-confidence",
  };
}

export function operatorMessageFor(
  evaluation: DecisionPerspectiveEvaluationResult,
  orgProfileSelected = false,
  isWwwd = false,
): string {
  const routedMessage = decisionEscalationMessage(evaluation);
  if (routedMessage) return routedMessage;
  if (isWwwd) {
    const scope = orgProfileSelected
      ? "your organization's recorded stance"
      : "platform defaults (your organization has not recorded a stance here yet)";
    const direction =
      evaluation.stanceAlignment === "approve"
        ? "approving"
        : evaluation.stanceAlignment === "decline"
          ? "declining"
          : null;
    switch (evaluation.outcomeType) {
      case "defer":
        return `No applicable business stance found via ${scope}. ${evaluation.rationale}`;
      case "escalate":
        return `This business decision needs your call (${scope}). ${evaluation.rationale}`;
      case "arbitrate":
        return direction
          ? `Decided ${direction} from ${scope} at ${evaluation.confidenceScore} confidence.`
          : `Decided from ${scope} at ${evaluation.confidenceScore} confidence.`;
      default:
        return direction
          ? `Recommended ${direction} from ${scope} at ${evaluation.confidenceScore} confidence.`
          : `Recommended from ${scope} at ${evaluation.confidenceScore} confidence.`;
    }
  }

  // WWMD (build studio gate)
  if (evaluation.outcomeType === "defer") {
    return `WWMD found a coverage gap for this decision class. ${evaluation.rationale}`;
  }
  if (evaluation.outcomeType === "escalate") {
    return `WWMD requires escalation before implementation starts. ${evaluation.rationale}`;
  }
  if (evaluation.outcomeType === "arbitrate") {
    return `WWMD arbitrated this low-risk decision with ${evaluation.confidenceScore} confidence.`;
  }
  return `WWMD recommends starting implementation with ${evaluation.confidenceScore} confidence.`;
}


export async function evaluatePerspectiveGate(input: {
  db: any;
  organizationId?: string | null | undefined;
  profileId?: string;
  fallbackProfileId?: string;
  question: string;
  options: string[];
  scoredOptions?: DecisionScoredOption[];
  /** The calling coworker's own proposal (BI-AE416D75); see persistDecisionInteraction. */
  proposedOptionId?: string | null;
  domainClass: DecisionDomainClass;
  riskTier: DecisionRiskTier;
  declarations?: DecisionDeclarations;
  routeContext: string;
  build?: PerspectiveGateBuild | null;
  phaseFrom?: string | null;
  phaseTo?: string | null;
  evidence?: DecisionEvidenceItem[];
  triggeredByUserId?: string | null;
  taskRunId?: string | null;
  caller?: DecisionGateCaller;
  recentOverrideCount?: number;
  evaluator?: GateEvaluator;
  resolver?: any;
  now?: Date;
  coverageGapRationale?: string;
  onComplete?: (interactionId: string) => Promise<void> | void;
  alignmentCorpora?: AlignmentCorpora;
  /** Caller-recorded facts merged into the ledger payload; the gate's own fields win. */
  outcomePayloadExtra?: Record<string, unknown>;
  /**
   * BI-7FFFBEE3 slice B: "shadow" when the caller will not act on this verdict.
   * Recorded on the row so the owner inbox never lists it as a decision.
   */
  enforcement?: "shadow" | "enforce";
}): Promise<{
  allowed: boolean;
  interactionId: string;
  evaluation: DecisionPerspectiveEvaluationResult;
  operatorMessage: string;
  orgProfileSelected: boolean;
}> {
  const interactionId = createDecisionInteractionId();
  const isWwwd = input.organizationId !== undefined;
  const prefix = isWwwd ? "wwwd" : "wwmd";
  // The gate this row audits under, independent of which profile doctrine
  // ultimately resolved to (BI-1BE30A9A).
  const gateKey: DecisionGateKey = isWwwd ? "org-business" : "build-studio";
  const now = input.now ?? new Date();
  // BI-AE416D75: attribute a coworker's WWWD decision to it, so the decision
  // reaches the shadow ledger (the BI-6082C235 backfill did this once; nothing
  // did it for later rows).
  const agentId = isWwwd ? await resolveGateDecisionAgentId(input.db, input.caller?.agentId) : null;

  let resolved;
  let profile: DecisionPerspectiveProfile = MARK_DPF_PLATFORM_PROFILE;
  let orgProfileSelected = false;

  try {
    if (isWwwd) {
      // BI-1B165D02: on a development companion this resolves the production
      // authority's guidance snapshot; everywhere else it is the org profile.
      const resolve = input.resolver ?? resolveOrganizationDecisionMaterial;
      resolved = await resolve({
        db: input.db,
        organizationId: input.organizationId,
        domainClass: input.domainClass,
        fallbackProfileId: input.fallbackProfileId,
      });
      profile = resolved.selectedProfile ?? MARK_DPF_PLATFORM_PROFILE;
      orgProfileSelected = resolved.orgProfileSelected;
    } else {
      const resolve = input.resolver ?? resolveProfileMaterial;
      resolved = await resolve({
        db: input.db,
        profileId: input.profileId ?? MARK_DPF_PLATFORM_PROFILE.profileId,
        domainClass: input.domainClass,
      });
      profile = resolved.selectedProfile ?? MARK_DPF_PLATFORM_PROFILE;
    }
  } catch (error) {
    const evaluation = withDecisionEscalation(failClosedEvaluation({
      profile,
      question: input.question,
      options: input.options,
      domainClass: input.domainClass,
      riskTier: input.riskTier,
      error,
      resolvedProfileChain: [input.profileId ?? profile.profileId],
      isWwwd,
    }), input.declarations);

    const invokeEvent = isWwwd ? "wwwd.org-gate.invoked" : "wwmd.gate.invoked";
    console.info(
      `[tool-trace] ${invokeEvent} ${JSON.stringify({
        interactionId,
        organizationId: input.organizationId ?? null,
        domainClass: input.domainClass,
        riskTier: input.riskTier,
        routeContext: input.routeContext,
        featureBuildId: input.build?.buildId ?? null,
        triggeredByUserId: input.triggeredByUserId ?? null,
      })}`
    );

    console.info(
      `[tool-trace] ${prefix}.evaluator.failed ${JSON.stringify({
        interactionId,
        errorClass: errorClass(error),
        errorMessage: errorMessage(error),
      })}`
    );

    await persistDecisionInteraction({
      db: input.db,
      build: input.build,
      evaluation,
      deliberationRunId: input.build ? planDeliberationRunId(input.build) : null,
      triggeredByUserId: input.triggeredByUserId,
      taskRunId: input.taskRunId,
      interactionId,
      routeContext: input.routeContext,
      phaseFrom: input.phaseFrom === undefined ? (input.build ? "plan" : null) : input.phaseFrom,
      phaseTo: input.phaseTo === undefined ? (input.build ? "build" : null) : input.phaseTo,
      gateKey,
      gateFallbackUsed: isWwwd && !orgProfileSelected,
      agentId,
      proposedOptionId: input.proposedOptionId ?? null,
      outcomePayloadExtra: {
        ...(isWwwd ? { orgProfileSelected, decisionOrganizationId: input.organizationId ?? null, caller: input.caller ?? null } : {}),
        ...(input.enforcement === "shadow" ? { enforcement: "shadow" } : {}),
      },
    });

    console.info(
      `[tool-trace] ${prefix}.ledger.written ${JSON.stringify({
        interactionId,
        outcomeType: evaluation.outcomeType,
      })}`
    );

    return {
      allowed: decisionAllowsStep(evaluation),
      interactionId,
      evaluation,
      operatorMessage: withGuidanceNotice(resolved, operatorMessageFor(evaluation, orgProfileSelected, isWwwd)),
      orgProfileSelected,
    };
  }

  const invokeEvent = isWwwd ? "wwwd.org-gate.invoked" : "wwmd.gate.invoked";
  console.info(
    `[tool-trace] ${invokeEvent} ${JSON.stringify({
      interactionId,
      organizationId: input.organizationId ?? null,
      profileId: profile.profileId,
      orgProfileSelected,
      domainClass: input.domainClass,
      riskTier: input.riskTier,
      routeContext: input.routeContext,
      featureBuildId: input.build?.buildId ?? null,
      triggeredByUserId: input.triggeredByUserId ?? null,
    })}`
  );

  console.info(
    `[tool-trace] ${prefix}.profile.resolved ${JSON.stringify({
      interactionId,
      resolvedProfileChain: resolved.resolvedProfileChain,
      materialCount: resolved.materials.length,
      coverageGap: resolved.coverageGap,
      orgProfileSelected,
    })}`
  );

  if (input.build) {
    const phaseFrom = input.phaseFrom ?? "plan";
    const phaseTo = input.phaseTo ?? "build";
    const existing = await findExistingDecisionInteraction({
      db: input.db,
      build: input.build,
      phaseFrom,
      phaseTo,
      profileVersionId: profile.currentVersion.versionId,
    });
    if (existing) {
      console.info(
        `[tool-trace] ${prefix}.idempotent.hit ${JSON.stringify({
          interactionId: existing.interactionId,
          featureBuildId: input.build.buildId,
          phaseFrom,
          phaseTo,
        })}`
      );
      return {
        allowed: decisionAllowsStep(existing.evaluation),
        interactionId: existing.interactionId,
        evaluation: existing.evaluation,
        operatorMessage: withGuidanceNotice(resolved, operatorMessageFor(existing.evaluation, orgProfileSelected, isWwwd)),
        orgProfileSelected,
      };
    }
  }

  const overrides = input.recentOverrideCount
    ?? await getRecentOverrideCount({ db: input.db, profileId: profile.profileId, domainClass: input.domainClass, now });

  let evidence = input.evidence;
  if (!evidence && input.build) {
    evidence = [
      {
        label: "Plan review",
        sourceType: "build-studio-plan-review",
        grade: input.build.planReview?.decision === "pass" ? "A" : "C",
        summary: input.build.planReview?.summary ?? "No plan review summary recorded.",
      },
      ...(input.build.deliberationSummary?.plan
        ? [{
          label: "Plan deliberation",
          sourceType: "deliberation-outcome",
          grade: input.build.deliberationSummary.plan.evidenceQuality === "source-backed" ? "A" as const : "B" as const,
          summary: input.build.deliberationSummary.plan.rationaleSummary,
        }]
        : []),
    ];
  }

  // Content-aware WWWD scoring (BI-7E1F128A): compute how relevant each stance
  // material is to THIS question, so the verdict discriminates by decision
  // content instead of returning a per-domain coverage constant. WWMD (the build
  // gate) keeps its coverage-only path — relevance is only computed when the
  // caller supplied an organizationId. Fail-soft: a relevance error falls through
  // to coverage-only rather than breaking the fail-closed gate.
  let relevanceByMaterialId: Map<string, number> | undefined;
  let relevanceMethod: "semantic" | "lexical" | undefined;
  if (isWwwd && resolved.materials.length > 0) {
    try {
      const { computeStanceRelevance } = await import("./stance-relevance");
      const relevance = await computeStanceRelevance({
        question: input.question,
        materials: resolved.materials,
      });
      relevanceByMaterialId = relevance.relevanceByMaterialId;
      relevanceMethod = relevance.method;
    } catch (error) {
      console.info(
        `[tool-trace] ${prefix}.relevance.failed ${JSON.stringify({
          interactionId,
          errorClass: errorClass(error),
        })}`,
      );
    }
  }

  const evaluator = input.evaluator ?? evaluateDecisionPerspective;
  let evaluation: DecisionPerspectiveEvaluationResult;

  try {
    evaluation = evaluator({
      profile,
      fallbackProfiles: [],
      materials: resolved.materials,
      question: input.question,
      questionDomain: input.domainClass,
      options: input.options,
      scoredOptions: input.scoredOptions,
      riskTier: input.riskTier,
      recentOverrideCount: overrides,
      evidence,
      relevanceByMaterialId,
      relevanceMethod,
    });
  } catch (error) {
    evaluation = failClosedEvaluation({
      profile,
      question: input.question,
      options: input.options,
      domainClass: input.domainClass,
      riskTier: input.riskTier,
      error,
      resolvedProfileChain: resolved.resolvedProfileChain,
      isWwwd,
    });
    console.info(
      `[tool-trace] ${prefix}.evaluator.failed ${JSON.stringify({
        interactionId,
        errorClass: errorClass(error),
        errorMessage: errorMessage(error),
      })}`
    );
  }

  if (resolved.coverageGap) {
    evaluation.outcomeType = "defer";
    evaluation.coverageGap = true;
    evaluation.rationale = input.coverageGapRationale ?? (isWwwd
      ? "No applicable business stance: neither the organization's profile nor any fallback has material for this decision class."
      : "Decision perspective coverage gap: no active profile or fallback profile has applicable material for Build Studio plan advancement.");
    evaluation.resolvedProfileChain = resolved.resolvedProfileChain;
  }
  if (isWwwd && input.alignmentCorpora) applyConstitutionalAlignment({
    evaluation, question: input.question, corpora: input.alignmentCorpora,
  });
  evaluation = withDecisionEscalation({ ...evaluation, riskTier: input.riskTier }, input.declarations);
  evaluation.recommendedOptionId = await resolveGateRecommendedOptionId({
    db: input.db,
    scoredOptions: input.scoredOptions,
    organizationId: input.organizationId ?? null,
    outcomeType: evaluation.outcomeType,
    constitutionalVerdict: evaluation.constitutionalAlignment?.verdict,
  });
  console.info(
    `[tool-trace] ${prefix}.evaluator.complete ${JSON.stringify({
      interactionId,
      confidenceScore: evaluation.confidenceScore,
      outcomeType: evaluation.outcomeType,
      principleConflict: evaluation.principleConflict,
      freshnessDistribution: evaluation.freshnessDistribution,
    })}`
  );

  const persisted = await persistDecisionInteraction({
    db: input.db,
    build: input.build,
    evaluation,
    deliberationRunId: input.build ? planDeliberationRunId(input.build) : null,
    triggeredByUserId: input.triggeredByUserId,
    taskRunId: input.taskRunId,
    interactionId,
    routeContext: input.routeContext,
    phaseFrom: input.phaseFrom === undefined ? (input.build ? "plan" : null) : input.phaseFrom,
    phaseTo: input.phaseTo === undefined ? (input.build ? "build" : null) : input.phaseTo,
    gateKey,
    gateFallbackUsed: isWwwd && !orgProfileSelected,
    agentId,
    proposedOptionId: input.proposedOptionId ?? null,
    outcomePayloadExtra: {
      ...(input.outcomePayloadExtra ?? {}),
      ...(isWwwd ? {
        orgProfileSelected, decisionOrganizationId: input.organizationId ?? null,
        constitutionalAlignment: evaluation.constitutionalAlignment ?? null,
        caller: input.caller ?? null,
      } : {}),
      ...(input.enforcement === "shadow" ? { enforcement: "shadow" } : {}),
    },
  });

  console.info(
    `[tool-trace] ${prefix}.ledger.written ${JSON.stringify({
      interactionId: persisted.interactionId,
      outcomeType: evaluation.outcomeType,
    })}`
  );

  if (input.onComplete) {
    setTimeout(() => {
      Promise.resolve(input.onComplete!(persisted.interactionId)).catch((err: unknown) => {
        console.error(`[tool-trace] gate.onComplete.failed`, {
          interactionId: persisted.interactionId,
          error: String(err),
        });
      });
    });
  }

  return {
    allowed: decisionAllowsStep(evaluation),
    interactionId: persisted.interactionId,
    evaluation,
    operatorMessage: withGuidanceNotice(resolved, operatorMessageFor(evaluation, orgProfileSelected, isWwwd)),
    orgProfileSelected,
  };
}
