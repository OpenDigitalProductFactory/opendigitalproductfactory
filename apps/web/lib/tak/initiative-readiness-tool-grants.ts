import { createHash } from "node:crypto";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import { ARTIFACT_AUTHOR_RECOVERY, readinessRequirement } from "@/lib/backlog/initiative-readiness/readiness-guidance";
import type { InitiativeGateKey } from "@/lib/backlog/initiative-readiness/receipt-schema";
import type {
  InitiativeReadinessDecision,
  ReadinessCode,
  ReadinessRequirementResult,
} from "@/lib/backlog/initiative-readiness/types";
import type { ToolDefinition } from "@/lib/mcp-tool-types";
import { createObjectiveMappingRequestKey } from "@/lib/mcp-task-objective-mapping-request-key";
import { formatInitiativeReviewObjective, IMMUTABLE_REVIEW_READER_TOOL as IMMUTABLE_READER_TOOL } from "./initiative-review-objective";
import { BUILD_ARTIFACT_REVISION_READER_TOOL } from "./terminal-tool-policy";
import { specApprovalSeparation, type SpecApprovalSeparationDb } from "./spec-approval-separation";

export type InitiativeReadinessLane = {
  capability: NonNullable<ToolDefinition["requiredCapability"]>;
  grant: string;
  gates: readonly InitiativeGateKey[];
  accountableRoles: readonly string[];
  independent: boolean;
};

/** Recovery may propose objective mapping; it is not an approval receipt gate. */
export type InitiativeRecoveryGate = InitiativeGateKey | "objective-mapping";

/** One registry drives disclosure, receipt validation, and recovery routing. */
export const INITIATIVE_READINESS_LANES: Record<string, InitiativeReadinessLane> = {
  record_initiative_evidence: { capability: "manage_backlog", grant: "initiative_evidence_write", gates: ["classification", "research", "dependency-disposition"], accountableRoles: ["design-author", "portfolio-management", "acceptance-reviewer"], independent: false },
  record_plan_backlog_coverage: { capability: "manage_backlog", grant: "backlog_write", gates: ["dependency-disposition"], accountableRoles: ["implementation-planner"], independent: false },
  record_initiative_design_review: { capability: "manage_backlog", grant: "initiative_design_review", gates: ["design-spec", "spec-approval", "plan-review"], accountableRoles: ["design-checklist-reviewer", "plan-reviewer"], independent: true },
  record_initiative_architecture_review: { capability: "manage_ea_model", grant: "initiative_architecture_review", gates: ["architecture-review"], accountableRoles: ["architecture-reviewer"], independent: true },
  record_initiative_data_review: { capability: "manage_ea_model", grant: "initiative_data_review", gates: ["data-review"], accountableRoles: ["data-reviewer"], independent: true },
  record_initiative_ux_review: { capability: "manage_backlog", grant: "initiative_ux_review", gates: ["ux-fit-review"], accountableRoles: ["ux-reviewer"], independent: true },
  record_initiative_security_review: { capability: "manage_compliance", grant: "initiative_security_review", gates: ["security-review"], accountableRoles: ["security-reviewer"], independent: true },
  record_initiative_compliance_review: { capability: "manage_compliance", grant: "initiative_compliance_review", gates: ["compliance-review"], accountableRoles: ["compliance-reviewer"], independent: true },
  record_initiative_domain_review: { capability: "manage_backlog", grant: "initiative_domain_review", gates: ["domain-review"], accountableRoles: ["domain-reviewer"], independent: true },
  // Break-fix PIR (BI-F2FEC1EB): independent by construction — the declarer authored the repair.
  record_initiative_post_implementation_review: { capability: "manage_backlog", grant: "initiative_design_review", gates: ["post-implementation-review"], accountableRoles: ["post-implementation-reviewer"], independent: true },
  record_initiative_archetype_review: { capability: "manage_taxonomy", grant: "initiative_archetype_review", gates: ["archetype-provisioning", "archetype-completeness"], accountableRoles: ["archetype-steward"], independent: true },
};

/** Static mirror keeps source-policy audits and runtime disclosure on one exact grant map. */
export const INITIATIVE_READINESS_TOOL_GRANTS: Record<string, string[]> = {
  record_initiative_evidence: ["initiative_evidence_write"],
  record_plan_backlog_coverage: ["backlog_write"],
  record_initiative_design_review: ["initiative_design_review"],
  record_initiative_architecture_review: ["initiative_architecture_review"],
  record_initiative_data_review: ["initiative_data_review"],
  record_initiative_ux_review: ["initiative_ux_review"],
  record_initiative_security_review: ["initiative_security_review"],
  record_initiative_compliance_review: ["initiative_compliance_review"],
  record_initiative_domain_review: ["initiative_domain_review"],
  record_initiative_archetype_review: ["initiative_archetype_review"],
  record_initiative_post_implementation_review: ["initiative_design_review"],
};

export function readinessLaneForRole(role: string): { toolName: string; lane: InitiativeReadinessLane } | null {
  if (role === "acceptance-reviewer") return { toolName: "record_initiative_evidence",
    lane: { ...INITIATIVE_READINESS_LANES.record_initiative_evidence!, independent: true } };
  for (const [toolName, lane] of Object.entries(INITIATIVE_READINESS_LANES)) {
    if (lane.accountableRoles.includes(role)) return { toolName, lane };
  }
  return null;
}

