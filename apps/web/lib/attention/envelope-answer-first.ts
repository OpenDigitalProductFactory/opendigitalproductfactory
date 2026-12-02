import { SOURCE_CATALOG, DEFAULT_LOCALE, formatSource } from "@dpf/i18n";
import { APPROVAL_BRIEF_PARAM, parseProposerApprovalBrief } from "@/lib/tool-approval-presentation";
import {
  objectRecord,
  primaryDecisionCore,
  stringParam,
  type EnvelopeDecisionSummary,
} from "./coworker-envelope-decision";

// Answer-first owner copy for a proposed coworker request (BI-713DF34D).
// Wraps the decision-first core: the title is the sentence the owner says yes
// to, followed by four lines (if authorized, if declined or unanswered, can it
// be undone, limited to). Human presentation only; the original proposal
// remains the execution binding.

/** The four lines the owner reads before the control (BI-713DF34D). */
export type EnvelopeAnswerFirst = {
  ifApproved: string;
  ifDeclined: string;
  /** Platform-owned: from the registry impact or the declared consequence. */
  undo: string;
  limit: string;
  /** True when ifApproved / ifDeclined / limit came from the proposer's brief. */
  describedByCoworker: boolean;
};

const QUOTE_MAX_CHARS = 280;
/** A lapse that changes nothing reads as "same as declining", not a second sentence. */
const NOTHING_HAPPENS_RE = /^the window closes and nothing (?:is changed|changes)\.$/;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Decision-first owner copy, answer-first (BI-713DF34D): the title is the one
 * sentence the owner says yes to, followed by what authorizing does, what
 * declining or not answering does, whether it can be undone and what it is
 * limited to. Exact parameters (a quoted answer, a standing-answer flag) win
 * over proposer prose, and the undo line never comes from the proposer.
 */
export function envelopePrimaryDecision(decision: EnvelopeDecisionSummary, locale: string = DEFAULT_LOCALE) {
  const core = primaryDecisionCore(decision, locale);
  const copy = SOURCE_CATALOG.approvals.card.primary;
  let params: Record<string, unknown> = {};
  try {
    params = objectRecord(JSON.parse(decision.completeProposedContent ?? "null")) ?? {};
  } catch { /* Older unresolved projection. */ }
  const pres = decision.approvalPresentation;
  const proposer = pres?.allowedParams.includes(APPROVAL_BRIEF_PARAM)
    ? parseProposerApprovalBrief(params[APPROVAL_BRIEF_PARAM])
    : null;
  const quoted = pres?.quote ? stringParam(params, pres.quote.param) : null;
  const title = decision.kind !== "unknown" && pres?.quote && quoted
    ? `${pres.quote.lead} “${clip(quoted, QUOTE_MAX_CHARS)}”`
    : proposer?.ask ?? core.title;
  const widened = pres?.limitWhen?.find((rule) => params[rule.param] === rule.equals)?.limit;
  const declineDoes = core.declineDoes || decision.declineDoes;
  // An unresolved request keeps a known operation's own description (an app
  // update); otherwise it says plainly that the effect is not established.
  const doesWhenApproved = core.unresolved
    ? core.description !== copy.unresolvedDescription ? core.description : `${decision.authorizeDoes} ${copy.effectNotEstablished}`
    : pres ? core.description : [core.description, core.consequence].filter(Boolean).join(" ");
  const answerFirst: EnvelopeAnswerFirst = {
    ifApproved: proposer?.ifApproved ?? doesWhenApproved,
    // The label already says "or don't answer"; spell out a lapse only when it differs.
    ifDeclined: proposer?.ifDeclined
      ?? (NOTHING_HAPPENS_RE.test(decision.ifYouDoNothing)
        ? declineDoes
        : formatSource(locale, copy.ifNoAnswer, { decline: declineDoes, nothing: decision.ifYouDoNothing })),
    undo: pres && !core.unresolved ? pres.impact : copy.undo[core.posture],
    limit: widened ?? proposer?.limit ?? pres?.limit
      ?? (core.target ? formatSource(locale, copy.targetOneRequest, { target: core.target }) : copy.oneRequestOnly),
    describedByCoworker: proposer !== null,
  };
  return { ...core, title, ...answerFirst };
}
