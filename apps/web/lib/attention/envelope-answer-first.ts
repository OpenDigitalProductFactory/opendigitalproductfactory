import { SOURCE_CATALOG, DEFAULT_LOCALE, formatSource } from "@dpf/i18n";
import {
  APPROVAL_BRIEF_PARAM,
  formatPresentationParam,
  parseProposerApprovalBrief,
  type ProposerApprovalBrief,
} from "@/lib/tool-approval-presentation";
import {
  objectRecord,
  primaryDecisionCore,
  stringParam,
  type EnvelopeDecisionSummary,
} from "./coworker-envelope-decision";

// Answer-first owner copy for a proposed coworker request (BI-713DF34D).
// Wraps the decision-first core: the title is what the owner says yes to
// (for a ruling, the exact recorded answer, in full), followed by four lines
// the PLATFORM states at the control: if authorized, if declined or
// unanswered, can it be undone, limited to. A proposer's plain-words brief is
// attributed explanation shown after the control; it never replaces the
// platform's statement of effect, scope or reversibility. Human presentation
// only; the original proposal remains the execution binding.

export type EnvelopeMaterialTerm = { label: string; value: string };

/** The lines the owner reads at the control (BI-713DF34D). */
export type EnvelopeAnswerFirst = {
  /** Platform-owned: the registry's or built-in summary's effect. */
  ifApproved: string;
  ifDeclined: string;
  /** Platform-owned: from the registry impact or the declared consequence. */
  undo: string;
  /** Platform-owned, widened by exact parameters (a standing ruling). */
  limit: string;
  /** Exact parameter values that are material terms of what runs. */
  terms: EnvelopeMaterialTerm[];
  /** The proposer's attributed explanation, shown after the control; null when absent or malformed. */
  coworkerSays: ProposerApprovalBrief | null;
};

/** A lapse that changes nothing reads as "same as declining", not a second sentence. */
const NOTHING_HAPPENS_RE = /^the window closes and nothing (?:is changed|changes)\.$/;

export function envelopePrimaryDecision(decision: EnvelopeDecisionSummary, locale: string = DEFAULT_LOCALE) {
  const core = primaryDecisionCore(decision, locale);
  const copy = SOURCE_CATALOG.approvals.card.primary;
  let params: Record<string, unknown> = {};
  try {
    params = objectRecord(JSON.parse(decision.completeProposedContent ?? "null")) ?? {};
  } catch { /* Older unresolved projection. */ }
  const pres = decision.approvalPresentation;
  const coworkerSays = pres?.allowedParams.includes(APPROVAL_BRIEF_PARAM)
    ? parseProposerApprovalBrief(params[APPROVAL_BRIEF_PARAM])
    : null;
  const quoted = pres?.quote ? stringParam(params, pres.quote.param) : null;
  // The quoted words are what is recorded, so they are shown in full.
  const title = decision.kind !== "unknown" && pres?.quote && quoted
    ? `${pres.quote.lead} “${quoted}”`
    : core.title;
  const widened = pres?.limitWhen?.find((rule) => params[rule.param] === rule.equals)?.limit;
  const declineDoes = core.declineDoes || decision.declineDoes;
  // An unresolved request keeps a known operation's own description (an app
  // update); otherwise it says plainly that the effect is not established.
  const doesWhenApproved = core.unresolved
    ? core.description !== copy.unresolvedDescription ? core.description : `${decision.authorizeDoes} ${copy.effectNotEstablished}`
    : pres ? core.description : [core.description, core.consequence].filter(Boolean).join(" ");
  const terms = (pres?.materialParams ?? [])
    .filter((param) => params[param] !== undefined && params[param] !== null && params[param] !== "")
    .map((param) => formatPresentationParam(pres, param, params[param], param,
      typeof params[param] === "string" ? params[param] as string : JSON.stringify(params[param])));
  const answerFirst: EnvelopeAnswerFirst = {
    ifApproved: doesWhenApproved,
    // The label already says "or don't answer"; spell out a lapse only when it differs.
    ifDeclined: NOTHING_HAPPENS_RE.test(decision.ifYouDoNothing)
      ? declineDoes
      : formatSource(locale, copy.ifNoAnswer, { decline: declineDoes, nothing: decision.ifYouDoNothing }),
    undo: pres && !core.unresolved ? pres.impact : copy.undo[core.posture],
    limit: widened ?? pres?.limit
      ?? (core.target ? formatSource(locale, copy.targetOneRequest, { target: core.target }) : copy.oneRequestOnly),
    terms,
    coworkerSays,
  };
  return { ...core, title, ...answerFirst };
}
