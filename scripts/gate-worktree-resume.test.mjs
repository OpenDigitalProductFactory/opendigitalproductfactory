// BI-D35B85BF — the whole gate against a stub MCP server: a cancelled wait
// stays cancelled, and a resumed gate whose source moved claims nothing.
// The pure decisions behind both are in lib/gate-resume-pin.test.mjs.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { deriveHydratedResumeGateKey } from "./gate-worktree.mjs";
import { createPreAdmissionGateIdentity } from "./lib/documentation-evidence-lane.mjs";
import { readFailureEvidenceBinding } from "./lib/semantic-review-gate.mjs";
import { deriveGateKey } from "../apps/web/lib/gates/gate-run-identity.ts";
import { EXIT_SOURCE_DRIFT, EXIT_WAIT_CANCELLED } from "./lib/sandbox-freshness.mjs";

// No real resumer may outlive a test that talks to a stub server.
process.env.DPF_DURABLE_RESUMER = "off";
const dpf2FixtureDir = mkdtempSync(join(tmpdir(), "dpf-gate-resume-lock-"));
test.after(() => rmSync(dpf2FixtureDir, { recursive: true, force: true }));

const HOST_PRESSURE = {
  observedAt: "2026-09-24T00:00:00.000Z",
  availableMemoryBytes: 16 * 1024 ** 3,
  sustainedCpuPercent: 20,
  diskFreeBytes: 500 * 1024 ** 3,
  dockerHealthy: true,
  convergenceActive: false,
  fencesHealthy: true,
  evidenceIsolationHealthy: true,
};

function run(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: {
        ...process.env, ...env,
        DPF2_CI_SLOT_LOCK: process.platform === "win32" ? "" : join(dpf2FixtureDir, "fixture-dpf2-ci.lock"),
        DPF_MCP_CLIENT_ID: "",
        DPF_MCP_CLIENT_SECRET: "",
        DPF_MCP_CLIENT_CREDENTIALS_FILE: join(dpf2FixtureDir, "absent-credentials.json"),
        NODE_ENV: "test",
        DPF_LOCAL_CI_HOST_PRESSURE_JSON: JSON.stringify(HOST_PRESSURE),
      },
    });
    let output = "";
    const timeout = setTimeout(() => { child.kill(); resolve({ code: -1, output: `${output}\n[harness] timed out` }); }, 20_000);
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.once("close", (code) => { clearTimeout(timeout); resolve({ code, output }); });
  });
}

function makeWorktree() {
  const dir = mkdtempSync(join(tmpdir(), "dpf-gate-resume-"));
  const git = (args) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(["init", "-q", "-b", "fix/resume"]);
  git(["config", "user.name", "DPF Test"]);
  git(["config", "user.email", "dpf-test@example.invalid"]);
  writeFileSync(join(dir, "README.md"), "resume\n");
  git(["add", "README.md"]);
  git(["commit", "-q", "-m", "init"]);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  writeFileSync(join(dir, "runtime.mjs"), "export const candidate = true;\n");
  git(["add", "runtime.mjs"]);
  git(["commit", "-q", "-m", "runtime candidate"]);
  return { dir, sha: git(["rev-parse", "HEAD"]) };
}

async function stubServer(answer) {
  const claims = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "claim_nonprod_environment_lease") claims.push(payload.params.arguments);
      const result = answer(tool, claims.length, payload.params.arguments);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    claims,
    url: `http://127.0.0.1:${server.address().port}`,
    close: async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

const baseEnv = () => ({
  DPF_MCP_BEARER_TOKEN: "test-token",
  DPF_ALLOW_LOCAL_CI_STUB: "1",
  DPF_GATE_RETRY_JITTER: "0",
  DPF_LOCAL_SANDBOX_FENCE_PATH: join(mkdtempSync(join(tmpdir(), "dpf-gate-fence-")), "owner.json"),
});

