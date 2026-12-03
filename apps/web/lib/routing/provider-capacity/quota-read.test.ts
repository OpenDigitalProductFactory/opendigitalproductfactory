import { describe, expect, it } from "vitest";
import * as capacity from "./index";

type Observation = {
  provider: string; accountRef: string; workspaceRef: string | null; limitId: string;
  windowMinutes: number; source: string; observedAtMs: number; resetsAtMs: number; usedPercent: number;
};
type Target = {
  provider: string; accountRef: string; workspaceRef: string;
  capability: "measured" | "unsupported" | "unavailable";
  localUsage?: { inputTokens: number; outputTokens: number };
};
type Read = (input: {
  workspaceRef: string; targets: Target[]; observations: Observation[]; nowMs: number; maxAgeMs: number;
}) => {
  version: string;
  accounts: { state: string; windows: { limitId: string; remainingPercent: number | null }[] }[];
};

describe("quota-read.v1", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const base = { provider: "grok", accountRef: "g1", workspaceRef: "w1", capability: "measured" as const };
  const measured = { provider: "grok", accountRef: "g1", workspaceRef: null,
    limitId: "weekly", windowMinutes: 10080, source: "native",
    observedAtMs: now - 1_000, resetsAtMs: now + 60_000, usedPercent: 98 };
  const read = (targets: Target[], observations: Observation[]) => {
    const contract = Reflect.get(capacity, "readProviderQuota") as Read | undefined;
    expect(contract, "provider-capacity must expose the quota read contract").toBeTypeOf("function");
    return contract!({ workspaceRef: "w1", targets, observations, nowMs: now, maxAgeMs: 5_000 });
  };

  it("returns six states for configured accounts and never reports unavailable Antigravity as zero", () => {
    const result = read([
      base,
      { ...base, accountRef: "gone" },
      { ...base, accountRef: "old" },
      { ...base, accountRef: "unknown" },
      { ...base, accountRef: "unsupported", capability: "unsupported" },
      { ...base, provider: "antigravity", accountRef: "ag", localUsage: { inputTokens: 14, outputTokens: 3 } },
    ], [
      measured,
      { ...measured, accountRef: "gone", usedPercent: 100 },
      { ...measured, accountRef: "old", observedAtMs: now - 6_000 },
      { ...measured, provider: "antigravity", accountRef: "ag", usedPercent: 100 },
    ]);
    expect(result.version).toBe("provider-quota-read.v1");
    expect(result.accounts.map(a => a.state)).toEqual([
      "supported", "exhausted", "stale", "unknown", "unsupported", "unavailable",
    ]);
    expect(result.accounts[0]?.windows[0]).toMatchObject({
      limitId: "weekly", remainingPercent: 2, freshness: "fresh",
      source: "native", observedAtMs: now - 1_000, resetsAtMs: now + 60_000, windowMinutes: 10080,
    });
    expect(result.accounts[1]?.windows[0]?.remainingPercent).toBe(0);
    expect(result.accounts[2]?.windows[0]?.remainingPercent).toBeNull();
    expect(result.accounts[5]).toMatchObject({
      windows: [], localUsage: { inputTokens: 14, outputTokens: 3 },
    });
  });

  it("deduplicates identity-bound shared observations, excludes foreign workspaces and expires reset windows", () => {
    const result = read([base, base, { ...base, workspaceRef: "w2", accountRef: "other" }], [
      measured, measured,
      { ...measured, workspaceRef: "w2", usedPercent: 100 },
      { ...measured, limitId: "short", resetsAtMs: now },
    ]);
    expect(result.accounts).toHaveLength(1);
    const windows = result.accounts[0]?.windows ?? [];
    expect(windows).toHaveLength(2);
    expect(windows.find(w => w.limitId === "weekly")?.remainingPercent).toBe(2);
    expect(windows.find(w => w.limitId === "short")).toMatchObject({
      state: "stale", freshness: "stale", remainingPercent: null,
    });
  });

  it("does not turn malformed or conflicting same-time observations into an available quota", () => {
    for (const observations of [
      [{ ...measured, usedPercent: -1 }],
      [measured, { ...measured, usedPercent: 100 }],
    ]) {
      const account = read([base], observations).accounts[0];
      expect(account?.state).toBe("unknown");
      expect(account?.windows[0]?.remainingPercent).toBeNull();
    }
  });
});
