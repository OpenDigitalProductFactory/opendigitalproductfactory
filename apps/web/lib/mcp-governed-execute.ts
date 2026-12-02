import { APPROVAL_COMPLETION, admissionParamRefusal, checkRecoveredReviewAuthority, defaultGovernedToolPreflight } from "./mcp-governed-execute-preflight";
import { assertReassessmentToolCall, runReassessmentEffect } from "./routing/reassessment-execution-scope";
// Shared governed entry for user capability, agent grants and durable audit.

import { can, type CapabilityKey } from "./permissions";
import { GOVERNED_REJECTION_DISPOSITION, rejectionMessage } from "./govern/authority/governed-rejection-disposition";
import { approvalPendingResult, settledApprovalResult } from "./govern/authority/approval-pending-result";
import {
  enforceCoworkerToolAuthority,
  setCoworkerToolAuthorityOverridesForTests,
  type AuthorizationDecisionCreate,
  type AuthorityApprovalEnvelopeCreate,
  type AuthorityApprovalEnvelopeFinalize,
  type AuthorityApprovalReservationRelease,
  type AuthorityApprovalTaskResume,
  type CoworkerAuthorityInputResolver,
  type PolicyAuthorityProjectionAttempt,
  type PolicyAuthorityEnvelopeReserve,
  type AuthorityExecutedOutcome,
} from "./govern/authority/coworker-tool-authority-gate";
import { resetRefusalBreakerForTests, withRefusalBreaker, type RefusalBreakerDeps } from "./govern/authority/refusal-breaker";
import { type ApprovalRun, handApprovalToToolRun, newApprovalRun, releaseUnsettledApproval, settleApprovalRefusal, settleApprovalRun } from "./govern/authority/approval-reservation";
export type {
  AuthorityApprovalEnvelopeCreate,
  AuthorityApprovalEnvelopeFinalize,
  PolicyAuthorityProjectionAttempt,
  PolicyAuthorityEnvelopeReserve,
  AuthorityApprovalTaskResume,
  CoworkerAuthorityInputResolver,
} from "./govern/authority/coworker-tool-authority-gate";
import { PLATFORM_TOOLS, executeTool, getAvailableTools } from "./mcp-tools";
import type { ToolDefinition, ToolResult, ToolExecutionContext } from "./mcp-tool-types";
import { resolveGovernedTool, discoveredToolExecutionContext, discoveredToolGrantAllowed } from "./tak/discovered-tool-governance";
import type {
  GovernedExecuteArgs,
  GovernedExecuteContext,
  GovernedExecuteRejection,
  GovernedExecuteResult,
  GovernedExecuteSource,
  ToolLifecycleEvent,
  ToolLifecycleHook,
  ToolLifecyclePostEvent,
} from "./mcp-governed-execute-types";
import { coerceMcpToolArgs } from "./mcp-arg-coercion";
import { canonicalWorkroomToolName } from "./tak/workroom-tool-aliases";
import {
  setGovernedToolAuditOverridesForTests,
  updateGovernedToolAudit as updateAudit,
  writeGovernedToolAudit,
} from "./governed-tool-audit";
import {
  classifyConsequentialTool,
} from "./tak/consequential-tool-policy";
import {
  setAlignmentGateOverrideForTests,
  type AlignmentGate,
  type AlignmentGateDecision,
} from "./tak/alignment-tool-gate";
import {
  finalizeConsequentialToolExecutionReceipt,
  reserveConsequentialToolExecutionReceipt,
  setToolExecutionReceiptCreateOverrideForTests,
  setToolExecutionReceiptUpdateOverrideForTests,
  writeToolExecutionReceipt,
} from "./tak/tool-execution-receipt";
import {
  setPreconditionGateOverrideForTests,
  type PreconditionGate,
} from "./tak/precondition-ordering-gate";
import type { PreconditionOrderingDecision } from "./tak/precondition-ordering-types";
import { enforceTakPreexecution } from "./tak/preexecution-control";
import {
  setGaidActorResolverOverrideForTests,
  type GaidActorResolver,
} from "./tak/gaid-actor-envelope";
import { setGppPermitStoreOverrideForTests, type GppPermitStore } from "./gpp/permit-store";
import { recordPermitObservation, resolveMonitorPermit, type MonitorPermitOutcome } from "./gpp/permit-verdict";
import {
  decidePermitEnforcement,
  enforcementObservation,
  permitRequiredData,
  permitRequiredMessage,
} from "./gpp/permit-enforcement";