/** Disposition separates duties without changing the same writer's author-side research. */
export function readinessLaneForGate(toolName: string, gate: string): InitiativeReadinessLane | undefined {
  const lane = INITIATIVE_READINESS_LANES[toolName];
  return lane && toolName === "record_initiative_evidence" && gate === "dependency-disposition"
    ? { ...lane, independent: true } : lane;
}

/**
 * The exact immutable identity a dispatched reviewer is bound to. Shaped to
 * satisfy `parseInitiativeReviewBinding` so a server-issued route is executable
 * as-issued, without the caller reshaping — or inventing — any part of it.
 */
export type InitiativeReviewBindingPacket = {
  writerToolName: string;
  itemId: string;
  gate: InitiativeRecoveryGate;
  expectedCurrentBaselineId: string | null;
  eligibleEvidenceActivityIds?: string[];
  workroomRef?: {
    kind: "workroom-head";
    workroomId: string;
    repositoryFullName: string;
    branchName: string;
    headSha: string;
  };
  artifactRef:
    | { kind: "document-version"; repositoryFullName: string; versionId: string; valueDigest: string }
    | {
      kind: "repo-blob-at-commit";
      repositoryFullName: string;
      commitSha: string;
      path: string;
      providerBlobId: string;
    }
    | {
      kind: "feature-build-revision";
      repositoryFullName: string;
      revisionId: string;
      valueDigest: string;
    }
    | {
      kind: "repo-commit-range";
      repositoryFullName: string;
      ranges: Array<{ baseSha: string; headSha: string }>;
      digest: string;
    };
};

export type InitiativeReviewerRecovery = {
  identityRepair?: {
    toolName: "adopt_worktree";
    missingFields: Array<"baseSha" | "headSha">;
    retainedFields: Record<string, string>;
    packet: Record<string, string>;
  };
  reviewerRoutes: Array<{
    accountableRole: string;
    toolName: string;
    grant: string;
    gate: InitiativeRecoveryGate;
    targetAgentId: string;
    targetDisplayName: string;
    independent: boolean;
    workroomId: string;
    repositoryFullName: string;
    branchName: string;
    headSha: string;
    requestCoworker: {
      targetAgent: string;
      objective: string;
      questionPacketSummary: string;
      requestKey: string;
      tier: 2;
      enteredVia: "handoff";
      /**
       * Present together or not at all. Absent only for a lane whose writer the
       * binding contract does not cover (`record_plan_backlog_coverage` is not a
       * `record_initiative_*` writer, so `parseInitiativeReviewBinding` rejects
       * it); that lane reviews no immutable bytes and needs no artifact identity.
       */
      requiredToolNames?: string[];
      initiativeReviewBinding?: InitiativeReviewBindingPacket;
    };
  }>;
  escalations: Array<{
    accountableRole: string;
    toolName: string;
    grant: string;
    /**
     * Why the caller cannot route this gate to a reviewer.
     *
     * - "no-eligible-reviewer": nobody holds the grant in a production, active,
     *   unarchived state. Somebody must be assigned or activated.
     * - "reviewer-independence-unavailable": the current design review or the
     *   relevant principal identities could not be verified.
     * - "dispatch-context-required": an eligible reviewer WAS found, but no
     *   Workroom branch + immutable head was supplied to bind the request to.
     *   Nothing is wrong with the reviewer roster.
     * - "no-canonical-artifact": an eligible reviewer AND an immutable head were
     *   both found, but the canonical design could not be resolved from the
     *   repository provider, so no binding can be issued. Again, nothing is
     *   wrong with the reviewer roster.
     *
     * The first two were one value until 2026-08-26. Reporting a found reviewer
     * as "no-eligible-reviewer" reads as a permanent dead end and sends the
     * caller hunting for missing grants instead of supplying what is actually
     * missing.
     */
    reason: "no-eligible-reviewer" | "reviewer-independence-unavailable" | "dispatch-context-required" | "no-canonical-artifact" | "no-eligible-evidence" | "research-evidence-required";
    nextAction: string;
  }>;
  /**
   * Unmet requirements whose accountable role has no writer lane. They are
   * reported rather than dropped: a requirement that vanishes from recovery
   * reads as satisfied, which is the worse failure (BI-9FE775F9).
   */
  unroutable: Array<{
    accountableRole: string;
    code: ReadinessCode;
    nextAction: string;
  }>;
};

export type InitiativeRecoveryDispatchContext = {
  workroomId: string;
  repositoryFullName: string;
  branchName: string;
  headSha: string;
};

/**
 * The canonical design the reviewer must inspect, resolved from the repository
 * provider by the caller. This module stays free of provider I/O so it remains
 * a pure routing decision over evidence it is handed.
 */
