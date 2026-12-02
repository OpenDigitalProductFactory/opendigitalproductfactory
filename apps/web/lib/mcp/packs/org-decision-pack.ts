// Org/WWWD decision tool pack (BI-ARCH-TOOLPACKS).
//
// Exposes the organization business-decision gate as a coworker-callable tool,
// registered in a scoped pack (not the frozen mcp-tools.ts inline switch). The
// handler resolves the single-install organization, routes the decision through
// evaluateOrgBusinessDecisionGate (the org's own WWWD profile, with platform
// doctrine as advisory fallback only), and records it to the DecisionInteraction
// ledger the trust dial reads for agreement. Advisory: it returns a
// recommendation; the human still validates the final action. The grant mirrors
// agent-grants.ts TOOL_TO_GRANTS, which stays the gating source.

import type { RegisteredToolDefinition, ToolResult } from "@/lib/mcp-tool-types";
import type { ToolPack } from "../tool-pack";
import { getErrorMessage } from "@/lib/shared/get-error-message";
// Static: the module is pure and dependency-free, so a lazy import buys nothing
// and gives the bundler a second copy of the same chunk to place.
import { admitToOrgBusinessGate, DECISION_SCOPE_PICK_LIST } from "@/lib/decision-perspective/decision-scope-admission";
import { TOOL_CONSEQUENCES, type ToolConsequence } from "@/lib/tool-consequence";
import {
  APPROVAL_BRIEF_INPUT_SCHEMA,
  APPROVAL_BRIEF_PARAM,
  approvalBriefProblem,
  parseProposerApprovalBrief,
} from "@/lib/tool-approval-presentation";

const definitions: RegisteredToolDefinition[] = [
  {
    name: "record_org_business_answer",
    description:
      "Capture a CONFIRMED first-party answer about how this business operates into the organization's decision corpus (WWWD). Use after the employee/operator has confirmed an answer to a question about the business — what it sells, who it serves, how it decides something, how work gets done — so future decisions can cite it. The answer lands as DRAFT knowledge for the operator to review and publish; nothing becomes authoritative without human review. Use ONLY for confirmed statements from the operator about their own business, never for speculation, research findings, or platform matters.",
    inputSchema: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "The business question that was asked, e.g. 'Who are your most important customers?'",
        },
        answer: {
          type: "string",
          description: "The operator's confirmed answer, as close to their own words as practical.",
        },
        topic: {
          type: "string",
          description: "Optional short label for the knowledge, e.g. 'key customers'. Defaults to the question.",
        },
      },
      required: ["question", "answer"],
    },
    workroomAccess: "outside-workroom",
    requiredCapability: "view_operations",
    executionMode: "immediate",
    sideEffect: true,
    // changes identity or authority → consult-gated (TAK §8.4.1).
    consequence: "authority",
  },
  {
    name: "evaluate_org_business_decision",
    description:
      "Weigh a business decision against your organization's recorded stance and record its evaluation and escalation route. Damaging decisions require a person; unresolved non-damaging decisions require independent review. Platform fallback is advisory when the organization has no applicable stance. Declare known consequences and configured threshold crossings so they remain visible even when evaluation fails. When a person may have to answer, open question with one plain sentence (25 words or fewer, no ids) and put ids and evidence after it: that sentence heads the page they answer on. Offer at most 4 options of 12 words or fewer. You may add approvalBrief, a plain-words explanation shown after the answer control, never in place of the question.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The business decision to weigh, e.g. 'Should we send this customer a free replacement?'" },
        options: { type: "array", items: { type: "string" }, maxItems: 4, description: "The distinct options under consideration (1 to 4, each 12 words or fewer)." },
        optionFeatures: {
          type: "array",
          items: { type: "object", additionalProperties: { type: "number" } },
          description:
            "Optional. Per-option feature vectors, index-aligned to `options` (optionFeatures[i] scores options[i]). Each is an axis→score map in [0,1] over the platform decision axes (e.g. speed_to_value, reversibility, blast_radius, human_cognitive_load, governance_compliance, long_term_maintainability). Provide one map per option to receive a real recommendedOptionId scored against kernel commandments; omit entirely for a coverage-based verdict only.",
        },
        domainClass: {
          type: "string",
          enum: ["plan-readiness", "architecture-tradeoff", "risk-assessment", "professional-practice"],
          description: "Which kind of decision this is.",
        },
        riskTier: {
          type: "string",
          enum: ["low", "medium", "high", "critical"],
          description: "How consequential the decision is; higher tiers require more confidence before a recommendation.",
        },
        consequence: { type: "string", enum: [...TOOL_CONSEQUENCES], description: "Optional declared outward, irreversible or authority consequence of this decision." },
        thresholdExceeded: { type: "boolean", description: "Optional known fact that this decision crosses an applicable configured threshold. Omit when no threshold is configured; do not invent one." },
        decisionScope: {
          type: "string",
          enum: ["wwmd", "wwwd", "wsid"],
          description:
            "Name the scope that owns this question before asking the gate to answer. "
            + DECISION_SCOPE_PICK_LIST.map(({ ref, definition }) => `${ref}: ${definition}`).join(" ")
            + " If no scope is declared, the tool returns decision_scope_required with a pick list. Consult the owning scope and re-call with the explicit choice. The tool does not infer scope from the question wording.",
        },
        [APPROVAL_BRIEF_PARAM]: APPROVAL_BRIEF_INPUT_SCHEMA,
      },
      required: ["question", "options", "domainClass", "riskTier"],
    },
    workroomAccess: "outside-workroom",
    requiredCapability: "view_operations",
    executionMode: "immediate",
    sideEffect: false,
  },
];