export function registerToolLifecycleHook(hook: ToolLifecycleHook): () => void {
  _lifecycleHooks = [..._lifecycleHooks.filter((existing) => existing.id !== hook.id), hook];
  return () => {
    _lifecycleHooks = _lifecycleHooks.filter((existing) => existing.id !== hook.id);
  };
}

// Test seam — production uses the imported real grant resolver. Tests can
// override these without mocking the import system.
export type GrantResolver = (agentId: string) => Promise<string[]>;
export type GrantPredicate = (toolName: string, grants: string[]) => boolean;
export type GovernedToolPreflight = (event: ToolLifecycleEvent) => Promise<ToolResult | null>;

let _resolveAgentGrants: GrantResolver | null = null;
let _isAllowedByGrants: GrantPredicate | null = null;
let _toolPreflightOverride: GovernedToolPreflight | null = null;
let _lifecycleHooks: ToolLifecycleHook[] = [];

export function _setGovernanceForTests(overrides: {
  resolveAgentGrants?: GrantResolver | null;
  isAllowedByGrants?: GrantPredicate | null;
  toolPreflight?: GovernedToolPreflight | null;
  executeTool?: typeof executeTool | null;
  toolExecutionCreate?: ((data: Record<string, unknown>) => Promise<unknown>) | null;
  toolExecutionUpdate?: ((id: string, data: Record<string, unknown>) => Promise<unknown>) | null;
  toolExecutionReceiptCreate?: ((data: Record<string, unknown>) => Promise<unknown>) | null;
  toolExecutionReceiptUpdate?: ((id: string, data: Record<string, unknown>) => Promise<unknown>) | null;
  resolveCoworkerAuthorityInput?: CoworkerAuthorityInputResolver | null;
  authorizationDecisionCreate?: AuthorizationDecisionCreate | null;
  authorityApprovalEnvelopeCreate?: AuthorityApprovalEnvelopeCreate | null;
  authorityApprovalTaskResume?: AuthorityApprovalTaskResume | null;
  authorityApprovalEnvelopeFinalize?: AuthorityApprovalEnvelopeFinalize | null;
  authorityApprovalReservationRelease?: AuthorityApprovalReservationRelease | null;
  policyAuthorityProjectionAttempt?: PolicyAuthorityProjectionAttempt | null;
  policyAuthorityEnvelopeReserve?: PolicyAuthorityEnvelopeReserve | null;
  authorityExecutedOutcome?: AuthorityExecutedOutcome | null;
  lifecycleHooks?: ToolLifecycleHook[] | null;
  alignmentGate?: AlignmentGate | null;
  preconditionGate?: PreconditionGate | null;
  gaidActorResolver?: GaidActorResolver | null;
  gppPermitStore?: GppPermitStore | null; refusalBreaker?: Partial<RefusalBreakerDeps> | null;
}): void {
  _resolveAgentGrants = overrides.resolveAgentGrants ?? null;
  _isAllowedByGrants = overrides.isAllowedByGrants ?? null;
  _toolPreflightOverride = overrides.toolPreflight ?? null;
  _executeToolOverride = overrides.executeTool ?? null;
  setGovernedToolAuditOverridesForTests({
    create: overrides.toolExecutionCreate ?? null,
    update: overrides.toolExecutionUpdate ?? null,
  });
  setToolExecutionReceiptCreateOverrideForTests(overrides.toolExecutionReceiptCreate ?? null);
  setToolExecutionReceiptUpdateOverrideForTests(overrides.toolExecutionReceiptUpdate ?? null);
  setCoworkerToolAuthorityOverridesForTests(overrides);
  _lifecycleHooks = overrides.lifecycleHooks ?? [];
  setAlignmentGateOverrideForTests(overrides.alignmentGate ?? null);
  setPreconditionGateOverrideForTests(overrides.preconditionGate ?? null);
  setGaidActorResolverOverrideForTests(overrides.gaidActorResolver ?? null);
  setGppPermitStoreOverrideForTests(overrides.gppPermitStore ?? null); resetRefusalBreakerForTests(overrides.refusalBreaker ?? null);
}

let _executeToolOverride: typeof executeTool | null = null;

async function resolveGrants(agentId: string): Promise<string[]> {
  if (_resolveAgentGrants) return _resolveAgentGrants(agentId);
  const { getAgentToolGrantsAsync } = await import("./tak/agent-grants");
  return getAgentToolGrantsAsync(agentId);
}

async function isAllowedByGrants(toolName: string, grants: string[]): Promise<boolean> {
  if (_isAllowedByGrants) return _isAllowedByGrants(toolName, grants);
  const { isToolAllowedByGrants } = await import("./tak/agent-grants");
  return isToolAllowedByGrants(toolName, grants);
}