export type InitiativeRecoveryCanonicalArtifact =
  | { resolved: true; kind: "document-version"; versionId: string; valueDigest: string }
  // A retained baseline already owns its immutable commit. Newly discovered
  // branch artifacts omit it and inherit the Workroom head below.
  | { resolved: true; kind?: "repo-blob-at-commit"; path: string; providerBlobId: string; commitSha?: string }
  // BI-926A7E90: a Build Studio design is an accepted `BuildArtifactRevision`,
  // bound by revision id and value digest and read with
  // `read_build_artifact_revision`. No repository artifact exists for it.
  | { resolved: true; kind: "feature-build-revision"; revisionId: string; valueDigest: string; buildId: string }
  // BI-46E344FE: a merged repair's whole change, for the post-implementation review.
  | { resolved: true; kind: "repo-commit-range"; ranges: Array<{ baseSha: string; headSha: string }>; digest: string }
  | { resolved: false; nextAction: string };

type ResolvedRecoveryArtifact = Extract<InitiativeRecoveryCanonicalArtifact, { resolved: true }>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type RecoveryArtifactInput = DistributiveOmit<ResolvedRecoveryArtifact, "resolved">;

export type GrantHolderRow = {
  grantKey: string;
  agent: {
    agentId: string;
    displayName: string;
    status: string;
    archived: boolean;
    lifecycleStage: string;
  };
};

export type ReviewerRouteDb = SpecApprovalSeparationDb & {
  agentToolGrant?: { findMany(args: unknown): Promise<GrantHolderRow[]> };
  backlogItem?: { findUnique?(args: { where: { itemId: string }; select: { claimedByAgentId: true } })
    : Promise<{ claimedByAgentId: string | null } | null> };

};

/**
 * The active, production, unarchived holders of any of `grants`, one row per
 * (agent, grant), in deterministic order (agent id, then grant key). The one
 * eligibility rule every lane owner is picked by: the reviewer routes below
 * and the acceptance sweep's execution-evidence lane (BI-7C7E8CAC).
 */
export async function loadEligibleGrantHolders(db: ReviewerRouteDb, grants: readonly string[]): Promise<GrantHolderRow[]> {
  if (!db.agentToolGrant || grants.length === 0) return [];
  const rows = await db.agentToolGrant.findMany({
    where: {
      grantKey: { in: [...grants] },
      agent: { status: "active", archived: false, lifecycleStage: "production" },
    },
    select: {
      grantKey: true,
      agent: { select: { agentId: true, displayName: true, status: true, archived: true, lifecycleStage: true } },
    },
  });
  return rows
    .filter((row) => row.agent.status === "active" && !row.agent.archived && row.agent.lifecycleStage === "production")
    .sort((left, right) =>
      left.agent.agentId.localeCompare(right.agent.agentId)
      || left.grantKey.localeCompare(right.grantKey));
}

const IMMUTABLE_READER_GRANT = "file_read";

function isBindableReviewWriter(toolName: string): boolean {
  return toolName.startsWith("record_initiative_");
}

/**
 * BI-3B323B6A: a small or medium shape owes NO canonical design (gate table,
 * 2026-09-02 proportional-gates design §4): research is the reproduction plus
 * the failing-to-passing proof, recorded by the author. Routing that lane
 * through the spec-bound reviewer packet asked the author to commit a spec
 * solely to receive a route — the terminal path already refuses to do that
 * (shape-lane-escalations.ts researchLaneEscalation, BI-7876699F); the claim path
 * now says the same thing. The escalation names the author's writer and the
 * evidence it needs; it grants nothing.
 */
function isAuthorResearchLane(decision: InitiativeReadinessDecision, entry: ReadinessRequirementResult): boolean {
  const shape = decision.shapeDecision?.effective;
  return entry.code === "RESEARCH_REQUIRED" && (shape === "small" || shape === "medium");
}

const AUTHOR_RESEARCH_NEXT_ACTION =
  "Research for this delivery shape is the reproduction, and its author records it: call record_initiative_evidence with gate \"research\", citing the defect or gap on a named ref (commit or branch + file + line) and the failing-to-passing proof. No canonical design is required — the shape does not owe one — so do not commit a spec to obtain a reviewer route.";

// BI-6EB2DBBB: a small fix needs no separately granted writer. Its reproduction,
// recorded as execution evidence, satisfies research at claim — the path an
// external session can actually reach.
const SMALL_FIX_RESEARCH_NEXT_ACTION =
  "Research for a small fix is its reproduction, recorded as execution evidence: call record_execution_evidence on this item with kind \"source_verified\" (the defect on a named ref, with its URL) and kind \"test_pass\" (the failing-to-passing test), then claim again. record_initiative_evidence(gate: \"research\") also satisfies it where that grant is held. No canonical design is required, so do not commit a spec to obtain a reviewer route.";

// BI-77C600B2: the research receipt cites a commit on a LIVE workroom, and an
// implementation claim refused here binds none. Without this step the receipt is
// refused ("claim or adopt the branch first") and the claim it points back to is
// refused again at this gate. A design claim owes no research, so it binds the
// room the receipt needs.
const RESEARCH_RECEIPT_ORDER =
  " The receipt cites a commit on a live workroom, and this refused claim bound none: first claim with workIntent \"design\" (it does not owe research), then record the receipt, then claim with workIntent \"implementation\" again.";

function authorResearchNextAction(decision: InitiativeReadinessDecision): string {
  return (decision.shapeDecision?.effective === "small" && decision.profile === "fix"
    ? SMALL_FIX_RESEARCH_NEXT_ACTION
    : AUTHOR_RESEARCH_NEXT_ACTION) + RESEARCH_RECEIPT_ORDER;
}