test("AC-DW-01: a queued wait that is cancelled stays cancelled; no replacement claim is made", async () => {
  const server = await stubServer((tool, claimCount) => {
    if (tool !== "claim_nonprod_environment_lease") return { success: true };
    return claimCount === 1
      ? { success: true, entityId: "NPEL-QUEUED", data: { lease: { leaseId: "NPEL-QUEUED" }, admission: { status: "queued", queuePosition: 2, waitAgeMs: 10 } } }
      : { success: false, error: "lease_terminal", entityId: "NPEL-QUEUED", data: { reason: "cancelled", lease: { leaseId: "NPEL-QUEUED", status: "cancelled" } } };
  });
  try {
    const worktree = makeWorktree();
    const result = await run([
      "scripts/gate-worktree.mjs", "--branch", "fix/resume", "--worktree", worktree.dir,
      "--owner-provider", "claude", "--owner-session-id", "session-1",
      "--expires-minutes", "0.05", "--poll-seconds", "0.01", "--mcp-url", server.url, "--no-push",
    ], baseEnv());
    assert.equal(result.code, EXIT_WAIT_CANCELLED, result.output);
    assert.equal(server.claims.length, 2, "the queued claim and the one that learned it was cancelled");
    assert.equal(server.claims[1].resumeLeaseId, "NPEL-QUEUED", "the re-claim names the lease it waits on");
    assert.doesNotMatch(result.output, /creating fresh admission attempt/);
    assert.match(result.output, /local_ci_wait_cancelled/);
  } finally {
    await server.close();
  }
});

test("AC-DW-03: a resumed gate whose worktree moved claims nothing and never falls back to a legacy key", async () => {
  const server = await stubServer(() => ({ success: true }));
  try {
    const worktree = makeWorktree();
    const result = await run([
      "scripts/gate-worktree.mjs", "--branch", "fix/resume", "--worktree", worktree.dir,
      "--owner-provider", "claude", "--owner-session-id", "session-1",
      "--sha", "a".repeat(40), "--resume-lease-id", "NPEL-PINNED",
      "--expires-minutes", "0.05", "--poll-seconds", "0.01", "--mcp-url", server.url, "--no-push",
    ], baseEnv());
    assert.equal(result.code, EXIT_SOURCE_DRIFT, result.output);
    assert.equal(server.claims.length, 0);
    assert.match(result.output, /local_ci_resume_source_drift/);
    assert.match(result.output, /head-moved/);
  } finally {
    await server.close();
  }
});

test("a resumed gate with a dirty worktree is drift too", async () => {
  const server = await stubServer(() => ({ success: true }));
  try {
    const worktree = makeWorktree();
    writeFileSync(join(worktree.dir, "uncommitted.txt"), "dirt\n");
    const result = await run([
      "scripts/gate-worktree.mjs", "--branch", "fix/resume", "--worktree", worktree.dir,
      "--owner-provider", "claude", "--owner-session-id", "session-1",
      "--sha", worktree.sha, "--resume-lease-id", "NPEL-PINNED",
      "--expires-minutes", "0.05", "--poll-seconds", "0.01", "--mcp-url", server.url, "--no-push",
    ], baseEnv());
    assert.equal(result.code, EXIT_SOURCE_DRIFT, result.output);
    assert.equal(server.claims.length, 0);
    assert.match(result.output, /worktree-dirty/);
  } finally {
    await server.close();
  }
});

