import { beforeEach, describe, expect, it, vi } from "vitest";

const lease = vi.hoisted(() => ({
  NONPROD_OWNER_PROVIDERS: ["build-studio", "claude", "codex", "grok", "antigravity", "coworker"],
  listActiveNonprodEnvironmentLeases: vi.fn(),
  listQueuedNonprodEnvironmentLeases: vi.fn(),
  claimNonprodEnvironmentLease: vi.fn(),
  releaseNonprodEnvironmentLease: vi.fn(),
  renewNonprodEnvironmentLease: vi.fn(),
}));
vi.mock("@/lib/nonprod/environment-lease", () => lease);
const overseerView = vi.hoisted(() => ({ readOverseerQueues: vi.fn(async () => [{ environmentKey: "local-integration-ci", queue: [] }]) }));
vi.mock("@/lib/nonprod/environment-lease-overseer-view", () => overseerView);
const durableWait = vi.hoisted(() => ({
  checkpointNonprodLeaseWait: vi.fn(),
  settleNonprodLeaseWait: vi.fn(),
}));
vi.mock("@/lib/nonprod/durable-wait", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/nonprod/durable-wait")>(),
  ...durableWait,
}));
const cleanup = vi.hoisted(() => ({ readLease: vi.fn(), readWait: vi.fn(), stance: vi.fn(), transaction: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: {
  $transaction: cleanup.transaction,
  nonProductionEnvironmentLease: { findUnique: cleanup.readLease },
  taskRun: { findUnique: cleanup.readWait },
} }));
vi.mock("@/lib/install/instance-stance", () => ({
  loadInstanceStance: cleanup.stance,
  prismaInstanceStanceStore: () => ({}),
}));

import { measuredLocalCiHostPressure } from "@/lib/nonprod/local-ci-host-pressure.test-fixtures";
import { nonprodLeasePack } from "./nonprod-lease-pack";
import { isToolAllowedByGrants } from "@/lib/tak/agent-grants";
import { deriveGateKey } from "@/lib/gates/gate-run-identity";
import { resolveCallConsequence } from "@/lib/tool-consequence";
import { deterministicNonprodWaitTaskRunId } from "@/lib/nonprod/durable-wait";

const EXPECTED_TOOLS = [
  "list_nonprod_environment_leases",
  // BI-3A34D7A9: read-only PR/change -> client+thread attribution lookup.
  "lookup_change_origin",
  "claim_nonprod_environment_lease",
  "release_nonprod_environment_lease",
  "renew_nonprod_environment_lease",
  "attest_preview_database",
];

beforeEach(() => {
  vi.clearAllMocks();
  durableWait.checkpointNonprodLeaseWait.mockResolvedValue({
    taskRunId: "TR-NONPROD-1",
    wait: { state: "waiting" },
  });
});

