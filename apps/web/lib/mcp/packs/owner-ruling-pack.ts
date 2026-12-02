// Owner-ruling tool pack (BI-0C0B0836).
//
// When the owner rules on an open decision review in a coworker's chat, the
// coworker records that ruling here instead of asking the owner to re-enter it
// in the portal. record_decision_outcome cannot do this: it records agreement
// with a kernel recommendation, and an escalated review has none.
//
// The coworker never decides. The tool is a PROPOSAL: the escalation gate's
// first branch ("declared-proposal") puts every call to a person, whatever the
// coworker's trust tier or transport, and only the owner's approval runs it.
// The ruling is written by the same core as the portal's "Answer" controls and
// is attributed to the human the chat belongs to, never to the agent.

import type { RegisteredToolDefinition, ToolResult } from "@/lib/mcp-tool-types";
import type { ToolPack } from "../tool-pack";
import {
  APPROVAL_BRIEF_INPUT_SCHEMA,
  APPROVAL_BRIEF_PARAM,
  approvalBriefProblem,
  type ToolApprovalPresentation,
} from "@/lib/tool-approval-presentation";
import { getErrorMessage } from "@/lib/shared/get-error-message";

const PARAM_LABELS: ToolApprovalPresentation["paramLabels"] = {
  interactionId: { label: "Decision" },
  answer: { label: "Your answer" },
  rationale: { label: "Your reason" },
  makeStanding: { label: "Standing answer", valueLabels: { true: "Yes, publish for equivalent decisions", false: "No, this decision only" } },
  chosenOptionId: { label: "Chosen option" },
  [APPROVAL_BRIEF_PARAM]: { label: "Your coworker's plain-words summary" },
};

/**
 * A business review: the card leads with the owner's own words, quoted
 * exactly, and states the real scope. The answer also closes the other open
 * wordings of the same question (owner-ruling-capture clustering), and a
 * standing ruling publishes business policy (BI-713DF34D).
 */
export const OWNER_RULING_BUSINESS_PRESENTATION: ToolApprovalPresentation = {
  question: "Record your answer on this decision?",
  quote: { param: "answer", lead: "Record your answer:" },
  what: "Saves this as your answer, attributed to you, and closes this review and any open reviews asking the same thing.",
  impact: "Only by a new decision.",
  whyDefault: "Your coworker is carrying an answer you gave in conversation, so you do not have to enter it again.",
  declineDoes: "Nothing is recorded; the review stays open for your answer.",
  limit: "This review and any open reviews asking the same thing.",
  limitWhen: [{
    param: "makeStanding", equals: true,
    limit: "This review, any open reviews asking the same thing, and published as your standing business answer for equivalent future decisions.",
  }],
  materialParams: ["chosenOptionId"],
  reversibility: "authority",
  allowedParams: ["interactionId", "answer", "rationale", "makeStanding", "chosenOptionId", APPROVAL_BRIEF_PARAM],
  paramLabels: PARAM_LABELS,
};

/** A Build Studio review: the answer closes that review only and is never published. */
export const OWNER_RULING_BUILD_PRESENTATION: ToolApprovalPresentation = {
  ...OWNER_RULING_BUSINESS_PRESENTATION,
  what: "Saves this as your answer on this build review, attributed to you, and closes that review only.",
  limit: "This build review only.",
  limitWhen: [],
};

async function loadRulingTarget(interactionId: string) {
  const { prisma } = await import("@dpf/db");
  return prisma.decisionInteraction.findUnique({
    where: { interactionId },
    select: { buildId: true, outcomeType: true, escalationRoute: true },
  });
}

/** The card's terms for the review this exact call targets; null when it cannot be found. */
export async function resolveOwnerRulingPresentation(
  params: Record<string, unknown>,
): Promise<ToolApprovalPresentation | null> {
  const interactionId = trimmedString(params["interactionId"]);
  if (!interactionId) return null;
  const row = await loadRulingTarget(interactionId);
  if (!row) return null;
  return row.buildId ? OWNER_RULING_BUILD_PRESENTATION : OWNER_RULING_BUSINESS_PRESENTATION;
}

/**
 * Refusals that need no approval to be true, run before a proposal exists and
 * again when the handler runs: an unusable brief, and a standing answer on a
 * Build Studio review, which covers that review only and is never published.
 */
export async function preflightOwnerRuling(params: Record<string, unknown>): Promise<ToolResult | null> {
  const rawBrief = params[APPROVAL_BRIEF_PARAM];
  const briefProblem = rawBrief === undefined || rawBrief === null ? null : approvalBriefProblem(rawBrief);
  if (briefProblem) return { success: false, error: "invalid_params", message: briefProblem };
  if (params["makeStanding"] !== true) return null;
  const interactionId = trimmedString(params["interactionId"]);
  const row = interactionId ? await loadRulingTarget(interactionId) : null;
  if (row?.buildId) {
    return {
      success: false, error: "invalid_params",
      message: `Decision ${interactionId} is a Build Studio review: its answer covers that review only and cannot be made a standing business answer. Propose it without makeStanding.`,
    };
  }
  return null;
}

