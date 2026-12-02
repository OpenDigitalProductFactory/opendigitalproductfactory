// Declarative, fail-closed approval card presentation metadata co-located with
// RegisteredToolDefinition (BI-CF03AA73, DI-CC33A7978BBB).
//
// Deliberately a dependency-free leaf module so apps/web/lib/mcp-tool-types.ts
// can reference it without introducing any import cycle.

import type { ToolConsequence } from "@dpf/validators/gpp/tool-facts";

/**
 * Consequence & reversibility posture shown as one semantic badge on an
 * approval card. Maps 1:1 to STATUS_INTENT.approvalPosture in statusColors.ts.
 */
export type ApprovalPosture =
  | "reversible"
  | "bounded"
  | "outward"
  | "authority"
  | "irreversible"
  | "unverified";

export type ToolApprovalParamLabel = {
  /** Human-readable label shown in the Technical evidence drawer (e.g. "Trigger"). */
  label: string;
  /** Optional map from stringified scalar values to plain human strings. */
  valueLabels?: Readonly<Record<string, string>>;
};

/**
 * Co-located owner-facing presentation metadata for one registered platform tool.
 *
 * Fail-closed rules:
 *  - `allowedParams` lists every parameter key this summary accounts for. Any
 *    captured request carrying an unexpected key outside `allowedParams` is
 *    treated as unverified so material fields are never hidden behind static copy.
 *  - `allowEmptyParams` defaults to false. Only tools whose schema has no
 *    required inputs and safe defaults (such as scheduled triage/sweeps) opt in.
 *  - `reversibility` must never soften a tool's declared `consequence`
 *    (`outward`, `irreversible`, `authority`).
 */
export type ToolApprovalPresentation = {
  /** Plain-language owner question (<= 8 words, e.g. "Run daily inventory triage?"). */
  question: string;
  /** Concrete 1-sentence statement of what happens if authorized. */
  what: string;
  /** Concrete 1-sentence statement of scope, impact, and reversibility. */
  impact: string;
  /** Concise plain-language "Why now" context when no cleaner rationale is recorded. */
  whyDefault?: string;
  /** Optional short note for what declining does (e.g. "Declining skips today's pass."). */
  declineDoes?: string;
  /** Optional plain scope label when no workroom or backlog title applies. */
  scopeLabel?: string;
  /** Declared posture — enforced against ToolDefinition.consequence by invariant tests. */
  reversibility: Exclude<ApprovalPosture, "unverified">;
  /** Exact parameter keys accounted for by this presentation. */
  allowedParams: readonly string[];
  /** Whether an explicitly empty `{}` payload is valid for this presentation. */
  allowEmptyParams?: boolean;
  /** Optional human labels and scalar value formatters for drawer display. */
  paramLabels?: Readonly<Record<string, ToolApprovalParamLabel>>;
  /**
   * BI-713DF34D: when the decision IS an exact parameter (a ruling's answer),
   * the card's first sentence quotes it: `${lead} “${value}”`. The quoted
   * words are the exact content that runs, so no proposer text replaces them.
   */
  quote?: { param: string; lead: string };
  /** What authorizing is limited to, in a few words (e.g. "This decision only."). */
  limit?: string;
  /**
   * A wider limit an exact parameter value selects (e.g. a standing answer).
   * Wins over `limit` and over any proposer brief, so a request is never
   * described as narrower than what its parameters do.
   */
  limitWhen?: ReadonlyArray<{ param: string; equals: string | number | boolean; limit: string }>;
};

/**
 * The reserved input a proposal tool may accept so its proposer can say, in
 * plain words, what authorizing and declining mean for this one request
 * (BI-713DF34D). A tool opts in by declaring it in `inputSchema` and listing it
 * in its presentation's `allowedParams`.
 *
 * Deliberately absent: reversibility. Whether a request can be undone comes
 * from the tool's declared consequence (or its registry `impact`), never from
 * the proposer, so proposer text cannot soften it.
 */
export const APPROVAL_BRIEF_PARAM = "approvalBrief";

export type ProposerApprovalBrief = {
  /** One plain sentence: what the owner is saying yes to. */
  ask: string;
  /** What happens if the owner authorizes. */
  ifApproved: string;
  /** What happens if the owner declines or does not answer. */
  ifDeclined: string;
  /** What authorizing is limited to, e.g. "This incident only." */
  limit: string;
};

const BRIEF_BOUNDS: Record<keyof ProposerApprovalBrief, readonly [number, number]> = {
  ask: [8, 200],
  ifApproved: [8, 300],
  ifDeclined: [8, 300],
  limit: [4, 160],
};