/** Resolve actionable, exact-grant reviewer routes without changing readiness. */
export async function resolveInitiativeReviewerRecovery(input: {
  decision: InitiativeReadinessDecision;
  currentAgentId: string | null;
  db: ReviewerRouteDb;
  dispatchContext: InitiativeRecoveryDispatchContext | null;
  canonicalArtifact?: InitiativeRecoveryCanonicalArtifact | null;
  /** Exact plan selected by the baseline-validated coverage projection. */
  planArtifact?: InitiativeRecoveryCanonicalArtifact | null;
  expectedCurrentBaselineId?: string | null;
  eligibleEvidenceActivityIds?: readonly string[];
  /** Server-owned independent-review history predicate; the original name is retained for compatibility. */
  isPlanReviewExhausted?: ((packet: ReturnType<typeof requestCoworkerPacket>) => Promise<boolean>) & {
    /** Preserve an exact owned legacy task's identity before checking its budget. */
    resolvePacket?: (packet: ReturnType<typeof requestCoworkerPacket>) => Promise<ReturnType<typeof requestCoworkerPacket>>;
  };
  isReviewerEligible?: (agentId: string) => Promise<boolean>;
}): Promise<InitiativeReviewerRecovery> {
  const requirements = [...input.decision.blockers, ...input.decision.unmet];
  const requested: Array<{
    entry: ReadinessRequirementResult;
    role: string;
    route: NonNullable<ReturnType<typeof readinessLaneForRole>>;
    gate: InitiativeRecoveryGate;
  }> = [];
  const unroutable: InitiativeReviewerRecovery["unroutable"] = [];
  for (const entry of requirements) {
    const route = readinessLaneForRole(entry.accountableRole);
    const gate = route ? recoveryGate(entry, route.lane) : null;
    if (route && gate) {
      requested.push({ entry, role: entry.accountableRole, route: gate === "dependency-disposition"
        ? { ...route, lane: readinessLaneForGate(route.toolName, gate) ?? route.lane } : route, gate });
      continue;
    }
    unroutable.push({
      accountableRole: entry.accountableRole,
      code: entry.code,
      nextAction: UNROUTABLE_REMEDIES[entry.code]
        ?? `No writer lane records ${entry.code}. Resolve it through the ${entry.accountableRole} surface that owns it.`,
    });
  }
  const sequenced = sequenceBaselineBeforePlanCoverage(
    requested,
    input.expectedCurrentBaselineId ?? null,
  );
  const distinct = [...new Map(sequenced.map((entry) => [
    `${entry.role}:${entry.route.toolName}:${entry.gate}`,
    entry,
  ])).values()];
  if (distinct.length === 0) return { reviewerRoutes: [], escalations: [], unroutable };

  const grants = [...new Set([
    ...distinct.map((entry) => entry.route.lane.grant),
    ...(distinct.some((entry) => isBindableReviewWriter(entry.route.toolName))
      ? [IMMUTABLE_READER_GRANT]
      : []),
  ])];
  const deterministicRows = await loadEligibleGrantHolders(input.db, grants);
  const grantsByAgent = new Map<string, Set<string>>();
  for (const row of deterministicRows) {
    const held = grantsByAgent.get(row.agent.agentId) ?? new Set<string>();
    held.add(row.grantKey);
    grantsByAgent.set(row.agent.agentId, held);
  }

  const reviewerRoutes: InitiativeReviewerRecovery["reviewerRoutes"] = [];
  const escalations: InitiativeReviewerRecovery["escalations"] = [];
  const claimant = distinct.some(({ gate, route }) => gate === "dependency-disposition" && route.lane.independent)
    ? await input.db.backlogItem?.findUnique?.({ where: { itemId: input.decision.subject.id }, select: { claimedByAgentId: true } }).catch(() => null)
    : null;
  for (const entry of distinct) {
    if (isAuthorResearchLane(input.decision, entry.entry)) {
      escalations.push({
        accountableRole: entry.role,
        toolName: entry.route.toolName,
        grant: entry.route.lane.grant,
        reason: "research-evidence-required",
        nextAction: authorResearchNextAction(input.decision),
      });
      continue;
    }
    const bindable = isBindableReviewWriter(entry.route.toolName);
    const requiredGrants = bindable
      ? [entry.route.lane.grant, IMMUTABLE_READER_GRANT]
      : [entry.route.lane.grant];
    const independentDisposition = entry.gate === "dependency-disposition" && entry.route.lane.independent;
    if (independentDisposition && !claimant) {
      escalations.push({ accountableRole: entry.role, toolName: entry.route.toolName, grant: entry.route.lane.grant,
        reason: "no-eligible-reviewer", nextAction: "Verify the item's current claim before selecting an independent dependency disposer." });
      continue;
    }
    let candidates = deterministicRows.filter((row) =>
      row.grantKey === entry.route.lane.grant
      && requiredGrants.every((grant) => grantsByAgent.get(row.agent.agentId)?.has(grant))
      && (!entry.route.lane.independent || row.agent.agentId !== input.currentAgentId)
      && (!independentDisposition || row.agent.agentId !== claimant?.claimedByAgentId));
    const design = input.canonicalArtifact;
    const separation = entry.gate === "spec-approval" && input.dispatchContext && design?.resolved
      && (!design.kind || design.kind === "repo-blob-at-commit") && input.decision.subject.kind === "backlog-item"
      ? await specApprovalSeparation(input.db, input.decision.subject.id, input.dispatchContext.repositoryFullName,
        design, candidates.map((candidate) => candidate.agent.agentId))
      : null;
    if (separation?.state === "unavailable") {
      escalations.push({
        accountableRole: entry.role, toolName: entry.route.toolName, grant: entry.route.lane.grant,
        reason: "reviewer-independence-unavailable",
        nextAction: "Verify the current design-spec receipt and the reviewer and artifact author identities, then retry this Workroom's spec approval.",
      });
      continue;
    }
    if (separation?.state === "current-pass") {
      candidates = candidates.filter((candidate) => !separation.excludedAgentIds.has(candidate.agent.agentId));
    }
    if (input.isReviewerEligible) {
      const eligibility = await Promise.all(candidates.map(async (row) => ({ row, allowed: await input.isReviewerEligible!(row.agent.agentId) })));
      candidates = eligibility.filter((entry) => entry.allowed).map((entry) => entry.row);
    }
    let candidate: GrantHolderRow | undefined = candidates[0];
    if (candidate) {
      if (!input.dispatchContext) {
        escalations.push({
          accountableRole: entry.role,
          toolName: entry.route.toolName,
          grant: entry.route.lane.grant,
          reason: "dispatch-context-required",
          nextAction: `Eligible reviewer ${candidate.agent.agentId} holds ${requiredGrants.join(" and ")}; supply the Workroom branch and immutable head to dispatch. Do not synthesize reviewer artifact bindings.`,
        });
        continue;
      }
      // Only an initiative-review writer can carry a binding: the consumer's
      // `parseInitiativeReviewBinding` requires `record_initiative_*`, so
      // binding `record_plan_backlog_coverage` produces a route the callee
      // rejects — the very defect this lane routing exists to end. Plan coverage
      // is not a review of immutable bytes, so it carries no artifact identity
      // and is not blocked by one being unresolvable (BI-9FE775F9).
      const artifact = entry.gate === "plan-review"
        ? input.planArtifact ?? { resolved: false as const, nextAction: "Record valid plan coverage against the current baseline, then retry plan review. The design cannot substitute for the implementation plan." }
        : input.canonicalArtifact ?? null;
      if (bindable && (!artifact || !artifact.resolved)) {
        // A route without a binding is not a lesser route — it is an unusable
        // one: `request_coworker` rejects `requiredToolNames` unless the binding
        // comes with it, so emitting it would spend a dispatch and a TaskRun to
        // fail at the callee. Escalate with the remedy instead.
        escalations.push({
          accountableRole: entry.role,
          toolName: entry.route.toolName,
          grant: entry.route.lane.grant,
          reason: "no-canonical-artifact",
          nextAction: artifact?.resolved === false
            ? artifact.nextAction
            : "The canonical design artifact could not be resolved from the repository provider, so no immutable reviewer binding can be issued. Resolve the canonical design, then retry.",
        });
        continue;
      }
      const eligibleEvidenceActivityIds = entry.gate === "objective-mapping"
        ? normalizeEligibleEvidenceActivityIds(input.eligibleEvidenceActivityIds)
        : null;
      if (entry.gate === "objective-mapping" && !eligibleEvidenceActivityIds) {
        escalations.push({
          accountableRole: entry.role,
          toolName: entry.route.toolName,
          grant: entry.route.lane.grant,
          reason: "no-eligible-evidence",
          nextAction: "Record bounded passing evidence for this backlog item after the current objective baseline, then retry objective mapping. Do not invent or infer activity IDs.",
        });
        continue;
      }
      const dispatch = input.dispatchContext;
      const preparePacket = async (targetAgentId: string) => {
        const packet = requestCoworkerPacket({
        decision: input.decision,
        gate: entry.gate,
        toolName: entry.route.toolName,
        targetAgentId,
        dispatch,
        independent: entry.route.lane.independent,
        artifact: bindable && artifact?.resolved ? artifact : null,
        expectedCurrentBaselineId: input.expectedCurrentBaselineId ?? null,
        eligibleEvidenceActivityIds,
        });
        // Identity belongs to the target, never its position in a mutable roster.
        // Plan packets already bind their target. Owned legacy tasks keep their
        // recorded identity so refresh joins them without resetting the budget.
        const scoped = input.isPlanReviewExhausted && ["design-spec", "spec-approval", "architecture-review"].includes(entry.gate)
          ? { ...packet, requestKey: `${packet.requestKey}:reviewer:${createHash("sha256").update(targetAgentId).digest("hex")}` }
          : packet;
        return input.isPlanReviewExhausted?.resolvePacket
          ? input.isPlanReviewExhausted.resolvePacket(scoped) : scoped;
      };
      let packet = await preparePacket(candidate.agent.agentId);
      if (["design-spec", "spec-approval", "architecture-review", "plan-review"].includes(entry.gate) && input.isPlanReviewExhausted) {
        for (const next of candidates) {
          const nextPacket = await preparePacket(next.agent.agentId);
          if (await input.isPlanReviewExhausted(nextPacket)) { candidate = undefined; continue; }
          candidate = next;
          packet = nextPacket;
          break;
        }
        if (!candidate) {
          escalations.push({ accountableRole: entry.role, toolName: entry.route.toolName,
            grant: entry.route.lane.grant, reason: "no-eligible-reviewer",
            nextAction: "All currently eligible independent reviewers exhausted this exact packet. Select another eligible reviewer/provider through recorded authority; do not replay exhausted tasks or reset their attempts." });
          continue;
        }
      }
      reviewerRoutes.push({
        accountableRole: entry.role,
        toolName: entry.route.toolName,
        grant: entry.route.lane.grant,
        gate: entry.gate,
        targetAgentId: candidate.agent.agentId,
        targetDisplayName: candidate.agent.displayName,
        independent: entry.route.lane.independent,
        workroomId: input.dispatchContext.workroomId,
        repositoryFullName: input.dispatchContext.repositoryFullName,
        branchName: input.dispatchContext.branchName,
        headSha: input.dispatchContext.headSha,
        requestCoworker: packet,
      });
      continue;
    }
    escalations.push({
      accountableRole: entry.role,
      toolName: entry.route.toolName,
      grant: entry.route.lane.grant,
      reason: "no-eligible-reviewer",
      nextAction: separation?.state === "current-pass"
        ? `Assign or activate a production approver distinct from the design-spec reviewer and artifact author, with exact grants ${requiredGrants.join(" and ")} on the same agent; then retry spec approval.`
        : bindable
          ? `Assign or activate a production reviewer with exact grants ${requiredGrants.join(" and ")} on the same agent; do not proxy the receipt.`
          : `Assign or activate a production reviewer with exact grant ${entry.route.lane.grant}; do not proxy the receipt.`,
    });
  }
  return { reviewerRoutes, escalations, unroutable };
}