test("a resumed partial store keeps its existing claim when only merge-tree objects are missing", async (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "dpf-gate-resumed-partial-"));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const seed = join(fixture, "seed");
  const store = join(fixture, "store");
  const worktree = join(fixture, "candidate");
  const branch = "fix/resume-partial";
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(fixture, "no-global-git-config"),
    GIT_CONFIG_COUNT: "0",
    GIT_NO_LAZY_FETCH: "1",
  };
  const git = (dir, ...args) => spawnSync("git", args, { cwd: dir, env: gitEnv, encoding: "utf8" });
  function ok(dir, ...args) {
    const result = git(dir, ...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  ok(fixture, "init", "-q", "-b", "main", seed);
  ok(seed, "config", "user.name", "Resume Fixture");
  ok(seed, "config", "user.email", "resume@example.invalid");
  ok(seed, "config", "uploadpack.allowFilter", "true");
  ok(seed, "config", "uploadpack.allowAnySHA1InWant", "true");
  const middle = Array.from({ length: 12 }, (_, i) => `unchanged line ${i}\n`).join("");
  const path = join(seed, "source.txt");
  writeFileSync(path, `original first\n${middle}original last\n`);
  ok(seed, "add", "source.txt");
  ok(seed, "commit", "-qm", "base");
  ok(seed, "switch", "-c", branch);
  writeFileSync(path, `candidate first\n${middle}original last\n`);
  ok(seed, "commit", "-qam", "candidate");
  const sha = ok(seed, "rev-parse", "HEAD");
  const candidateBlob = ok(seed, "rev-parse", "HEAD:source.txt");
  ok(seed, "switch", "main");
  writeFileSync(path, `original first\n${middle}accepted last\n`);
  ok(seed, "commit", "-qam", "accepted");
  const missingBlob = ok(seed, "rev-parse", "HEAD:source.txt");
  ok(fixture, "clone", "--no-checkout", "--filter=blob:none", pathToFileURL(seed).href, store);
  ok(store, "fetch", "--no-tags", "--no-write-fetch-head", "origin", candidateBlob);
  ok(store, "worktree", "add", "-b", branch, worktree, sha);
  const withoutObjects = git(worktree, "merge-tree", "--write-tree", "origin/main", sha);
  assert.equal(withoutObjects.status, 128, withoutObjects.stderr);
  assert.match(withoutObjects.stderr, /could not fetch .* from promisor remote/);
  assert.equal(git(worktree, "cat-file", "-e", missingBlob).status, 1);
  t.diagnostic(`merge-tree exits 128 with hydration disabled: ${withoutObjects.stderr.trim()}`);

  const lease = {
    leaseId: "NPEL-PARTIAL-RESUME",
    claimKey: `gate:${"d".repeat(64)}`,
    environmentKey: "local-integration-ci",
    ownerProvider: "claude",
    ownerSessionId: "session-1",
    purpose: `Pre-PR local-CI gate for ${branch} @ ${sha}`,
    worktreePath: worktree,
    branchName: branch,
    status: "queued",
    expiresAt: new Date(Date.now() + 90_000).toISOString(),
  };
  const server = await stubServer((tool, _claimCount, args) => {
    if (tool === "list_nonprod_environment_leases" && args.leaseId === lease.leaseId) {
      return { success: true, data: { lease } };
    }
    if (tool === "claim_nonprod_environment_lease") {
      if (args.claimKey !== lease.claimKey || args.resumeLeaseId !== lease.leaseId) {
        return { success: false, error: "fixture_refuses_replacement_claim" };
      }
      return { success: true, entityId: lease.leaseId,
        data: { lease, admission: { status: "admitted", slotKey: "slot-0" } } };
    }
    if (tool === "record_local_integration_result") return { success: true, entityId: "EVIDENCE-PARTIAL-RESUME" };
    return { success: true };
  });
  try {
    const result = await run([
      "scripts/gate-worktree.mjs", "--branch", branch, "--worktree", worktree,
      "--owner-provider", "claude", "--owner-session-id", "session-1",
      "--sha", sha, "--resume-lease-id", lease.leaseId,
      "--mcp-url", server.url, "--no-push",
    ], { ...baseEnv(), GIT_NO_LAZY_FETCH: "1" });
    assert.equal(result.code, 0, result.output);
    assert.equal(server.claims.length, 1);
    assert.equal(server.claims[0].claimKey, lease.claimKey);
    assert.equal(server.claims[0].resumeLeaseId, lease.leaseId);
    assert.match(result.output, /sandbox admitted: NPEL-PARTIAL-RESUME/);
    assert.doesNotMatch(result.output, /local_ci_resume_source_drift/);
    // This wrapper fixture uses a stub child. No pre-admission probe may
    // hydrate objects before the real runner would own the slot.
    assert.equal(git(worktree, "cat-file", "-e", missingBlob).status, 1);
  } finally {
    await server.close();
  }
});

test("hydrated resume recheck binds the queued key to the exact review diff (BI-228253DB)", async (t) => {
  const { dir, sha } = makeWorktree();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { headTreeHash, diffDigest } = readFailureEvidenceBinding(sha, dir);
  assert.match(diffDigest, /^[a-f0-9]{64}$/);
  const leaseId = "NPEL-HYDRATED";
  const repository = "OpenDigitalProductFactory/opendigitalproductfactory";
  const contentMetadata = {
    candidateSha: sha,
    runLeaseId: leaseId,
    synthesizedTreeSha: headTreeHash,
    evidencePlan: { digest: "b".repeat(64) },
    toolchainFingerprint: "c".repeat(64),
  };
  const queuedKey = deriveGateKey(createPreAdmissionGateIdentity({
    repository,
    plan: { headTreeSha: headTreeHash, digest: contentMetadata.evidencePlan.digest },
    toolchainFingerprint: contentMetadata.toolchainFingerprint,
    reviewDiffDigest: diffDigest,
  }));
  const recheck = { repository, contentMetadata, sha, leaseId, reviewDiffDigest: diffDigest };
  assert.equal(await deriveHydratedResumeGateKey(recheck), queuedKey);
  assert.notEqual(await deriveHydratedResumeGateKey({ ...recheck, reviewDiffDigest: "f".repeat(64) }), queuedKey);
  assert.equal(await deriveHydratedResumeGateKey({ ...recheck, reviewDiffDigest: null }), "");
  assert.equal(await deriveHydratedResumeGateKey({ ...recheck, leaseId: "NPEL-OTHER" }), "");
});