describe("nonprod-lease pack — registration", () => {
  it("does not require another authority approval for server-bound owned DEV cleanup", async () => {
    const taskRunId = deterministicNonprodWaitTaskRunId("user-1", "NPEL-OWNED");
    const binding = {
      leaseId: "NPEL-OWNED", claimKey: "own-gate", environmentKey: "local-integration-ci",
      ownerProvider: "codex", ownerSessionId: "session-1", worktreePath: "D:/DPF-worktrees/owned",
      branchName: "fix/owned", taskRunId,
    };
    cleanup.stance.mockResolvedValue({ environmentClass: "development", primaryPurpose: "evolve-dpf" });
    cleanup.readLease.mockResolvedValue({ ...binding, status: "expired", slotManifestVersion: 1,
      ownerPid: null, ownerProcessIdentity: null });
    cleanup.readWait.mockResolvedValue({ taskRunId, userId: "user-1", progressPayload: {
      nonprodLeaseWait: { ...binding, schemaVersion: 1, kind: "nonprod-lease-wait", state: "terminal",
        queuePosition: null, waitDeadlineAt: "2026-10-13T04:00:00Z", lastTransitionAt: "2026-10-13T04:00:00Z",
        eventId: null, eventConsumed: true },
    } });
    const tool = nonprodLeasePack.definitions.find((d) => d.name === "release_nonprod_environment_lease")!;
    expect(tool.consequence).toBe("authority");
    expect((await resolveCallConsequence(tool, { toolName: tool.name, userId: "user-1",
      params: { leaseId: "NPEL-OWNED", ownerSessionId: "session-1" } })).consequence).toBeNull();
  });

  it("exposes exactly the lease + origin-lookup tools", () => {
    expect(nonprodLeasePack.definitions.map((d) => d.name).sort()).toEqual([...EXPECTED_TOOLS].sort());
    expect(Object.keys(nonprodLeasePack.handlers).sort()).toEqual([...EXPECTED_TOOLS].sort());
  });

  it("descriptions are provenance-free (no BI/Phase/path leakage)", () => {
    for (const d of nonprodLeasePack.definitions) {
      expect(d.description).not.toMatch(/\bBI-|Phase \d|EP-|apps\/web\//);
    }
  });

  it("grants mirror agent-grants: read tool needs read, mutating tools need write", () => {
    expect(nonprodLeasePack.grants.list_nonprod_environment_leases).toEqual(["work_capsule_read"]);
    for (const t of ["claim_nonprod_environment_lease", "release_nonprod_environment_lease", "renew_nonprod_environment_lease"]) {
      expect(nonprodLeasePack.grants[t]).toEqual(["work_capsule_write"]);
      expect(isToolAllowedByGrants(t, ["work_capsule_write"])).toBe(true);
    }
    expect(isToolAllowedByGrants("list_nonprod_environment_leases", ["work_capsule_read"])).toBe(true);
    // Origin lookup is read-only: attribution must never require write scope.
    expect(nonprodLeasePack.grants.lookup_change_origin).toEqual(["work_capsule_read"]);
    expect(isToolAllowedByGrants("lookup_change_origin", ["work_capsule_read"])).toBe(true);
  });

  it("origin lookup refuses a call with neither a SHA nor a branch", async () => {
    const res = await nonprodLeasePack.handlers.lookup_change_origin!({}, "user-1", {});
    expect(res.success).toBe(false);
    expect(res.error).toBe("missing_required");
  });

  it("declares slot capability, host pressure, and assigned-slot binding in the existing tools", () => {
    const claim = nonprodLeasePack.definitions.find((d) => d.name === "claim_nonprod_environment_lease");
    const renew = nonprodLeasePack.definitions.find((d) => d.name === "renew_nonprod_environment_lease");
    expect(claim?.inputSchema.properties).toHaveProperty("slotManifestVersion");
    expect(claim?.inputSchema.properties).toHaveProperty("hostPressure");
    expect(claim?.inputSchema.properties).toHaveProperty(
      "hostPressure.properties.totalMemoryBytes",
    );
    expect(claim?.inputSchema.properties).toHaveProperty("resourceClass");
    expect(claim?.inputSchema.properties).toHaveProperty("hostResource");
    expect(claim?.inputSchema.properties).toHaveProperty("ownerProcessIdentity");
    expect(claim?.inputSchema.properties).toHaveProperty("requestedTtlMs.type", "integer");
    expect(renew?.inputSchema.properties).toHaveProperty("slotBinding");
    expect(renew?.inputSchema.properties).toHaveProperty("hostPressure");
  });
});

describe("nonprod-lease pack — handler behavior (delegation preserved)", () => {
  it("takes immediate admission's user only from the authenticated handler", async () => {
    lease.claimNonprodEnvironmentLease.mockResolvedValueOnce({
      status: "admitted", lease: { leaseId: "NPEL-NEW", taskRunId: null }, slotKey: "slot-0", waitAgeMs: 0,
    });
    await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "local-integration-ci", hostPressure: measuredLocalCiHostPressure(), ownerProvider: "codex", ownerSessionId: "session-1",
      purpose: "test", url: "http://localhost:3010", ports: [3010], slotManifestVersion: 1,
      expiresAt: new Date(Date.now() + 60_000).toISOString(), authenticatedUserId: "foreign-user",
    }, "authenticated-user");
    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledWith(expect.objectContaining({
      authenticatedUserId: "authenticated-user",
    }));
  });

  it("reports an expired approved request as refused without starting a wait", async () => {
    lease.claimNonprodEnvironmentLease.mockRejectedValueOnce(new Error("nonprod_lease_request_expired"));
    const result = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "active-candidate", ownerProvider: "codex", ownerSessionId: "s1",
      purpose: "preview", url: "http://localhost:3010", ports: [3010],
      expiresAt: new Date(Date.now() - 120_000).toISOString(),
    }, "u1");
    expect(result).toMatchObject({ success: false, disposition: "refused", error: "nonprod_lease_request_expired" });
    expect(result.message).toMatch(/new request/i);
    expect(durableWait.checkpointNonprodLeaseWait).not.toHaveBeenCalled();
  });

  it("passes explicit duration and independent deadline through after delayed approval", async () => {
    const deadline = new Date(Date.now() + 600_000);
    lease.claimNonprodEnvironmentLease.mockResolvedValueOnce({
      status: "terminal", reason: "cancelled", lease: { leaseId: "NPEL-STOP", taskRunId: null },
    });
    await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "active-candidate", ownerProvider: "codex", ownerSessionId: "s1",
      purpose: "preview", url: "http://localhost:3010", ports: [3010],
      expiresAt: new Date(Date.now() - 120_000).toISOString(),
      requestedTtlMs: 120_000, waitDeadlineAt: deadline.toISOString(),
    }, "u1");
    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledWith(expect.objectContaining({
      requestedTtlMs: 120_000, waitDeadlineAt: deadline,
    }));
  });

  it.each([0, -1, 0.5, 1.5, "120000", null, 1_200_001])("refuses malformed duration %s before invoking the service", async duration => {
    const result = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "active-candidate", ownerProvider: "codex", ownerSessionId: "s1",
      purpose: "preview", url: "http://localhost:3010", ports: [3010],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      requestedTtlMs: duration, waitDeadlineAt: new Date(Date.now() + 600_000).toISOString(),
    }, "u1");
    expect(result).toMatchObject({ success: false, disposition: "refused", error: "nonprod_lease_duration_invalid" });
    expect(lease.claimNonprodEnvironmentLease).not.toHaveBeenCalled();
  });

  it.each(["nonprod_resume_identity_mismatch", "nonprod_resume_lease_expired"])("projects %s as a refusal, not a thrown transport error", async code => {
    lease.claimNonprodEnvironmentLease.mockRejectedValueOnce(new Error(code));
    const result = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "active-candidate", ownerProvider: "codex", ownerSessionId: "s1",
      claimKey: "fixture-claim", resumeLeaseId: "NPEL-ORIGINAL", purpose: "test",
      url: "http://localhost:3010", ports: [3010], expiresAt: new Date(Date.now() + 60000).toISOString(),
    }, "u1");
    expect(result).toMatchObject({ success: false, error: code });
    expect(durableWait.checkpointNonprodLeaseWait).not.toHaveBeenCalled();
  });
  it("list returns admitted and queued leases from the service", async () => {
    lease.listActiveNonprodEnvironmentLeases.mockResolvedValue([{ id: "L1" }]);
    lease.listQueuedNonprodEnvironmentLeases.mockResolvedValue([{ id: "L2" }]);
    const res = await nonprodLeasePack.handlers.list_nonprod_environment_leases({}, "u1");
    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      leases: [{ id: "L1" }],
      queued: [{ id: "L2" }],
      // BI-218A4555: the overseer's policy-ordered view rides alongside.
      overseer: [{ environmentKey: "local-integration-ci", queue: [] }],
    });
    expect(lease.listActiveNonprodEnvironmentLeases).toHaveBeenCalledOnce();
    expect(lease.listQueuedNonprodEnvironmentLeases).toHaveBeenCalledOnce();
  });

  it("marks an already-terminal lease non-retryable", async () => {
    lease.claimNonprodEnvironmentLease.mockResolvedValue({
      status: "terminal",
      reason: "expired",
      lease: {
        leaseId: "NPEL-T1",
        claimKey: "local-ci:s1:abc",
        taskRunId: null,
      },
    });
    const res = await nonprodLeasePack.handlers.claim_nonprod_environment_lease(
      {
        environmentKey: "local-integration-ci", hostPressure: measuredLocalCiHostPressure(),
        ownerProvider: "codex",
        ownerSessionId: "s1",
        claimKey: "local-ci:s1:abc",
        purpose: "test",
        url: "http://localhost:3010",
        ports: [3010],
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        gateClientRevision: 3,
        worktreePath: "D:\\DPF-source-root-worktrees\\lease-terminal-retry-stop",
      },
      "u1",
    );

    expect(res).toMatchObject({
      success: false,
      error: "lease_terminal",
      data: { retryable: false, reason: "expired" },
    });
    expect(res.message).toMatch(/Do not call again with this claimKey/);
    expect(res.message).toMatch(/retryable: false/);
  });

  it("returns a durable queued admission without reporting a conflict", async () => {
    lease.claimNonprodEnvironmentLease.mockResolvedValue({
      status: "queued",
      lease: {
        id: "lease-row-1",
        leaseId: "NPEL-Q1",
        claimKey: "local-ci:s1:abc",
        environmentKey: "local-integration-ci",
        ownerProvider: "codex",
        ownerSessionId: "s1",
        worktreePath: null,
        branchName: null,
        taskRunId: null,
      },
      queuePosition: 2,
      waitAgeMs: 1200,
    });
    const res = await nonprodLeasePack.handlers.claim_nonprod_environment_lease(
      {
        environmentKey: "local-integration-ci", hostPressure: measuredLocalCiHostPressure(),
        ownerProvider: "codex",
        ownerSessionId: "s1",
        claimKey: "local-ci:s1:abc",
        purpose: "test",
        url: "http://localhost:3010",
        ports: [3010],
        expiresAt: new Date("2026-07-28T22:00:00Z").toISOString(),
      },
      "u1",
    );

    expect(res).toMatchObject({
      success: true,
      entityId: "NPEL-Q1",
      data: {
        admission: {
          status: "queued",
          queuePosition: 2,
          waitAgeMs: 1200,
          resumeMode: "durable-task",
          taskRunId: "TR-NONPROD-1",
        },
      },
    });
    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledWith(
      expect.objectContaining({ claimKey: "local-ci:s1:abc" }),
    );
    expect(durableWait.checkpointNonprodLeaseWait).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        queuePosition: 2,
        waitDeadlineAt: expect.any(Date),
      }),
    );
  });

  // BI-69178E02: a gate client runs from the branch, so the server is the only
  // place a client defect fixed on main can be retired from un-rebased branches.
  it.each([
    ["D:/DPF-worktrees/stale", undefined], ["/home/dev/dpf-worktrees/stale", undefined],
    ["D:/DPF-worktrees/stale", 2], ["/home/dev/dpf-worktrees/stale", 2],
  ])("refuses a stale gate client at %s (revision %s) before touching any lease", async (worktreePath, gateClientRevision) => {
    const res = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "local-integration-ci", ownerProvider: "claude", ownerSessionId: "s1",
      claimKey: "local-ci:s1:abc", purpose: "Pre-PR local-CI gate for fix/x @ abc",
      url: "http://localhost:3010", ports: [3010],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      worktreePath,
      gateClientRevision,
    }, "u1");

    expect(res).toMatchObject({
      success: false,
      error: "gate_client_upgrade_required",
      data: { admission: { status: "refused" }, minimumRevision: 3, clientRevision: gateClientRevision ?? 0 },
    });
    expect(res.message).toMatch(/Rebase the branch onto main/);
    expect(res.message).toMatch(/not a verdict on the diff/);
    expect(lease.claimNonprodEnvironmentLease).not.toHaveBeenCalled();
  });

  it("admits revision 3 Windows and POSIX gate clients", async () => {
    lease.claimNonprodEnvironmentLease.mockResolvedValue({
      status: "admitted", lease: { leaseId: "NPEL-A1" }, slotKey: "slot-0", waitAgeMs: 0, poolPolicy: {},
    });
    const base = {
      environmentKey: "local-integration-ci", hostPressure: measuredLocalCiHostPressure(), ownerProvider: "claude", ownerSessionId: "s1",
      claimKey: "local-ci:s1:abc", purpose: "Pre-PR local-CI gate for fix/x @ abc",
      url: "http://localhost:3010", ports: [3010],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const current = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      ...base, worktreePath: "D:\\DPF-source-root-worktrees\\fresh", gateClientRevision: 3,
    }, "u1");
    const posix = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      ...base, worktreePath: "/home/dev/dpf-worktrees/any", gateClientRevision: 3,
    }, "u1");
    expect(current.error).not.toBe("gate_client_upgrade_required");
    expect(posix.error).not.toBe("gate_client_upgrade_required");
    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledTimes(2);
  });

  it("settles the same durable TaskRun when a fresh claim is admitted", async () => {
    lease.claimNonprodEnvironmentLease.mockResolvedValue({
      status: "admitted",
      lease: {
        leaseId: "NPEL-Q1", taskRunId: "TR-NONPROD-1", status: "active",
        environmentKey: "local-integration-ci",
      },
      slotKey: "slot-0",
      waitAgeMs: 5_000,
      poolPolicy: {},
    });
    const res = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "local-integration-ci", hostPressure: measuredLocalCiHostPressure(), ownerProvider: "codex", ownerSessionId: "s1",
      claimKey: "local-ci:s1:abc", purpose: "test", url: "http://localhost:3010", ports: [3010],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }, "u1");

    expect(res.success).toBe(true);
    expect(durableWait.settleNonprodLeaseWait).toHaveBeenCalledWith(expect.objectContaining({
      taskRunId: "TR-NONPROD-1", leaseId: "NPEL-Q1", state: "admitted",
    }));
  });

  it("returns admitted slot metadata", async () => {
    lease.claimNonprodEnvironmentLease.mockResolvedValue({
      status: "admitted",
      lease: { leaseId: "NPEL-A1" },
      slotKey: "slot-0",
      waitAgeMs: 2500,
    });
    const res = await nonprodLeasePack.handlers.claim_nonprod_environment_lease(
      {
        environmentKey: "local-integration-ci", hostPressure: measuredLocalCiHostPressure(),
        ownerProvider: "codex",
        ownerSessionId: "s1",
        claimKey: "local-ci:s1:abc",
        purpose: "test",
        url: "http://localhost:3010",
        ports: [3010],
        expiresAt: new Date("2026-07-28T22:00:00Z").toISOString(),
      },
      "u1",
    );

    expect(res).toMatchObject({
      success: true,
      data: {
        admission: {
          status: "admitted",
          slotKey: "slot-0",
          waitAgeMs: 2500,
        },
      },
    });
  });

  it("derives the immutable local-CI claim key on the server and projects subscribers", async () => {
    const gateIdentity = {
      repository: "OpenDigitalProductFactory/OpenDigitalProductFactory",
      integrationTreeSha: "a".repeat(40),
      evidencePlanDigest: "b".repeat(64),
      toolchainFingerprint: "c".repeat(64),
      gateKind: "local-integration-ci" as const,
    };
    const gateKey = deriveGateKey(gateIdentity);
    lease.claimNonprodEnvironmentLease.mockResolvedValue({
      status: "subscribed",
      lease: { leaseId: "NPEL-WINNER", ownerSessionId: "winner" },
      executionStatus: "admitted",
      poolPolicy: { effectiveCapacity: 1 },
    });

    const res = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "local-integration-ci", hostPressure: measuredLocalCiHostPressure(),
      ownerProvider: "codex",
      ownerSessionId: "subscriber",
      claimKey: "caller-must-not-control-this",
      gateIdentity,
      purpose: "test",
      url: "http://localhost:3010",
      ports: [3010],
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    }, "u1");

    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledWith(
      expect.objectContaining({ claimKey: `gate:${gateKey}` }),
    );
    expect(res).toMatchObject({
      success: true,
      entityId: "NPEL-WINNER",
      data: {
        gateKey,
        admission: { status: "subscribed", executionStatus: "admitted" },
      },
    });
  });

  it("projects reusable terminal gate evidence without another admission", async () => {
    const gateIdentity = {
      repository: "opendigitalproductfactory/opendigitalproductfactory",
      integrationTreeSha: "a".repeat(40),
      evidencePlanDigest: "b".repeat(64),
      toolchainFingerprint: "c".repeat(64),
      reviewDiffDigest: "d".repeat(64),
      gateKind: "local-integration-ci" as const,
    };
    const gateKey = deriveGateKey(gateIdentity);
    lease.claimNonprodEnvironmentLease.mockResolvedValue({
      status: "reused",
      lease: { leaseId: "NPEL-DONE" },
      evidenceRecordId: "EXT-DONE",
      resultClass: "pass",
    });

    const res = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "local-integration-ci", hostPressure: measuredLocalCiHostPressure(),
      ownerProvider: "codex",
      ownerSessionId: "later-caller",
      gateIdentity,
      purpose: "test",
      url: "http://localhost:3010",
      ports: [3010],
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    }, "u1");

    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledWith(expect.objectContaining({
      claimKey: `gate:${gateKey}`, reviewDiffDigest: gateIdentity.reviewDiffDigest,
    }));
    expect(res).toMatchObject({
      success: true,
      entityId: "EXT-DONE",
      data: {
        gateKey,
        admission: { status: "reused", resultClass: "pass", reviewDiffDigest: gateIdentity.reviewDiffDigest },
      },
    });
  });

  it("passes a slot-aware claim and recent host observation to durable admission", async () => {
    lease.claimNonprodEnvironmentLease.mockResolvedValue({
      status: "queued",
      lease: { leaseId: "NPEL-Q2" },
      queuePosition: 1,
      waitAgeMs: 50,
      poolPolicy: { effectiveCapacity: 2 },
    });
    const hostPressure = measuredLocalCiHostPressure();

    await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "local-integration-ci",
      ownerProvider: "codex",
      ownerSessionId: "s2",
      purpose: "pilot",
      url: "http://localhost:3010",
      ports: [3010, 15432],
      expiresAt: new Date("2026-07-30T05:02:00Z").toISOString(),
      slotManifestVersion: 1,
      hostPressure,
    }, "u1");

    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledWith(
      expect.objectContaining({ slotManifestVersion: 1, hostPressure }),
    );
  });

  it("passes a typed host resource claim and serializes BigInt lease metadata", async () => {
    lease.claimNonprodEnvironmentLease.mockResolvedValue({
      status: "admitted",
      lease: {
        leaseId: "NPEL-HOST",
        expectedMemoryBytes: BigInt(8 * 1024 ** 3),
        resourceClass: "vitest",
        ownerProcessIdentity: "win32:638917704000000000",
      },
      slotKey: "slot-0",
      waitAgeMs: 0,
      poolPolicy: { source: "host-resource-profile", effectiveCapacity: 1 },
    });
    const hostResource = {
      totalMemoryBytes: 64 * 1024 ** 3,
      availableMemoryBytes: 30 * 1024 ** 3,
      inferenceResident: true,
      ungovernedProcesses: [],
    };

    const result = await nonprodLeasePack.handlers.claim_nonprod_environment_lease({
      environmentKey: "host-heavy-resource",
      ownerProvider: "codex",
      ownerSessionId: "s-host",
      claimKey: "host-resource:s-host:42",
      purpose: "host-resource:vitest",
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      resourceClass: "vitest",
      expectedMemoryBytes: 8 * 1024 ** 3,
      ownerProcessId: 42,
      ownerProcessIdentity: "win32:638917704000000000",
      hostResource,
    }, "u1");

    expect(lease.claimNonprodEnvironmentLease).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentKey: "host-heavy-resource",
        url: "host://localhost",
        ports: [],
        resourceClass: "vitest",
        ownerProcessIdentity: "win32:638917704000000000",
        hostResource,
      }),
    );
    expect(result).toMatchObject({
      success: true,
      data: { lease: { expectedMemoryBytes: 8 * 1024 ** 3 } },
    });
    expect(result.data?.lease).not.toHaveProperty("ownerProcessIdentity");
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it("binds only the server-assigned slot through the existing renewal tool", async () => {
    lease.renewNonprodEnvironmentLease.mockResolvedValue({
      status: "renewed",
      lease: { leaseId: "NPEL-A2", slotKey: "slot-1", phase: "running" },
    });
    const slotBinding = {
      manifestVersion: 1,
      slotKey: "slot-1",
      url: "http://localhost:3011",
      ports: [3011, 15433],
      cleanupCommand: "node scripts/local-ci-slot-cleanup.mjs --slot-key slot-1",
    };

    const result = await nonprodLeasePack.handlers.renew_nonprod_environment_lease({
      leaseId: "NPEL-A2",
      ownerSessionId: "s2",
      ttlMinutes: 2,
      slotBinding,
    }, "u1");

    expect(result.success).toBe(true);
    expect(lease.renewNonprodEnvironmentLease).toHaveBeenCalledWith(
      expect.objectContaining({ slotBinding }),
    );
  });

  it("claim rejects an unsupported environmentKey without calling the service", async () => {
    const res = await nonprodLeasePack.handlers.claim_nonprod_environment_lease(
      {
        environmentKey: "bogus",
        ownerProvider: "claude",
        ownerSessionId: "s1",
        purpose: "test",
        url: "http://localhost:3001",
        ports: [3001],
        expiresAt: new Date("2026-07-10T12:00:00Z").toISOString(),
      },
      "u1",
    );
    expect(res.success).toBe(false);
    expect(res.error).toBe("invalid_environment_key");
    expect(lease.claimNonprodEnvironmentLease).not.toHaveBeenCalled();
  });

  it("release keeps nonprod_lease_not_owner instead of wrapping it as release_failed", async () => {
    lease.releaseNonprodEnvironmentLease.mockRejectedValue(new Error("nonprod_lease_not_owner"));
    const res = await nonprodLeasePack.handlers.release_nonprod_environment_lease(
      { leaseId: "NPEL-1", ownerSessionId: "other" },
      "u1",
    );
    expect(res.success).toBe(false);
    expect(res.error).toBe("nonprod_lease_not_owner");
    expect(res.data).toMatchObject({ retryable: false, leaseId: "NPEL-1" });
  });

  it("release delegates to the service with the leaseId", async () => {
    lease.releaseNonprodEnvironmentLease.mockResolvedValue({
      id: "L1",
      leaseId: "L1",
      status: "released",
      expectedMemoryBytes: BigInt(8 * 1024 ** 3),
    });
    const res = await nonprodLeasePack.handlers.release_nonprod_environment_lease({ leaseId: "L1" }, "u1");
    expect(res.success).toBe(true);
    expect(() => JSON.stringify(res)).not.toThrow();
    expect(lease.releaseNonprodEnvironmentLease).toHaveBeenCalledWith(expect.objectContaining({ leaseId: "L1", authenticatedUserId: "u1" }));
  });
});