type RequestedRecoveryLane = {
  entry: ReadinessRequirementResult;
  role: string;
  route: NonNullable<ReturnType<typeof readinessLaneForRole>>;
  gate: InitiativeRecoveryGate;
};

/**
 * Plan coverage is validated against the canonical initiative scope baseline.
 * When that baseline does not exist, exposing coverage first produces a packet
 * that is executable but guaranteed to fail. Route the independent approval
 * that creates the baseline first; a later readiness projection will expose
 * coverage after the receipt exists.
 */
function sequenceBaselineBeforePlanCoverage(
  requested: RequestedRecoveryLane[],
  expectedCurrentBaselineId: string | null,
): RequestedRecoveryLane[] {
  if (expectedCurrentBaselineId !== null
    || !requested.some((entry) => entry.route.toolName === "record_plan_backlog_coverage")) {
    return requested;
  }

  const withoutCoverage = requested.filter(
    (entry) => entry.route.toolName !== "record_plan_backlog_coverage",
  );
  if (withoutCoverage.some((entry) =>
    entry.route.toolName === "record_initiative_design_review"
    && entry.gate === "spec-approval")) {
    return withoutCoverage;
  }

  const role = "design-checklist-reviewer";
  const route = readinessLaneForRole(role);
  if (!route) return withoutCoverage;
  return [
    ...withoutCoverage,
    {
      entry: readinessRequirement({
        code: "OBJECTIVE_BASELINE_REQUIRED",
        state: "missing",
        accountableRole: role,
      }),
      role,
      route,
      gate: "spec-approval",
    },
  ];
}

