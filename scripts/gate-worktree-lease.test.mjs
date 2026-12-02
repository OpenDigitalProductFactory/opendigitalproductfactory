import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  collectDescendantPids,
  createProcessTreeTracker,
  fenceProcessTree,
  defaultDescendantPollMs,
  defaultProcessScanMs,
  findConflictingLocalCiMutatorPids,
  findLiveLocalCiMutatorPids,
  executionPressureFenceReason,
} from "./gate-worktree.mjs";
import { readProcessIdentity } from "./lib/local-sandbox-fence.mjs";
import {
  callerGateDirectory,
  gateArtifactStamps,
  isolatedGateFixtureEnvironment,
  makeTempWorktree,
  startGateFixtureMcp,
} from "./fixtures/gate-worktree.mjs";

// BI-D35B85BF. A queued gate now hands its claim to a detached resumer that
// keeps re-claiming until admitted. These tests assert the exit-75 CONTRACT
// against a stub server, so a real resumer would outlive each test and keep
// re-claiming against a server that has been torn down. The spawn decision
// itself is covered with an injected spawn in lib/durable-wait-resumer.test.mjs.
process.env.DPF_DURABLE_RESUMER = "off";
const dpf2FixtureDir = mkdtempSync(join(tmpdir(), "dpf-gate-lease-lock-"));
const dpf2FixtureLock = join(dpf2FixtureDir, "fixture-dpf2-ci.lock");
test.after(() => rmSync(dpf2FixtureDir, { recursive: true, force: true }));

// BI-53B189C8. Every gate this file spawns must write into a temp repository.
// Three tests once passed `--worktree process.cwd()`, so each run left stub
// PASS records, bound to the caller's real HEAD, in the git dir of the checkout
// running the suite. `pregate:status` then quoted a fixture's evidence id as
// that worktree's gate. The stamps are taken before any test runs, and the last
// test in this file compares them.
const CALLER_GATE_DIRECTORY = callerGateDirectory();
const CALLER_GATE_ARTIFACTS_BEFORE = gateArtifactStamps(CALLER_GATE_DIRECTORY);

const TEST_HOST_PRESSURE = {
  observedAt: "2026-07-30T05:00:00.000Z",
  availableMemoryBytes: 16 * 1024 ** 3,
  sustainedCpuPercent: 20,
  diskFreeBytes: 500 * 1024 ** 3,
  dockerHealthy: true,
  convergenceActive: false,
  fencesHealthy: true,
  evidenceIsolationHealthy: true,
};

test("active pressure fencing reacts only to hard execution-safety losses", () => {
  for (const reason of [
    "host-memory-low",
    "host-memory-unmeasurable",
    "host-disk-low",
    "host-disk-unmeasurable",
    "docker-unhealthy",
    "slot-fence-unhealthy",
    "evidence-isolation-unproven",
  ]) {
    assert.equal(
      executionPressureFenceReason({ rollbackReason: reason }),
      `host-capacity-lost:${reason}`,
    );
  }
  assert.equal(executionPressureFenceReason({ rollbackReason: "host-cpu-high" }), null);
  assert.equal(executionPressureFenceReason({ rollbackReason: "requested-singleton" }), null);
  assert.equal(executionPressureFenceReason(null), null);
});

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      env: {
        ...options.env,
        DPF2_CI_SLOT_LOCK: dpf2FixtureLock,
        NODE_ENV: "test",
        DPF_LOCAL_CI_HOST_PRESSURE_JSON: JSON.stringify(TEST_HOST_PRESSURE),
      },
    });
    let output = "";
    const timeout = setTimeout(() => {
      child.kill();
      resolve({
        code: -1,
        output: `${output}\n[test harness] gate child timed out after 20s`,
      });
    }, 20_000);
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      resolve({ code, output });
    });
  });
}

function isolatedFencePath() {
  return join(mkdtempSync(join(tmpdir(), "dpf-gate-fence-")), "owner.json");
}

// BI-03E1139A: the two clocks a reused PASS is dated by, kept far enough apart
// that a record stamped with the wrong one is unmistakable. The lease expiry is
// in the past exactly as it is in the field, where a pool lease outlives its run
// by minutes while the evidence stays valid for a day.
const LEASE_EXPIRED_AT = "2020-01-01T00:00:00.000Z";
const EVIDENCE_ISSUED_AT = "2999-01-01T00:00:00.000Z";
const EVIDENCE_EXPIRES_AT = "2999-01-02T00:00:00.000Z";

function makeDocumentationWorktree() {
  const dir = mkdtempSync(join(tmpdir(), "dpf-gate-doc-worktree-"));
  const git = (args) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
    }
    return result.stdout.trim();
  };
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "DPF Test"]);
  git(["config", "user.email", "dpf-test@example.invalid"]);
  spawnSync(process.execPath, ["-e", [
    "const { mkdirSync, writeFileSync } = require('node:fs');",
    "mkdirSync('scripts', { recursive: true });",
    "writeFileSync('README.md', 'base\\n');",
    "writeFileSync('scripts/ci-evidence-plan.mjs', `import { writeFileSync } from 'node:fs'; const i=process.argv.indexOf('--output'); writeFileSync(process.argv[i+1], JSON.stringify({executionLane:'documentation',digest:'doc-plan',fullSuite:false,scope:{docsOnly:true},headTreeSha:process.env.DPF_TEST_HEAD_TREE})+'\\n');`);",
    "for (const name of ['gen-doc-index.mjs','check-doc-links.mjs','check-guards.mjs']) writeFileSync(`scripts/${name}`, 'process.exit(0);\\n');",
  ].join(" ")], { cwd: dir, encoding: "utf8" });
  git(["add", "."]);
  git(["commit", "-q", "-m", "base"]);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  git(["switch", "-q", "-c", "docs/lease-bypass"]);
  writeFileSync(join(dir, "README.md"), "base\ndocumentation change\n");
  git(["add", "README.md"]);
  git(["commit", "-q", "-m", "docs"]);
  return { dir, sha: git(["rev-parse", "HEAD"]), tree: git(["rev-parse", "HEAD^{tree}"]) };
}

test("documentation evidence completes without claiming a heavyweight lease", async () => {
  const calls = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      calls.push(payload.params.name);
      const result = payload.params.name === "record_local_integration_result"
        ? { success: true, entityId: "EVIDENCE-DOC-LANE" }
        : { success: true, data: { level: "normal" } };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const worktree = makeDocumentationWorktree();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "docs/lease-bypass",
      "--sha", worktree.sha,
      "--worktree", worktree.dir,
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_GATE_OWNER_PROVIDER: "codex",
        DPF_GATE_OWNER_SESSION_ID: "doc-lane-test",
        DPF_TEST_HEAD_TREE: worktree.tree,
      },
    });

    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /documentation evidence passed without heavyweight admission/);
    assert.equal(calls.includes("claim_nonprod_environment_lease"), false, calls.join(", "));
    assert.equal(calls.includes("renew_nonprod_environment_lease"), false, calls.join(", "));
    assert.equal(calls.filter((tool) => tool === "record_local_integration_result").length, 1);
  } finally {
    rmSync(worktree.dir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});

