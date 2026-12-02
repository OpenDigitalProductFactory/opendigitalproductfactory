// BI-729A1469: a leased Contributor preview (`dev-portal`) must be able to
// qualify scope-epoch enrollment on its own disposable database, without the
// canonical production evidence it can never hold, and without weakening the
// canonical `portal` checks.
import { describe, expect, it, vi } from "vitest";
const database = vi.hoisted(() => ({
  isPinned: vi.fn(),
  lookup: vi.fn(),
}));
vi.mock("@dpf/db", () => ({ prisma: {}, isPrismaConnectionPinned: database.isPinned }));
vi.mock("node:dns/promises", () => ({ lookup: database.lookup }));
import { assertScopeEpochEnrollmentReady, type ScopeEpochEnrollmentPorts } from "./scope-epoch-enrollment.server";

const sha = "f".repeat(40), containerId = "5".repeat(64), leaseId = "NPEL-0A1B2C3D4E";
const endpoint = { serverAddress: "192.0.2.10", serverPort: 5432, databaseName: "dpf" };

function preview() {
  database.isPinned.mockReset().mockReturnValue(true);
  database.lookup.mockReset().mockResolvedValue([{ address: endpoint.serverAddress, family: 4 }]);
  const env: Record<string, string | undefined> = {
    DPF_ENVIRONMENT: "dev", DPF_ENVIRONMENT_CLASS: "development",
    DPF_PREVIEW_LEASE_ID: leaseId, DPF_PREVIEW_SOURCE_SHA: sha,
    DATABASE_URL: "postgresql://dev-postgres:5432/dpf",
  };
  const docker: string[][] = [], files: string[] = [];
  const ports: ScopeEpochEnrollmentPorts = {
    env,
    now: () => new Date("2026-12-02T20:00:00Z"),
    readFile: async path => (files.push(path), path === "/proc/self/cgroup") ? "0::/\n" : path === "/proc/self/mountinfo"
      ? `1 2 0:1 /var/lib/docker/containers/${containerId}/hostname /etc/hostname rw - ext4 /dev/sda rw\n` : path,
    // The preview has no Docker client or socket; a canonical probe here would
    // inspect a `dev-portal` and refuse it as current-portal-unproven.
    runDocker: async args => {
      docker.push(args);
      return { exitCode: 0, stdout: JSON.stringify({ id: containerId, image: `sha256:${"c".repeat(64)}`, running: true,
        hostname: "preview", labels: { "com.docker.compose.service": "dev-portal", "com.docker.compose.project": "dpf",
          "dpf.preview.lease": leaseId, "dpf.preview.sha": sha } }), stderr: "" };
    },
    attachRetirement: async () => { throw new Error("preview must not read production retirement"); },
    readRun: async () => { throw new Error("preview must not read a production upgrade run"); },
  };
  const locks: string[] = [];
  const tx = { $queryRaw: vi.fn(async (_strings: TemplateStringsArray) => [endpoint]),
    $executeRaw: async (strings: TemplateStringsArray) => { locks.push(strings.join("?")); },
    runtimeCapabilityTransition: { findFirst: vi.fn(async (): Promise<unknown> => null) },
    selfUpgradeRun: { findFirst: vi.fn(async (): Promise<unknown> => null) } };
  return { env, ports, docker, files, locks, tx };
}
type Fixture = ReturnType<typeof preview>;