/**
 * Remedies for requirements whose accountable role owns no writer tool. These
 * are not missing lanes: `ARTIFACT_AUTHOR_REQUIRED` is satisfied by the commit
 * carrying a DCO trailer owned by the Workroom principal, not by anyone
 * recording a receipt. Inventing a lane would invent an approver.
 */
const UNROUTABLE_REMEDIES: Record<ReadinessCode, string | null> = {
  ARTIFACT_AUTHOR_REQUIRED: ARTIFACT_AUTHOR_RECOVERY,
  CLASSIFICATION_REQUIRED: "Classify the demand before shaping it: set the investment bucket and score inputs on the backlog item.",
  AUTHORIZATION_DENIED: "The caller's authority does not cover this transition. Re-run from a principal holding the required capability.",
  CAPSULE_IDENTITY_MISMATCH: "The claim did not match the workroom's recorded identity. The reasons above name which fields differ: a stale branch or head re-syncs with adopt_worktree(headBranch, headSha), an expired lease renews with heartbeat_workroom, and a terminal or foreign-held room needs a new claim.",
  DELIVERY_EVIDENCE_REQUIRED: "Record delivery evidence for the merged change with record_execution_evidence.",
  PREVENTION_EVIDENCE_REQUIRED: "Record verified prevention on the backlog item before completing this defect.",
  ACCEPTANCE_EVIDENCE_REQUIRED: "Record acceptance evidence against the objective baseline before closing the item.",
  OBJECTIVE_RECONCILIATION_REQUIRED: "Reconcile delivered outcomes against the objective baseline with record_product_outcome_observation.",
  OBJECTIVE_BASELINE_CONFLICT: "Two objective baselines disagree. Supersede the stale baseline, leaving exactly one chain head.",
  READINESS_PROJECTION_FAILED: "Readiness projection failed to read this item's evidence. Report it; do not retry blindly.",
  STALE_EVIDENCE: "Recorded evidence is bound to a superseded artifact. Re-record it against the current immutable head.",

  // BI-174DB909: null = this requirement HAS a writer lane, so it is never unroutable and needs no unroutable remedy. Total by construction.
  CANONICAL_DESIGN_REQUIRED: null,
  RESEARCH_REQUIRED: null,
  SPEC_APPROVAL_REQUIRED: null,
  CANONICAL_DESIGN_AMBIGUOUS: null,
  REVIEW_REQUIRED: null,
  REVIEW_FAILED: null,
  BLOCKING_FINDINGS_OPEN: null,
  PLAN_REQUIRED: null,
  PLAN_REVIEW_REQUIRED: null,
  PLAN_COVERAGE_REQUIRED: null,
  TRACEABILITY_INCOMPLETE: null,
  DEPENDENCY_UNRESOLVED: null,
  OBJECTIVE_BASELINE_REQUIRED: null,
  ARCHETYPE_PROVISIONING_INCOMPLETE: null,
  ARCHETYPE_COMPLETENESS_FAILED: null,
  POST_IMPLEMENTATION_REVIEW_REQUIRED: null,
  DECOMPOSITION_REQUIRED: null,
};