type PackCallerContext = {
  routeContext?: string;
  threadId?: string;
  agentId?: string;
  callerClient?: string;
  apiTokenId?: string;
  authSource?: string;
};

/** Shape the dispatch context into the ledger's caller-attribution block. */
function callerFromContext(context: PackCallerContext | undefined) {
  return {
    client: context?.callerClient ?? null,
    apiTokenId: context?.apiTokenId ?? null,
    authSource: context?.authSource ?? null,
    agentId: context?.agentId ?? null,
    threadId: context?.threadId ?? null,
  };
}

async function evaluateOrgBusinessDecision(
  params: Record<string, unknown>,
  userId: string,
  context?: PackCallerContext,
): Promise<ToolResult> {
  const { evaluateOrgBusinessDecisionGate } = await import("@/lib/decision-perspective/org-business-gate");
  const { DECISION_DOMAIN_CLASSES, DECISION_RISK_TIERS } = await import("@/lib/decision-perspective/types");
  const { parseOptionFeatures } = await import("@/lib/decision-perspective/scored-option-input");
  const { prisma } = await import("@dpf/db");

  const org = await prisma.organization.findFirst({ select: { id: true } });
  if (!org) return { success: false, error: "no_org", message: "No organization is configured for this install." };

  const question = String(params["question"] ?? "").trim();
  const options = Array.isArray(params["options"]) ? params["options"].map((o) => String(o)) : [];
  const domainClass = String(params["domainClass"] ?? "");
  const riskTier = String(params["riskTier"] ?? "");
  const consequence = params["consequence"];
  const thresholdExceeded = params["thresholdExceeded"];
  if ((consequence !== undefined && consequence !== null && !TOOL_CONSEQUENCES.includes(consequence as ToolConsequence))
    || (thresholdExceeded !== undefined && typeof thresholdExceeded !== "boolean")) {
    return { success: false, error: "invalid_params", message: "Provide a valid declared consequence and a boolean thresholdExceeded fact when known." };
  }
  if (
    !question ||
    options.length === 0 ||
    !(DECISION_DOMAIN_CLASSES as readonly string[]).includes(domainClass) ||
    !(DECISION_RISK_TIERS as readonly string[]).includes(riskTier)
  ) {
    return {
      success: false,
      error: "invalid_params",
      message: "Provide a question, a non-empty options array, a valid domainClass, and a valid riskTier.",
    };
  }

  // What the person who may have to answer reads is bounded here, where the
  // decision is recorded (BI-713DF34D): a few short options, and a brief that
  // is usable and sits beside a question that opens with one plain sentence,
  // since that sentence (not the brief) heads the answer page.
  const { ownerAnswerOptionsProblem, plainAskFromQuestion } = await import("@/lib/decision/decision-answer-first");
  const optionsProblem = ownerAnswerOptionsProblem(options);
  if (optionsProblem) return { success: false, error: "invalid_params", message: optionsProblem };
  const rawBrief = params[APPROVAL_BRIEF_PARAM];
  const briefProblem = rawBrief === undefined || rawBrief === null ? null
    : approvalBriefProblem(rawBrief)
      ?? (plainAskFromQuestion(question) === null
        ? "approvalBrief needs question to open with one plain sentence (25 words or fewer, no ids): the person reads that sentence first. Put ids and evidence after it."
        : null);
  if (briefProblem) {
    return { success: false, error: "invalid_params", message: briefProblem };
  }
  const approvalBrief = rawBrief === undefined || rawBrief === null ? undefined : parseProposerApprovalBrief(rawBrief) ?? undefined;

  const parsedFeatures = parseOptionFeatures(options, params["optionFeatures"]);
  if (!parsedFeatures.ok) {
    return { success: false, error: "invalid_params", message: parsedFeatures.message };
  }

  // Name the scope before the gate answers (BI-13C38318,
  // decisions-belong-to-their-scope). Not inferred from the question text: a
  // question this business never owned reaching the owner's queue is the defect
  // being closed, and guessing the owner from wording is how it got there.
  const admission = admitToOrgBusinessGate({ declaredScope: params["decisionScope"] });
  if (!admission.admitted) {
    return admission.reason === "wrong-scope"
      ? {
          success: false,
          error: "decision_scope_mismatch",
          message: admission.message,
          data: { owningScope: admission.scope, route: admission.route },
        }
      : {
          success: false,
          error: "decision_scope_required",
          message: admission.message,
          data: { pickList: admission.pickList },
        };
  }

  const decision = await evaluateOrgBusinessDecisionGate({
    db: prisma,
    organizationId: org.id,
    question,
    options,
    scoredOptions: parsedFeatures.scoredOptions,
    domainClass: domainClass as Parameters<typeof evaluateOrgBusinessDecisionGate>[0]["domainClass"],
    riskTier: riskTier as Parameters<typeof evaluateOrgBusinessDecisionGate>[0]["riskTier"],
    declarations: {
      ...(consequence !== undefined ? { consequence: consequence as ToolConsequence | null } : {}),
      ...(thresholdExceeded !== undefined ? { thresholdExceeded: thresholdExceeded as boolean } : {}),
    },
    routeContext: context?.routeContext ?? "/coworker-business",
    triggeredByUserId: userId,
    caller: callerFromContext(context),
    ...(approvalBrief ? { approvalBrief } : {}),
  });

  const rationale = decision.evaluation.rationale;
  return {
    success: true,
    entityId: decision.interactionId,
    message: decision.operatorMessage,
    data: {
      interactionId: decision.interactionId,
      allowed: decision.allowed,
      outcomeType: decision.evaluation.outcomeType,
      escalation: decision.evaluation.escalation ?? null,
      confidenceScore: decision.evaluation.confidenceScore,
      // Content-aware directional verdict (BI-7E1F128A): approve/decline/mixed/none
      // and the [-1,1] alignment behind it, so an off-mission decision surfaces a
      // confident decline and an on-mission one a confident approve.
      stanceAlignment: decision.evaluation.stanceAlignment ?? null,
      alignmentScore: decision.evaluation.alignmentScore ?? null,
      relevanceMethod: decision.evaluation.relevanceMethod ?? null,
      orgProfileSelected: decision.orgProfileSelected,
      recommendedOptionId: decision.evaluation.recommendedOptionId ?? null,
      rationale: rationale.length > 500 ? `${rationale.slice(0, 500)}...` : rationale,
    },
  };
}