describe("exact persisted reservation readback", () => {
  beforeEach(() => {
    lease.listActiveNonprodEnvironmentLeases.mockResolvedValue([]);
    lease.listQueuedNonprodEnvironmentLeases.mockResolvedValue([]);
    cleanup.readLease.mockReset();
  });
  it("reads a realistically expired row safely without listing or mutation", async () => {
    cleanup.readLease.mockResolvedValueOnce({ leaseId: "NPEL-EXPIRED", status: "expired", activeKey: null,
      ownerPid: null, ownerProcessIdentity: null, expectedMemoryBytes: 8192n });
    const result = await nonprodLeasePack.handlers.list_nonprod_environment_leases({ leaseId: "NPEL-EXPIRED" }, "u1");
    expect(result).toMatchObject({ success: true, entityId: "NPEL-EXPIRED", data: { lease: {
      leaseId: "NPEL-EXPIRED", status: "expired", activeKey: null, ownerPid: null, expectedMemoryBytes: 8192,
    } } });
    expect(result.data?.lease).not.toHaveProperty("ownerProcessIdentity");
    expect(cleanup.readLease).toHaveBeenCalledWith({ where: { leaseId: "NPEL-EXPIRED" } });
    expect(lease.listActiveNonprodEnvironmentLeases).not.toHaveBeenCalled();
    expect(lease.listQueuedNonprodEnvironmentLeases).not.toHaveBeenCalled();
    expect(lease.releaseNonprodEnvironmentLease).not.toHaveBeenCalled();
  });
  it.each([null, "", "   ", 3, "NPEL-invalid\nvalue"])("does not turn invalid exact ID %j into a list", async leaseId => {
    const result = await nonprodLeasePack.handlers.list_nonprod_environment_leases({ leaseId }, "u1");
    expect(result).toMatchObject({ success: false, error: "invalid_lease_id" });
    expect(cleanup.readLease).not.toHaveBeenCalled();
    expect(lease.listActiveNonprodEnvironmentLeases).not.toHaveBeenCalled();
  });
  it("reports a missing exact row without inferring expiry", async () => {
    cleanup.readLease.mockResolvedValueOnce(null);
    const result = await nonprodLeasePack.handlers.list_nonprod_environment_leases({ leaseId: "NPEL-MISSING" }, "u1");
    expect(result).toMatchObject({ success: false, error: "not_found" });
    expect(result.data ?? {}).not.toHaveProperty("lease");
    expect(lease.listActiveNonprodEnvironmentLeases).not.toHaveBeenCalled();
  });
  it("does not expose an unrelated returned row", async () => {
    cleanup.readLease.mockResolvedValueOnce({ leaseId: "NPEL-FOREIGN", ownerProcessIdentity: "private" });
    const result = await nonprodLeasePack.handlers.list_nonprod_environment_leases({ leaseId: "NPEL-OWN" }, "u1");
    expect(result).toMatchObject({ success: false, error: "lease_readback_mismatch" });
    expect(result.data ?? {}).not.toHaveProperty("lease");
  });
  it("redacts an unavailable reader and does not infer terminal state", async () => {
    cleanup.readLease.mockRejectedValueOnce(new Error("private reader details"));
    const result = await nonprodLeasePack.handlers.list_nonprod_environment_leases({ leaseId: "NPEL-OWN" }, "u1");
    expect(result).toMatchObject({ success: false, error: "lease_readback_unavailable" });
    expect(JSON.stringify(result)).not.toContain("private reader details");
    expect(result.data ?? {}).not.toHaveProperty("lease");
  });
});

