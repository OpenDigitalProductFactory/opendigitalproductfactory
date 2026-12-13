import { isRecord } from "@/lib/shared/coerce";

// The operator pre-authorisation the acceptance sweep closes items under
// (BI-45D3BBF4, AC-1).
// Design: docs/superpowers/specs/2026-09-24-acceptance-accountability-design.md §3.6.
//
// One PlatformConfig row, keyed below. It records who set it, when, why and
// its scope, and a revocation records who revoked it, when and why: the row is
// never deleted, so the history of the decision stays readable. With the row
// absent, revoked, malformed, or out of scope, the sweep closes nothing and
// says which.
//
// The authorisation is checked again at every run, against current state: the
// operator who recorded it must still be active and still hold manage_backlog
// (the closure runs in their human context), and the sweep's coworker must
// still hold a grant that permits the completion transition. An authorisation
// is never stronger than the people and grants behind it.

export const CLOSE_AUTHORISATION_CONFIG_KEY = "acceptance-sweep.close-authorisation";
export const CLOSE_AUTHORISATION_SCOPE = "close-when-gate-allows";
export const BOUNDED_CLOSE_AUTHORISATION_SCOPE = "close-allowlisted-items";
/**
 * Closures per run when the authorisation names no bound. Raised from 25 to
 * the maximum (BI-C899BB40) so the delivered-but-open pool drains in days once
 * delivery evidence closes every shape. A recorded bound is kept as recorded.
 */
export const DEFAULT_CLOSE_LIMIT = 100;
/** The largest bound an authorisation may set. A run never closes more than it evaluated either. */
export const MAX_CLOSE_LIMIT = 100;
/** The tool whose grant mapping decides whether a coworker may perform the completion transition. */
export const COMPLETION_TRANSITION_TOOL = "update_backlog_item_status";

export type BoundedCloseScope = {
  scope: typeof BOUNDED_CLOSE_AUTHORISATION_SCOPE;
  allowedItemIds: string[];
  authorizingDecisionId: string;
};

type LegacyCloseScope = { scope: typeof CLOSE_AUTHORISATION_SCOPE };

export type CloseScopeInput = {
  scope?: string;
  allowedItemIds?: readonly string[];
  authorizingDecisionId?: string;
};

export type CloseAuthorisationRecord = (LegacyCloseScope | BoundedCloseScope) & {
  schemaVersion: 1;
  enabled: boolean;
  setByUserId: string;
  setAt: string;
  reason: string;
  maxClosuresPerRun: number;
  revokedByUserId?: string;
  revokedAt?: string;
  revokeReason?: string;
};

export type CloseDisabledReason =
  | "not-recorded"
  | "malformed"
  | "out-of-scope"
  | "revoked"
  | "operator-not-authorised"
  | "agent-not-granted"
  /** The authorisation or the authority behind it could not be read this run. */
  | "unavailable";

export type EnabledCloseAuthorisation = ({
  state: "enabled";
  setByUserId: string;
  setAt: string;
  reason: string;
  limit: number;
  /** The grant that satisfied the completion transition's mapping. */
  agentGrant: string;
} & ({ scope?: typeof CLOSE_AUTHORISATION_SCOPE } | BoundedCloseScope));

export type CloseAuthorisation =
  | EnabledCloseAuthorisation
  | { state: "disabled"; reason: CloseDisabledReason; because: string };

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function clampCloseLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) return DEFAULT_CLOSE_LIMIT;
  return Math.min(value, MAX_CLOSE_LIMIT);
}

/** Normalize the order, never the identity, of an exact set. */
export function exactCloseItemIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.length) return null;
  const ids = new Set<string>();
  for (const id of value) {
    if (typeof id !== "string" || id !== id.trim() || !/^BI-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(id) || ids.has(id)) return null;
    ids.add(id);
  }
  return [...ids].sort();
}

export function readCloseScope(
  input: { scope?: unknown; allowedItemIds?: unknown; authorizingDecisionId?: unknown },
): { scope: BoundedCloseScope | LegacyCloseScope } | { problem: "out-of-scope" | "malformed"; because: string } {
  if (input.scope === BOUNDED_CLOSE_AUTHORISATION_SCOPE) {
    const allowedItemIds = exactCloseItemIds(input.allowedItemIds);
    if (!allowedItemIds) {
      return { problem: "malformed", because: "The exact allowlist must contain at least one backlog item ID, with no invalid or duplicate IDs." };
    }
    const authorizingDecisionId = input.authorizingDecisionId;
    if (typeof authorizingDecisionId !== "string" || authorizingDecisionId !== authorizingDecisionId.trim() || !/^DI-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(authorizingDecisionId)) {
      return { problem: "malformed", because: "The exact allowlist needs a valid authorizing decision ID." };
    }
    return { scope: { scope: BOUNDED_CLOSE_AUTHORISATION_SCOPE, allowedItemIds, authorizingDecisionId } };
  }
  if (input.scope !== undefined && input.scope !== CLOSE_AUTHORISATION_SCOPE) {
    return { problem: "out-of-scope", because: "The recorded pre-authorisation has an unrecognized scope." };
  }
  if (input.allowedItemIds !== undefined || input.authorizingDecisionId !== undefined) {
    return { problem: "malformed", because: "Exact item IDs and the authorizing decision require the bounded close scope." };
  }
  return { scope: { scope: CLOSE_AUTHORISATION_SCOPE } };
}