/** JSON schema for `approvalBrief`, shared by every tool that accepts one. */
export const APPROVAL_BRIEF_INPUT_SCHEMA = {
  type: "object",
  description:
    "Optional, for the person who must answer: plain words, no ids, record numbers or tool names. "
    + "ask: one sentence saying what they are deciding or saying yes to. ifApproved: what happens if they say yes. "
    + "ifDeclined: what happens if they say no or do not answer. limit: what a yes is limited to, e.g. 'This incident only.' "
    + "All four are required when given. Put ids and evidence elsewhere. Whether it can be undone is stated by the platform, not here.",
  properties: Object.fromEntries(Object.entries(BRIEF_BOUNDS).map(([key, [min, max]]) =>
    [key, { type: "string", minLength: min, maxLength: max }])),
  required: Object.keys(BRIEF_BOUNDS),
  additionalProperties: false,
};

/**
 * Identifiers a person should never have to parse in a plain sentence: record
 * ids (two to five capitals, a dash and six or more characters with a digit),
 * database keys, snake_case names and slash-separated slugs.
 */
const RAW_ID_RE = /\b[A-Z]{2,5}-(?=[A-Z0-9]*\d)[A-Z0-9]{6,}\b|\bc(?=[a-z0-9]*\d)[a-z0-9]{20,}\b|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[a-z]+\/[a-z0-9]+(?:-[a-z0-9]+)+/;

export function containsRawId(text: string): boolean {
  return RAW_ID_RE.test(text);
}

/**
 * Why a brief cannot be used, in words the caller can act on, or null when it
 * is usable. Strict: every field present, trimmed, within bounds, free of raw
 * ids, and nothing else.
 */
export function approvalBriefProblem(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "approvalBrief must be an object.";
  const record = value as Record<string, unknown>;
  const keys = Object.keys(BRIEF_BOUNDS) as Array<keyof ProposerApprovalBrief>;
  const extra = Object.keys(record).filter((key) => !(keys as string[]).includes(key));
  if (extra.length > 0) return `approvalBrief has unknown fields: ${extra.join(", ")}.`;
  for (const key of keys) {
    const text = typeof record[key] === "string" ? (record[key] as string).trim() : "";
    const [min, max] = BRIEF_BOUNDS[key];
    if (text.length < min || text.length > max) return `approvalBrief.${key} must be ${min} to ${max} characters.`;
    if (containsRawId(text)) return `approvalBrief.${key} must be plain words; move ids and record numbers out of it.`;
  }
  return null;
}

/** A usable brief, or null. A malformed brief is ignored as a whole, never partly used. */
export function parseProposerApprovalBrief(value: unknown): ProposerApprovalBrief | null {
  if (approvalBriefProblem(value) !== null) return null;
  const record = value as Record<string, string>;
  return {
    ask: record.ask.trim(),
    ifApproved: record.ifApproved.trim(),
    ifDeclined: record.ifDeclined.trim(),
    limit: record.limit.trim(),
  };
}

/**
 * Verify that a presentation's declared posture never contradicts or weakens
 * the tool's authoritative `consequence` declaration.
 */
export function isApprovalPresentationCompatibleWithConsequence(
  presentation: ToolApprovalPresentation,
  consequence: ToolConsequence | null | undefined,
): boolean {
  if (!consequence) return true;
  if (consequence === "irreversible") return presentation.reversibility === "irreversible";
  if (consequence === "outward") {
    return presentation.reversibility === "outward" || presentation.reversibility === "irreversible";
  }
  if (consequence === "authority") {
    return presentation.reversibility === "authority" || presentation.reversibility === "irreversible";
  }
  return false;
}

/**
 * True only when the captured parameters strictly fit the presentation's
 * declared `allowedParams` (and `allowEmptyParams` when `{}`).
 */
export function matchesApprovalPresentationParams(
  presentation: ToolApprovalPresentation,
  params: Record<string, unknown> | null,
  hasEmptyOriginal: boolean,
): boolean {
  if (!params) {
    return hasEmptyOriginal && presentation.allowEmptyParams === true;
  }
  const keys = Object.keys(params);
  if (keys.length === 0) {
    return presentation.allowEmptyParams === true;
  }
  const allowed = new Set(presentation.allowedParams);
  return keys.every((key) => allowed.has(key));
}

/** Format a single parameter key/value using optional presentation labels. */
export function formatPresentationParam(
  presentation: ToolApprovalPresentation | null | undefined,
  key: string,
  value: unknown,
  fallbackLabel: string,
  fallbackValue: string,
): { label: string; value: string } {
  const spec = presentation?.paramLabels?.[key];
  if (!spec) return { label: fallbackLabel, value: fallbackValue };
  const scalarKey =
    typeof value === "string" || typeof value === "boolean" || typeof value === "number"
      ? String(value)
      : null;
  const mapped = scalarKey !== null ? spec.valueLabels?.[scalarKey] : undefined;
  return {
    label: spec.label,
    value: mapped ?? fallbackValue,
  };
}
