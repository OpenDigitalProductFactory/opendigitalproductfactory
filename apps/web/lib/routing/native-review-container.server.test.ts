import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { runProcessWithBudget } from "../shared/run-process-with-budget";
import { inspectSharedNativeReviewSandbox, NATIVE_REVIEW_OFFLINE_FIXTURE_ENTRYPOINT, observeOfflineNativeReviewContainer } from "./native-review-container.server";

const id = "d".repeat(64), image = "sha256:" + "c".repeat(64);
const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "", outputLimitExceeded: false });
const bad = { ...ok(), exitCode: 1 };

describe("host native review container observations", () => {
  it("resolves an immutable shared target without claiming closure", async () => {
    const docker = vi.fn().mockResolvedValue(ok(id + " " + image + " true\n"));
    expect(await inspectSharedNativeReviewSandbox("dpf-sandbox", docker)).toEqual({ containerId: id, imageDigest: image });
    expect(docker.mock.calls[0]?.[0]).toEqual(["container", "inspect", "--format", "{{.Id}} {{.Image}} {{.State.Running}}", "--", "dpf-sandbox"]);
  });

  it("does not accept ambiguous or stopped shared targets", async () => {
    for (const data of [ok(id + " " + image + " true\nextra"), ok(id + " " + image + " false"), bad]) {
      await expect(inspectSharedNativeReviewSandbox("dpf-sandbox", vi.fn().mockResolvedValue(data)))
        .rejects.toThrow("native-review-sandbox-identity-unavailable");
    }
  });

  it("requires an exact host exit, removal and an authoritative absent readback for the offline fixture", async () => {
    const docker = vi.fn()
      .mockResolvedValueOnce(ok(id + "\n")).mockResolvedValueOnce(ok("fixture text is not evidence"))
      .mockResolvedValueOnce(ok(id + " exited\n")).mockResolvedValueOnce(ok(id + "\n")).mockResolvedValueOnce(ok());
    const beforeStart = vi.fn();
    await expect(observeOfflineNativeReviewContainer({ imageDigest: image, beforeStart }, docker)).resolves.toEqual({
      schemaVersion: 1, kind: "native-review-offline-container-observation-v1", profile: "per-run-ephemeral-offline", containerId: id, imageDigest: image,
      status: "host-observed-exited-and-removed", network: "none", qualifiesForNativeRecovery: false, providerUsage: "not-invoked", providerCost: "not-invoked",
    });
    expect(beforeStart).toHaveBeenCalledWith({ containerId: id, imageDigest: image });
    expect(beforeStart.mock.invocationCallOrder[0]).toBeLessThan(docker.mock.invocationCallOrder[1]!);
    expect(docker.mock.calls[0]?.[0]).toEqual(expect.arrayContaining(["--network", "none", "--read-only", "--cap-drop", "ALL", "--pull", "never"]));
    expect(docker.mock.calls[1]?.[0]).toEqual(["container", "start", "--attach", id]);
    expect(docker.mock.calls[3]?.[0]).toEqual(["container", "rm", id]);
    expect(docker.mock.calls[4]?.[0]).toContain("id=" + id);
  });

  it.each(["no exit", "wrong container", "failed removal", "still listed", "daemon unavailable"])(
    "refuses a positive observation on %s, even if child reports it is closed", async condition => {
      const inspection = condition === "no exit" ? ok(id + " running") : condition === "wrong container" ? ok("e".repeat(64) + " exited") : ok(id + " exited");
      const removed = condition === "failed removal" ? bad : ok(id);
      const listed = condition === "still listed" ? ok(id) : condition === "daemon unavailable" ? bad : ok();
      const docker = vi.fn().mockResolvedValueOnce(ok(id)).mockResolvedValueOnce(ok("all done"))
        .mockResolvedValueOnce(inspection).mockResolvedValueOnce(removed).mockResolvedValueOnce(listed).mockResolvedValue(ok());
      await expect(observeOfflineNativeReviewContainer({ imageDigest: image, beforeStart: vi.fn() }, docker))
        .rejects.toThrow("native-review-fixture-closure-unverified");
    }
  );

  it("skips container start and cleans up if the pre-start capture fails", async () => {
    const docker = vi.fn().mockResolvedValueOnce(ok(id)).mockResolvedValue(ok());
    const beforeStart = vi.fn().mockRejectedValue(new Error("capture refused"));
    await expect(observeOfflineNativeReviewContainer({ imageDigest: image, beforeStart }, docker)).rejects.toThrow("capture refused");
    expect(docker.mock.calls.map(([args]) => args.slice(0, 2))).not.toContainEqual(["container", "start"]);
    expect(docker.mock.calls.map(([args]) => args)).toContainEqual(["container", "rm", "--force", id]);
  });
});