export function inspectStoredCloseAuthorisation(value: unknown):
  | { record: CloseAuthorisationRecord }
  | { problem: "malformed" | "out-of-scope"; because: string } {
  const malformed = {
    problem: "malformed",
    because: `The recorded pre-authorisation (${CLOSE_AUTHORISATION_CONFIG_KEY}) is incomplete: it must say who set it, when, why and its scope.`,
  } as const;
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.enabled !== "boolean") return malformed;
  const setByUserId = text(value.setByUserId);
  const setAt = text(value.setAt);
  const reason = text(value.reason);
  if (!setByUserId || !setAt || !reason || !text(value.scope) || Number.isNaN(Date.parse(setAt))) return malformed;
  const scoped = readCloseScope(value);
  if ("problem" in scoped) return scoped;
  if (scoped.scope.scope === BOUNDED_CLOSE_AUTHORISATION_SCOPE
    && value.maxClosuresPerRun !== clampCloseLimit(value.maxClosuresPerRun)) {
    return { problem: "malformed", because: "The exact allowlist needs a valid per-run closure limit." };
  }
  return { record: {
    ...scoped.scope,
    schemaVersion: 1,
    enabled: value.enabled,
    setByUserId,
    setAt,
    reason,
    maxClosuresPerRun: clampCloseLimit(value.maxClosuresPerRun),
    ...(text(value.revokedByUserId) ? { revokedByUserId: text(value.revokedByUserId)! } : {}),
    ...(text(value.revokedAt) ? { revokedAt: text(value.revokedAt)! } : {}),
    ...(text(value.revokeReason) ? { revokeReason: text(value.revokeReason)! } : {}),
  } };
}

export function parseCloseAuthorisation(value: unknown): CloseAuthorisationRecord | null {
  const parsed = inspectStoredCloseAuthorisation(value);
  return "record" in parsed ? parsed.record : null;
}

export type CloseAuthorisationPorts = {
  readConfig(key: string): Promise<unknown>;
  /** Whether the user is active and currently holds manage_backlog. */
  operatorMayCloseBacklog(userId: string): Promise<boolean>;
  /** The grant that permits the completion transition for this coworker, or null when none does. */
  agentCompletionGrant(agentId: string): Promise<string | null>;
};

export async function resolveCloseAuthorisation(
  agentId: string,
  ports: CloseAuthorisationPorts,
): Promise<CloseAuthorisation> {
  const raw = await ports.readConfig(CLOSE_AUTHORISATION_CONFIG_KEY);
  if (raw === null || raw === undefined) {
    return {
      state: "disabled",
      reason: "not-recorded",
      because: `No operator pre-authorisation is recorded (${CLOSE_AUTHORISATION_CONFIG_KEY}); the sweep closes nothing.`,
    };
  }
  const parsed = inspectStoredCloseAuthorisation(raw);
  if ("problem" in parsed) return { state: "disabled", reason: parsed.problem, because: parsed.because };
  const { record } = parsed;
  if (!record.enabled) {
    const who = record.revokedByUserId ?? record.setByUserId;
    const when = record.revokedAt ?? record.setAt;
    return {
      state: "disabled",
      reason: "revoked",
      because: `The pre-authorisation was revoked by ${who} at ${when}${record.revokeReason ? `: ${record.revokeReason}` : ""}.`,
    };
  }
  if (!(await ports.operatorMayCloseBacklog(record.setByUserId))) {
    return {
      state: "disabled",
      reason: "operator-not-authorised",
      because: `The operator who recorded the pre-authorisation (${record.setByUserId}) is no longer active or no longer holds manage_backlog.`,
    };
  }
  const agentGrant = await ports.agentCompletionGrant(agentId);
  if (!agentGrant) {
    return {
      state: "disabled",
      reason: "agent-not-granted",
      because: `${agentId} holds no grant that permits ${COMPLETION_TRANSITION_TOOL}; nothing is closed and no grant is assumed.`,
    };
  }
  const enabled = {
    state: "enabled" as const,
    setByUserId: record.setByUserId,
    setAt: record.setAt,
    reason: record.reason,
    limit: record.maxClosuresPerRun,
    agentGrant,
  };
  return record.scope === BOUNDED_CLOSE_AUTHORISATION_SCOPE
    ? { ...enabled, scope: record.scope, allowedItemIds: record.allowedItemIds, authorizingDecisionId: record.authorizingDecisionId }
    : enabled;
}

/** The record an operator grant writes. */
export function grantCloseAuthorisationRecord(input: {
  userId: string;
  reason: string;
  now: Date;
  maxClosuresPerRun?: number;
}, scope: BoundedCloseScope | LegacyCloseScope = { scope: CLOSE_AUTHORISATION_SCOPE }): CloseAuthorisationRecord {
  return {
    ...scope,
    schemaVersion: 1,
    enabled: true,
    setByUserId: input.userId,
    setAt: input.now.toISOString(),
    reason: input.reason.trim(),
    maxClosuresPerRun: clampCloseLimit(input.maxClosuresPerRun),
  };
}

/** The record a revocation writes: the grant's provenance stays, the revocation's is added. */
export function revokeCloseAuthorisationRecord(
  current: CloseAuthorisationRecord,
  input: { userId: string; reason: string; now: Date },
): CloseAuthorisationRecord {
  return {
    ...current,
    enabled: false,
    revokedByUserId: input.userId,
    revokedAt: input.now.toISOString(),
    revokeReason: input.reason.trim(),
  };
}
