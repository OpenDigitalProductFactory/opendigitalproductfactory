import type { ServerReadReviewArtifact } from "./semantic-review-source-sensitivity";
import {
  CHANGE_REVIEW_POLICY_VERSION,
  WORKROOM_PAYLOAD_BOUNDARY_REASON,
  CHANGE_REVIEWER_VERSION,
  LEGACY_CHANGE_REVIEWER_VERSION,
  SEMANTIC_REVIEW_ARTIFACT_CONTRACT_VERSION,
  assessSemanticReviewReceiptFreshness,
  buildSemanticChangeReviewPrompt,
  createSemanticReviewReceipt,
  projectSemanticReviewReceipt,
  type SemanticReviewIdentity,
  type SemanticReviewReceipt,
  type SemanticReviewResult,
  type SemanticReviewRisk,
  type SemanticReviewStaleReason,
} from "./semantic-change-review";
import {
  decideExternalReviewActivation,
  type DeliberationArtifactType,
  type StrategyProfile,
} from "@/lib/deliberation/external-review-activation";
import { validateFailureAnalysis, type FailureVerificationEvidence } from "./failure-analysis";
import { boundReviewEvidence } from "./semantic-review-evidence-budget";
import { FAILURE_ANALYSIS_CHALLENGE_ISSUE } from "./semantic-review-supersession";

export const SEMANTIC_CHANGE_REVIEW_MAX_REPAIR_ROUNDS = 2;

export type SemanticChangeReviewSurface = "external" | "build-studio";
export type SemanticChangeReviewMode = "shadow" | "enforce";

export interface SemanticChangeReviewOperationInput {
  surface: SemanticChangeReviewSurface;
  authorSurface: string;
  artifactType: DeliberationArtifactType;
  title: string;
  artifact: string;
  /**
   * The commit range the server itself read `artifact` from (BI-FC2AF393).
   * Set only by the server after that read, never from caller input; absent
   * for a pasted artifact. It lets routing prove the diff is published
   * (BI-3D5AC133).
   */
  artifactSource?: { baseSha: string; headSha: string };
  verificationEvidence: string;
  failureAnalysis?: unknown;
  resolvedFailureEvidence?: FailureVerificationEvidence[];
  changedFiles: readonly string[];
  identity: Omit<SemanticReviewIdentity, "policyVersion" | "reviewerVersion"> &
    Partial<Pick<SemanticReviewIdentity, "policyVersion" | "reviewerVersion">>;
  priorReceipt?: SemanticReviewReceipt | null;
  repairRound?: number;
  risk?: SemanticReviewRisk;
  sensitivityFloor?: StrategyProfile;
  mode?: SemanticChangeReviewMode;
}

export interface SemanticChangeReviewDispatchContext {
  strategyProfile: StrategyProfile;
  reviewerId: "change-reviewer";
  specialistIds: readonly string[];
  surface: SemanticChangeReviewSurface;
  /** The reviewed Workroom; its own sensitivity sets the review's routing (BI-9F620FE1). */
  capsuleId?: string;
  /** A diff the server read from source, offered for publication proof (BI-3D5AC133). */
  serverRead?: ServerReadReviewArtifact;
}

export interface SemanticChangeReviewOperationDeps {
  /** Persisted packet executor pins its original contract; never an MCP caller option. */
  legacyContract?: boolean;
  dispatch(
    prompt: string,
    context: SemanticChangeReviewDispatchContext,
  ): Promise<SemanticReviewResult>;
}

export interface SemanticChangeReviewOperationResult {
  receipt: SemanticReviewReceipt;
  evidence: ReturnType<typeof projectSemanticReviewReceipt>;
  activation: ReturnType<typeof decideExternalReviewActivation>;
  staleReasons: SemanticReviewStaleReason[];
  reusedFreshReceipt: boolean;
  repairLimitReached: boolean;
  mayPublish: boolean;
  nextAction: "publish" | "repair" | "retry-review" | "operator-review" | "shadow-observe" | "internal-review-recovery";
}

const DOC_ONLY_PATH = /^(?:docs\/|[^/]+\.md$)|\.(?:md|mdx|txt)$/i;
const RUNTIME_CODE_PATH = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rs|java|kt|sql|prisma|sh|ps1)$/i;

function docsOnly(files: readonly string[]): boolean {
  return files.length > 0 && files.every((file) => DOC_ONLY_PATH.test(file.replaceAll("\\", "/")));
}

function includesRuntimeCode(files: readonly string[]): boolean {
  return files.some((file) => RUNTIME_CODE_PATH.test(file.replaceAll("\\", "/")));
}

export function resolveSemanticReviewRisk(
  input: SemanticChangeReviewOperationInput,
): SemanticReviewRisk {
  if (input.risk) return input.risk;
  if (docsOnly(input.changedFiles)) return "low";
  if (input.artifactType === "code-change" || includesRuntimeCode(input.changedFiles)) return "high";
  return "medium";
}

