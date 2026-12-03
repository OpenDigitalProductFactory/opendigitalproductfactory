/** Read model only. It never reserves capacity, dispatches, or writes observations. */
export const PROVIDER_QUOTA_READ_VERSION = "provider-quota-read.v1";

export type ProviderQuotaState = "supported" | "unsupported" | "unavailable" | "stale" | "unknown" | "exhausted";

export type ProviderQuotaTarget = {
  provider: string;
  accountRef: string;
  workspaceRef: string;
  capability: "measured" | "unsupported" | "unavailable";
  localUsage?: { inputTokens: number | null; outputTokens: number | null };
};

export type ProviderQuotaObservation = {
  provider: string;
  accountRef: string;
  /** Null only for a proven account-wide limit, not an unknown workspace binding. */
  workspaceRef: string | null;
  limitId: string;
  windowMinutes: number | null;
  source: string;
  observedAtMs: number;
  resetsAtMs: number | null;
  usedPercent: number | null;
};

type QuotaWindow = Pick<ProviderQuotaObservation, "limitId" | "windowMinutes" | "resetsAtMs" | "workspaceRef"> & {
  source: string | null;
  observedAtMs: number | null;
  state: "unknown" | "stale" | "supported" | "exhausted";
  freshness: "unknown" | "stale" | "fresh";
  remainingPercent: number | null;
};

type QuotaAccount = Pick<ProviderQuotaTarget, "provider" | "accountRef" | "workspaceRef"> & {
  localUsage: ProviderQuotaTarget["localUsage"] | null;
  state: ProviderQuotaState;
  windows: QuotaWindow[];
};

export type ProviderQuotaRead = {
  version: typeof PROVIDER_QUOTA_READ_VERSION;
  accounts: QuotaAccount[];
};

function windowView(rows: readonly ProviderQuotaObservation[], nowMs: number, maxAgeMs: number): QuotaWindow {
  const row = rows.reduce((latest, candidate) =>
    candidate.observedAtMs > latest.observedAtMs ? candidate : latest);
  const { limitId, windowMinutes, source, observedAtMs, resetsAtMs, workspaceRef, usedPercent } = row;
  const view = { limitId, windowMinutes, source, observedAtMs, resetsAtMs, workspaceRef };
  const conflict = rows.some(other => other.observedAtMs === observedAtMs &&
    (other.usedPercent !== usedPercent || other.resetsAtMs !== resetsAtMs ||
      other.windowMinutes !== windowMinutes || other.source !== source));
  if (conflict || !Number.isFinite(nowMs) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0 ||
      rows.some(o => !Number.isFinite(o.observedAtMs) || o.observedAtMs > nowMs) ||
      (resetsAtMs !== null && (!Number.isFinite(resetsAtMs) || resetsAtMs < observedAtMs)) ||
      (windowMinutes !== null && (!Number.isFinite(windowMinutes) || windowMinutes <= 0)) ||
      usedPercent === null || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100 || !source) {
    return {
      ...view,
      source: conflict || !source ? null : source,
      observedAtMs: Number.isFinite(observedAtMs) ? observedAtMs : null,
      resetsAtMs: !conflict && Number.isFinite(resetsAtMs) ? resetsAtMs : null,
      windowMinutes: !conflict && Number.isFinite(windowMinutes) && (windowMinutes ?? 0) > 0 ? windowMinutes : null,
      state: "unknown",
      freshness: "unknown",
      remainingPercent: null,
    };
  }
  if (nowMs - observedAtMs > maxAgeMs || (resetsAtMs !== null && resetsAtMs <= nowMs)) {
    return { ...view, state: "stale", freshness: "stale", remainingPercent: null };
  }
  return { ...view, state: usedPercent === 100 ? "exhausted" : "supported", freshness: "fresh",
    remainingPercent: 100 - usedPercent };
}

function summarize(windows: readonly QuotaWindow[]): QuotaAccount["state"] {
  if (windows.some(w => w.state === "exhausted")) return "exhausted";
  if (!windows.length || windows.some(w => w.state === "unknown")) return "unknown";
  if (windows.some(w => w.state === "stale")) return "stale";
  return "supported";
}

/**
 * Project existing observations supplied by the authorized coordinator's read path.
 * Only pass account-bound evidence; an adapter-wide weekly row or retry timestamp
 * cannot be promoted to an account measurement. The workspace filter is not authorization.
 */
export function readProviderQuota(input: {
  workspaceRef: string;
  targets: readonly ProviderQuotaTarget[];
  observations: readonly ProviderQuotaObservation[];
  nowMs: number;
  maxAgeMs: number;
}): ProviderQuotaRead {
  const accounts: QuotaAccount[] = [];
  const seen = new Set<string>();
  for (const target of input.targets) {
    const { provider, accountRef, workspaceRef, capability, localUsage } = target;
    if (workspaceRef !== input.workspaceRef) continue;
    const accountKey = JSON.stringify([provider, accountRef]);
    if (seen.has(accountKey)) continue;
    seen.add(accountKey);
    const base = { provider, accountRef, workspaceRef, localUsage: localUsage ?? null };
    if (provider === "antigravity" || capability === "unavailable") {
      accounts.push({ ...base, state: "unavailable", windows: [] });
      continue;
    }
    if (capability === "unsupported") {
      accounts.push({ ...base, state: "unsupported", windows: [] });
      continue;
    }
    const limits = new Map<string, ProviderQuotaObservation[]>();
    for (const observation of input.observations) {
      if (observation.provider !== provider || observation.accountRef !== accountRef ||
        (observation.workspaceRef !== null && observation.workspaceRef !== workspaceRef)) continue;
      const key = JSON.stringify([observation.workspaceRef, observation.limitId]);
      const rows = limits.get(key);
      if (rows) rows.push(observation);
      else limits.set(key, [observation]);
    }
    const windows = [...limits.values()].map(rows => windowView(rows, input.nowMs, input.maxAgeMs));
    accounts.push({ ...base, state: summarize(windows), windows });
  }
  return { version: PROVIDER_QUOTA_READ_VERSION, accounts };
}