const definitions: RegisteredToolDefinition[] = [
  {
    name: "record_owner_ruling",
    description:
      "Record a ruling THE OWNER HAS GIVEN in this conversation on an open decision review (an escalated or deferred decision listed by list_open_decision_reviews), so the owner does not have to re-enter it in the portal. "
      + "Use it ONLY to carry the owner's own words: never to resolve a review on your own judgement, and never for a recommendation the owner has not accepted. "
      + "It is a proposal: the owner sees exactly what will be recorded and approves it with one action; until then nothing is written. "
      + "The ruling is recorded as the owner's answer (attributed to them), closes the review, and for a business review also closes the other open wordings of the same question. "
      + "For an organization business ruling that the owner intended to apply beyond this decision, propose makeStanding=true to publish it in the organization wiki. Omit it for one-off answers. "
      + "Use record_decision_outcome instead only to report what was done with a principle_decide recommendation. "
      + "Include approvalBrief so the owner can answer in seconds: in plain words, what they are saying yes to, what happens if they authorize, what happens if they decline or do not answer, and what it is limited to (e.g. 'This incident only.'). "
      + "Refusals are answers, not errors to retry: the review is unknown, was resolved by the gate, already has an answer, the option was not offered, or a build review belongs to someone else's build.",
    inputSchema: {
      type: "object",
      properties: {
        interactionId: {
          type: "string",
          description: "The review's decision id, e.g. 'DI-AB432BFF8956', as listed by list_open_decision_reviews.",
        },
        answer: {
          type: "string",
          description: "The owner's ruling, in their words as closely as practical (at least a sentence), e.g. 'Hold: do not ship until the skipped UX check has run.'",
        },
        rationale: {
          type: "string",
          description: "Optional: the owner's stated reason, if they gave one.",
        },
        makeStanding: {
          type: "boolean",
          description: "For organization business rulings only. Include true in the proposal only if the owner intended a standing answer for equivalent future decisions. Approval covers publication to the organization wiki.",
        },
        chosenOptionId: {
          type: "string",
          description: "Optional: when the owner picked one of the review's scored options, that option's id.",
        },
        [APPROVAL_BRIEF_PARAM]: APPROVAL_BRIEF_INPUT_SCHEMA,
      },
      required: ["interactionId", "answer"],
    },
    // BI-713DF34D: the card states the real scope of the review this ruling
    // targets; see OWNER_RULING_BUSINESS_PRESENTATION and resolveApprovalPresentation.
    approvalPresentation: OWNER_RULING_BUSINESS_PRESENTATION,
    resolveApprovalPresentation: resolveOwnerRulingPresentation,
    workroomAccess: "outside-workroom",
    requiredCapability: "view_platform",
    executionMode: "proposal",
    sideEffect: true,
    // Records a person's decision and clears the gate it was escalated from.
    consequence: "authority",
  },
];

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function recordOwnerRulingHandler(
  params: Record<string, unknown>,
  userId: string,
): Promise<ToolResult> {
  const interactionId = trimmedString(params["interactionId"]);
  const answer = trimmedString(params["answer"]);
  const rationale = trimmedString(params["rationale"]) || null;
  const chosenOptionId = trimmedString(params["chosenOptionId"]) || null;
  if (!interactionId) return { success: false, message: "interactionId is required." };
  if (answer.length < 8) {
    return { success: false, message: "answer must state the owner's ruling in a sentence or two." };
  }
  if (!userId) return { success: false, message: "No signed-in owner is attached to this call." };
  // Every transport reaches here; the same refusals hold whoever called.
  const refusal = await preflightOwnerRuling(params);
  if (refusal) return refusal;

  const row = await loadRulingTarget(interactionId);
  if (!row) return { success: false, message: `Decision ${interactionId} was not found.` };

  const core = await import("@/lib/decision/owner-ruling-capture");

  if (row.buildId) {
    const { humanCaptureOutcome } = await import("@/lib/decision-perspective/human-escalation");
    const outcomeType = humanCaptureOutcome(row);
    if (!outcomeType) {
      return { success: false, message: `Decision ${interactionId} was resolved by the gate and needs no ruling.` };
    }
    try {
      const result = await core.captureBuildDecisionAs(userId, {
        interactionId,
        buildId: row.buildId,
        outcomeType,
        answer,
        ...(rationale ? { rationale } : {}),
        ...(chosenOptionId ? { chosenOptionId } : {}),
        candidateMaterial: false,
      });
      return {
        success: true,
        entityId: interactionId,
        message: result.status === "already-captured"
          ? `Decision ${interactionId} already has the owner's answer; nothing was changed.`
          : `Recorded the owner's ruling on ${interactionId} (build ${row.buildId}).`,
        data: { interactionId, buildId: row.buildId, status: result.status, captureId: result.captureId ?? null },
      };
    } catch (error) {
      const message = getErrorMessage(error);
      return {
        success: false,
        message: message === "Forbidden"
          ? `Decision ${interactionId} belongs to a build this owner did not start; it must be answered by that build's owner.`
          : `Could not record the ruling on ${interactionId}: ${message}`,
      };
    }
  }

  const result = await core.captureOrgDecisionOutcomeAs(userId, {
    interactionId,
    answer,
    rationale,
    makeStanding: params["makeStanding"] === true,
    chosenOptionId,
  });
  if (!result.ok) {
    return { success: false, message: `Could not record the ruling on ${interactionId}: ${result.error}` };
  }
  return {
    success: true,
    entityId: interactionId,
    message: result.status === "already-captured"
      ? `Decision ${interactionId} already has the owner's answer; nothing was changed.`
      : `Recorded the owner's ruling on ${interactionId}; ${result.resolvedCount} open review(s) closed.`,
    data: {
      interactionId,
      status: result.status,
      resolvedCount: result.resolvedCount,
      ...(result.standingSlug ? { standingSlug: result.standingSlug, standingPromoted: result.standingPromoted } : {}),
      ...(result.warning ? { warning: result.warning } : {}),
    },
  };
}

export const ownerRulingPack: ToolPack = {
  packId: "owner-ruling",
  definitions,
  handlers: {
    record_owner_ruling: (params, userId) => recordOwnerRulingHandler(params, userId),
  },
  grants: {
    record_owner_ruling: ["decision_record_create"],
  },
};
