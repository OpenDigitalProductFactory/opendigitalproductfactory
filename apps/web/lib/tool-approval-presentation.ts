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
  /**
   * Exact parameters whose values are material terms of what runs (e.g. a
   * chosen option). When present they are shown at the control, labelled by
   * `paramLabels`, not only under Details.
   */
  materialParams?: ReadonlyArray<string>;
};

/**
 * The reserved input a proposal tool may accept so its proposer can explain,
 * in plain words and attributed to it, what the request means (BI-713DF34D).
 * It is explanation alongside the platform's own statement of effect, scope
 * and reversibility at the control, never a replacement for it. A tool opts in by declaring it in `inputSchema` and listing it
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

/** Record-id prefixes this platform issues; these are ids even when all-digit or split. */
const PLATFORM_ID_PREFIXES = "BI|DI|EP|WC|AGT|TR|NPEL|FB|PIR|ESC|DEF|DSL|PRN|INT";

/**
 * Identifiers a person should never have to parse in a plain sentence, checked
 * after normalization (see `normalizeForIdScan`):
 * - a platform record id (BI-…, DI-…), also when split by spaces;
 * - any other dash id whose tail mixes letters and digits (six or more), so a
 *   standard such as ISO-27001, EN-301549 or NIST SP 800-53 is left alone;
 * - a UUID, a database key, or a long token mixing letters and digits;
 * - a snake_case name or a slash-separated slug.
 */
const RAW_ID_RES: readonly RegExp[] = [
  new RegExp(`\\b(?:${PLATFORM_ID_PREFIXES})-(?=[A-Z0-9]*\\d)[A-Z0-9]{4,}\\b`, "i"),
  new RegExp(`\\b(?:${PLATFORM_ID_PREFIXES})\\s+(?=[A-Z0-9]*\\d)[A-Z0-9]{6,}\\b`),
  /\b[A-Z]{2,5}-(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,}\b/,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  /\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{16,}\b/,
  /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/,
  /\b[a-z]+\/[a-z0-9]+(?:-[a-z0-9]+)+/,
];

/**
 * Fold the ways an id hides from a plain pattern: compatibility forms
 * (fullwidth letters), invisible format characters, dash look-alikes, and
 * spaces around the dash after a capitalized prefix ("BI - 1234ABCD").
 */
export function normalizeForIdScan(text: string): string {
  return text
    .normalize("NFKC")
    // Soft hyphen, zero-width and bidi format characters (marks, embeddings,
    // overrides, isolates, the Arabic letter mark): invisible, so removed.
    .replace(/[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "")
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-")
    .replace(/\b([A-Z]{2,5})\s*-\s+(?=[A-Z0-9])|\b([A-Z]{2,5})\s+-\s*(?=[A-Z0-9])/g, (_m, a, b) => `${a ?? b}-`);
}

/**
 * Any number of chunks after a platform prefix, separated by any run of
 * whitespace or dashes. Case is checked per piece below.
 */
const SPLIT_ID_RE = new RegExp(
  `\\b(?:${PLATFORM_ID_PREFIXES})[\\s-]+([A-Z0-9]+(?:[\\s-]+[A-Z0-9]+)*)\\b`, "gi",
);

/**
 * A platform id broken into pieces ("BI-71 3DF34D", "BI-00  00AA07",
 * "BI-0 0 0 0 AA07"): the pieces after the prefix rejoin to six or more
 * characters with a digit. A piece must look like an id piece (all capitals
 * and digits, or lower-case hex), so prose ("TR 3 times") stops the run.
 * Bound: the run ends at the first piece that is not an id piece, and a
 * standard's number is not read as an id unless it follows a platform prefix
 * ("ISO 27001", "EN 301 549" and "NIST SP 800-53" are left alone).
 */
function containsSplitPlatformId(text: string): boolean {
  for (const match of text.matchAll(SPLIT_ID_RE)) {
    let joined = "";
    for (const piece of match[1]!.split(/[\s-]+/)) {
      if (!/^(?:[A-Z0-9]+|[a-f0-9]+)$/.test(piece)) break;
      joined += piece;
    }
    if (joined.length >= 6 && /\d/.test(joined)) return true;
  }
  return false;
}

export function containsRawId(text: string): boolean {
  const normalized = normalizeForIdScan(text);
  return RAW_ID_RES.some((re) => re.test(normalized)) || containsSplitPlatformId(normalized);
}

/** The most a whole brief may say, so the owner's reading stays bounded (BI-713DF34D). */
export const APPROVAL_BRIEF_MAX_WORDS = 60;

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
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
  const words = keys.reduce((total, key) => total + wordCount(String(record[key])), 0);
  if (words > APPROVAL_BRIEF_MAX_WORDS) {
    return `approvalBrief must be ${APPROVAL_BRIEF_MAX_WORDS} words or fewer in all; it has ${words}.`;
  }
  return null;
}

/** Why a call's supplied approvalBrief cannot be admitted, or null when it is absent or usable. */
export function admittedApprovalBriefProblem(rawParams: unknown): string | null {
  if (!rawParams || typeof rawParams !== "object") return null;
  const brief = (rawParams as Record<string, unknown>)[APPROVAL_BRIEF_PARAM];
  return brief === undefined || brief === null ? null : approvalBriefProblem(brief);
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