const REQUIREMENT_GATES: Record<ReadinessCode, InitiativeRecoveryGate | null> = {
  CANONICAL_DESIGN_REQUIRED: "design-spec",
  RESEARCH_REQUIRED: "research",
  SPEC_APPROVAL_REQUIRED: "spec-approval",
  OBJECTIVE_BASELINE_REQUIRED: "spec-approval",
  PLAN_REVIEW_REQUIRED: "plan-review",
  PLAN_COVERAGE_REQUIRED: "dependency-disposition",
  TRACEABILITY_INCOMPLETE: "dependency-disposition",
  DEPENDENCY_UNRESOLVED: "dependency-disposition",
  ARCHETYPE_PROVISIONING_INCOMPLETE: "archetype-provisioning",
  ARCHETYPE_COMPLETENESS_FAILED: "archetype-completeness",
  ACCEPTANCE_EVIDENCE_REQUIRED: "objective-mapping",
  OBJECTIVE_RECONCILIATION_REQUIRED: "objective-mapping",

  // BI-174DB909: null = no single gate owns this requirement. Some are satisfied without a receipt at all (ARTIFACT_AUTHOR_REQUIRED is the commit's DCO trailer), and recoveryGate() already falls back to the lane's only gate where there is exactly one. Total by construction.
  CLASSIFICATION_REQUIRED: null,
  CANONICAL_DESIGN_AMBIGUOUS: null,
  REVIEW_REQUIRED: null,
  REVIEW_FAILED: null,
  BLOCKING_FINDINGS_OPEN: null,
  PLAN_REQUIRED: null,
  AUTHORIZATION_DENIED: null,
  ARTIFACT_AUTHOR_REQUIRED: null,
  CAPSULE_IDENTITY_MISMATCH: null,
  DELIVERY_EVIDENCE_REQUIRED: null,
  PREVENTION_EVIDENCE_REQUIRED: null,
  OBJECTIVE_BASELINE_CONFLICT: null,
  READINESS_PROJECTION_FAILED: null,
  STALE_EVIDENCE: null,
  POST_IMPLEMENTATION_REVIEW_REQUIRED: null,
  DECOMPOSITION_REQUIRED: null,
};

function recoveryGate(entry: ReadinessRequirementResult, lane: InitiativeReadinessLane): InitiativeRecoveryGate | null {
  const exact = REQUIREMENT_GATES[entry.code];
  if (exact === "objective-mapping" && lane.accountableRoles.includes("acceptance-reviewer")) return exact;
  if (exact && exact !== "objective-mapping" && lane.gates.includes(exact)) return exact;
  // The design writer owns three gates, but this role owns only plan review.
  // Keep ambiguous checklist failures closed and reuse the bound plan route.
  if (["REVIEW_REQUIRED", "REVIEW_FAILED", "BLOCKING_FINDINGS_OPEN"].includes(entry.code)
    && entry.accountableRole === "plan-reviewer" && lane.gates.includes("plan-review")) return "plan-review";
  if (["REVIEW_REQUIRED", "REVIEW_FAILED", "BLOCKING_FINDINGS_OPEN"].includes(entry.code)
    && lane.gates.length === 1) return lane.gates[0] ?? null;
  return lane.gates.length === 1 ? lane.gates[0] ?? null : null;
}

/**
 * The immutable reader the dispatched coworker is granted alongside its writer.
 * `initiativeReviewPacket` permits only `read_source_at_version` and
 * `search_source_at_version`; a route binds one exact blob, so the point read is
 * the whole need and the broader search grant is not issued.
 */
const MAX_ELIGIBLE_EVIDENCE_ACTIVITY_IDS = 500;

function normalizeEligibleEvidenceActivityIds(value: readonly string[] | undefined): string[] | null {
  if (!value || value.length === 0 || value.length > MAX_ELIGIBLE_EVIDENCE_ACTIVITY_IDS) return null;
  const normalized = value.map((entry) => entry.trim());
  if (normalized.some((entry) => !entry) || new Set(normalized).size !== normalized.length) return null;
  return [...normalized].sort();
}