// Opt in only with an admitted nonproduction lease and a locally inspected,
// credential-free image. Neither run connects to a provider or the portal.
const devImageDigest = process.env.DPF_NATIVE_REVIEW_DEV_IMAGE_DIGEST;
it.skipIf(!devImageDigest)("observes a detached fixture child survive docker-exec but not its per-run container", async () => {
  const imageDigest = devImageDigest!;
  expect(imageDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
  const name = `dpf-native-review-shared-stand-in-${randomUUID()}`;
  const docker = (args: string[]) => runProcessWithBudget("docker", args, { timeoutMs: 5_000, maxStdoutBytes: 4096 });
  let shared = "", offline = "";
  try {
    const created = await docker(["container", "create", "--name", name, "--pull", "never", "--network", "none",
      "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "65534:65534",
      "--memory", "128m", "--pids-limit", "32", "--entrypoint", "node", imageDigest, "-e", "setInterval(() => {}, 1000)"]);
    expect(created.exitCode).toBe(0);
    shared = created.stdout.trim();
    expect(shared).toMatch(/^[a-f0-9]{64}$/);
    expect((await docker(["container", "start", shared])).exitCode).toBe(0);

    const outer = await docker(["container", "exec", shared, "node", "-e", NATIVE_REVIEW_OFFLINE_FIXTURE_ENTRYPOINT]);
    expect(outer.exitCode).toBe(0);
    const pid = outer.stdout.trim();
    expect(pid).toMatch(/^[2-9]$|^[1-9][0-9]+$/);
    const alive = await docker(["container", "exec", shared, "node", "-e", "process.kill(Number(process.argv[1]), 0)", pid]);
    expect(alive.exitCode).toBe(0);
    expect(await inspectSharedNativeReviewSandbox(shared)).toEqual({ containerId: shared, imageDigest });
    console.info("shared-mode stand-in: launcher exited; detached child still alive; shared container still running");

    const result = await observeOfflineNativeReviewContainer({
      imageDigest,
      beforeStart: async ({ containerId }) => { offline = containerId; },
    });
    expect(result).toMatchObject({ containerId: offline, network: "none", status: "host-observed-exited-and-removed",
      qualifiesForNativeRecovery: false, providerUsage: "not-invoked", providerCost: "not-invoked" });
    console.info("ephemeral fixture: host verified exact container exit, removal and absence");
  } finally {
    const removed = await docker(["container", "rm", "--force", name]);
    const filter = /^[a-f0-9]{64}$/.test(shared) ? `id=${shared}` : `name=^/?${name}$`;
    const listedShared = await docker(["container", "ls", "--all", "--no-trunc", "--filter", filter, "--format", "{{.ID}}"]);
    expect(listedShared.exitCode).toBe(0);
    expect(listedShared.stdout.trim()).toBe("");
    if (shared) expect(removed.exitCode).toBe(0);
    if (offline) {
      const listedOffline = await docker(["container", "ls", "--all", "--no-trunc", "--filter", `id=${offline}`, "--format", "{{.ID}}"]);
      expect(listedOffline.exitCode).toBe(0);
      expect(listedOffline.stdout.trim()).toBe("");
    }
    console.info("cleanup readback: both fixture containers absent");
  }
}, 35_000);