describe("preview attestation tool and release contention", () => {
  it("classifies only attestation as authority, leaving renew unchanged", () => {
    const attest = nonprodLeasePack.definitions.find(tool => tool.name === "attest_preview_database");
    const renew = nonprodLeasePack.definitions.find(tool => tool.name === "renew_nonprod_environment_lease");
    expect(attest).toMatchObject({ consequence: "authority", sideEffect: true });
    expect(renew?.consequence).toBeUndefined();
    expect(renew?.inputSchema.properties).not.toHaveProperty("previewDatabaseObservation");
    expect(nonprodLeasePack.grants.attest_preview_database).toEqual(["work_capsule_write"]);
    expect(isToolAllowedByGrants("attest_preview_database", ["work_capsule_write"])).toBe(true);
  });

  it.each([undefined, null, [], 7, "value", { productionSystemIdentifier: "123" }])(
    "refuses an invalid observation before any lease effect (%j)", async (previewDatabaseObservation) => {
      const handler = nonprodLeasePack.handlers.attest_preview_database;
      expect(handler).toBeTypeOf("function");
      expect(await handler!({ previewDatabaseObservation }, "user-1")).toMatchObject({
        success: false, error: "preview_database_observation_invalid",
      });
      expect(cleanup.readLease).not.toHaveBeenCalled();
    },
  );

  it("preserves lease release contention for a bounded caller retry", async () => {
    lease.releaseNonprodEnvironmentLease.mockRejectedValueOnce(
      Object.assign(new Error("nonprod_release_wait_settlement_contended"), { retryable: true }),
    );
    const result = await nonprodLeasePack.handlers.release_nonprod_environment_lease!(
      { leaseId: "NPEL-FIXTURE", ownerSessionId: "preview-owner" }, "user-1",
    );
    expect(result).toMatchObject({
      success: false, error: "nonprod_release_wait_settlement_contended",
      data: { leaseId: "NPEL-FIXTURE", retryable: true },
    });
    expect(result.message).not.toMatch(/do not|final/i);
  });

  it("does not change other release failure classification", async () => {
    lease.releaseNonprodEnvironmentLease.mockRejectedValueOnce(new Error("unrelated"));
    const result = await nonprodLeasePack.handlers.release_nonprod_environment_lease!(
      { leaseId: "NPEL-FIXTURE", ownerSessionId: "preview-owner" }, "user-1",
    );
    expect(result).toMatchObject({ success: false, error: "release_failed", data: { retryable: false } });
  });
});