function requestCoworkerPacket(args: {
  decision: InitiativeReadinessDecision;
  gate: InitiativeRecoveryGate;
  toolName: string;
  targetAgentId: string;
  dispatch: InitiativeRecoveryDispatchContext;
  independent: boolean;
  /** Null for a lane whose writer the binding contract does not cover. */
  artifact: RecoveryArtifactInput | null;
  expectedCurrentBaselineId: string | null;
  eligibleEvidenceActivityIds: string[] | null;
}) {
  const repoArtifact = args.artifact && args.artifact.kind !== "feature-build-revision" && args.artifact.kind !== "document-version"
    && args.artifact.kind !== "repo-commit-range" ? args.artifact : null;
  const reviewSha = repoArtifact?.commitSha ?? args.dispatch.headSha;
  const readerTool = args.artifact?.kind === "feature-build-revision" ? BUILD_ARTIFACT_REVISION_READER_TOOL : IMMUTABLE_READER_TOOL;
  const objective = formatInitiativeReviewObjective({ ...args.dispatch,
    itemId: args.decision.subject.id, gate: args.gate, toolName: args.toolName,
    independent: args.independent, artifact: args.artifact,
    eligibleEvidenceActivityIds: args.eligibleEvidenceActivityIds });
  const questionPacketSummary = `${args.gate} for ${args.decision.subject.id} at ${args.dispatch.headSha.slice(0, 12)}`;
  const base = {
    targetAgent: args.targetAgentId,
    objective,
    questionPacketSummary,
    requestKey: `initiative-readiness:${args.decision.subject.id}:${args.gate}:${args.dispatch.headSha}`,
    tier: 2 as const,
    enteredVia: "handoff" as const,
  };
  // The two fields travel together or not at all: the adapter refuses one
  // without the other, so a partial packet is an unexecutable packet.
  if (!args.artifact) return base;
  const binding = {
    writerToolName: args.toolName,
    itemId: args.decision.subject.id,
    gate: args.gate,
    expectedCurrentBaselineId: args.expectedCurrentBaselineId,
    workroomRef: {
      kind: "workroom-head" as const,
      workroomId: args.dispatch.workroomId,
      repositoryFullName: args.dispatch.repositoryFullName,
      branchName: args.dispatch.branchName,
      headSha: args.dispatch.headSha,
    },
    ...(args.gate === "objective-mapping" && args.eligibleEvidenceActivityIds
      ? {
        eligibleEvidenceActivityIds: args.eligibleEvidenceActivityIds,
      }
      : {}),
    artifactRef: args.artifact.kind === "document-version"
      ? { kind: "document-version" as const, repositoryFullName: args.dispatch.repositoryFullName,
        versionId: args.artifact.versionId, valueDigest: args.artifact.valueDigest }
      : args.artifact.kind === "feature-build-revision"
      ? {
        kind: "feature-build-revision" as const,
        repositoryFullName: args.dispatch.repositoryFullName,
        revisionId: args.artifact.revisionId,
        valueDigest: args.artifact.valueDigest,
      }
      : args.artifact.kind === "repo-commit-range"
      ? { kind: "repo-commit-range" as const, repositoryFullName: args.dispatch.repositoryFullName,
        ranges: args.artifact.ranges.map((range) => ({ baseSha: range.baseSha, headSha: range.headSha })),
        digest: args.artifact.digest }
      : {
        kind: "repo-blob-at-commit" as const,
        repositoryFullName: args.dispatch.repositoryFullName,
        commitSha: reviewSha,
        path: args.artifact.path,
        providerBlobId: args.artifact.providerBlobId,
      },
  };
  const requestKey = args.gate === "objective-mapping" && args.eligibleEvidenceActivityIds
    ? createObjectiveMappingRequestKey({
      targetAgent: args.targetAgentId,
      objective,
      questionPacketSummary,
      requiredToolNames: [args.toolName, readerTool],
      binding: {
        ...binding,
        gate: "objective-mapping",
        eligibleEvidenceActivityIds: args.eligibleEvidenceActivityIds,
        workroomRef: binding.workroomRef!,
      },
    })
    : args.gate === "plan-review"
      ? `${base.requestKey}:plan:${createHash("sha256").update(canonicalJson({
        binding, targetAgent: args.targetAgentId, objective,
      })).digest("hex")}`
      // BI-D3E1F6D9: an independent review issued once the baseline exists binds
      // it, so it must not share a key with the same head's pre-baseline packet. The
      // TaskRun id derives from the key, so a shared key made the refreshed packet
      // an idempotency conflict and the review unobtainable at that head.
      : args.independent && (args.expectedCurrentBaselineId || args.gate === "dependency-disposition")
        ? `${base.requestKey}:baseline:${createHash("sha256").update(canonicalJson({
          binding, targetAgent: args.targetAgentId, objective,
        })).digest("hex")}`
        : base.requestKey;
  return {
    ...base,
    requestKey,
    requiredToolNames: [args.toolName, readerTool],
    initiativeReviewBinding: binding,
  };
}