describe("leased preview scope epoch enrollment (BI-729A1469)", () => {
  it("qualifies the exact leased preview writer on its disposable database and keeps the admission locks", async () => {
    const f = preview();
    const proof = await assertScopeEpochEnrollmentReady(f.ports);
    await proof.assertCurrent(f.tx as never);
    // No canonical Docker, packaged-image or retirement evidence is consulted.
    expect(f.docker).toEqual([]);
    expect(f.files.sort()).toEqual(["/proc/self/cgroup", "/proc/self/mountinfo"]);
    expect(database.lookup).toHaveBeenCalledWith("dev-postgres", { all: true });
    expect(f.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(f.tx.$queryRaw.mock.calls[0]![0].join(" ")).toMatch(/inet_server_addr.*inet_server_port.*current_database/s);
    expect(f.locks).toHaveLength(2);
  });

  it("holds a qualified preview while a transition is active, like the canonical writer", async () => {
    const f = preview();
    const proof = await assertScopeEpochEnrollmentReady(f.ports);
    f.tx.selfUpgradeRun.findFirst.mockResolvedValueOnce({ id: "active" });
    await expect(proof.assertCurrent(f.tx as never)).rejects.toMatchObject({ reason: { kind: "canonical-transition-active" } });
  });

  it("keeps a non-preview writer on canonical proof even when the call environment declares preview", async () => {
    const f = preview();
    database.isPinned.mockReturnValue(false);
    await expect(assertScopeEpochEnrollmentReady(f.ports)).rejects.toMatchObject({ reason: { kind: "current-portal-unproven" } });
    expect(f.docker.some(args => args[0] === "inspect")).toBe(true);
    expect(database.lookup).not.toHaveBeenCalled();
  });

  it.each([
    ["address", { ...endpoint, serverAddress: "192.0.2.20" }],
    ["port", { ...endpoint, serverPort: 6543 }],
    ["database", { ...endpoint, databaseName: "other" }],
  ])("holds a pin-qualified writer when the active transaction reports another %s", async (_field, observed) => {
    const f = preview(), proof = await assertScopeEpochEnrollmentReady(f.ports);
    f.tx.$queryRaw.mockResolvedValueOnce([observed]);
    await expect(proof.assertCurrent(f.tx as never)).rejects.toMatchObject({ reason: { kind: "preview-database-unproven" } });
    expect(f.locks).toEqual([]);
  });

  it.each([
    ["canonical database", "postgresql://postgres:5432/dpf"],
    ["foreign database name", "postgresql://dev-postgres:5432/other"],
    ["missing database", undefined],
    ["connection options", "postgresql://dev-postgres:5432/dpf?application_name=test"],
  ])("keeps a client captured with %s on the canonical path", async (_label, capturedUrl) => {
    const f = preview();
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", capturedUrl);
    try {
      const db = await vi.importActual<typeof import("@dpf/db")>("@dpf/db");
      database.isPinned.mockImplementation(db.isPrismaConnectionPinned);
      vi.stubEnv("DATABASE_URL", f.env.DATABASE_URL);
      await expect(assertScopeEpochEnrollmentReady(f.ports)).rejects.toMatchObject({ reason: { kind: "current-portal-unproven" } });
      expect(f.docker.some(args => args[0] === "inspect")).toBe(true);
      expect(database.lookup).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("holds if the preview database cannot be resolved", async () => {
    const f = preview();
    database.lookup.mockRejectedValueOnce(new Error("synthetic DNS failure"));
    await expect(assertScopeEpochEnrollmentReady(f.ports)).rejects.toMatchObject({ reason: { kind: "preview-database-unproven" } });
    expect(f.locks).toEqual([]);
  });

  it("holds if the transaction cannot report its database", async () => {
    const f = preview(), proof = await assertScopeEpochEnrollmentReady(f.ports);
    f.tx.$queryRaw.mockRejectedValueOnce(new Error("synthetic PostgreSQL probe failure"));
    await expect(proof.assertCurrent(f.tx as never)).rejects.toMatchObject({ reason: { kind: "preview-database-unproven" } });
    expect(f.locks).toEqual([]);
  });

  it.each([
    ["missing source", (f: Fixture) => { delete f.env.DPF_PREVIEW_SOURCE_SHA; }, "preview-lease-unproven"],
    ["malformed lease", (f: Fixture) => { f.env.DPF_PREVIEW_LEASE_ID = "NPEL-x;rm"; }, "preview-lease-unproven"],
    ["production class", (f: Fixture) => { f.env.DPF_ENVIRONMENT_CLASS = "production"; }, "preview-lease-unproven"],
    ["abbreviated source", (f: Fixture) => { f.env.DPF_PREVIEW_SOURCE_SHA = "f".repeat(12); }, "preview-lease-unproven"],
    ["non-dev environment", (f: Fixture) => { f.env.DPF_ENVIRONMENT = "production"; }, "preview-lease-unproven"],
  ])("refuses a %s before any scope mutation", async (_label, mutate, kind) => {
    const f = preview();
    mutate(f);
    await expect(assertScopeEpochEnrollmentReady(f.ports)).rejects.toMatchObject({
      reason: { kind }, message: expect.stringMatching(new RegExp(`^scope-epoch-enrollment-held:${kind}\\. `)),
    });
    expect(f.docker).toEqual([]);
    expect(f.locks).toEqual([]);
  });

  it("refuses a preview process that cannot prove it runs in a container", async () => {
    const f = preview(), readFile = f.ports.readFile;
    f.ports.readFile = async path => path === "/proc/self/mountinfo" ? "" : readFile(path);
    await expect(assertScopeEpochEnrollmentReady(f.ports)).rejects.toMatchObject({ reason: { kind: "current-container-identity-unproven" } });
  });

  it("leaves a process without a preview lease on the unchanged canonical path", async () => {
    const f = preview();
    delete f.env.DPF_PREVIEW_LEASE_ID;
    await expect(assertScopeEpochEnrollmentReady(f.ports)).rejects.toMatchObject({ reason: { kind: "current-portal-unproven" } });
    expect(f.docker.length).toBeGreaterThan(0);
  });
});