it("retains the exact fingerprint through observation wire coercion and the approval audit", async () => {
  const { coerceMcpToolArgs } = await import("@/lib/mcp-arg-coercion");
  const { fingerprintCoworkerInput } = await import("@/lib/govern/authority/coworker-authority-decision");
  const { retainedGovernedToolParameters, deriveToolAuditClass } = await import("@/lib/governed-tool-audit-parameters");
  const tool = nonprodLeasePack.definitions.find(def => def.name === "attest_preview_database")!;
  const observation = { schemaVersion: 1, leaseId: "NPEL-FIXTURE", runtimeId: "fixture-runtime",
    sourceSha: "a".repeat(40), containerId: "b".repeat(64), volumeName: "fixture_dev_pgdata",
    database: { systemIdentifier: "7391584902012345678", databaseOid: "16384",
      databaseName: "dpf", postmasterStartEpoch: "1795679812.123456" } };
  const rawParams = coerceMcpToolArgs({
    previewDatabaseObservation: JSON.stringify({ ...observation, database: JSON.stringify(observation.database) }),
  }, tool.inputSchema);
  expect(rawParams).toEqual({ previewDatabaseObservation: observation });
  const auditClass = deriveToolAuditClass(tool);
  expect(auditClass).toBe("ledger");
  const retained = retainedGovernedToolParameters({ tool, rawParams }, auditClass);
  expect(retained).toEqual(rawParams);
  expect(fingerprintCoworkerInput(retained!)).toBe(fingerprintCoworkerInput(rawParams));
});

