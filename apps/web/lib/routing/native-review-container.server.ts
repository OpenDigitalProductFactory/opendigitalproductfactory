import "server-only";
import { randomUUID } from "node:crypto";
import { runProcessWithBudget } from "../shared/run-process-with-budget";

type DockerResult = { exitCode: number; stdout: string; outputLimitExceeded: boolean };
type RunDocker = (args: string[]) => Promise<DockerResult>;
const runDocker: RunDocker = args => runProcessWithBudget("docker", args, { timeoutMs: 7_500, maxStdoutBytes: 4096 });
const validContainerId = (value: string): boolean => /^[a-f0-9]{64}$/.test(value);
const validImage = (value: string): boolean => /^sha256:[a-f0-9]{64}$/.test(value);
const succeeded = (result: DockerResult): boolean => result.exitCode === 0 && !result.outputLimitExceeded;

export async function inspectSharedNativeReviewSandbox(
  ref: string, docker: RunDocker = runDocker,
): Promise<{ containerId: string; imageDigest: string }> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(ref)) throw new Error("native-review-sandbox-identity-unavailable");
  const result = await docker(["container", "inspect", "--format", "{{.Id}} {{.Image}} {{.State.Running}}", "--", ref]);
  const match = /^(\S+) (\S+) true$/.exec(result.stdout.trim());
  if (!succeeded(result) || !match || !validContainerId(match[1]!) || !validImage(match[2]!)) {
    throw new Error("native-review-sandbox-identity-unavailable");
  }
  return { containerId: match[1]!, imageDigest: match[2]! };
}

export const NATIVE_REVIEW_OFFLINE_FIXTURE_ENTRYPOINT = `
const spawn = require("node:child_process").spawn;
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], { detached: true, stdio: "ignore" });
child.once("spawn", () => { process.stdout.write(String(child.pid)); child.unref(); });
child.once("error", () => { process.exitCode = 1; });
`;

export type OfflineNativeReviewContainerObservation = Readonly<{
  schemaVersion: 1;
  kind: "native-review-offline-container-observation-v1";
  profile: "per-run-ephemeral-offline";
  containerId: string;
  imageDigest: string;
  status: "host-observed-exited-and-removed";
  network: "none";
  qualifiesForNativeRecovery: false;
  providerUsage: "not-invoked";
  providerCost: "not-invoked";
}>;

/** Offline containment fixture only. No native request, credential, host mount,
 * or network. Neither its result nor ordinary shared docker-exec can prove
 * live-profile closure. The caller owns the DEV environment and test lease. */
export async function observeOfflineNativeReviewContainer(input: {
  imageDigest: string;
  beforeStart: (runtime: { containerId: string; imageDigest: string }) => Promise<void>;
}, docker: RunDocker = runDocker): Promise<OfflineNativeReviewContainerObservation> {
  if (!validImage(input.imageDigest)) throw new Error("native-review-fixture-image-unpinned");
  const name = `dpf-native-review-fixture-${randomUUID()}`;
  const created = await docker(["container", "create", "--name", name, "--pull", "never", "--network", "none",
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "65534:65534",
    "--memory", "128m", "--pids-limit", "32", "--entrypoint", "node", input.imageDigest, "-e", NATIVE_REVIEW_OFFLINE_FIXTURE_ENTRYPOINT]);
  const id = created.stdout.trim();
  if (!succeeded(created) || !validContainerId(id)) {
    // A lost create response can leave a never-started fixture behind. The
    // generated name is owned by this call and never names the shared sandbox.
    await docker(["container", "rm", "--force", name]).catch(() => undefined);
    throw new Error("native-review-fixture-container-unavailable");
  }

  let verified = false;
  try {
    await input.beforeStart({ containerId: id, imageDigest: input.imageDigest });
    const started = await docker(["container", "start", "--attach", id]);
    const exited = await docker(["container", "inspect", "--format", "{{.Id}} {{.State.Status}}", id]);
    if (!succeeded(started) || !succeeded(exited) || exited.stdout.trim() !== `${id} exited`) {
      throw new Error("native-review-fixture-closure-unverified");
    }
    const removed = await docker(["container", "rm", id]);
    const listed = await docker(["container", "ls", "--all", "--no-trunc", "--filter", `id=${id}`, "--format", "{{.ID}}"]);
    if (!succeeded(removed) || removed.stdout.trim() !== id || !succeeded(listed) || listed.stdout.trim() !== "") {
      throw new Error("native-review-fixture-closure-unverified");
    }
    verified = true;
    return Object.freeze({
      schemaVersion: 1, kind: "native-review-offline-container-observation-v1", profile: "per-run-ephemeral-offline",
      containerId: id, imageDigest: input.imageDigest, status: "host-observed-exited-and-removed",
      network: "none", qualifiesForNativeRecovery: false, providerUsage: "not-invoked", providerCost: "not-invoked",
    });
  } finally {
    if (!verified) await docker(["container", "rm", "--force", id]).catch(() => undefined);
  }
}