test("canonical gate heartbeats during a long command and releases once", async () => {
  const calls = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      calls.push(tool);
      const result = tool === "claim_nonprod_environment_lease"
        ? { success: true, entityId: "NPEL-TEST" }
        : tool === "record_local_integration_result"
          ? { success: true, entityId: "EVIDENCE-TEST" }
          : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const delayCommand = `"${process.execPath}" -e "setTimeout(() => {}, 1300)"`;
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_LOCAL_CI_COMMAND: delayCommand,
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    // This timing-only command writes no execution metadata. It must renew and
    // release, but cannot produce a product verdict from its zero exit alone.
    assert.equal(result.code, 5, result.output);
    assert.match(result.output, /completion checkpoint missing or invalid/);
    assert.ok(calls.includes("renew_nonprod_environment_lease"), `${calls.join(", ")}\n${result.output}`);
    assert.equal(calls.filter((tool) => tool === "release_nonprod_environment_lease").length, 1);
    assert.ok(calls.indexOf("renew_nonprod_environment_lease") < calls.indexOf("release_nonprod_environment_lease"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("durable queue observation reuses claimKey and grants a fresh admitted TTL", async () => {
  const claims = [];
  let leaseLists = 0;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "list_nonprod_environment_leases") leaseLists += 1;
      if (tool === "claim_nonprod_environment_lease") {
        claims.push({ receivedAt: Date.now(), args: payload.params.arguments });
      }
      const result = tool === "claim_nonprod_environment_lease" && claims.length === 1
        ? {
          success: true,
          entityId: "NPEL-QUEUE-TEST",
          data: {
            lease: { leaseId: "NPEL-QUEUE-TEST" },
            admission: { status: "queued", queuePosition: 2, waitAgeMs: 20 },
            // BI-D908DA0A: a closed pool parks the claim on the same wire shape.
            poolPolicy: { effectiveCapacity: 0, rollbackReason: "host-stage-headroom-low" },
          },
        }
        : tool === "claim_nonprod_environment_lease"
          ? {
            success: true,
            entityId: "NPEL-QUEUE-TEST",
            data: {
              lease: { leaseId: "NPEL-QUEUE-TEST" },
              admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 80 },
            },
          }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-QUEUE-TEST" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--poll-seconds", "0.05",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    assert.equal(claims.length, 2);
    assert.equal(leaseLists, 1, "queue reconciliation should be cached across a short admission retry");
    assert.equal(claims[0].args.claimKey, claims[1].args.claimKey);
    assert.match(
      claims[0].args.claimKey,
      /^local-ci:[^:]+:[0-9a-f]{40}$/,
    );
    const grantedMs = Date.parse(claims[1].args.expiresAt) - claims[1].receivedAt;
    assert.ok(grantedMs >= 2_800, `expected a fresh ~3s TTL, got ${grantedMs}ms`);
    assert.match(result.output, /pool is CLOSED \(host-stage-headroom-low\).*position 2/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a server-owned durable queue response checkpoints once and exits without polling or releasing", async () => {
  const calls = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      calls.push(payload.params.name);
      const result = payload.params.name === "claim_nonprod_environment_lease"
        ? {
          success: true,
          entityId: "NPEL-DURABLE",
          data: {
            lease: { leaseId: "NPEL-DURABLE" },
            admission: {
              status: "queued", queuePosition: 3, waitAgeMs: 20,
              resumeMode: "durable-task", taskRunId: "TR-NONPROD-DURABLE",
            },
          },
        }
        : { success: true, data: { leases: [], queued: [] } };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0", id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const worktree = makeTempWorktree();
  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs", "--branch", "fix/durable-wait", "--worktree", worktree,
      "--lease-wait-seconds", "60", "--mcp-url", `http://127.0.0.1:${address.port}`, "--no-push",
    ], { cwd: process.cwd(), env: {
      ...process.env, DPF_MCP_BEARER_TOKEN: "test-token", DPF_ALLOW_LOCAL_CI_STUB: "1",
      DPF_GATE_RETRY_JITTER: "0", DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
    } });
    assert.equal(result.code, 75, result.output);
    // BI-D35B85BF: the queued report must say who owns the resume instead of
    // leaving the reader to assume the platform does.
    assert.match(result.output, /"resumeOwner":"caller"/, result.output);
    assert.match(result.output, /"resumeUnavailableReason":"disabled"/, result.output);
    assert.equal(calls.filter((tool) => tool === "claim_nonprod_environment_lease").length, 1);
    assert.equal(calls.includes("renew_nonprod_environment_lease"), false);
    assert.equal(calls.includes("release_nonprod_environment_lease"), false);
    assert.match(result.output, /TR-NONPROD-DURABLE/);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a subscriber observes the canonical run and reuses its terminal evidence without authority", async () => {
  const calls = [];
  let claims = 0;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      calls.push(tool);
      if (tool === "claim_nonprod_environment_lease") claims += 1;
      const result = tool === "claim_nonprod_environment_lease" && claims === 1
        ? {
          success: true,
          entityId: "NPEL-WINNER",
          data: {
            gateKey: "a".repeat(64),
            lease: { leaseId: "NPEL-WINNER" },
            admission: { status: "subscribed", executionStatus: "admitted" },
          },
        }
        : tool === "claim_nonprod_environment_lease"
          ? {
            success: true,
            entityId: "EXT-WINNER",
            data: {
              gateKey: "a".repeat(64),
              // The lease died minutes ago; the evidence it points at is good
              // for another day. The gate must date its record by the second
              // clock, not the first (BI-03E1139A).
              lease: { leaseId: "NPEL-WINNER", expiresAt: LEASE_EXPIRED_AT },
              admission: {
                status: "reused",
                evidenceRecordId: "EXT-WINNER",
                resultClass: "pass",
                evidenceValidity: {
                  issuedAt: EVIDENCE_ISSUED_AT,
                  expiresAt: EVIDENCE_EXPIRES_AT,
                },
              },
            },
          }
          : { success: true, data: { level: "normal" } };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const worktree = makeTempWorktree();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/subscriber-reuse",
      "--worktree", worktree,
      "--poll-seconds", "0.01",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /owned by another caller/);
    assert.match(result.output, /reused canonical local-CI pass evidence: EXT-WINNER/);
    // The record is dated by the evidence, and the lease's own expiry survives
    // beside it rather than overwriting it. Stamped with the lease clock, this
    // PASS would be born expired and pregate:status would answer STALE forever.
    const reusedState = JSON.parse(readFileSync(join(worktree, ".git", "dpf-local-ci-gate.json"), "utf8"));
    assert.equal(reusedState.expiresAt, EVIDENCE_EXPIRES_AT);
    assert.equal(reusedState.leaseExpiresAt, LEASE_EXPIRED_AT);
    assert.equal(reusedState.evidenceValidity.issuedAt, EVIDENCE_ISSUED_AT);
    assert.equal(calls.filter((tool) => tool === "claim_nonprod_environment_lease").length, 2);
    assert.equal(calls.includes("renew_nonprod_environment_lease"), false);
    assert.equal(calls.includes("release_nonprod_environment_lease"), false);
    assert.equal(calls.includes("record_local_integration_result"), false);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a reused PASS carrying no validity stamp is refused rather than dated by guesswork", async () => {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const result = payload.params.name === "claim_nonprod_environment_lease"
        ? {
          success: true,
          entityId: "EXT-UNSTAMPED",
          data: {
            gateKey: "b".repeat(64),
            lease: { leaseId: "NPEL-UNSTAMPED", expiresAt: LEASE_EXPIRED_AT },
            // No evidenceValidity: the server did not say how fresh this
            // verdict is, and the gate must not invent a window for it.
            admission: {
              status: "reused",
              evidenceRecordId: "EXT-UNSTAMPED",
              resultClass: "pass",
            },
          },
        }
        : { success: true, data: { level: "normal" } };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const worktree = makeTempWorktree();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/unstamped-reuse",
      "--worktree", worktree,
      "--poll-seconds", "0.01",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.notEqual(result.code, 0, result.output);
    assert.match(result.output, /without a validity stamp/);
    // And it must not have left a PASS behind that nobody can date.
    const statePath = join(worktree, ".git", "dpf-local-ci-gate.json");
    if (existsSync(statePath)) {
      const state = JSON.parse(readFileSync(statePath, "utf8"));
      assert.notEqual(state.status, "passed");
    }
  } finally {
    rmSync(worktree, { recursive: true, force: true });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("released terminal claim from a prior run gets a fresh rerun claimKey", async () => {
  const claims = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "claim_nonprod_environment_lease") {
        claims.push(payload.params.arguments);
      }
      const result = tool === "claim_nonprod_environment_lease" && claims.length === 1
        ? {
          success: false,
          error: "lease_terminal",
          entityId: "NPEL-PRIOR-RUN",
          data: {
            reason: "released",
            lease: {
              leaseId: "NPEL-PRIOR-RUN",
              status: "released",
            },
          },
        }
        : tool === "claim_nonprod_environment_lease"
          ? {
            success: true,
            entityId: "NPEL-RERUN",
            data: {
              lease: { leaseId: "NPEL-RERUN" },
              admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 0 },
            },
          }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-RERUN" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--poll-seconds", "0.01",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    assert.equal(claims.length, 2);
    assert.notEqual(claims[0].claimKey, claims[1].claimKey);
    assert.match(claims[1].claimKey, /:fresh-[0-9a-f]{8}$/);
    assert.doesNotMatch(claims[1].claimKey, /:rerun-/);
    assert.match(result.output, /creating fresh admission attempt 1/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a chain of already-terminal claim keys stops after one fresh key", async () => {
  const claims = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "claim_nonprod_environment_lease") {
        claims.push(payload.params.arguments);
      }
      const claimNumber = claims.length;
      const result = tool === "claim_nonprod_environment_lease" && claimNumber === 1
        ? {
          success: false,
          error: "lease_terminal",
          entityId: "NPEL-PRIOR-RUN",
          data: {
            reason: "released",
            lease: {
              leaseId: "NPEL-PRIOR-RUN",
              claimKey: claims[0].claimKey,
              status: "released",
            },
          },
        }
        : tool === "claim_nonprod_environment_lease" && claimNumber === 2
          ? {
            success: false,
            error: "lease_terminal",
            entityId: "NPEL-EXPIRED-RERUN",
            data: {
              reason: "expired",
              lease: {
                leaseId: "NPEL-EXPIRED-RERUN",
                claimKey: claims[1].claimKey,
                status: "expired",
              },
            },
          }
          : tool === "claim_nonprod_environment_lease"
            ? {
              success: true,
              entityId: "NPEL-FRESH-RERUN",
              data: {
                lease: { leaseId: "NPEL-FRESH-RERUN" },
                admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 0 },
              },
            }
            : tool === "record_local_integration_result"
              ? { success: true, entityId: "EVIDENCE-FRESH-RERUN" }
              : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const worktree = makeTempWorktree();
  const stateFile = join(worktree, ".git", "dpf-local-ci-gate.json");

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", worktree,
      "--expires-minutes", "0.05",
      "--poll-seconds", "0.01",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_GATE_OWNER_PROVIDER: "codex",
        DPF_GATE_OWNER_SESSION_ID: "test-terminal-claim-owner",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.equal(result.code, 81, result.output);
    assert.equal(claims.length, 2);
    assert.match(claims[0].claimKey, /^local-ci:[^:]+:[0-9a-f]{40}$/);
    assert.match(claims[1].claimKey, /:fresh-[0-9a-f]{8}$/);
    assert.ok(claims.every((claim) => !/:rerun-\d+$/.test(claim.claimKey)));
    assert.ok(claims.every((claim) => claim.ownerProvider === "codex"));
    assert.ok(claims.every(
      (claim) => claim.ownerSessionId === "test-terminal-claim-owner",
    ));
    assert.match(result.output, /local_ci_terminal_chain_refused/);
    assert.doesNotMatch(result.output, /creating fresh admission attempt 2/);
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.equal(state.status, "cancelled");
    assert.deepEqual(
      state.leaseEvents
        .filter((event) => event.type === "terminal-claim-replaced")
        .map((event) => ({
          terminalReason: event.terminalReason,
          terminalAttemptSequence: event.terminalAttemptSequence,
          priorClaimKey: event.priorClaimKey,
          replacementClaimKey: event.replacementClaimKey,
          interruptedByQuiescence: event.interruptedByQuiescence,
        })),
      [
        {
          terminalReason: "released",
          terminalAttemptSequence: 1,
          priorClaimKey: claims[0].claimKey,
          replacementClaimKey: claims[1].claimKey,
          interruptedByQuiescence: false,
        },
      ],
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("cancelled terminal claim from an interrupted run gets a fresh rerun claimKey", async () => {
  const claims = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "claim_nonprod_environment_lease") {
        claims.push(payload.params.arguments);
      }
      const result = tool === "claim_nonprod_environment_lease" && claims.length === 1
        ? {
          success: false,
          error: "lease_terminal",
          entityId: "NPEL-INTERRUPTED-RUN",
          data: {
            reason: "cancelled",
            lease: {
              leaseId: "NPEL-INTERRUPTED-RUN",
              status: "cancelled",
            },
          },
        }
        : tool === "claim_nonprod_environment_lease"
          ? {
            success: true,
            entityId: "NPEL-RERUN",
            data: {
              lease: { leaseId: "NPEL-RERUN" },
              admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 0 },
            },
          }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-RERUN" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--poll-seconds", "0.01",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    assert.equal(claims.length, 2);
    assert.notEqual(claims[0].claimKey, claims[1].claimKey);
    assert.match(claims[1].claimKey, /:fresh-[0-9a-f]{8}$/);
    assert.match(result.output, /previous local-CI lease claim was cancelled/);
    assert.match(result.output, /creating fresh admission attempt 1/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("queued admission writes recoverable gate state before waiting", async () => {
  const claims = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "claim_nonprod_environment_lease") {
        claims.push(payload.params.arguments);
      }
      const result = tool === "claim_nonprod_environment_lease"
        ? {
          success: true,
          entityId: "NPEL-QUEUED-STATE",
          data: {
            lease: { leaseId: "NPEL-QUEUED-STATE" },
            admission: { status: "queued", queuePosition: 1, waitAgeMs: 10 },
          },
        }
        : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const worktree = makeTempWorktree();
  const stateFile = join(worktree, ".git", "dpf-local-ci-gate.json");

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", worktree,
      // Admission preparation is inside this deadline too; give the real
      // process observer time instead of expecting a claim after expiry.
      "--lease-wait-seconds", "6",
      "--expires-minutes", "0.05",
      "--poll-seconds", "0.01",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.notEqual(result.code, 0, result.output);
    assert.ok(claims.length >= 1);
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.equal(state.status, "queued");
    assert.equal(state.leaseId, "NPEL-QUEUED-STATE");
    assert.equal(state.leaseEvents.at(-1).type, "queued");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a queued observer re-establishes intent after quiescence expires its claim", async () => {
  const claims = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "claim_nonprod_environment_lease") {
        claims.push(payload.params.arguments);
      }
      const claimNumber = claims.length;
      const result = tool === "claim_nonprod_environment_lease" && claimNumber === 1
        ? {
          success: true,
          entityId: "NPEL-QUIESCENCE-EXPIRED",
          data: {
            lease: { leaseId: "NPEL-QUIESCENCE-EXPIRED" },
            admission: { status: "queued", queuePosition: 1, waitAgeMs: 20 },
          },
        }
        : tool === "claim_nonprod_environment_lease" && claimNumber === 2
          ? {
            success: false,
            error: "portal_quiescing",
            data: { retryAfterSeconds: 0.01 },
          }
          : tool === "claim_nonprod_environment_lease" && claimNumber === 3
            ? {
              success: false,
              error: "lease_terminal",
              entityId: "NPEL-QUIESCENCE-EXPIRED",
              data: {
                reason: "expired",
                lease: {
                  leaseId: "NPEL-QUIESCENCE-EXPIRED",
                  status: "expired",
                },
              },
            }
            : tool === "claim_nonprod_environment_lease"
              ? {
                success: true,
                entityId: "NPEL-QUIESCENCE-RECOVERED",
                data: {
                  lease: { leaseId: "NPEL-QUIESCENCE-RECOVERED" },
                  admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 0 },
                },
              }
              : tool === "record_local_integration_result"
                ? { success: true, entityId: "EVIDENCE-QUIESCENCE-RECOVERED" }
                : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const worktree = makeTempWorktree();
  const stateFile = join(worktree, ".git", "dpf-local-ci-gate.json");

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", worktree,
      "--expires-minutes", "0.05",
      "--poll-seconds", "0.01",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    assert.equal(claims.length, 4);
    assert.equal(claims[0].claimKey, claims[1].claimKey);
    assert.equal(claims[1].claimKey, claims[2].claimKey);
    assert.notEqual(claims[2].claimKey, claims[3].claimKey);
    assert.match(claims[3].claimKey, /:rerun-1$/);
    assert.match(result.output, /re-establishing queue intent/);
    const recoveryEvent = JSON.parse(readFileSync(stateFile, "utf8"))
      .leaseEvents
      .find((event) => event.type === "queue-intent-reestablished");
    assert.deepEqual(
      {
        terminalReason: recoveryEvent?.terminalReason,
        terminalAttemptSequence: recoveryEvent?.terminalAttemptSequence,
        priorClaimKey: recoveryEvent?.priorClaimKey,
        replacementClaimKey: recoveryEvent?.replacementClaimKey,
        interruptedByQuiescence: recoveryEvent?.interruptedByQuiescence,
      },
      {
        terminalReason: "expired",
        terminalAttemptSequence: 1,
        priorClaimKey: claims[2].claimKey,
        replacementClaimKey: claims[3].claimKey,
        interruptedByQuiescence: true,
      },
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("canonical local-CI claims request no more than the admitted-owner recovery TTL", async () => {
  const claims = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "claim_nonprod_environment_lease") {
        claims.push({ receivedAt: Date.now(), args: payload.params.arguments });
      }
      const result = tool === "claim_nonprod_environment_lease"
        ? {
          success: true,
          entityId: "NPEL-SHORT-ACTIVE",
          data: {
            lease: {
              leaseId: "NPEL-SHORT-ACTIVE",
              expiresAt: payload.params.arguments.expiresAt,
            },
            admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 1 },
          },
        }
        : tool === "record_local_integration_result"
          ? { success: true, entityId: "EVIDENCE-SHORT-ACTIVE" }
          : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/admitted-owner-recovery",
      "--worktree", makeTempWorktree(),
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    assert.equal(claims.length, 1);
    const requestedMs =
      Date.parse(claims[0].args.expiresAt) - claims[0].receivedAt;
    assert.ok(requestedMs > 119_000, `expected about two minutes, got ${requestedMs}ms`);
    assert.ok(requestedMs <= 120_000, `expected at most two minutes, got ${requestedMs}ms`);
    assert.equal(claims[0].args.slotManifestVersion, 1);
    assert.deepEqual(claims[0].args.hostPressure, TEST_HOST_PRESSURE);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("slot-1 metadata is bound through renewal before the canonical gate runs", async () => {
  const calls = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      calls.push({ tool, args: payload.params.arguments });
      const result = tool === "claim_nonprod_environment_lease"
        ? {
          success: true,
          entityId: "NPEL-SLOT-1",
          data: {
            lease: {
              leaseId: "NPEL-SLOT-1",
              expiresAt: new Date(Date.now() + 10_000).toISOString(),
            },
            admission: { status: "admitted", slotKey: "slot-1", waitAgeMs: 1 },
          },
        }
        : tool === "renew_nonprod_environment_lease"
          ? {
            success: true,
            data: {
              lease: {
                leaseId: "NPEL-SLOT-1",
                expiresAt: new Date(Date.now() + 10_000).toISOString(),
              },
            },
          }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-SLOT-1" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "feat/two-slot-binding",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    const claimIndex = calls.findIndex((call) =>
      call.tool === "claim_nonprod_environment_lease");
    const bindingIndex = calls.findIndex((call) =>
      call.tool === "renew_nonprod_environment_lease"
      && call.args.slotBinding);
    const evidenceIndex = calls.findIndex((call) =>
      call.tool === "record_local_integration_result");
    assert.ok(claimIndex >= 0 && bindingIndex > claimIndex, JSON.stringify(calls));
    assert.ok(evidenceIndex > bindingIndex, JSON.stringify(calls));
    assert.deepEqual(calls[bindingIndex].args.slotBinding, {
      manifestVersion: 1,
      slotKey: "slot-1",
      url: "http://localhost:3011",
      ports: [3011, 15433],
      cleanupCommand: "node scripts/local-ci-slot-cleanup.mjs --slot-key slot-1",
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("an admitted owner renews authority while a live host fence delays the run", async () => {
  const calls = [];
  const fencePath = isolatedFencePath();
  writeFileSync(fencePath, `${JSON.stringify({
    schema: "dpf-local-sandbox-fence/v1",
    token: "prior-live-owner",
    pid: process.pid,
    processIdentity: readProcessIdentity(process.pid),
    ownerSessionId: "prior-live-owner",
    branch: "fix/prior-owner",
    acquiredAt: new Date().toISOString(),
    heartbeatAt: new Date().toISOString(),
  })}\n`);

  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      calls.push(tool);
      const result = tool === "claim_nonprod_environment_lease"
        ? {
          success: true,
          entityId: "NPEL-HOST-FENCE-WAIT",
          data: {
            lease: {
              leaseId: "NPEL-HOST-FENCE-WAIT",
              expiresAt: new Date(Date.now() + 10_000).toISOString(),
            },
            admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 1 },
          },
        }
        : tool === "renew_nonprod_environment_lease"
          ? {
            success: true,
            entityId: "NPEL-HOST-FENCE-WAIT",
            data: {
              lease: {
                leaseId: "NPEL-HOST-FENCE-WAIT",
                expiresAt: new Date(Date.now() + 10_000).toISOString(),
              },
            },
          }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-HOST-FENCE-WAIT" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const releasePriorFence = setTimeout(() => rmSync(fencePath, { force: true }), 150);

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/admitted-owner-recovery",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--poll-seconds", "0.05",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_LOCAL_SANDBOX_FENCE_PATH: fencePath,
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    assert.ok(
      calls.indexOf("renew_nonprod_environment_lease")
        < calls.indexOf("record_local_integration_result"),
      `${calls.join(", ")}\n${result.output}`,
    );
  } finally {
    clearTimeout(releasePriorFence);
    rmSync(fencePath, { force: true });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a same-host dead queued observer is cancelled before the live waiter claims", async () => {
  const calls = [];
  const observerDirectory = mkdtempSync(join(tmpdir(), "dpf-gate-observers-"));
  const deadToken = "77777777-7777-4777-8777-777777777777";
  const deadPid = 2_147_483_000;
  const deadOwner = `gate-v2-${deadToken}-${deadPid}`;
  writeFileSync(
    join(observerDirectory, `${deadToken}.json`),
    JSON.stringify({
      schema: "dpf-local-ci-queue-observer/v1",
      observerToken: deadToken,
      pid: deadPid,
      ownerSessionId: deadOwner,
      branch: "fix/dead",
      sha: "d".repeat(40),
      registeredAt: "2026-07-29T20:00:00.000Z",
    }),
  );
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      calls.push({ tool, args: payload.params.arguments });
      const result = tool === "list_nonprod_environment_leases"
        ? {
          success: true,
          data: {
            leases: [],
            queued: [{
              leaseId: "NPEL-DEAD-OBSERVER",
              environmentKey: "local-integration-ci",
              status: "queued",
              ownerSessionId: deadOwner,
            }],
          },
        }
        : tool === "claim_nonprod_environment_lease"
          ? {
            success: true,
            entityId: "NPEL-LIVE-OBSERVER",
            data: {
              lease: { leaseId: "NPEL-LIVE-OBSERVER" },
              admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 1 },
            },
          }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-DEAD-OBSERVER" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/dead-waiter-reconciliation",
      "--worktree", makeTempWorktree(),
      "--owner-session-id", "integration-test-live-owner",
      "--expires-minutes", "0.05",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_LOCAL_QUEUE_OBSERVER_DIR: observerDirectory,
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    const deadRelease = calls.findIndex(
      (call) => call.tool === "release_nonprod_environment_lease"
        && call.args.leaseId === "NPEL-DEAD-OBSERVER",
    );
    const claim = calls.findIndex((call) => call.tool === "claim_nonprod_environment_lease");
    assert.ok(deadRelease >= 0, result.output);
    assert.ok(deadRelease < claim, JSON.stringify(calls));
    assert.match(result.output, /cancelled dead same-host queue observer NPEL-DEAD-OBSERVER/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("admitted gate writes running state before starting the expensive command", async () => {
  const temp = mkdtempSync(join(tmpdir(), "dpf-gate-running-state-"));
  const observedState = join(temp, "observed-state.json");
  const childScript = join(temp, "observe-state.mjs");
  writeFileSync(
    childScript,
    [
      "import { readFileSync, writeFileSync } from \"node:fs\";",
      "writeFileSync(process.env.DPF_OBSERVED_GATE_STATE_FILE, readFileSync(process.env.DPF_LOCAL_CI_GATE_STATE_FILE, \"utf8\"));",
      "",
    ].join("\n"),
  );
  const calls = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      calls.push(tool);
      const result = tool === "claim_nonprod_environment_lease"
        ? {
          success: true,
          entityId: "NPEL-RUNNING-STATE",
          data: {
            lease: { leaseId: "NPEL-RUNNING-STATE" },
            admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 1 },
          },
        }
        : tool === "record_local_integration_result"
          ? { success: true, entityId: "EVIDENCE-RUNNING-STATE" }
          : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/local-ci-descendant-fence",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_LOCAL_CI_COMMAND: `${JSON.stringify(process.execPath)} ${JSON.stringify(childScript)}`,
        DPF_OBSERVED_GATE_STATE_FILE: observedState,
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.equal(result.code, 5, result.output);
    assert.match(result.output, /completion checkpoint missing or invalid/);
    const state = JSON.parse(await readFile(observedState, "utf8"));
    assert.equal(state.branch, "fix/local-ci-descendant-fence");
    assert.equal(state.leaseId, "NPEL-RUNNING-STATE");
    assert.equal(state.status, "running");
    assert.equal(state.gatePassed, false);
    assert.ok(calls.includes("release_nonprod_environment_lease"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("rolling upgrade observes the legacy conflict contract without failing", async () => {
  const claims = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "claim_nonprod_environment_lease") {
        claims.push(payload.params.arguments);
      }
      const result = tool === "claim_nonprod_environment_lease" && claims.length === 1
        ? { success: false, error: "lease_conflict" }
        : tool === "claim_nonprod_environment_lease"
          ? { success: true, entityId: "NPEL-LEGACY-BRIDGE" }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-LEGACY-BRIDGE" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--poll-seconds", "0.01",
      "--lease-wait-seconds", "10",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    assert.equal(claims.length, 2);
    assert.equal(claims[0].claimKey, claims[1].claimKey);
    assert.match(result.output, /legacy conflict contract/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("transient admission transport reset retries the same durable claim", async () => {
  const claims = [];
  let resetOnce = false;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "claim_nonprod_environment_lease") {
        claims.push(payload.params.arguments);
        if (!resetOnce) {
          resetOnce = true;
          request.socket.destroy();
          return;
        }
      }
      const result = tool === "claim_nonprod_environment_lease"
        ? {
          success: true,
          entityId: "NPEL-RESET-TEST",
          data: {
            lease: { leaseId: "NPEL-RESET-TEST" },
            admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 50 },
          },
        }
        : tool === "record_local_integration_result"
          ? { success: true, entityId: "EVIDENCE-RESET-TEST" }
          : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--poll-seconds", "0.01",
      "--lease-wait-seconds", "10",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_GATE_RETRY_JITTER: "0",
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    assert.equal(claims.length, 2);
    assert.equal(claims[0].claimKey, claims[1].claimKey);
    assert.match(result.output, /admission transport unavailable/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test(
  "signal while queued cancels the durable claim exactly once",
  { skip: process.platform === "win32" ? "Windows child.kill terminates without delivering POSIX signal handlers" : false },
  async () => {
  const SLOW_PRE_CLAIM_MS = 2_500;
  const calls = [];
  let gateChild;
  let signalled = false;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      calls.push(tool);
      // A loaded host is slow before its first claim (observed: load ~50 on
      // macOS). Make that slowness deterministic, so the admission budget can
      // never be what ends this run - only the signal may.
      const delayMs = tool === "get_quiescence_status" ? SLOW_PRE_CLAIM_MS : 0;
      setTimeout(() => respond(response, tool, payload), delayMs);
    });
  });
  const respond = (response, tool, payload) => {
    const result = tool === "claim_nonprod_environment_lease"
      ? {
        success: true,
        entityId: "NPEL-SIGNAL-TEST",
        data: {
          lease: { leaseId: "NPEL-SIGNAL-TEST" },
          admission: { status: "queued", queuePosition: 1, waitAgeMs: 25 },
        },
      }
      : { success: true };
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id: payload.id,
      result: { content: [{ type: "text", text: JSON.stringify(result) }] },
    }));
    if (tool === "claim_nonprod_environment_lease" && !signalled) {
      signalled = true;
      setTimeout(() => gateChild?.kill("SIGTERM"), 25);
    }
  };
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const result = await new Promise((resolve, reject) => {
      gateChild = spawn(process.execPath, [
        "scripts/gate-worktree.mjs",
        "--branch", "fix/sandbox-lease-fencing",
        "--worktree", makeTempWorktree(),
        "--expires-minutes", "0.05",
        "--poll-seconds", "0.05",
        // The signal ends this run. The admission budget must outlast a slow
        // pre-claim phase, or the gate times out before the signal lands.
        "--lease-wait-seconds", "30",
        "--mcp-url", `http://127.0.0.1:${address.port}`,
        "--no-push",
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          // Spawned directly for the kill handle, so it does not get run()'s
          // fixed host pressure; without it the gate samples the real host.
          NODE_ENV: "test",
          DPF2_CI_SLOT_LOCK: dpf2FixtureLock,
          DPF_LOCAL_CI_HOST_PRESSURE_JSON: JSON.stringify(TEST_HOST_PRESSURE),
          DPF_MCP_BEARER_TOKEN: "test-token",
          DPF_ALLOW_LOCAL_CI_STUB: "1",
          DPF_GATE_RETRY_JITTER: "0",
          DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      gateChild.stdout.on("data", (chunk) => { output += chunk; });
      gateChild.stderr.on("data", (chunk) => { output += chunk; });
      gateChild.once("error", reject);
      gateChild.once("close", (code) => resolve({ code, output }));
    });

    assert.equal(result.code, 130, result.output);
    assert.equal(
      calls.filter((tool) => tool === "release_nonprod_environment_lease").length,
      1,
    );
    assert.equal(calls.includes("record_local_integration_result"), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  },
);

test("hard host-pressure loss kills the real child process tree before later mutation", async () => {
  const temp = mkdtempSync(join(tmpdir(), "dpf-lease-fence-"));
  const lateWrite = join(temp, "must-not-exist.txt");
  const calls = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      calls.push(tool);
      const result = tool === "claim_nonprod_environment_lease"
        ? { success: true, entityId: "NPEL-FENCE-TEST" }
        : tool === "renew_nonprod_environment_lease"
          ? calls.filter((entry) => entry === "renew_nonprod_environment_lease").length === 1
            ? {
              success: true,
              data: {
                lease: {
                  leaseId: "NPEL-FENCE-TEST",
                  expiresAt: new Date(Date.now() + 3_000).toISOString(),
                },
              },
            }
            : {
              success: true,
              data: {
                lease: {
                  leaseId: "NPEL-FENCE-TEST",
                  expiresAt: new Date(Date.now() + 3_000).toISOString(),
                },
                poolPolicy: {
                  effectiveCapacity: 0,
                  rollbackReason: "host-memory-low",
                },
              },
            }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-FENCE-TEST" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    // Write a real child script instead of eval(base64) so CodeQL does not
    // flag improperly sanitized code construction in this contract test.
    // The child sleeps and would write a file after 2s unless the gate fences
    // and kills the process tree when renewal fails.
    const childScript = join(temp, "slow-child.mjs");
    writeFileSync(
      childScript,
      [
        "import { writeFileSync } from \"node:fs\";",
        `const target = ${JSON.stringify(lateWrite)};`,
        "await new Promise((r) => setTimeout(r, 2000));",
        "writeFileSync(target, \"late\");",
        "",
      ].join("\n"),
    );
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        // Quote-safe: no shell interpolation of untrusted strings into -e eval.
        DPF_LOCAL_CI_COMMAND: `${JSON.stringify(process.execPath)} ${JSON.stringify(childScript)}`,
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.notEqual(result.code, 0, result.output);
    assert.match(result.output, /lease fenced/);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(existsSync(lateWrite), false, "fenced descendant mutated after ownership loss");
    assert.equal(calls.filter((tool) => tool === "release_nonprod_environment_lease").length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// BI-C5ED24D9. A fence is a race against the fenced child. On Windows a
// process scan is a ~1.5 s CIM query; run before taskkill, it let the child
// write mid-scan, ~2 s after ownership was lost. These pin the order per
// platform: kill first where the parent link survives the kill (Windows),
// observe first where it does not (POSIX reparenting).
function recordingFenceTracker(order) {
  return {
    sample: () => { order.push("sample"); return []; },
    waitForQuiescence: async () => { order.push("quiesce"); return []; },
  };
}

test("fenceProcessTree kills the Windows tree before any process scan", async () => {
  const order = [];
  await fenceProcessTree({
    platform: "win32",
    tracker: recordingFenceTracker(order),
    childRunning: () => true,
    killTree: () => order.push("kill"),
  });
  assert.equal(order[0], "kill", `a scan before the kill is time the fenced child can mutate: ${order.join(" > ")}`);
  assert.deepEqual(order, ["kill", "quiesce"]);
});

test("fenceProcessTree observes before the kill on POSIX, where descendants reparent", async () => {
  const order = [];
  await fenceProcessTree({
    platform: "linux",
    tracker: recordingFenceTracker(order),
    childRunning: () => true,
    killTree: () => order.push("kill"),
  });
  assert.deepEqual(order, ["sample", "kill", "quiesce"]);
});

test("fenceProcessTree still reaps remembered descendants when the child already exited", async () => {
  const order = [];
  await fenceProcessTree({
    platform: "win32",
    tracker: recordingFenceTracker(order),
    childRunning: () => false,
    killTree: () => order.push("kill"),
  });
  assert.deepEqual(order, ["quiesce"]);
});

// BI-04AECD8A. The descendant scan used to be a 250ms setInterval calling a
// spawnSync `ps`. On a host where `ps` costs longer than the interval, each
// tick was already due when the previous returned: the loop saturated and
// NOTHING else ran, including the lease heartbeat keeping the run alive.
// Measured signature — zero heartbeats for 17 minutes, then every starved
// timer firing at once when the scan timer was cleared, and the renewal that
// finally ran SUCCEEDING. These two tests pin the property that fixes it.
test("sampleAsync yields to the event loop, so a timer due mid-scan still fires", async () => {
  let timerFired = false;
  const tracker = createProcessTreeTracker({
    rootPid: 1,
    listProcessRowsAsync: () => new Promise((resolve) => setTimeout(() => resolve([]), 40)),
  });
  // Stands in for the lease heartbeat: due well before the scan completes.
  setTimeout(() => { timerFired = true; }, 5);
  await tracker.sampleAsync();
  assert.equal(
    timerFired,
    true,
    "a scan that blocks the loop starves the heartbeat — this is the fence in BI-04AECD8A",
  );
});

test("sampleAsync reports the same descendants as the synchronous sample", async () => {
  const rows = [
    { pid: 100, birthTime: "100", parentPid: 1, commandLine: "root" },
    { pid: 101, birthTime: "101", parentPid: 100, commandLine: "child" },
    { pid: 102, birthTime: "102", parentPid: 101, commandLine: "grandchild" },
  ];
  const tracker = createProcessTreeTracker({
    rootPid: 100,
    listProcessRows: () => rows,
    listProcessRowsAsync: async () => rows,
  });
  assert.deepEqual([...tracker.sampleAsync ? await tracker.sampleAsync() : []].sort(), [101, 102]);
  assert.deepEqual([...tracker.sample()].sort(), [101, 102]);
});

test("process tree tracker remembers descendants before they reparent", async () => {
  const snapshots = [
    [
      { pid: 100, birthTime: "100", parentPid: 1 },
      { pid: 101, birthTime: "101", parentPid: 100 },
      { pid: 102, birthTime: "102", parentPid: 101 },
    ],
    [
      { pid: 102, birthTime: "102", parentPid: 1 },
    ],
  ];
  const alive = new Set([102]);
  const terminated = [];
  let now = 1000;
  const tracker = createProcessTreeTracker({
    rootPid: 100,
    listProcessRows: () => snapshots.shift() || [],
    processAlive: (pid) => alive.has(pid),
    terminate: (pid) => {
      terminated.push(pid);
      alive.delete(pid);
    },
    wait: async (ms) => { now += ms; },
    now: () => now,
  });

  assert.deepEqual(collectDescendantPids(100, [
    { pid: 100, birthTime: "100", parentPid: 1 },
    { pid: 101, birthTime: "101", parentPid: 100 },
    { pid: 102, birthTime: "102", parentPid: 101 },
    { pid: 200, birthTime: "200", parentPid: 1 },
  ]), [101, 102]);

  tracker.sample();
  const leaked = await tracker.waitForQuiescence({ graceMs: 0, pollMs: 1 });

  assert.deepEqual(leaked, [102]);
  assert.deepEqual(terminated, [102]);
});

test("local-CI admission detects legacy shared mutators and their descendants only", () => {
  const processRows = [
    {
      pid: 100,
      parentPid: 1,
      commandLine: "node D:/DPF/scripts/local-ci-runner.mjs --candidate feat/previous",
    },
    {
      pid: 101,
      parentPid: 100,
      commandLine: "node D:/DPF/scripts/local-integration-ci.mjs",
    },
    {
      pid: 102,
      parentPid: 101,
      commandLine: "docker build --file Dockerfile .",
    },
    {
      pid: 103,
      parentPid: 1,
      commandLine: "docker build D:/DPF-worktrees/.local-ci-runner",
    },
    {
      pid: 200,
      parentPid: 1,
      commandLine: "docker build --file unrelated.Dockerfile .",
    },
    {
      pid: 300,
      parentPid: 1,
      commandLine: "node D:/DPF/scripts/gate-worktree.mjs --branch feat/queued",
    },
    {
      pid: 400,
      parentPid: 1,
      commandLine: "node D:/DPF/scripts/local-ci-runner.mjs --candidate feat/current",
    },
    {
      pid: 401,
      parentPid: 400,
      commandLine: "docker build --file Dockerfile .",
    },
  ];

  assert.deepEqual(
    findLiveLocalCiMutatorPids(processRows, { excludePids: [400] }),
    [100, 101, 102, 103],
  );
});

test("local-CI admission permits a proven peer slot while blocking a legacy mutator", () => {
  const processRows = [
    { pid: 100, parentPid: 1, commandLine: "node scripts/gate-worktree.mjs" },
    { pid: 101, parentPid: 100, commandLine: "node scripts/local-ci-runner.mjs" },
    { pid: 102, parentPid: 101, commandLine: "docker build D:/DPF-worktrees/.local-ci-runner-slot-1" },
    { pid: 103, parentPid: 1, commandLine: "docker build D:/DPF-worktrees/.local-ci-runner-slot-1" },
    { pid: 200, parentPid: 1, commandLine: "node scripts/local-ci-runner.mjs --candidate legacy" },
  ];

  assert.deepEqual(findConflictingLocalCiMutatorPids(processRows, {
    currentPid: 300,
    peerOwners: [{
      pid: 100,
      workspace: "D:/DPF-worktrees/.local-ci-runner-slot-1",
    }],
  }), [200]);
});

test("process tree tracker uses a slower default scan cadence on Windows", () => {
  assert.equal(defaultProcessScanMs("win32"), 5000);
  assert.equal(defaultDescendantPollMs("win32"), 1000);
  assert.equal(defaultProcessScanMs("linux"), 250);
  assert.equal(defaultDescendantPollMs("linux"), 250);
});

test("POSIX entry point delegates every lease policy to the canonical Node gate", async () => {
  const source = await readFile("scripts/gate-worktree.sh", "utf8");
  assert.match(source, /exec "\$NODE_BIN" "\$SCRIPT_DIR\/gate-worktree\.mjs" "\$@"/);
  assert.doesNotMatch(source, /claim_nonprod_environment_lease/);
});

test("POSIX gate heartbeats and releases through its injectable transport", async (context) => {
  const shell = process.platform === "win32"
    ? "C:\\Program Files\\Git\\bin\\bash.exe"
    : "sh";
  if (process.platform === "win32" && !existsSync(shell)) {
    context.skip("Git-for-Windows Bash is not installed");
    return;
  }

  const calls = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      calls.push(tool);
      const result = tool === "claim_nonprod_environment_lease"
        ? { success: true, entityId: "NPEL-SH-TEST" }
        : tool === "record_local_integration_result"
          ? { success: true, entityId: "EVIDENCE-SH-TEST" }
          : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    const temp = mkdtempSync(join(tmpdir(), "dpf-posix-gate-command-"));
    const childScript = join(temp, "delay.mjs");
    writeFileSync(
      childScript,
      "await new Promise((resolve) => setTimeout(resolve, 2500));\n",
    );
    const result = await run(shell, [
      "scripts/gate-worktree.sh",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_LOCAL_CI_COMMAND: `${JSON.stringify(process.execPath)} ${JSON.stringify(childScript)}`,
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.equal(result.code, 5, result.output);
    assert.match(result.output, /completion checkpoint missing or invalid/);
    assert.ok(calls.includes("renew_nonprod_environment_lease"), `${calls.join(", ")}\n${result.output}`);
    assert.equal(calls.filter((tool) => tool === "release_nonprod_environment_lease").length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a gate launch sweeps observer records leaked by a killed run (BI-2C7F51BA)", async () => {
  // Defect 1: releaseDeadLocalQueueObserversForGate was never called on the
  // success path — only from pregate's interrupted/revival recovery, which is
  // itself skipped when the worktree path cannot be resolved, i.e. on the very
  // failure the cleanup exists for. The field directory reached 192 records,
  // 185 with dead pids, the oldest six days old, throttling every session on
  // the host. Every gate launch must now self-heal the shared directory.
  const observerDirectory = mkdtempSync(join(tmpdir(), "dpf-gate-observer-dir-"));

  // A REAL process, killed — not a fabricated pid, so liveness is genuinely
  // resolved by the platform rather than by a stub.
  const victim = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore",
  });
  const victimPid = victim.pid;
  await new Promise((resolve) => {
    victim.once("exit", resolve);
    victim.kill("SIGKILL");
  });

  const leakedToken = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const leakedPath = join(observerDirectory, `${leakedToken}.json`);
  writeFileSync(leakedPath, `${JSON.stringify({
    schema: "dpf-local-ci-queue-observer/v1",
    observerToken: leakedToken,
    pid: victimPid,
    // A DIFFERENT session: the thread that leaked the record is by definition
    // gone, so a sweep filtered to the current branch/session would never
    // reclaim it.
    ownerSessionId: "some-long-dead-session",
    branch: "feat/killed-somewhere-else",
    sha: "9".repeat(40),
    registeredAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
  }, null, 2)}\n`);

  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      const result = tool === "list_nonprod_environment_leases"
        ? { success: true, data: { leases: [], queued: [] } }
        : tool === "claim_nonprod_environment_lease"
          ? {
            success: true,
            entityId: "NPEL-SWEEP-TEST",
            data: {
              lease: { leaseId: "NPEL-SWEEP-TEST" },
              admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 0 },
            },
          }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-SWEEP-TEST" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  try {
    assert.equal(existsSync(leakedPath), true);

    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", "fix/sandbox-lease-fencing",
      "--worktree", makeTempWorktree(),
      "--expires-minutes", "0.05",
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DPF_MCP_BEARER_TOKEN: "test-token",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_LOCAL_QUEUE_OBSERVER_DIR: observerDirectory,
        DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
      },
    });

    assert.ok([0, 3].includes(result.code), result.output);
    assert.equal(existsSync(leakedPath), false, result.output);
    assert.match(result.output, /swept 1 leaked local-CI queue observer record/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

const singleMissingId = "a".repeat(40);
const missingIdOverflow = Array.from({ length: 11 }, (_, i) => (i + 1).toString(16).padStart(40, "0"));

for (const { code, name, detail, missingIds, refusalReason, checkSummary } of [
  {
    code: 12,
    name: "governed gate preserves persistent source child exit 12 with a lane-store remedy",
    detail: `local-ci-source-objects-missing: ${singleMissingId}`,
    missingIds: [singleMissingId],
    checkSummary(summary, surface) {
      assert.match(summary, /(?:restore|hydrate|fetch).*lane/i, surface);
      assert.ok(summary.includes(singleMissingId), surface);
    },
  },
  {
    code: 12,
    name: "governed gate tells a shared-root lane to move rather than hydrate that store",
    detail: `local-ci-source-objects-missing: ${singleMissingId}`,
    missingIds: [singleMissingId],
    refusalReason: "lane-store-not-independent",
    checkSummary(summary, surface) {
      assert.match(summary, /move .*to an independent lane store/i, surface);
      assert.doesNotMatch(summary, /restore .* in the independent lane store/i, surface);
      assert.ok(summary.includes(singleMissingId), surface);
    },
  },
  {
    code: 13,
    name: "governed gate preserves persistent source child exit 13 with a scratch-location remedy",
    detail: "local-ci-foreign-scratch",
    checkSummary(summary, surface) {
      assert.match(summary, /DPF_WORKTREE_BASE/, surface);
    },
  },
  {
    code: 12,
    name: "governed gate bounds missing IDs in persisted status and evidence",
    detail: `local-ci-source-objects-missing: ${missingIdOverflow.join(" ")}`,
    missingIds: missingIdOverflow,
    checkSummary(summary, surface) {
      assert.match(summary, /\b11\b/, surface);
      assert.match(summary, /dpf-local-ci-metadata\.json/, surface);
      assert.deepEqual(summary.match(/\b[a-f0-9]{40}\b/g) ?? [], missingIdOverflow.slice(0, 10), surface);
      assert.ok(!summary.includes(missingIdOverflow[10]), surface);
    },
  },
]) {
  test(name, async (t) => {
    const worktree = makeTempWorktree();
    t.after(() => rmSync(worktree, { recursive: true, force: true }));
    const branch = "fix/source-refusal-fixture";
    const branchResult = spawnSync("git", ["switch", "-c", branch], { cwd: worktree, encoding: "utf8" });
    assert.equal(branchResult.status, 0, branchResult.stderr);
    const headResult = spawnSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" });
    assert.equal(headResult.status, 0, headResult.stderr);
    const childScript = join(worktree, ".git", "source-refusal-fixture.mjs");
    // Give the existing supervisor time to observe the owned root before it
    // exits. Emit source facts only, no remedy prose or metadata locator.
    // The fake refusal creates no descendants or stage receipts.
    const facts = missingIds ? {
      schemaVersion: 3,
      candidateSha: headResult.stdout.trim(),
      sourcePreflight: { missingObjectIds: missingIds, ...(refusalReason ? { reason: refusalReason } : {}) },
    } : null;
    writeFileSync(childScript, `import { writeFileSync } from "node:fs";
await new Promise((resolve) => setTimeout(resolve, 600));
const facts = ${JSON.stringify(facts)};
if (facts) {
  writeFileSync(process.env.DPF_LOCAL_CI_METADATA_FILE, JSON.stringify({
    ...facts, runLeaseId: process.env.DPF_NONPROD_LEASE_ID, completedAt: new Date().toISOString(),
  }));
}
console.error(${JSON.stringify(detail)});
process.exit(${code});\n`);
    const lease = { leaseId: `NPEL-SOURCE-${code}`, expiresAt: new Date(Date.now() + 90_000).toISOString() };
    const transport = await startGateFixtureMcp(({ name }) => {
      if (name === "claim_nonprod_environment_lease") {
        return { success: true, entityId: lease.leaseId,
          data: { lease, admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 1 } } };
      }
      if (name === "renew_nonprod_environment_lease") return { success: true, entityId: lease.leaseId, data: { lease } };
      if (name === "record_local_integration_result") return { success: true, entityId: `EVIDENCE-SOURCE-${code}` };
      return { success: true };
    });
    try {
      const env = isolatedGateFixtureEnvironment(worktree, {
        GIT_NO_LAZY_FETCH: "1",
        DPF_ALLOW_LOCAL_CI_STUB: "1",
        DPF_LOCAL_CI_COMMAND: `${process.platform === "win32" ? "" : "exec "}${JSON.stringify(process.execPath)} ${JSON.stringify(childScript)}`,
      });
      const result = await run(process.execPath, [
        "scripts/gate-worktree.mjs", "--branch", branch, "--worktree", worktree,
        "--mcp-url", transport.url, "--no-push",
        "--owner-provider", "codex", "--owner-session-id", `source-refusal-fixture-${code}`,
      ], { cwd: process.cwd(), env });
      const stateFile = join(worktree, ".git", "dpf-local-ci-gate.json");
      assert.ok(existsSync(stateFile), result.output);
      const state = JSON.parse(readFileSync(stateFile, "utf8"));
      assert.deepEqual({
        exit: result.code, status: state.status, childExitCode: state.childExitCode,
      }, {
        exit: code, status: "blocked_control_plane_starvation", childExitCode: code,
      }, result.output);
      checkSummary(state.failureReason ?? "", "gate state failureReason");
      const receipt = transport.calls.find(({ name }) => name === "record_local_integration_result")?.args;
      assert.equal(receipt?.status, "blocked_control_plane_starvation");
      checkSummary(receipt?.summary ?? "", "published evidence summary");
    } finally {
      await transport.close();
    }
  });
}

test("a DPF_ALLOW_LOCAL_CI_STUB run leaves a record no push reader accepts", async () => {
  const worktree = makeTempWorktree();
  const gitIn = (args) => spawnSync("git", args, { cwd: worktree, encoding: "utf8" }).stdout.trim();
  const branch = gitIn(["rev-parse", "--abbrev-ref", "HEAD"]);
  const evidence = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body);
      const tool = payload.params.name;
      if (tool === "record_local_integration_result") evidence.push(payload.params.arguments);
      const lease = { leaseId: "NPEL-STUB-RUN", expiresAt: new Date(Date.now() + 10_000).toISOString() };
      const result = tool === "claim_nonprod_environment_lease"
        ? {
          success: true,
          entityId: lease.leaseId,
          data: { lease, admission: { status: "admitted", slotKey: "slot-0", waitAgeMs: 1 } },
        }
        : tool === "renew_nonprod_environment_lease"
          ? { success: true, entityId: lease.leaseId, data: { lease } }
          : tool === "record_local_integration_result"
            ? { success: true, entityId: "EVIDENCE-STUB-RUN" }
            : { success: true };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }));
    });
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const env = {
    ...process.env,
    DPF_MCP_BEARER_TOKEN: "test-token",
    DPF_ALLOW_LOCAL_CI_STUB: "1",
    DPF_LOCAL_SANDBOX_FENCE_PATH: isolatedFencePath(),
  };
  delete env.DPF_LOCAL_CI_SLOT_KEY;

  try {
    const result = await run(process.execPath, [
      "scripts/gate-worktree.mjs",
      "--branch", branch,
      "--worktree", worktree,
      "--mcp-url", `http://127.0.0.1:${address.port}`,
      "--no-push",
    ], { cwd: process.cwd(), env });

    // The stub still drives the full pass-path plumbing; that is its job.
    assert.equal(result.code, 0, result.output);
    const state = JSON.parse(readFileSync(join(worktree, ".git", "dpf-local-ci-gate.json"), "utf8"));
    assert.equal(state.branch, branch);
    assert.equal(state.testStub, true, JSON.stringify(state));
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].evidence.testStub, true);

    // Same branch, same SHA: the worst case. The canonical reader, which is
    // also the pre-push hook's verdict, must refuse it.
    const status = spawnSync(process.execPath, [resolve("scripts/pregate-status.mjs"), "--json"], {
      cwd: worktree,
      encoding: "utf8",
    });
    const verdict = JSON.parse(status.stdout);
    assert.notEqual(verdict.verdict, "PASS", status.stdout);
    assert.equal(status.status, 1);
    assert.match(verdict.reason, /DPF_ALLOW_LOCAL_CI_STUB/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(worktree, { recursive: true, force: true });
  }
});

// Keep this test LAST: it reads the stamps taken before the first test ran.
test("no test in this file wrote gate artifacts into the checkout running it", (t) => {
  if (!CALLER_GATE_DIRECTORY) {
    t.skip("not running inside a git checkout");
    return;
  }
  const after = gateArtifactStamps(CALLER_GATE_DIRECTORY);
  const written = [...after]
    .filter(([name, stamp]) => CALLER_GATE_ARTIFACTS_BEFORE.get(name) !== stamp)
    .map(([name]) => name)
    .sort();
  assert.deepEqual(
    written,
    [],
    `gate records were written into ${CALLER_GATE_DIRECTORY}; a test spawned gate-worktree.mjs against the real checkout instead of a temp repository`,
  );
});

// 2026-09-24: detached durable-wait resumers died without a trace. Windows
// reuses process ids, so the gate's end-of-run cleanup must not kill an id that
// now runs a different command than the descendant it once remembered.
test("the descendant cleanup never kills a reused process id", async () => {
  let rows = [
    { pid: 1, parentPid: 0, birthTime: "1" },
    { pid: 100, birthTime: "100", parentPid: 1, commandLine: "node local-ci-runner.mjs" },
    { pid: 101, birthTime: "101", parentPid: 100, commandLine: "docker build ." },
  ];
  const terminated = [];
  const events = [];
  const tracker = createProcessTreeTracker({
    rootPid: 1,
    listProcessRows: () => rows,
    processAlive: (pid) => rows.some((row) => row.pid === pid),
    terminate: (pid) => { terminated.push(pid); rows = rows.filter((row) => row.pid !== pid); },
    wait: async () => {},
    now: (() => { let t = 0; return () => (t += 1000); })(),
    onEvent: (event) => events.push(event),
  });
  tracker.sample();
  // The build exits; its id is reused by a stranger's resumer, and the runner lingers.
  rows = [
    { pid: 100, birthTime: "100", parentPid: 1, commandLine: "node local-ci-runner.mjs" },
    { pid: 101, birthTime: "201", parentPid: 4242, commandLine: "node local-ci-durable-wait-resumer.mjs --branch other" },
  ];
  await tracker.waitForQuiescence({ graceMs: 0, pollMs: 1 });
  assert.deepEqual(terminated, [100]);
  assert.ok(events.some((event) => event.type === "descendant-pid-reused" && event.pid === 101));
});

test("the gate's own ancestors are never its conflicting mutators", () => {
  // Observed 2026-10-06: an agent launched `pnpm land` from a shell whose `-c`
  // string carried a commit message naming "scripts/local-ci-runner.mjs ". That
  // shell matched the runner pattern, so every process under it — land,
  // gate:wait, pregate, and this gate itself — read as a live mutator, and the
  // gate waited on its own parents until the operator killed it. An ancestor is
  // blocked on this gate; it cannot be mutating the sandbox concurrently.
  const processRows = [
    { pid: 45178, parentPid: 1, commandLine: "/bin/zsh -c cat > msg <<EOF scripts/local-ci-runner.mjs and more EOF; pnpm land" },
    { pid: 45235, parentPid: 45178, commandLine: "node scripts/land-branch.mjs" },
    { pid: 47452, parentPid: 45235, commandLine: "node scripts/gate-wait.mjs" },
    { pid: 47628, parentPid: 47452, commandLine: "node scripts/pregate.mjs" },
    { pid: 47700, parentPid: 47628, commandLine: "node scripts/gate-worktree.mjs" },
    // A genuine runner launched from the same shell still blocks admission.
    { pid: 50000, parentPid: 45178, commandLine: "node scripts/local-ci-runner.mjs --candidate other" },
  ];
  assert.deepEqual(findConflictingLocalCiMutatorPids(processRows, { currentPid: 47700 }), [50000]);
  assert.deepEqual(
    findConflictingLocalCiMutatorPids(processRows.filter((row) => row.pid !== 50000), { currentPid: 47700 }),
    [],
  );
});


test("local-CI admission ignores runner names in shell payloads and unrelated arguments", () => {
  const commands = [
    '/bin/zsh -c "node /repo/scripts/local-ci-runner.mjs --check; sleep 300"',
    'sleep 300',
    'node /repo/report.mjs /repo/scripts/local-ci-runner.mjs',
    'node -e "console.log(1)" /repo/scripts/local-ci-runner.mjs',
    'cat /repo/.local-ci-runner/output.log',
    'docker inspect /repo/.local-ci-runner',
  ];
  const rows = commands.map((commandLine, index) => ({ pid: index + 10, parentPid: index === 1 ? 10 : 1, commandLine }));
  assert.deepEqual(findLiveLocalCiMutatorPids(rows), []);
});

test("local-CI admission recognizes quoted executable and script paths with Node options", () => {
  const rows = [
    { pid: 10, parentPid: 1, commandLine: '\"C:\\Program Files\\nodejs\\node.exe\" --require \"C:\\tools\\hook.cjs\" \"D:\\DPF source\\scripts\\local-ci-runner.mjs\" --candidate fix/x' },
    { pid: 11, parentPid: 10, commandLine: 'vitest run' },
    { pid: 12, parentPid: 1, commandLine: 'node --max-old-space-size=4096 /repo/scripts/local-integration-ci.mjs' },
  ];
  assert.deepEqual(findLiveLocalCiMutatorPids(rows), [10, 11, 12]);
});
