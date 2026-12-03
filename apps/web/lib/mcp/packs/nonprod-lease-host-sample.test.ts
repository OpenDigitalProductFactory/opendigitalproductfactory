import { beforeEach, describe, expect, it, vi } from "vitest";

const lease = vi.hoisted(() => ({
  NONPROD_OWNER_PROVIDERS: ["codex"],
  claimNonprodEnvironmentLease: vi.fn(),
}));

vi.mock("@/lib/nonprod/environment-lease", () => lease);

import { measuredLocalCiHostPressure } from "@/lib/nonprod/local-ci-host-pressure.test-fixtures";
import { nonprodLeasePack } from "./nonprod-lease-pack";

const claim = nonprodLeasePack.handlers.claim_nonprod_environment_lease;
const request = () => ({
  environmentKey: "local-integration-ci",
  ownerProvider: "codex",
  ownerSessionId: "test-session",
  purpose: "Focused verification",
  url: "http://127.0.0.1:15432",
  ports: [15432],
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
});
beforeEach(() => {
  lease.claimNonprodEnvironmentLease.mockReset().mockResolvedValue({
    status: "admitted", slotKey: "slot-0", lease: { leaseId: "NPEL-FIXTURE" },
  });
});

describe("local-CI claim host sample preflight", () => {
  it.each([
    ["missing", (): undefined => undefined],
    ["unmeasurable", (): null => null],
    ["unmeasurable", () => ({})],
    ["unmeasurable", () => ({ observedAt: new Date().toISOString() })],
    ["unmeasurable", () => ({ ...measuredLocalCiHostPressure(), availableMemoryBytes: null })],
    ["stale", () => ({ ...measuredLocalCiHostPressure(), observedAt: new Date(Date.now() - 121_000).toISOString() })],
  ] as const)("refuses %s host evidence before creating any lease", async (sampleIssue, sample) => {
    const hostPressure = sample();
    const result = await claim({ ...request(), ...(hostPressure !== undefined ? { hostPressure } : {}) }, "u1");
    expect(lease.claimNonprodEnvironmentLease).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: false, disposition: "refused", error: "local_ci_host_sample_required",
      data: { admission: { status: "refused", reason: "local-ci-host-sample-required", sampleIssue }, retryable: false },
    });
    expect(result.message).toMatch(/pnpm run pregate.*governed.*host/s);
    expect(result.message).toContain("No lease was created");
    expect(result.message).toContain("Resample on the requesting host");
  });

  it("forwards complete evidence unchanged even when it reports pressure", async () => {
    const hostPressure = { ...measuredLocalCiHostPressure(), availableMemoryBytes: 0, dockerHealthy: false };
    await claim({ ...request(), hostPressure }, "u1");
    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledWith(expect.objectContaining({ hostPressure }));
  });

  it("does not require this sample on the active-candidate lane", async () => {
    await claim({ ...request(), environmentKey: "active-candidate" }, "u1");
    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledWith(expect.objectContaining({
      environmentKey: "active-candidate",
    }));
  });
});