const validPreviewObservation = {
  schemaVersion: 1, leaseId: "NPEL-FIXTURE", runtimeId: "fixture-runtime",
  sourceSha: "a".repeat(40), containerId: "b".repeat(64), volumeName: "fixture_dev_pgdata",
  database: { systemIdentifier: "7391584902012345678", databaseOid: "16384",
    databaseName: "dpf", postmasterStartEpoch: "1795679812.123456" },
};

it.each([
  { previewDatabaseObservation: { ...validPreviewObservation, productionSystemIdentifier: "123" } },
  { previewDatabaseObservation: validPreviewObservation, extraTopLevel: true },
])("rejects extra keys even when every observation field is valid", async params => {
  const handler = nonprodLeasePack.handlers.attest_preview_database!;
  expect(await handler(params, "user-1", { agentId: "fixture-agent" })).toMatchObject({
    success: false, error: "preview_database_observation_invalid",
  });
});

it.each([["P2034", true], ["P2024", true], ["P2028", false], ["unknown", false]])(
  "retains audited attestation failure and classifies retryability for %s", async (code, retryable) => {
  const handler = nonprodLeasePack.handlers.attest_preview_database!;
  cleanup.transaction.mockRejectedValueOnce(Object.assign(new Error("internal database detail"), { code }));
  expect(await handler({ previewDatabaseObservation: validPreviewObservation }, "user-1", { agentId: "fixture-agent" }))
    .toMatchObject({ success: false, error: "preview_database_attestation_failed",
      data: { retryable, previewDatabaseObservation: {
        leaseId: "NPEL-FIXTURE", userId: "user-1", agentId: "fixture-agent",
        reason: "preview_database_attestation_failed", tupleDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      } },
    });
});

it("logs only a bounded failure category, never credential-bearing diagnostics", async () => {
  const handler = nonprodLeasePack.handlers.attest_preview_database!;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    cleanup.transaction.mockRejectedValueOnce(Object.assign(
      new Error("database connection was lost: postgresql://fixture:private@127.0.0.1/dpf\npassword=fixture-secret"),
      { code: "P2024" },
    ));
    const result = await handler({ previewDatabaseObservation: validPreviewObservation }, "user-1", { agentId: "fixture-agent" });
    expect(warn).toHaveBeenCalledWith(expect.any(String), "P2024", "pool_timeout");
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/fixture:private|fixture-secret|database connection was lost/);
    expect(JSON.stringify(result)).not.toContain("database connection was lost");
  } finally { warn.mockRestore(); }
});
