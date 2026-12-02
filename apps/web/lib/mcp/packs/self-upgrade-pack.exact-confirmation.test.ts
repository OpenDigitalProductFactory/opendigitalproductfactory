import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ports = vi.hoisted(() => ({
  admit: vi.fn(), target: vi.fn(), environment: vi.fn(), grants: vi.fn(),
  window: vi.fn(), blackout: vi.fn(), defer: vi.fn(), latest: vi.fn(), config: vi.fn(),
}));

vi.mock("@dpf/db", () => ({ prisma: {} }));
vi.mock("@/lib/install/environment-class", () => ({ loadEnvironmentClassResolution: ports.environment }));
vi.mock("@/lib/install/instance-stance", () => ({
  loadInstanceStance: vi.fn().mockResolvedValue({ environmentClass: "development", primaryPurpose: "evolve-dpf" }),
  prismaInstanceStanceStore: vi.fn(),
}));
vi.mock("@/lib/tak/agent-grants", async (original) => ({
  ...await original<typeof import("@/lib/tak/agent-grants")>(), getAgentToolGrantsAsync: ports.grants,
}));
vi.mock("@/lib/self-upgrade/config", () => ({ getSelfUpgradeConfig: ports.config }));
vi.mock("@/lib/self-upgrade/run-store", () => ({ getLatestRun: ports.latest }));
vi.mock("@/lib/self-upgrade/admission", () => ({
  admitSelfUpgrade: ports.admit, resolveCurrentSelfUpgradeTarget: ports.target,
}));
vi.mock("@/lib/self-upgrade/support", () => ({
  readSelfUpgradeSupport: vi.fn(async (enabled) => ({ supported: true, enabled, targetKind: "release-artifact" })),
}));
vi.mock("@/lib/self-upgrade/effective-window", async (original) => ({
  ...await original<typeof import("@/lib/self-upgrade/effective-window")>(), resolveEffectiveUpgradeWindow: ports.window,
}));
vi.mock("@/lib/self-upgrade/blackout", () => ({ getActiveSelfUpgradeBlackout: ports.blackout }));
vi.mock("@/lib/self-upgrade/deferred-request", async (original) => ({
  ...await original<typeof import("@/lib/self-upgrade/deferred-request")>(),
  recordDeferredUpgradeRequest: ports.defer, getDeferredUpgradeRequest: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/self-upgrade/last-check", () => ({ getLastCheckedAt: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/self-upgrade/scheduled-gate", async (original) => ({
  ...await original<typeof import("@/lib/self-upgrade/scheduled-gate")>(),
  getScheduledDecline: vi.fn().mockResolvedValue(null), getWindowDecline: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/self-upgrade/release-batch-status", () => ({
  resolveReleaseBatchStatus: vi.fn().mockResolvedValue({
    applicable: false, eligible: true, support: { supported: true, enabled: true, targetKind: "release-artifact" },
  }),
}));

import { createSelfUpgradeTargetBinding } from "@/lib/self-upgrade/target-binding";
import { resolveConfirmedUpgradeWindow } from "@/lib/self-upgrade/ready-to-swap-window";
import { selfUpgradePack } from "./self-upgrade-pack";

const target = { targetKind: "release-artifact", targetSha: "a".repeat(40), targetTag: "v2026.12.02" } as const;
const limit = 125 * 60_000;
const captureMs = (12 * 60 + 27) * 1_000;
const requiredSwapMs = 25 * 60_000;
const tool = selfUpgradePack.definitions.find((tool) => tool.name === "request_self_upgrade")!;
const context = { agentId: "test-upgrade-agent" };
const actor = "test-operator";
const confirm = () => ({ targetBinding: createSelfUpgradeTargetBinding(target), confirmedReadyToSwapMaxMs: limit });
const request = (params: Record<string, unknown> = confirm(), caller = context) =>
  selfUpgradePack.handlers.request_self_upgrade!(params, actor, caller);
const observe = () => selfUpgradePack.handlers.get_self_upgrade_queue_status!({ includeExactConfirmation: true }, actor, context);
const refine = (params: Record<string, unknown> = confirm()) => tool.consequenceForCall!({ toolName: tool.name, params, userId: actor, context });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DPF_SELF_UPGRADE_TARGET_BINDING_SECRET", "disposable-fixture-signing-secret");
  vi.stubEnv("DPF_PROMOTER_TIMEOUT_MS", String(requiredSwapMs));
  ports.environment.mockResolvedValue({ environmentClass: "development", installerStateValue: "development", declared: true, tier: "installer-state" });
  ports.grants.mockResolvedValue(["admin_write"]);
  ports.config.mockResolvedValue({ enabled: true, sourceMode: "upstream", checkIntervalHours: 24 });
  ports.latest.mockResolvedValue(null);
  ports.window.mockResolvedValue({ open: true, source: "configured" });
  ports.blackout.mockResolvedValue(null);
  ports.target.mockResolvedValue(target);
  ports.admit.mockResolvedValue({ admitted: true, runId: "SUR-FIXTURE", dispatchStatus: "admission_pending" });
});
afterEach(() => vi.unstubAllEnvs());