export function resolveSemanticReviewCoordination(input: SemanticChangeReviewOperationInput,
  legacyContract = SEMANTIC_REVIEW_ARTIFACT_CONTRACT_VERSION === 1): {
  identity: SemanticReviewIdentity;
  risk: SemanticReviewRisk;
} {
  const specialistIds = [...new Set([
    ...input.identity.specialistIds,
    ...selectSemanticReviewSpecialists(input.changedFiles),
  ])].sort();
  if (input.identity.artifactType && input.identity.artifactType !== input.artifactType) {
    throw new Error("Semantic review artifact type does not match its identity.");
  }
  const identity: SemanticReviewIdentity = {
    ...input.identity,
    artifactType: legacyContract ? undefined : input.artifactType,
    policyVersion: CHANGE_REVIEW_POLICY_VERSION,
    reviewerVersion: legacyContract ? (input.identity.reviewerVersion ?? LEGACY_CHANGE_REVIEWER_VERSION) : CHANGE_REVIEWER_VERSION,
    specialistIds,
    failureAnalysisDigest: validateFailureAnalysis(input.failureAnalysis, input.identity, input.resolvedFailureEvidence ?? []).digest ?? undefined,
  };
  requireStableIdentity(identity);
  return { identity, risk: resolveSemanticReviewRisk(input) };
}

/**
 * Content-scoped branches reuse the already-governed dormant specialists from
 * BI-663A6346. This selector contributes reviewer identities to receipt
 * freshness; dispatch adapters decide how to execute the branches.
 */