// The qa elicitation feeder (BI-44526F3E Phase C): a confirmed operator answer
// enters the org's WWWD corpus through the SAME governed enrichment façade
// every other source uses (enrichOrgCorpus) — qa provenance, first-party
// trust, draft-by-default per BI-1378. This closes the elicitation half of the
// review loop: evaluate_org_business_decision surfaces where the org is silent
// (gap findings on /coworker-decisions/review), and this tool captures the operator's answer
// once so the silence doesn't repeat.
async function recordOrgBusinessAnswer(
  params: Record<string, unknown>,
  userId: string,
  agentId?: string | null,
): Promise<ToolResult> {
  const { captureOrgBusinessAnswer } = await import("@/lib/wiki/capture-org-answer");
  const { createProductionInference } = await import("@/lib/wiki/inference-adapter");
  const { prisma } = await import("@dpf/db");

  const org = await prisma.organization.findFirst({ select: { id: true } });
  if (!org) return { success: false, error: "no_org", message: "No organization is configured for this install." };

  const question = String(params["question"] ?? "").trim();
  const answer = String(params["answer"] ?? "").trim();
  const topic = String(params["topic"] ?? "").trim();
  if (!question || !answer) {
    return {
      success: false,
      error: "invalid_params",
      message: "Provide both the question that was asked and the operator's confirmed answer.",
    };
  }

  try {
    const result = await captureOrgBusinessAnswer({
      organizationId: org.id,
      question,
      answer,
      topic,
      agentId: agentId ?? null,
      userId,
      infer: createProductionInference({ taskType: "wiki_proposal" }),
    });

    const pageCount = result.committed.length;
    return {
      success: true,
      entityId: result.rawSourceId,
      message:
        pageCount > 0
          ? `Captured. ${pageCount} draft knowledge page(s) await the operator's review before they become authoritative.`
          : "Captured the answer, but no reviewable knowledge could be extracted from it — consider rephrasing or adding detail.",
      data: {
        rawSourceId: result.rawSourceId,
        committed: result.committed,
        warnings: result.warnings,
      },
    };
  } catch (e) {
    return {
      success: false,
      error: "enrichment_failed",
      message: `Could not capture the answer: ${getErrorMessage(e)}`,
    };
  }
}

export const orgDecisionPack: ToolPack = {
  packId: "org-decision",
  definitions,
  handlers: {
    evaluate_org_business_decision: (params, userId, context) =>
      evaluateOrgBusinessDecision(params, userId, context),
    record_org_business_answer: (params, userId, context) =>
      recordOrgBusinessAnswer(params, userId, context?.agentId ?? null),
  },
  grants: {
    evaluate_org_business_decision: ["work_capsule_read"],
    record_org_business_answer: ["registry_write"],
  },
};
