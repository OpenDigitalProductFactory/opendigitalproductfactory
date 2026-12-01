import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  config: { findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  findRun: vi.fn(),
  findDrain: vi.fn(),
  readQuiescence: vi.fn(),
}));

vi.mock("@dpf/db", () => ({
  prisma: {
    platformConfig: mocks.config,
    selfUpgradeRun: { findUnique: mocks.findRun },
    quiescenceRun: { findUnique: mocks.findDrain },
  },
}));
vi.mock("./quiescence", () => ({
  getQuiescenceConfig: mocks.readQuiescence,
  invalidateQuiescenceCache: vi.fn(),
}));

import { isInCooldown, DEFAULT_COOLDOWN_MINUTES, claimConfirmedDeadlineRetry, PRE_SWAP_DEADLINE_REASON } from "./cooldown";
import { currentUpgradeConfirmationMatches, readyToSwapBudgetMs } from "./ready-to-swap-window";

const NOW = new Date("2026-06-05T12:00:00Z");

describe("isInCooldown", () => {
  it("is NOT in cooldown when nothing was recorded", () => {
    expect(isInCooldown(null, NOW)).toBe(false);
  });

  it("is in cooldown when the deadline is in the future", () => {
    const until = new Date("2026-06-05T12:30:00Z"); // 30m out
    expect(isInCooldown(until, NOW)).toBe(true);
  });

  it("is NOT in cooldown once the deadline has passed", () => {
    const until = new Date("2026-06-05T11:30:00Z"); // 30m ago
    expect(isInCooldown(until, NOW)).toBe(false);
  });

  it("is NOT in cooldown exactly at the deadline (boundary opens the gate)", () => {
    expect(isInCooldown(new Date(NOW), NOW)).toBe(false);
  });

  it("exposes a sane default backoff window", () => {
    expect(DEFAULT_COOLDOWN_MINUTES).toBeGreaterThan(0);
  });
});

describe("confirmed pre-swap deadline retry", () => {
  const prior = {
    runId: "SUR-BEFORE", status: "failed", reason: PRE_SWAP_DEADLINE_REASON,
    targetSha: "a".repeat(40), targetTag: "v2026.11.30", completedAt: new Date(+NOW - 5_000),
  };
  const current = {
    ...prior, runId: "SUR-FRESH", status: "running", reason: null, completedAt: null,
    createdAt: new Date(+NOW - 2_000), trigger: "manual:operator", dispatchStatus: "dispatched",
    dryRun: false, requestedForce: false, routine: false,
    confirmedReadyToSwapMaxMs: readyToSwapBudgetMs("paired-upgrade"),
  };
  const drain = {
    runId: "QR-PRIOR", trigger: "self-upgrade", triggerRefId: prior.runId, status: "failed",
    completedAt: new Date(+NOW - 4_000), swapStartedAt: null, swapCompletedAt: null,
    abortRequestedAt: null, readyToSwapBudgetMs: 35 * 60_000,
  };
  const value = {
    until: new Date(+NOW + 25 * 60_000).toISOString(), recordedAt: prior.completedAt.toISOString(),
    preSwapDeadline: { runId: prior.runId, quiescenceRunId: drain.runId },
  };
  function setup(patch: {
    request?: object; previous?: object; coordinator?: object; cooldown?: object;
    admission?: object; compareAndSetCount?: number;
  } = {}) {
    vi.clearAllMocks();
    mocks.config.findUnique.mockResolvedValue({ value: { ...value, ...patch.cooldown } });
    mocks.config.updateMany.mockResolvedValue({ count: patch.compareAndSetCount ?? 1 });
    mocks.findRun.mockImplementation(({ where }: { where: { runId: string } }) =>
      Promise.resolve(where.runId === prior.runId ? { ...prior, ...patch.previous } : { ...current, ...patch.request }));
    mocks.findDrain.mockResolvedValue({ ...drain, ...patch.coordinator });
    mocks.readQuiescence.mockResolvedValue({ level: "normal", runId: null, ...patch.admission });
  }

  it("claims one exact freshly confirmed longer run without clearing automatic backoff", async () => {
    setup();
    expect(currentUpgradeConfirmationMatches(current.confirmedReadyToSwapMaxMs)).toBe(true);
    expect(await claimConfirmedDeadlineRetry(current.runId, NOW)).toBe(true);
    expect(mocks.config.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ value: { equals: value } }),
      data: { value: { ...value, retryRunId: current.runId } },
    }));
  });

  it.each([
    ["unconfirmed", { request: { confirmedReadyToSwapMaxMs: null } }],
    ["automatic", { request: { trigger: "mcp:upgrade", routine: true } }],
    ["different target", { request: { targetTag: "v2026.12.01" } }],
    ["not fresh", { request: { createdAt: prior.completedAt } }],
    ["untyped failure", { previous: { reason: "promoter-spawn-error" } }],
    ["same effective bound", { coordinator: { readyToSwapBudgetMs: current.confirmedReadyToSwapMaxMs } }],
    ["unsettled drain", { coordinator: { status: "ready-to-swap", completedAt: null } }],
    ["aborted drain", { coordinator: { abortRequestedAt: NOW } }],
    ["swap already started", { coordinator: { swapStartedAt: NOW } }],
    ["admission still closed", { admission: { level: "draining", runId: drain.runId } }],
    ["legacy cooldown", { cooldown: { preSwapDeadline: undefined } }],
    ["exception already used", { cooldown: { retryRunId: "SUR-OTHER" } }],
  ] as const)("keeps backoff after %s", async (_label, patch) => {
    setup(patch);
    expect(await claimConfirmedDeadlineRetry(current.runId, NOW)).toBe(false);
    expect(mocks.config.updateMany).not.toHaveBeenCalled();
  });

  it("does not proceed when another attempt wins the atomic claim", async () => {
    setup({ compareAndSetCount: 0 });
    expect(await claimConfirmedDeadlineRetry(current.runId, NOW)).toBe(false);
  });
});