export function selectSemanticReviewSpecialists(changedFiles: readonly string[]): string[] {
  const specialists = new Set<string>();
  for (const original of changedFiles) {
    const file = original.replaceAll("\\", "/").toLowerCase();
    if (/\.(?:tsx|jsx|css|scss)$/.test(file)) specialists.add("AGT-903");
    if (file.includes("/prisma/") || /(?:schema\.prisma|migration\.sql)$/.test(file)) {
      specialists.add("AGT-902");
    }
    if (/(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/.test(file)) {
      specialists.add("AGT-131");
    }
    if (file.includes("/architecture/") || /(?:^|\/)(?:agents\.md|.*(?:spec|plan).*\.md)$/.test(file)) {
      specialists.add("AGT-181");
    }
  }
  return [...specialists].sort();
}

function requireStableIdentity(identity: SemanticReviewIdentity): void {
  if (
    !identity.capsuleId.trim() ||
    !identity.baseTreeHash.trim() ||
    !identity.headTreeHash.trim() ||
    !identity.diffDigest.trim()
  ) {
    throw new Error("Semantic change review requires a stable committed tree identity before publication.");
  }
}

function resultForReceipt(args: {
  receipt: SemanticReviewReceipt;
  activation: ReturnType<typeof decideExternalReviewActivation>;
  staleReasons?: SemanticReviewStaleReason[];
  reusedFreshReceipt?: boolean;
  repairRound: number;
  mode: SemanticChangeReviewMode;
}): SemanticChangeReviewOperationResult {
  const failed = args.receipt.result.decision === "fail";
  const inconclusive = args.receipt.result.decision === "inconclusive";
  const repairLimitReached = failed && args.repairRound >= SEMANTIC_CHANGE_REVIEW_MAX_REPAIR_ROUNDS;
  const mandatory = Boolean(args.receipt.failureAnalysisDigest);
  const adequate = args.receipt.result.failureAnalysisReview?.adequate === true
    && args.receipt.result.failureAnalysisReview.rationale.trim().length >= 20;
  const mayPublish = mandatory ? !failed && !inconclusive && adequate : args.mode === "shadow" || (!failed && !inconclusive);
  const boundaryRefusal = inconclusive
    && args.receipt.result.inconclusiveReason?.split(",").includes(WORKROOM_PAYLOAD_BOUNDARY_REASON);
  const nextAction: SemanticChangeReviewOperationResult["nextAction"] = boundaryRefusal
    ? "repair"
    : mandatory && repairLimitReached
    ? "internal-review-recovery"
    : !mandatory && args.mode === "shadow" && (failed || inconclusive)
    ? "shadow-observe"
    : inconclusive
      ? "retry-review"
    : repairLimitReached
      ? "operator-review"
      : failed || (mandatory && !adequate)
        ? "repair"
        : "publish";
  return {
    receipt: args.receipt,
    evidence: projectSemanticReviewReceipt(args.receipt),
    activation: args.activation,
    staleReasons: args.staleReasons ?? [],
    reusedFreshReceipt: args.reusedFreshReceipt ?? false,
    repairLimitReached,
    mayPublish,
    nextAction,
  };
}

export async function runSemanticChangeReview(
  input: SemanticChangeReviewOperationInput,
  deps: SemanticChangeReviewOperationDeps,
): Promise<SemanticChangeReviewOperationResult> {
  const { identity, risk } = resolveSemanticReviewCoordination(input, deps.legacyContract);
  const activation = decideExternalReviewActivation({
    artifactType: input.artifactType,
    authorSurface: input.authorSurface,
    risk,
    sensitivityFloor: input.sensitivityFloor,
  });
  const repairRound = Math.max(0, input.repairRound ?? 0);
  const mode = input.mode ?? "enforce";

  const analysis = validateFailureAnalysis(input.failureAnalysis, identity, input.resolvedFailureEvidence ?? []);
  if (!analysis.valid) {
    const receipt = createSemanticReviewReceipt({ identity, disposition: "reviewed", risk,
      result: { decision: "fail", summary: `Failure analysis requires repair: ${analysis.reasons.join(", ")}`,
        issues: analysis.reasons.map(description => ({ severity: "critical" as const, description })) } });
    return { ...resultForReceipt({ receipt, activation, repairRound, mode: "enforce" }),
      mayPublish: false, nextAction: "repair" };
  }

  if (input.priorReceipt) {
    const freshness = assessSemanticReviewReceiptFreshness(input.priorReceipt, identity);
    // A matching tree is not proof of the independent review now required.
    // Automatic receipts must take the same review path as an uncached input.
    if (freshness.fresh && input.priorReceipt.disposition === "reviewed"
      && input.priorReceipt.result.decision !== "inconclusive") {
      return resultForReceipt({
        receipt: input.priorReceipt,
        activation,
        reusedFreshReceipt: true,
        repairRound,
        mode,
      });
    }
    const reviewed = await performReview({ input, identity, activation, risk, deps });
    return resultForReceipt({
      receipt: reviewed,
      activation,
      staleReasons: freshness.reasons,
      repairRound,
      mode,
    });
  }

  const receipt = await performReview({ input, identity, activation, risk, deps });
  return resultForReceipt({ receipt, activation, repairRound, mode });
}

async function performReview(args: {
  input: SemanticChangeReviewOperationInput;
  identity: SemanticReviewIdentity;
  activation: ReturnType<typeof decideExternalReviewActivation>;
  risk: SemanticReviewRisk;
  deps: SemanticChangeReviewOperationDeps;
}): Promise<SemanticReviewReceipt> {
  const { prompt, context } = prepareSemanticReviewDispatch(args.input, args.identity, args.activation.strategyProfile);
  const result = await args.deps.dispatch(prompt, context);
  if (result.decision === "pass" && (!result.failureAnalysisReview?.adequate || result.failureAnalysisReview.rationale.trim().length < 20)) {
    result.decision = "fail";
    result.issues = [...result.issues, { severity: "critical", description: FAILURE_ANALYSIS_CHALLENGE_ISSUE }];
  }
  return { ...createSemanticReviewReceipt({
    identity: args.identity,
    disposition: "reviewed",
    risk: args.risk,
    result,
    rationale: args.activation.reason,
  }), failureAnalysis: args.input.failureAnalysis };
}

/** Exact inputs shared by the durable worker and its routing verifier. */
export function prepareSemanticReviewDispatch(input: SemanticChangeReviewOperationInput,
  identity: SemanticReviewIdentity, strategyProfile: StrategyProfile) {
  const prompt = buildSemanticChangeReviewPrompt({
    artifactType: identity.artifactType,
    requireFailureAnalysis: true,
    title: input.title,
    artifact: input.artifact,
    verificationEvidence: `${input.verificationEvidence}\n\nFAILURE ANALYSIS:\n${JSON.stringify(input.failureAnalysis)}\n\nRESOLVED EVIDENCE:\n${JSON.stringify(boundReviewEvidence(input.resolvedFailureEvidence))}\n\nChallenge omitted failure modes and real business/user effects, claimed eliminations, prevention, containment, detection, recovery, final-change evidence and accountable residual risk. Scale depth to consequences. Missing credible analysis is blocking. Do not accept empty checkboxes or exhaustive zero-risk claims. Routine technical review recovery belongs to internal engineering; do not ask the business owner to select reviewers or approve technical details.`,
  });
  const context: SemanticChangeReviewDispatchContext = {
    strategyProfile,
    reviewerId: "change-reviewer",
    specialistIds: identity.specialistIds,
    surface: input.surface,
    capsuleId: identity.capsuleId,
    ...(input.artifactSource ? { serverRead: { artifact: input.artifact, ...input.artifactSource,
      baseTreeHash: identity.baseTreeHash, headTreeHash: identity.headTreeHash } } : {}),
  };
  return { prompt, context };
}