async function runGovernedToolPreflight(event: ToolLifecycleEvent): Promise<ToolResult | null> {
  if (_toolPreflightOverride) return _toolPreflightOverride(event);
  return defaultGovernedToolPreflight(event, oauthRoomRefusal, findTool(event.toolName));
}

/**
 * Preflight for autonomous dispatch: does this agent hold a grant for at least
 * one of the given tools? An agent that can call NOTHING it was handed will
 * have every tool call rejected with `forbidden_grant` — entering an agentic
 * loop just burns inference calls before the circuit breaker stops it. Callers
 * use this to fail fast with an actionable "needs grant" message instead.
 * Read-only; uses the same grant resolution as the execution-time check.
 */
export async function agentHasAnyGrant(agentId: string, toolNames: string[]): Promise<boolean> {
  if (toolNames.length === 0) return true; // no tools attached → nothing to gate
  const grants = await resolveGrants(agentId);
  for (const name of toolNames) {
    if (await isAllowedByGrants(name, grants)) return true;
  }
  return false;
}

/** An OAuth call's exact-room admission. */
const oauthRoomRefusal = async (toolName: string, params: Record<string, unknown>, userId: string, ctx?: ToolLifecycleEvent["context"]): Promise<ToolResult | null> => ctx?.authSource !== "oauth" ? null
  : (await import("./work-capsules/oauth-workroom-ownership")).workroomTargetAccessRefusal({ params, userId, ...ctx, toolName, action: PLATFORM_TOOLS.find((tool) => tool.name === toolName)?.sideEffect !== false });

async function callExecuteTool(
  toolName: string,
  params: Record<string, unknown>,
  userId: string,
  ctx?: ToolExecutionContext,
): Promise<ToolResult> {
  // Recheck at execution: access may change before an approval resumes (#5925);
  // an approved run is first checked here (BI-F4EB23C1).
  const refusal = await oauthRoomRefusal(toolName, params, userId, ctx);
  if (refusal) return refusal;
  const recoveryRefusal = await checkRecoveredReviewAuthority(userId, ctx);
  if (recoveryRefusal) return recoveryRefusal;
  const { scheduledReportingToolRefusal } = await import("./operate/scheduled-jobs/scheduled-reporting-authority");
  const reportingRefusal = await scheduledReportingToolRefusal(toolName, userId, ctx, findTool(toolName));
  if (reportingRefusal) return reportingRefusal;
  if (_executeToolOverride) return _executeToolOverride(toolName, params, userId, ctx);
  return executeTool(toolName, params, userId, ctx);
}

async function writeAudit(data: {
  toolName: string;
  rawParams: Record<string, unknown>;
  result: ToolResult;
  userId: string;
  source: GovernedExecuteSource;
  context?: GovernedExecuteContext;
  /** null when the tool never ran — see writeGovernedToolAudit. */
  durationMs: number | null;
  alignmentDecision?: AlignmentGateDecision | null;
  preconditionDecision?: PreconditionOrderingDecision | null;
  envelopeId?: string | null;
  gppPermit?: MonitorPermitOutcome | null;
}): Promise<{ id: string } | null> {
  const tool = findTool(data.toolName);
  return writeGovernedToolAudit({ ...data, tool });
}

function findTool(toolName: string): ToolDefinition | undefined {
  return PLATFORM_TOOLS.find((t) => t.name === toolName);
}

function rejectionResult(
  toolName: string,
  rejection: GovernedExecuteRejection,
  detail: string,
): GovernedExecuteResult {
  // Only a settled no is worded "rejected"; see governed-rejection-disposition.
  const disposition = GOVERNED_REJECTION_DISPOSITION[rejection];
  const message = rejectionMessage(toolName, detail, disposition);
  return {
    success: false,
    error: rejection,
    message,
    disposition,
    governance: { rejected: rejection },
  };
}

/** Also run by the AC-PROBE runner, with the governance hooks bound to a read-only transaction. */
export async function runPreToolHooks(event: ToolLifecycleEvent, hooks: readonly ToolLifecycleHook[] = _lifecycleHooks): Promise<GovernedExecuteResult | null> {
  for (const hook of hooks) {
    const decision = await hook.onPreToolUse?.(event);
    if (decision?.decision === "deny") {
      return rejectionResult(event.toolName, "hook_denied", decision.reason);
    }
  }
  return null;
}