describe("MCP exact release confirmation", () => {
  it("reads, confirms and admits the exact release with the window that fits capture and swap", async () => {
    const observed = await observe();
    expect(observed).toMatchObject({
      success: true, data: { exactConfirmation: { targetSha: target.targetSha, targetTag: target.targetTag, targetBinding: expect.any(String), confirmedReadyToSwapMaxMs: limit } },
    });
    const { targetBinding, confirmedReadyToSwapMaxMs } = observed.data!.exactConfirmation as ReturnType<typeof confirm>;
    const confirmation = { targetBinding, confirmedReadyToSwapMaxMs };
    expect(await refine(confirmation)).toMatchObject({ consequence: null });
    expect(await request(confirmation)).toMatchObject({ success: true, data: { status: "queued" } });
    expect(ports.admit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      target, triggeredBy: "mcp:test-upgrade-agent", requestedForce: false, dryRun: false, routine: false, confirmedReadyToSwapMaxMs: limit,
    }));
    const admission = ports.admit.mock.calls[0]![0];
    expect(resolveConfirmedUpgradeWindow(admission.confirmedReadyToSwapMaxMs) - captureMs).toBeGreaterThanOrEqual(requiredSwapMs);
  });

  it("allows the installer's test (non-production) class", async () => {
    ports.environment.mockResolvedValue({ environmentClass: "test", installerStateValue: "test", declared: true });
    expect(await refine()).toMatchObject({ consequence: null });
    expect(await request()).toMatchObject({ success: true, data: { status: "queued" } });
  });

  it.each([
    { environmentClass: "production", installerStateValue: "production", declared: true },
    { environmentClass: "production", declared: false },
    { environmentClass: "development", declared: true, tier: "portal-declaration" },
    { environmentClass: "development", installerStateValue: "production", declared: true, tier: "process-override" },
  ])("does not offer or honor a confirmation for %j", async (environment) => {
    ports.environment.mockResolvedValue(environment);
    expect((await observe()).data?.exactConfirmation).toBeUndefined();
    expect(await refine()).toMatchObject({ consequence: "irreversible" });
    expect(await request()).toMatchObject({ success: false, error: "human-override-required" });
    expect(ports.admit).not.toHaveBeenCalled();
    expect(ports.defer).not.toHaveBeenCalled();
  });

  it("refuses a missing or revoked delegated grant even if consequence classification previously passed", async () => {
    expect(await refine()).toMatchObject({ consequence: null });
    ports.grants.mockResolvedValue([]);
    expect(await request()).toMatchObject({ success: false, error: "self-upgrade-grant-required" });
    expect(await refine()).toMatchObject({ consequence: "irreversible" });
    expect(ports.admit).not.toHaveBeenCalled();
  });

  it("does not accept an exact request without an authenticated agent identity", async () => {
    expect(await request(confirm(), { agentId: "" })).toMatchObject({ success: false, error: "self-upgrade-grant-required" });
    expect(ports.admit).not.toHaveBeenCalled();
  });

  it.each([
    ["target-binding-invalid", () => ({ ...confirm(), targetBinding: "forged" })],
    ["target-changed", () => ({ ...confirm(), targetBinding: createSelfUpgradeTargetBinding({ ...target, targetSha: "b".repeat(40) }) })],
    ["target-changed", () => ({ ...confirm(), targetBinding: createSelfUpgradeTargetBinding({ ...target, targetTag: "v2026.12.01" }) })],
    ["maintenance-limit-changed", () => ({ ...confirm(), confirmedReadyToSwapMaxMs: limit + 60_000 })],
    ["invalid-exact-confirmation", () => ({ targetBinding: confirm().targetBinding })],
    ["invalid-exact-confirmation", () => ({ ...confirm(), force: true })],
  ])("refuses %s without downgrading to routine admission", async (error, params) => {
    expect(await refine(params())).toMatchObject({ consequence: "irreversible" });
    expect(await request(params())).toMatchObject({ success: false, error });
    expect(ports.admit).not.toHaveBeenCalled();
    expect(ports.defer).not.toHaveBeenCalled();
  });

  function expiredConfirmation() {
    return {
      ...confirm(),
      targetBinding: createSelfUpgradeTargetBinding(target, { now: new Date(Date.now() - 60_000), ttlMs: 1_000 }),
    };
  }

  it("honors an authentic expired binding only against the same freshly discovered release", async () => {
    expect(await request(expiredConfirmation())).toMatchObject({ success: true, data: { status: "queued" } });
    expect(ports.target).toHaveBeenCalledOnce();
    expect(ports.admit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ target, routine: false, confirmedReadyToSwapMaxMs: limit }));
  });

  it.each([
    ["target-changed", { ...target, targetTag: "v2026.12.03" }],
    ["target-changed", { ...target, targetSha: "b".repeat(40) }],
    ["target-unavailable", null],
  ])("refuses an expired binding when current discovery reports %s", async (error, current) => {
    ports.target.mockResolvedValue(current);
    expect(await request(expiredConfirmation())).toMatchObject({ success: false, error });
    expect(ports.admit).not.toHaveBeenCalled();
    expect(ports.defer).not.toHaveBeenCalled();
  });

  it("requires current release discovery even when the caller still has a valid signed binding", async () => {
    const confirmation = confirm();
    ports.target.mockResolvedValue(null);
    expect((await observe()).data?.exactConfirmation).toBeUndefined();
    expect(await request(confirmation)).toMatchObject({ success: false, error: "target-unavailable" });
    expect(ports.admit).not.toHaveBeenCalled();
  });

  it("does not queue exact confirmation when self-upgrade is disabled", async () => {
    ports.config.mockResolvedValue({ enabled: false });
    expect(await request()).toMatchObject({ success: false, error: "disabled" });
    expect(ports.admit).not.toHaveBeenCalled();
  });

  it("does not defer a confirmed target as an unbound routine request during blackout", async () => {
    ports.blackout.mockResolvedValue({ endAt: new Date(Date.now() + 60_000) });
    expect(await request()).toMatchObject({ success: false, error: "blackout-period" });
    expect(ports.admit).not.toHaveBeenCalled();
    expect(ports.defer).not.toHaveBeenCalled();
  });

  it("keeps the existing routine request for callers that do not confirm", async () => {
    expect(await request({ reason: "routine" })).toMatchObject({ success: true, data: { status: "queued" } });
    expect(ports.admit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ routine: true, requestedForce: false }));
    expect(ports.admit.mock.calls[0]![0].confirmedReadyToSwapMaxMs).toBeUndefined();
  });
});
