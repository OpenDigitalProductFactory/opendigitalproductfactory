#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { gitText } from "./lib/git.mjs";
import { runPolicyProfile } from "./lib/ci-policy-guards.mjs";
import { parseImporters, parsePackageKeys } from "./lib/pnpm-lock.mjs";
import { LOCKFILE_ROOTS, rootFile } from "./sbom/lockfile-roots.mjs";

const PROFILE = "dependency-source";
const POLICY_FAILURE = 3;
const guards = [
  ["sbom-divergence", "SBOM Divergence Guard", "check-sbom-drift.mjs"],
  ["new-dependency", "New Dependency Gate", "check-new-dependencies.mjs"],
  ["singleton-safety", "Singleton Safety", "check-singleton-safety.mjs"],
].map(([id, name, script]) => ({
  id, legacyJobId: id, name,
  commands: [[process.execPath, [fileURLToPath(new URL(`./sbom/${script}`, import.meta.url))]]],
}));

export const snapshotPaths = [
  ...LOCKFILE_ROOTS.flatMap((root) => ["pnpm-lock.yaml", "pnpm-workspace.yaml"].map((file) => rootFile(root, file))),
  "sbom/baseline.json", "sbom/dependency-allowlist.json", "sbom/dependency-disposition-matrix.md",
  "sbom/singleton-baseline.json",
];

function verifyBase(trustedCheckout, base, main) {
  const sha = /^[a-f0-9]{40}$/;
  if (!sha.test(base) || !sha.test(main) || gitText(["rev-parse", "HEAD"], { cwd: trustedCheckout }) !== main) {
    throw new Error("trusted checkout does not match the protected main commit");
  }
  gitText(["merge-base", "--is-ancestor", base, main], { cwd: trustedCheckout });
}

function snapshot(objects, sha, destination) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? "") || gitText(["rev-parse", "--is-bare-repository"], { cwd: objects }) !== "true"
      || gitText(["rev-parse", "--verify", `${sha}^{commit}`], { cwd: objects }) !== sha) {
    throw new Error("exact candidate commit is not in the bare object store");
  }
  // Read only regular blobs by name from the exact tree, never checkout
  // symlinks, filters, attributes, .git config or candidate executable files.
  mkdirSync(destination, { mode: 0o755 });
  for (const path of snapshotPaths) {
    const entry = gitText(["ls-tree", sha, "--", path], { cwd: objects });
    if (!/^100(?:644|755) blob [a-f0-9]{40}\t/.test(entry)) throw new Error("snapshot is missing a regular source file");
    const file = join(destination, path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
    writeFileSync(file, gitText(["cat-file", "blob", `${sha}:${path}`], { cwd: objects, binary: true }), { mode: 0o644, flag: "wx" });
  }
}

async function diagnose(snapshotDir) {
  for (const root of LOCKFILE_ROOTS) {
    const lock = readFileSync(join(snapshotDir, rootFile(root, "pnpm-lock.yaml")), "utf8");
    if (!Object.hasOwn(parseImporters(lock), ".") || parsePackageKeys(lock).length === 0) {
      throw new Error("incomplete lockfile");
    }
  }
  const result = await runPolicyProfile({
    entries: guards,
    execute(command, args) {
      // The package data is never a command argument, module resolution root
      // or working directory. An unexpected exit is not a policy failure.
      const child = spawnSync(command, args, {
        env: { DPF_PR_VERIFY_SNAPSHOT: snapshotDir },
        stdio: "ignore",
        timeout: 90_000,
      });
      if (child.error || child.signal || (child.status !== 0 && child.status !== POLICY_FAILURE)) {
        throw new Error("dependency policy guard did not complete");
      }
      return child.status;
    },
  });
  process.stdout.write(JSON.stringify({ profile: PROFILE, ...result }) + "\n");
}

function failures(path) {
  const report = JSON.parse(readFileSync(path, "utf8"));
  if (report?.profile !== PROFILE || typeof report.ok !== "boolean"
      || !Array.isArray(report.entries) || report.entries.length !== guards.length) {
    throw new Error("missing or incomplete dependency policy report");
  }
  const failed = new Set();
  for (const [index, guard] of guards.entries()) {
    const entry = report.entries[index];
    if (entry?.id !== guard.id || !["passed", "failed"].includes(entry.status)) {
      throw new Error("unexpected or cancelled guard in dependency policy report");
    }
    if (entry.status === "failed") failed.add(guard.id);
  }
  if (report.ok !== (failed.size === 0)) throw new Error("inconsistent dependency policy report");
  return failed;
}

function compare(head, base) {
  const headFailed = failures(head);
  const baseFailed = failures(base);
  const verdict = {
    introduced: [...headFailed].filter((id) => !baseFailed.has(id)),
    preexisting: [...headFailed].filter((id) => baseFailed.has(id)),
    fixed: [...baseFailed].filter((id) => !headFailed.has(id)),
  };
  process.stdout.write(JSON.stringify(verdict) + "\n");
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    "## Dependency source verification\n\n"
      + Object.entries(verdict).map(([key, ids]) => `- ${key}: ${ids.join(", ") || "none"}`).join("\n") + "\n");
  return verdict.introduced.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [, , action, ...args] = process.argv;
    if (action === "admit" && args.length === 0) {
      // Read the signed input from the event file rather than an Actions env
      // expression, which can print values in the step's env inventory.
      const { verifiesWorkflowAdmission } = await import("../apps/web/lib/build/pr-head-verification-admission.mjs");
      const input = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).inputs;
      if (!verifiesWorkflowAdmission({ ...process.env,
        VERIFY_ADMISSION: input.admission, VERIFY_REQUEST_ID: input.request_id,
        VERIFY_PR: input.pr_number, VERIFY_HEAD: input.head_sha, VERIFY_BASE: input.base_sha,
      })) throw new Error("DPF admission refused");
    } else if (action === "verify-base" && args.length === 3) verifyBase(...args);
    else if (action === "snapshot" && args.length === 3) snapshot(...args);
    else if (action === "diagnose" && args.length === 2) {
      if (process.version !== `v${readFileSync(args[1], "utf8").trim()}`) throw new Error("runtime pin mismatch");
      await diagnose(args[0]);
    }
    else if (action === "compare" && args.length === 2) process.exitCode = compare(...args);
    else throw new Error("invalid verifier invocation");
  } catch {
    // Never copy input, credential, or untrusted parser text to Actions logs.
    console.error("PR verification refused or inconclusive");
    process.exitCode = 2;
  }
}