async function runPostToolHooks(event: ToolLifecyclePostEvent): Promise<void> {
  for (const hook of _lifecycleHooks) {
    try {
      await hook.onPostToolUse?.(event);
    } catch (err) {
      // CodeQL #51 (js/tainted-format-string): hook/tool names via format-args.
      console.error(
        "[governed-execute] post-tool hook failed hook=%s tool=%s: %s",
        JSON.stringify(hook.id),
        JSON.stringify(event.toolName),
        err instanceof Error ? JSON.stringify(err.message) : JSON.stringify(String(err)),
      );
    }
  }
}

/** BI-5B34D277: an exception before the tool ran gives back the approval it reserved. */
export async function governedExecuteTool(args: GovernedExecuteArgs): Promise<GovernedExecuteResult> {
  args = { ...args, rawParams: assertReassessmentToolCall({ toolName: args.toolName, params: args.rawParams,
    userId: args.userId, agentId: args.context?.agentId ?? "", taskRunId: args.context?.taskRunId,
    executionFence: args.context?.taskExecutionFence }) };
  const run = newApprovalRun();
  try {
    return await runReassessmentEffect({ kind: "tool", name: args.toolName, input: args.rawParams }, () => withRefusalBreaker(args, { resolveGrants, sideEffectOf: (name) => findTool(name)?.sideEffect !== false, approvalHeld: () => run.reservation !== null }, () => governedExecuteToolRun(args, run)));
  } catch (err) {
    await releaseUnsettledApproval(run, args.toolName);
    throw err;
  }
}

async function governedExecuteToolRun(args: GovernedExecuteArgs, run: ApprovalRun): Promise<GovernedExecuteResult> {
  args = { ...args, toolName: canonicalWorkroomToolName(args.toolName) };
  // Every return after the reservation goes through this (BI-5B34D277).
  const refuse = (result: GovernedExecuteResult) => settleApprovalRefusal(run, args.toolName, result);
  let approvedAuthorityEnvelopeId: string | null = null;
  let authorityDecisionId: string | undefined;
  let alignmentDecision: AlignmentGateDecision | null = null;
  let preconditionDecision: PreconditionOrderingDecision | null = null;
  const { tool, discovered } = await resolveGovernedTool(args, findTool(args.toolName)); // BI-8B7B2FE9
  if (!tool) {
    return {
      success: false,
      error: "unknown_tool",
      message: `Unknown tool: ${args.toolName}`,
      governance: { rejected: "unknown_tool" },
    };
  }

  // Re-hydrate any tool args a client serialized as JSON strings — the whole
  // arguments object, or individual array/object-typed fields — before the
  // governance hooks, audit, and tool switch see them. Schema-driven so
  // string-typed params are never parsed. This is the single funnel for all
  // MCP wire transports (REST /api/mcp/call, JSON-RPC /api/mcp/v1, internal
  // MCP session), which is exactly where client-side JSON-string framing
  // happens; in-process executeTool() callers pass native objects and are
  // unaffected. BI-16A80690.
  args = {
    ...args,
    rawParams: coerceMcpToolArgs(args.rawParams, tool.inputSchema),
  };
  const admission = admissionParamRefusal(args.rawParams); // BI-713DF34D: same rule on every transport
  if (admission) {
    const result: GovernedExecuteResult = { ...admission, governance: { rejected: "precondition_denied" } };
    await writeAudit({ toolName: args.toolName, rawParams: args.rawParams, result, userId: args.userId,
      source: args.source, context: args.context, durationMs: null });
    return result;
  }
  const consequence = classifyConsequentialTool({
    toolName: args.toolName,
    tool,
    workCase: args.context?.workCase,
  });

  const humanCapabilityAllowed = !tool.requiredCapability
    || can(args.userContext, tool.requiredCapability as CapabilityKey);

  // Direct human transports retain the existing capability contract. Coworker
  // calls are evaluated below as one combined human + agent + delegation
  // decision so every attempted action produces one complete authority record.
  if (!args.context?.agentId && !humanCapabilityAllowed) {
      const result = rejectionResult(
        args.toolName,
        "forbidden_capability",
        `user lacks capability ${tool.requiredCapability}`,
      );
      const auditRow = await writeAudit({
        toolName: args.toolName,
        rawParams: args.rawParams,
        result,
        userId: args.userId,
        source: args.source,
        context: args.context,
        durationMs: null,
      });
      if (auditRow?.id && consequence.consequential) {
        await writeToolExecutionReceipt({
          auditRowId: auditRow.id,
          buildId: null,
          rawParams: args.rawParams,
          result,
          toolName: args.toolName,
          context: args.context,
          consequential: true,
          governedArgs: args,
        });
      }
      return result;
  }

  if (args.context?.agentId) {
    let grants = await resolveGrants(args.context.agentId);
    // In-portal coworker chat turns attach COWORKER_READ_BASELINE_GRANTS to the
    // tool surface at resolution time (getAvailableTools' `additionalGrants` in
    // actions/agent-coworker.ts, BI-FD7E4D72). Mirror that here so the same
    // baseline reads the model was offered are also executable — otherwise a
    // coworker whose own role grants omit a baseline grant gets a read tool
    // (search_code_graph, read_project_file, doc_search, …) attached but rejected
    // on call. Read-only by construction and already bounded by the
    // user-capability gate above; scoped to coworker chat turns (runAgenticLoop
    // sets the flag), so autonomous/build authority is unchanged.
    if (args.context.coworkerReadBaseline) {
      const { COWORKER_READ_BASELINE_GRANTS } = await import("./tak/agent-grants");
      grants = Array.from(new Set([...grants, ...COWORKER_READ_BASELINE_GRANTS]));
    }
    if (args.context.coworkerAuthorizedSurfaceBaseline) {
      const { COWORKER_AUTHORIZED_SURFACE_BASELINE_GRANTS } = await import("@/lib/coworker/authorized-surface-coworker-contract");
      grants = Array.from(new Set([...grants, ...COWORKER_AUTHORIZED_SURFACE_BASELINE_GRANTS]));
    }
    const agentGrantAllowed = discovered ? discoveredToolGrantAllowed(discovered.policy, grants, args) : await isAllowedByGrants(args.toolName, grants);

    // Deterministic target preconditions run before authority escalation,
    // including when a missing capability/grant would otherwise create an
    // approval. Approving an impossible call cannot make it valid. The same
    // access checks run again at execution time because room state can change
    // while an approval is pending.
    // BI-061D7192: an unadmitted coworker repeatedly produced approval cards
    // for invite/recovery calls that the exact-room gate then refused.
    const preflight = await runGovernedToolPreflight({
      toolName: args.toolName,
      rawParams: args.rawParams,
      userId: args.userId,
      userContext: args.userContext,
      context: args.context,
      source: args.source,
    });
    if (preflight) {
      const result: GovernedExecuteResult = {
        ...preflight,
        governance: { rejected: "precondition_denied" },
      };
      const auditRow = await writeAudit({
        toolName: args.toolName,
        rawParams: args.rawParams,
        result,
        userId: args.userId,
        source: args.source,
        context: args.context,
        durationMs: null,
      });
      if (auditRow?.id && consequence.consequential) {
        await writeToolExecutionReceipt({
          auditRowId: auditRow.id,
          buildId: null,
          rawParams: args.rawParams,
          result,
          toolName: args.toolName,
          context: args.context,
          consequential: true,
          governedArgs: args,
        });
      }
      return result;
    }

    const authorityGate = await enforceCoworkerToolAuthority(
      args,
      tool,
      agentGrantAllowed,
    );
    if (authorityGate.outcome === "not-admitted") {
      const result = authorityGate.result;
      const audit = await writeAudit({ toolName: args.toolName, rawParams: args.rawParams,
        result, userId: args.userId, source: args.source, context: args.context, durationMs: null });
      // This call observed non-admission. It spent no approval and executed no
      // command, so do not fabricate a consequential execution receipt.
      return audit?.id ? { ...result, governance: { toolExecutionId: audit.id } } : result;
    }
    if (authorityGate.outcome === "settled-command") return authorityGate.result;
    if (authorityGate.outcome === "settled") return settledApprovalResult(args.toolName, authorityGate);
    if (authorityGate.outcome === "reject") {
      const result: GovernedExecuteResult = {
        ...(authorityGate.rejection === "approval_required"
          ? approvalPendingResult(args.toolName, authorityGate.message, authorityGate.data)
          : rejectionResult(
            args.toolName,
            authorityGate.rejection,
            authorityGate.message,
          )),
        ...(authorityGate.data ? { data: authorityGate.data } : {}),
        governance: {
          rejected: authorityGate.rejection,
          ...(authorityGate.authorityReason
            ? { authorityReason: authorityGate.authorityReason }
            : {}),
        },
      };
      if (
        authorityGate.rejection === "authority_denied"
        || authorityGate.rejection === "authority_subject_not_found"
        || authorityGate.rejection === "authority_binding_mismatch"
        || authorityGate.rejection === "authority_scope_missing"
        || authorityGate.rejection === "approval_required"
        || consequence.consequential
      ) {
        const auditRow = await writeAudit({
          toolName: args.toolName,
          rawParams: args.rawParams,
          result,
          userId: args.userId,
          source: args.source,
          context: args.context,
          durationMs: null,
        });
        if (auditRow?.id && consequence.consequential) {
          await writeToolExecutionReceipt({
            auditRowId: auditRow.id,
            buildId: null,
            rawParams: args.rawParams,
            result,
            toolName: args.toolName,
            context: args.context,
            consequential: true,
            governedArgs: args,
          });
        }
      }
      return result;
    }
    approvedAuthorityEnvelopeId = authorityGate.approvedEnvelopeId;
    authorityDecisionId = authorityGate.authorityDecisionId;
    if (authorityGate.approvedEnvelopeId && authorityGate.reservedAt) {
      run.reservation = { envelopeId: authorityGate.approvedEnvelopeId, reservedAt: authorityGate.reservedAt };
    }
  }

  const hookRejection = await runPreToolHooks({
    toolName: args.toolName,
    rawParams: args.rawParams,
    userId: args.userId,
    userContext: args.userContext,
    context: args.context,
    source: args.source,
  });
  if (hookRejection) {
    const auditRow = await writeAudit({
      toolName: args.toolName,
      rawParams: args.rawParams,
      result: hookRejection,
      userId: args.userId,
      source: args.source,
      context: args.context,
      durationMs: null,
      envelopeId: approvedAuthorityEnvelopeId,
    });
    if (auditRow?.id && consequence.consequential) {
      await writeToolExecutionReceipt({
        auditRowId: auditRow.id,
        buildId: null,
        rawParams: args.rawParams,
        result: hookRejection,
        toolName: args.toolName,
        context: args.context,
        consequential: true,
        governedArgs: args,
      });
    }
    return refuse(hookRejection);
  }

  // EP-WORK-POSTURE 8.2 (BI-F114354D item 6): inside a Workroom, EVERY tool the
  // classification marks consequential clears the WWWD x WSID alignment gate,
  // not only the outward/legacy-named subset. The room is where the coworker's
  // job (WSID) and the org's constitution (WWWD) are both in scope; unroomed
  // calls keep the narrower reach so nothing outside a room changes.
  const alignmentRequired = consequence.alignmentRequired
    || (consequence.consequential && Boolean(args.context?.roomAuthority?.workroomId));
  const preexecution = await enforceTakPreexecution({
    args,
    alignmentRequired,
    preconditionRequired: consequence.preconditionRequired,
    writeAudit: ({ result, alignmentDecision: alignment, preconditionDecision: precondition }) => writeAudit({
      toolName: args.toolName, rawParams: args.rawParams, result, userId: args.userId,
      source: args.source, context: args.context, durationMs: null,
      alignmentDecision: alignment, preconditionDecision: precondition, envelopeId: approvedAuthorityEnvelopeId,
    }),
  });
  alignmentDecision = preexecution.alignmentDecision;
  preconditionDecision = preexecution.preconditionDecision;
  if (preexecution.result) return refuse(preexecution.result);

  // GPP Phase 2 PR-C (BI-69415B68): shadow permit. For an outward, authority or
  // irreversible call only, mint a permit under the binding whose gate just
  // admitted it, verify the presented handle or the minted permit, and record
  // the verdict. Shadow by contract: the verdict never changes the outcome,
  // and mint/record failures are swallowed inside the gpp modules. Routine
  // reads and ordinary writes take no new path.
  const gppPermit = consequence.consequential
    ? await resolveMonitorPermit({
        toolName: args.toolName,
        tool: { consequential: true, name: args.toolName },
        alignmentApproved: alignmentDecision?.verdict === "approve",
        alignmentInteractionId: alignmentDecision?.interactionId ?? null,
        approvedEnvelopeId: approvedAuthorityEnvelopeId,
        authorityDecisionId: authorityDecisionId ?? null,
        actorUserId: args.userId,
        actorAgentId: args.context?.agentId ?? null,
        workroomId: args.context?.roomAuthority?.workroomId ?? null,
        permitHandle: args.context?.permitHandle,
        // PR-D: the exact call's arguments, bound as paramHash at mint and
        // compared against a presented handle (param_mismatch).
        params: args.rawParams,
      })
    : null;
  // GPP Phase 2 PR-E: only a binding in the checked-in enforcement table acts
  // on the verdict. With none covering the call (the shipped state) this is
  // `not-applicable` and the observation and path below are unchanged.
  const permitEnforcement = gppPermit
    ? decidePermitEnforcement({ tool: { consequential: true, name: args.toolName }, outcome: gppPermit })
    : { kind: "not-applicable" as const };
  const enforcementRecord = enforcementObservation(permitEnforcement);
  const observePermit = async (permit: MonitorPermitOutcome, toolExecutionId: string | null) => recordPermitObservation({
    permitRowId: permit.permitRowId, bindingId: permit.bindingId, toolName: args.toolName, verdict: permit.verdict,
    path: "monitor", toolExecutionId, callerSite: null,
    ...(enforcementRecord.enforcement ? { enforcement: enforcementRecord.enforcement } : {}),
    detail: { ...permit.detail, source: args.source, ...enforcementRecord.detail },
  });
  if (gppPermit && permitEnforcement.kind === "refuse") {
    const refused: GovernedExecuteResult = {
      ...rejectionResult(args.toolName, "permit_required", permitRequiredMessage(permitEnforcement)),
      data: permitRequiredData(permitEnforcement, gppPermit.verdict),
    };
    const auditRow = await writeAudit({
      toolName: args.toolName, rawParams: args.rawParams, result: refused, userId: args.userId,
      source: args.source, context: args.context, durationMs: null,
      alignmentDecision, preconditionDecision, envelopeId: approvedAuthorityEnvelopeId, gppPermit,
    });
    await observePermit(gppPermit, auditRow?.id ?? null);
    if (auditRow?.id) {
      await writeToolExecutionReceipt({
        auditRowId: auditRow.id, buildId: null, rawParams: args.rawParams, result: refused,
        toolName: args.toolName, context: args.context, consequential: true, governedArgs: args,
      });
    }
    return refuse(refused);
  }

  let reservedAuditId: string | null = null;
  let reservedReceiptId: string | null = null;
  if (consequence.consequential) {
    const reservationResult: ToolResult = {
      success: false, error: "execution_reserved", message: "Consequential execution awaiting side effect.",
    };
    const reservedAudit = await writeAudit({
      toolName: args.toolName, rawParams: args.rawParams, result: reservationResult,
      userId: args.userId, source: args.source, context: args.context, durationMs: null,
      alignmentDecision, preconditionDecision, envelopeId: approvedAuthorityEnvelopeId, gppPermit,
    });
    reservedAuditId = reservedAudit?.id ?? null;
    if (gppPermit) await observePermit(gppPermit, reservedAuditId);
    const reservedReceipt = reservedAuditId
      ? await reserveConsequentialToolExecutionReceipt({
          auditRowId: reservedAuditId, args, alignmentDecision, preconditionDecision,
        })
      : null;
    reservedReceiptId = reservedReceipt?.id ?? null;
    if (!reservedAuditId || !reservedReceiptId) {
      const failure = rejectionResult(
        args.toolName,
        "receipt_reservation_failed",
        "the mandatory GAID receipt channel could not be reserved before execution",
      );
      if (reservedAuditId) await updateAudit(reservedAuditId, failure, 0);
      return refuse(failure);
    }
  }

  handApprovalToToolRun(run);
  const t0 = Date.now();
  let result: ToolResult;
  try {
    result = await callExecuteTool(args.toolName, args.rawParams, args.userId, {
      agentId: args.context?.agentId,
      threadId: args.context?.threadId,
      routeContext: args.context?.routeContext,
      taskRunId: args.context?.taskRunId,
      taskExecutionFence: args.context?.taskExecutionFence,
      featureBuildId: args.context?.featureBuildId,
      coworkerMode: args.context?.coworkerMode,
      // Caller attribution for the decision ledger (BI-0EEBA669): without these three,
      // every principle_decide consult recorded an all-null caller.
      callerClient: args.context?.callerClient,
      apiTokenId: args.context?.apiTokenId,
      authSource: args.context?.authSource,
      userContext: args.userContext,
      governedSource: args.source,
      tokenScope: args.context?.tokenScope,
      tokenGrantScopes: args.context?.tokenGrantScopes,
      governedReadToolCatalog: () => getAvailableTools(args.userContext, { mode: "advise",
        agentId: args.context?.agentId, roomAuthorizedGrants: args.context?.roomAuthority?.authorizedGrants }),
      governedAuthorityTool: () => tool,
      governedRoomAuthority: () => args.context?.roomAuthority ?? null,
      connectionDelegation: args.context?.connectionDelegation
        ? { ...args.context.connectionDelegation } : undefined,
      authorizedSurfaceContext: args.context?.authorizedSurfaceContext,
      authorityDecisionId,
      approvedAuthorityEnvelopeId,
      ...(gppPermit?.permitId ? { gppPermitId: gppPermit.permitId } : {}), ...discoveredToolExecutionContext(discovered),
      governedDispatch: async (nestedToolName, nestedParams, surfaceInvocation) => {
        const nestedTool = findTool(nestedToolName);
        if (!nestedTool) {
          return { success: false, error: "unknown_tool", message: `Unknown tool: ${nestedToolName}` };
        }
        if (args.context?.apiTokenId) {
          const requiredGrants = (await import("./tak/agent-grants")).TOOL_TO_GRANTS[nestedToolName];
          const expanded = (await import("./tak/agent-grants")).expandGrants(args.context.tokenGrantScopes ?? []);
          const grantAllowed = !!requiredGrants?.some((grant) => expanded.includes(grant));
          const requiredScope = requiredGrants?.some((grant) => grant.startsWith("admin_"))
            ? "admin"
            : nestedTool.sideEffect ? "write" : "read";
          const actualScope = args.context.tokenScope;
          const scopeAllowed = requiredScope === "read"
            || (requiredScope === "write" && (actualScope === "write" || actualScope === "admin"))
            || (requiredScope === "admin" && actualScope === "admin");
          if (!grantAllowed || !scopeAllowed) {
            return {
              success: false,
              error: "insufficient_token_scope",
              message: `The originating MCP token is not authorized for nested surface action '${nestedToolName}'.`,
            };
          }
        }
        return governedExecuteTool({
          ...args,
          toolName: nestedToolName,
          rawParams: nestedParams,
          context: {
            ...args.context,
            // A presented permit handle names the outer call; a nested surface
            // action is its own call and is admitted (or not) on its own.
            permitHandle: undefined,
            ...(surfaceInvocation ? { surfaceInvocation } : {}),
          },
        });
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown tool error";
    result = {
      success: false,
      error: "tool_threw",
      message: `${args.toolName} threw: ${message}`,
    };
  }
  const durationMs = Date.now() - t0;

  await settleApprovalRun(run, args.toolName, result.success);

  await runPostToolHooks({
    toolName: args.toolName,
    rawParams: args.rawParams,
    userId: args.userId,
    userContext: args.userContext,
    context: args.context,
    source: args.source,
    result,
    durationMs,
  });

  const resultBuildId =
    result.data
    && typeof result.data === "object"
    && typeof (result.data as Record<string, unknown>).buildId === "string"
      ? String((result.data as Record<string, unknown>).buildId)
      : null;
  const shouldWriteReceipt = Boolean(
    resultBuildId || args.context?.workCase || consequence.consequential,
  );
  let auditRow: { id: string } | null = reservedAuditId ? { id: reservedAuditId } : null;
  if (reservedAuditId && reservedReceiptId) {
    await updateAudit(reservedAuditId, result, durationMs, findTool(args.toolName));
    try {
      await finalizeConsequentialToolExecutionReceipt({
        receiptId: reservedReceiptId, result, toolName: args.toolName, args,
        alignmentDecision, preconditionDecision, buildId: resultBuildId,
      });
    } catch (err) {
      // The receipt was durably reserved before the side effect. Preserve the
      // actual tool result; reconciliation can finalize the reserved envelope.
      console.error(
        "[governed-execute] reserved receipt finalization failed receipt=%s tool=%s: %s",
        JSON.stringify(reservedReceiptId), JSON.stringify(args.toolName),
        err instanceof Error ? JSON.stringify(err.message) : JSON.stringify(String(err)),
      );
    }
  } else {
    auditRow = await writeAudit({
      toolName: args.toolName, rawParams: args.rawParams, result, userId: args.userId,
      source: args.source, context: args.context, durationMs,
      alignmentDecision, preconditionDecision, envelopeId: approvedAuthorityEnvelopeId, gppPermit,
    });
  }
  if (auditRow?.id && shouldWriteReceipt && !reservedReceiptId) {
    await writeToolExecutionReceipt({
      auditRowId: auditRow.id,
      buildId: resultBuildId,
      rawParams: args.rawParams,
      result,
      toolName: args.toolName,
      context: args.context,
      consequential: consequence.consequential,
      alignmentDecision,
      preconditionDecision,
      governedArgs: args,
    });
  }

  // PR-D: the handle of the permit minted for this call, additively, so a
  // caller can cite or replay it. The handler and the audit row get the opaque
  // permit id only (gppPermitId / gppPermitRef), never the MAC.
  return {
    ...result,
    governance: {
      durationMs,
      ...(auditRow?.id ? { toolExecutionId: auditRow.id } : {}),
      ...(gppPermit?.handle ? { permit: { handle: gppPermit.handle, verdict: gppPermit.verdict } } : {}),
      ...(gppPermit?.handle && gppPermit.handleExpiresAt ? { permitHandleExpiresAt: gppPermit.handleExpiresAt } : {}),
    },
  };
}
