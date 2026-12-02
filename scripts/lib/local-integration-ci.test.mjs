// node --test (was vitest, which no CI job executed for scripts/ — converted
// alongside BI-B5011ACE so the plan contract actually gates in the bare-runner
// CI test job).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT_CANDIDATE_MERGE_CONFLICT } from "./sandbox-freshness.mjs";
import {
  createLocalIntegrationPlan,
  createProductionArtifactIdentity,
  createToolchainFingerprint,
  createCommandFailureDiagnostics,
  executeLocalIntegrationPlan,
  resolveGitRevision,
  resolveCommandInvocation,
  isHostProcessLaunchFailure,
  EXIT_STAGE_INCONCLUSIVE,
  DELEGATED_BUILD_STRATEGY,
  buildIsDelegated,
  defaultBuildStrategy,
  localBuildStrategy,
  resolveLocalCiTestProfile,
} from "./local-integration-ci.mjs";

describe("bounded local-CI test profile", () => {
  it("preserves default identity and clamps retry workers", () => {
    const defaults = resolveLocalCiTestProfile({});
    assert.deepEqual(defaults, { initialWorkers: 4, retryWorkers: 2 });
    const original = createToolchainFingerprint({});
    assert.equal(createToolchainFingerprint({ testProfile: defaults }).toolchainFingerprint, original.toolchainFingerprint);
    assert.equal(createToolchainFingerprint({ testProfile: resolveLocalCiTestProfile({ DPF_LOCAL_CI_TEST_WORKERS: "4" }) }).toolchainFingerprint, original.toolchainFingerprint);
    const fingerprints = new Set([original.toolchainFingerprint]);
    for (const workers of [1, 2, 3]) {
      const env = { DPF_LOCAL_CI_TEST_WORKERS: String(workers) };
      const testProfile = resolveLocalCiTestProfile(env);
      assert.deepEqual(testProfile, { initialWorkers: workers, retryWorkers: Math.min(2, workers) });
      fingerprints.add(createToolchainFingerprint({ testProfile }).toolchainFingerprint);
      const plan = createLocalIntegrationPlan({ candidateBranch: "feat/profile", siblingBranches: [], env });
      const command = plan.commands.find((args) => args.includes("scripts/local-ci-vitest-runner.mjs"));
      assert.equal(command[command.indexOf("--initial-workers") + 1], String(workers));
      assert.equal(command[command.indexOf("--retry-workers") + 1], String(Math.min(2, workers)));
    }
    assert.equal(fingerprints.size, 4);
  });

  it("rejects invalid settings before constructing any execution plan", () => {
    for (const value of ["", "0", "-1", "1.5", "5", "two", " 2", "02"]) {
      const env = { DPF_LOCAL_CI_TEST_WORKERS: value };
      assert.throws(() => resolveLocalCiTestProfile(env), /DPF_LOCAL_CI_TEST_WORKERS/);
      assert.throws(() => createLocalIntegrationPlan({ candidateBranch: "feat/profile", siblingBranches: [], env }), /DPF_LOCAL_CI_TEST_WORKERS/);
    }
  });
});

describe("createLocalIntegrationPlan", () => {
  it("uses the preflight-pinned accepted base for checkout and evidence selection", () => {
    const baseSha = "b".repeat(40);
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/topic",
      baseRef: "origin/main",
      baseSha,
      siblingBranches: [],
      env: {},
    });
    assert.equal(plan.commands.find((args) => args[0] === "git" && args[1] === "checkout").at(-1), baseSha);
    for (const script of ["scripts/ci-evidence-plan.mjs", "scripts/local-ci-vitest-runner.mjs"]) {
      const command = plan.commands.find((args) => args.includes(script));
      assert.equal(command[command.indexOf("--base") + 1], baseSha);
    }
  });

  it("binds the production artifact to the exact integration tree", () => {
    assert.deepEqual(createProductionArtifactIdentity({
      buildStrategy: "docker-build",
      integrationTreeSha: "tree-abc",
      dockerImageTag: "dpf-local-integration-slot-1-feat-safe-build",
      dockerImageId: "sha256:image-123",
    }), {
      kind: "docker-image",
      integrationTreeSha: "tree-abc",
      identity: "sha256:image-123",
      locator: "dpf-local-integration-slot-1-feat-safe-build",
    });
    assert.deepEqual(createProductionArtifactIdentity({
      buildStrategy: "host-next",
      integrationTreeSha: "tree-def",
      nextBuildId: "next-build-456",
    }), {
      kind: "next-build",
      integrationTreeSha: "tree-def",
      identity: "next-build-456",
      locator: "apps/web/.next",
    });
  });

  it("creates a stable toolchain fingerprint for local-CI evidence (BI-76551B2D)", () => {
    const evidence = createToolchainFingerprint({
      buildStrategy: "host-next",
      nodeVersion: "v24.0.0",
      pnpmVersion: "10.14.0",
      gitVersion: "git version 2.50.1",
      platform: "linux",
      arch: "arm64",
      lockfileSha256: "lock-sha",
      nodeEnv: "NODE_ENV=production",
      nodeOptions: "NODE_OPTIONS=--max-old-space-size=16384",
      testNodeOptions: "NODE_OPTIONS=--no-experimental-webstorage",
    });

    assert.equal(evidence.toolchainFingerprint.length, 64);
    assert.deepEqual(evidence.toolchain, {
      buildStrategy: "host-next",
      nodeVersion: "v24.0.0",
      pnpmVersion: "10.14.0",
      gitVersion: "git version 2.50.1",
      platform: "linux",
      arch: "arm64",
      lockfileSha256: "lock-sha",
      nodeEnv: "NODE_ENV=production",
      nodeOptions: "NODE_OPTIONS=--max-old-space-size=16384",
      testNodeOptions: "NODE_OPTIONS=--no-experimental-webstorage",
    });
    assert.equal(evidence.toolchainFingerprint, createToolchainFingerprint({
      arch: "arm64",
      buildStrategy: "host-next",
      gitVersion: "git version 2.50.1",
      lockfileSha256: "lock-sha",
      nodeEnv: "NODE_ENV=production",
      nodeOptions: "NODE_OPTIONS=--max-old-space-size=16384",
      testNodeOptions: "NODE_OPTIONS=--no-experimental-webstorage",
      nodeVersion: "v24.0.0",
      platform: "linux",
      pnpmVersion: "10.14.0",
    }).toolchainFingerprint);
  });

  it("plans a single-branch local integration run", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "doc/build-studio-decision-skill-packs",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
      // These assert the LOCAL build path, now an explicit opt-in (BI-3A14308C).
      env: { DPF_LOCAL_CI_BUILD_STRATEGY: "local" },
    });

    assert.deepEqual(plan.commands.map((command) => command.join(" ")), [
      "git checkout -B local-integration/doc-build-studio-decision-skill-packs origin/main",
      "git merge --no-ff --no-edit --signoff doc/build-studio-decision-skill-packs",
      "node scripts/ci-evidence-plan.mjs --event local-ci --base origin/main --head HEAD",
      "node scripts/sandbox-freshness-preflight.mjs --converge --branch local-integration/doc-build-studio-decision-skill-packs",
      "pnpm --filter @dpf/db exec prisma generate",
      "node scripts/gen-doc-index.mjs --check",
      "node scripts/check-doc-links.mjs",
      "node scripts/check-guards.mjs",
      "env NODE_OPTIONS=--max-old-space-size=16384 node scripts/local-ci-typecheck-runner.mjs",
      "env NODE_OPTIONS=--no-experimental-webstorage node scripts/local-ci-vitest-runner.mjs --initial-workers 4 --retry-workers 2 --base origin/main",
      "env NODE_ENV=production NODE_OPTIONS=--max-old-space-size=16384 pnpm --filter web exec next build",
    ]);
  });

  it("merges the invoking SHA when supplied, not the branch name (BI-E3044AEC)", () => {
    const sha = "65aaf56ec10babcdef0123456789abcdef0123";
    const plan = createLocalIntegrationPlan({
      candidateBranch: "fix/embedding-coverage-selfheal",
      candidateSha: sha,
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
    });
    const commands = plan.commands.map((command) => command.join(" "));
    assert.ok(commands.includes(`git merge --no-ff --no-edit --signoff ${sha}`));
    assert.ok(!commands.some((c) => c === "git merge --no-ff --no-edit --signoff fix/embedding-coverage-selfheal"));
  });

  it("routes Windows production builds through the bounded watchdog wrapper", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "fix/control-plane",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "win32",
      // These assert the LOCAL build path, now an explicit opt-in (BI-3A14308C).
      env: { DPF_LOCAL_CI_BUILD_STRATEGY: "local" },
      slotKey: "slot-0",
    });
    assert.equal(plan.commands.at(-1).join(" "),
      "node scripts/local-ci-bounded-build.mjs --tag dpf-local-integration-slot-0-fix-control-plane-build --slot-key slot-0 --candidate fix/control-plane");
  });

  it("scopes integration refs and freshness to the admitted slot", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/slot-safe-gate",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
      slotKey: "slot-1",
    });

    assert.equal(
      plan.integrationBranch,
      "local-integration/slot-1/feat-slot-safe-gate",
    );
    assert.ok(plan.commands.map((command) => command.join(" ")).includes(
      "node scripts/sandbox-freshness-preflight.mjs --converge --branch local-integration/slot-1/feat-slot-safe-gate --slot-key slot-1",
    ));
  });

  it("disables Node host web-storage before Vitest starts jsdom workers (BI-3E989BEA)", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "fix/node-26-webstorage",
      env: {},
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
    });

    assert.ok(plan.commands.map((command) => command.join(" ")).includes(
      "env NODE_OPTIONS=--no-experimental-webstorage node scripts/local-ci-vitest-runner.mjs --initial-workers 4 --retry-workers 2 --base origin/main",
    ));
  });

  it("caps Vitest workers in local-CI for repeatable sandbox evidence", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/stabilize-sandbox-vitest",
      env: {},
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
    });

    const vitestCommand = plan.commands.map((command) => command.join(" ")).find((command) => (
      command.includes("scripts/local-ci-vitest-runner.mjs")
    ));
    assert.equal(
      vitestCommand,
      "env NODE_OPTIONS=--no-experimental-webstorage node scripts/local-ci-vitest-runner.mjs --initial-workers 4 --retry-workers 2 --base origin/main",
    );
  });

  it("uses the runner-resolved accepted base without fetching a second time", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/local-ci-content-evidence",
      mode: "single-branch",
      siblingBranches: [],
      baseRef: "refs/dpf/integration/main",
      hostPlatform: "linux",
    });

    assert.deepEqual(plan.commands.slice(0, 2).map((command) => command.join(" ")), [
      "git checkout -B local-integration/feat-local-ci-content-evidence refs/dpf/integration/main",
      "git merge --no-ff --no-edit --signoff feat/local-ci-content-evidence",
    ]);
    assert.ok(!plan.commands.map((command) => command.join(" ")).some((command) => command.startsWith("git fetch ")));
    assert.equal(plan.baseRef, "refs/dpf/integration/main");
  });

  it("can still opt into fetching the accepted base before local integration", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/local-ci-content-evidence",
      mode: "single-branch",
      siblingBranches: [],
      baseRef: "origin/main",
      fetchBase: true,
      hostPlatform: "linux",
    });

    assert.equal(plan.commands[0].join(" "), "node scripts/lib/git-fetch-shared-safe.mjs fetch");
    assert.equal(plan.commands[1].join(" "), "git checkout -B local-integration/feat-local-ci-content-evidence origin/main");
  });

  it("runs the sandbox freshness preflight after every merge and before any gate", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/x",
      mode: "sibling-set",
      siblingBranches: ["feat/y"],
      hostPlatform: "linux",
    });
    const commands = plan.commands.map((command) => command.join(" "));
    const preflightIndex = commands.findIndex((c) => c.includes("sandbox-freshness-preflight.mjs"));
    const evidencePlanIndex = commands.findIndex((c) => c.includes("ci-evidence-plan.mjs"));
    const lastMergeIndex = commands.map((c, i) => (c.startsWith("git merge") ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    const firstGateIndex = commands.findIndex((c) => c.includes("local-ci-vitest-runner.mjs"));
    assert.ok(evidencePlanIndex > lastMergeIndex);
    assert.ok(evidencePlanIndex < preflightIndex);
    assert.ok(preflightIndex > lastMergeIndex);
    assert.ok(preflightIndex < firstGateIndex);
  });

  it("writes the evidence plan beside governed local-CI metadata when requested", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/x",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
      evidencePlanOutput: "artifacts/dpf-ci-evidence-plan.json",
    });

    assert.ok(plan.commands.map((command) => command.join(" ")).includes(
      "node scripts/ci-evidence-plan.mjs --event local-ci --base origin/main --head HEAD --output artifacts/dpf-ci-evidence-plan.json",
    ));
  });

  it("runs only exact documentation evidence for an authoritative documentation lane", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "docs/gate-flow",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "win32",
      evidencePlan: {
        executionLane: "documentation",
        digest: "plan-digest",
      },
    });

    assert.deepEqual(plan.commands.map((command) => command.join(" ")), [
      "git checkout -B local-integration/docs-gate-flow origin/main",
      "git merge --no-ff --no-edit --signoff docs/gate-flow",
      "node scripts/ci-evidence-plan.mjs --event local-ci --base origin/main --head HEAD",
      "node scripts/gen-doc-index.mjs --check",
      "node scripts/check-doc-links.mjs",
      "node scripts/check-guards.mjs",
    ]);
    assert.equal(plan.executionLane, "documentation");
  });

  it("runs fast PR guard parity before the expensive test/build gates", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/x",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
    });
    const commands = plan.commands.map((command) => command.join(" "));
    const docIndexIndex = commands.indexOf("node scripts/gen-doc-index.mjs --check");
    const docsLinkIndex = commands.indexOf("node scripts/check-doc-links.mjs");
    const repoGuardIndex = commands.indexOf("node scripts/check-guards.mjs");
    const vitestIndex = commands.findIndex((c) => c.includes("local-ci-vitest-runner.mjs"));
    assert.ok(docIndexIndex > -1);
    assert.ok(docsLinkIndex > docIndexIndex);
    assert.ok(repoGuardIndex > docsLinkIndex);
    assert.ok(repoGuardIndex < vitestIndex);
  });

  it("fails fast on typecheck before spending the sandbox on exhaustive tests", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/x",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
      // These assert the LOCAL build path, now an explicit opt-in (BI-3A14308C).
      env: { DPF_LOCAL_CI_BUILD_STRATEGY: "local" },
    });
    const commands = plan.commands.map((command) => command.join(" "));
    const typecheckIndex = commands.indexOf(
      "env NODE_OPTIONS=--max-old-space-size=16384 node scripts/local-ci-typecheck-runner.mjs",
    );
    const vitestIndex = commands.findIndex((command) => command.includes("local-ci-vitest-runner.mjs"));
    const buildIndex = commands.findIndex((command) => command.includes("next build"));

    assert.ok(typecheckIndex > -1, "typecheck must remain in the local-CI plan");
    assert.ok(vitestIndex > -1, "exhaustive Vitest must remain in the local-CI plan");
    assert.ok(buildIndex > -1, "the production build must remain in the local-CI plan");
    assert.ok(typecheckIndex < vitestIndex, "typecheck must fail before exhaustive Vitest starts");
    assert.ok(vitestIndex < buildIndex, "exhaustive Vitest must still precede the production build");
  });

  it("adds sibling branches in order for concurrent development", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/build-studio-decision-skills-slice-1",
      mode: "sibling-set",
      siblingBranches: ["feat/environment-broker", "fix/build-studio-copy"],
    });

    assert.equal(plan.integrationBranch, "local-integration/feat-build-studio-decision-skills-slice-1");
    assert.ok(plan.commands.map((command) => command.join(" ")).includes(
      "git merge --no-ff --no-edit --signoff feat/environment-broker",
    ));
    assert.ok(plan.commands.map((command) => command.join(" ")).includes(
      "git merge --no-ff --no-edit --signoff fix/build-studio-copy",
    ));
  });

  it("uses a bounded Docker production build on Windows hosts", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/build-studio-decision-skills-slice-1",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "win32",
      // These assert the LOCAL build path, now an explicit opt-in (BI-3A14308C).
      env: { DPF_LOCAL_CI_BUILD_STRATEGY: "local" },
    });

    assert.ok(plan.commands.map((command) => command.join(" ")).includes(
      "node scripts/local-ci-bounded-build.mjs --tag dpf-local-integration-feat-build-studio-decision-skills-slice-1-build --slot-key slot-0 --candidate feat/build-studio-decision-skills-slice-1",
    ));
    assert.ok(!plan.commands.map((command) => command.join(" ")).join("\n").includes(
      "exec next build",
    ));
    assert.ok(plan.commands.map((command) => command.join(" ")).includes(
      "env NODE_OPTIONS=--max-old-space-size=16384 node scripts/local-ci-typecheck-runner.mjs",
    ));
  });

  it("resolves environment-prefixed commands without relying on a host env binary", () => {
    const invocation = resolveCommandInvocation(
      ["env", "NODE_OPTIONS=--max-old-space-size=16384", "pnpm", "--filter", "web", "typecheck"],
      { PATH: "test-path", NODE_OPTIONS: "--trace-warnings" },
    );

    assert.equal(invocation.command, "pnpm");
    assert.deepEqual(invocation.args, ["--filter", "web", "typecheck"]);
    assert.deepEqual(invocation.env, {
      PATH: "test-path",
      NODE_OPTIONS: "--max-old-space-size=16384",
    });
  });

  it("preserves plain commands and their base environment", () => {
    const baseEnv = { PATH: "test-path" };
    assert.deepEqual(resolveCommandInvocation(["pnpm", "test"], baseEnv), {
      command: "pnpm",
      args: ["test"],
      env: baseEnv,
    });
  });

  it("supports multiple, empty, and embedded-equals environment values", () => {
    assert.deepEqual(resolveCommandInvocation([
      "env",
      "EMPTY=",
      "TOKEN=left=right",
      "pnpm",
      "test",
    ], { PATH: "test-path" }), {
      command: "pnpm",
      args: ["test"],
      env: { PATH: "test-path", EMPTY: "", TOKEN: "left=right" },
    });
  });

  it("rejects missing executables and malformed environment assignments", () => {
    assert.throws(
      () => resolveCommandInvocation(["env", "NODE_OPTIONS=--trace-warnings"]),
      /missing an executable/,
    );
    assert.throws(
      () => resolveCommandInvocation(["env", "1BAD=value", "pnpm", "test"]),
      /invalid environment assignment/,
    );
  });

  it("reports secret-safe child-process failure diagnostics", () => {
    assert.deepEqual(createCommandFailureDiagnostics({
      invocation: {
        command: "pnpm",
        args: ["--token", "sensitive", "--filter", "web", "exec", "vitest", "run"],
      },
      result: {
        status: 1,
        signal: null,
        error: null,
      },
      elapsedMs: 1180,
    }), {
      command: "pnpm",
      args: ["--token", "[REDACTED]", "--filter", "web", "exec", "vitest", "run"],
      elapsedMs: 1180,
      status: 1,
      signal: null,
      // BI-1669E08A: the diagnostics now say whether the host could START the
      // command. An exit 1 from a command that ran is a verdict, so: false.
      hostLaunchFailure: false,
      error: null,
    });
  });
});

describe("executeLocalIntegrationPlan", () => {
  it("does not start a later phase until its fresh admission check clears", async () => {
    const commands = [["node", "setup.mjs"], ["node", "test.mjs"], ["node", "build.mjs"]];
    const launched = [];
    let release;
    let checkStarted;
    const waiting = new Promise(resolve => { checkStarted = resolve; });
    const pending = executeLocalIntegrationPlan({ commands }, {
      beforeCommand: async ([, script]) => {
        if (script === "test.mjs") {
          await new Promise(resolve => { release = resolve; checkStarted(); });
        }
        return script === "build.mjs" ? 84 : 0;
      },
      spawnSyncImpl: (_bin, args) => { launched.push(args[0]); return { status: 0 }; },
      log: () => {},
    });
    // Racing the completion makes an executor which ignores the check fail
    // rather than hanging this test on a promise that can never settle.
    await Promise.race([pending, waiting]);
    assert.deepEqual(launched, ["setup.mjs"]);
    release();
    const result = await pending;
    assert.deepEqual(launched, ["setup.mjs", "test.mjs"]);
    assert.equal(result.status, 84, "reservation deadline is not a product verdict");
    assert.equal(result.completedCommandCount, 2);
    assert.equal(result.failedCommand, null, "a blocked phase did not fail");
  });
  it("keeps spaced Windows path arguments out of shell-string parsing", async () => {
    const calls = [];
    const output = "C:\\Users\\Mark Bodman\\repo\\dpf-ci-evidence-plan.json";
    const result = await executeLocalIntegrationPlan({
      commands: [["node", "scripts/ci-evidence-plan.mjs", "--output", output]],
    }, {
      baseEnv: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      platform: "win32",
      log: () => {},
      error: () => {},
      spawnSyncImpl(command, args, options) {
        calls.push({ command, args, options });
        return { status: 0, signal: null };
      },
    });

    assert.equal(result.status, 0);
    assert.equal(calls[0].command, "node");
    assert.deepEqual(calls[0].args, ["scripts/ci-evidence-plan.mjs", "--output", output]);
    assert.equal(calls[0].options.shell, false);
  });

  it("does not launch exhaustive tests or a production build after typecheck fails", async () => {
    const launched = [];
    const errors = [];
    const plan = createLocalIntegrationPlan({
      candidateBranch: "fix/controlled-typecheck-red",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "win32",
    });

    const result = await executeLocalIntegrationPlan(plan, {
      baseEnv: {},
      platform: "win32",
      now: () => 100,
      log: () => {},
      error: (message) => errors.push(message),
      spawnSyncImpl(command, args) {
        launched.push([command, ...args]);
        return {
          status: command === "node" && args.includes("scripts/local-ci-typecheck-runner.mjs") ? 2 : 0,
          signal: null,
        };
      },
    });

    assert.equal(result.status, 2);
    assert.deepEqual(
      launched.at(-1),
      ["node", "scripts/local-ci-typecheck-runner.mjs"],
      "typecheck must be the terminal launched command",
    );
    assert.equal(
      launched.some((command) => command.includes("vitest")),
      false,
      "Vitest must not launch after a red typecheck",
    );
    assert.equal(
      launched.some((command) => command[0] === "docker" || command.includes("next")),
      false,
      "the production build must not launch after a red typecheck",
    );
    assert.match(errors.join("\n"), /command-failure/);
  });
});

describe("createLocalIntegrationPlan migrate-deploy opt-in (BI-157DC9B2)", () => {
  it("inserts prisma migrate deploy after freshness and before vitest when includeMigrateDeploy is set", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/x",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
      includeMigrateDeploy: true,
    });
    const commands = plan.commands.map((command) => command.join(" "));
    const migrateIndex = commands.indexOf("pnpm --filter @dpf/db exec prisma migrate deploy");
    const freshnessIndex = commands.findIndex((c) => c.includes("sandbox-freshness-preflight.mjs"));
    const vitestIndex = commands.findIndex((c) => c.includes("local-ci-vitest-runner.mjs"));
    assert.ok(migrateIndex > freshnessIndex, "migrate deploy must run after deps convergence");
    assert.ok(migrateIndex < vitestIndex, "migrate deploy must run before the suite");
  });

  it("omits migrate deploy by default (no DB resolved)", () => {
    const plan = createLocalIntegrationPlan({
      candidateBranch: "feat/x",
      mode: "single-branch",
      siblingBranches: [],
      hostPlatform: "linux",
    });
    assert.ok(!plan.commands.map((command) => command.join(" ")).some((c) => c.includes("migrate deploy")));
  });
});

describe("resolveGitRevision", () => {
  it("passes revision expressions directly to Git without a Windows shell", () => {
    const calls = [];
    const revision = resolveGitRevision("HEAD^{tree}", {
      spawnSyncImpl(command, args, options) {
        calls.push({ command, args, options });
        return { status: 0, stdout: "tree-sha\n", stderr: "" };
      },
    });

    assert.equal(revision, "tree-sha");
    assert.equal(calls[0].command, "git");
    assert.deepEqual(calls[0].args, ["rev-parse", "--verify", "HEAD^{tree}"]);
    assert.equal(calls[0].options.shell, false);
  });

  it("reports the rejected revision when Git fails", () => {
    assert.throws(() => resolveGitRevision("missing", {
      spawnSyncImpl: () => ({ status: 128, stdout: "", stderr: "fatal: bad revision\n" }),
    }), /failed to resolve missing: fatal: bad revision/);
  });
});

// BI-1669E08A, second half. 0xC0000142 (3221225794) is STATUS_DLL_INIT_FAILED:
// Windows could not START the process. Nothing ran, so nothing was graded — but
// the runner passed the code straight through as a command failure, the gate
// recorded `failed`, and a real PASS for that tree was superseded by it.
// Observed 2026-09-10 on chore/retired-substrate-sweep: the git merge step died
// 7 ms in with exactly this code.
//
// The runner already has this concept — classifyTypecheckResult calls
// status null/-1/4294967295 "runner-termination" — it just never covered the
// launch failure, and never reached the integration plan's own commands.
describe("host launch failure is not a verdict (BI-1669E08A)", () => {
it("a Windows process-initialisation failure is a launch failure, not a verdict", () => {
  assert.equal(isHostProcessLaunchFailure(3221225794), true, "0xC0000142 STATUS_DLL_INIT_FAILED");
  assert.equal(isHostProcessLaunchFailure(4294967295), true, "the wrapper-terminated sentinel");
  assert.equal(isHostProcessLaunchFailure(null), true, "a killed spawn reports no status");
  assert.equal(isHostProcessLaunchFailure(-1), true);
});

it("an ordinary non-zero status stays a verdict about the diff", () => {
  for (const status of [1, 2, 86, 87, 130, 143]) {
    assert.equal(isHostProcessLaunchFailure(status), false, String(status));
  }
  assert.equal(isHostProcessLaunchFailure(0), false);
});

it("a command that could not be started reports infrastructure death, not its raw code", async () => {
  const plan = { commands: [["git", "merge", "--no-ff", "--no-edit", "--signoff", "candidate"]] };
  const errors = [];
  const outcome = await executeLocalIntegrationPlan(plan, {
    spawnSyncImpl: () => ({ status: 3221225794, signal: null }),
    baseEnv: {},
    platform: "win32",
    now: () => 0,
    log: () => {},
    error: (line) => errors.push(line),
  });

  // EXIT_CHILD_SIGNAL_DEATH is what classifyGateOutcome already reads as
  // "infrastructure evidence, NOT a product build failure". Passing 3221225794
  // through instead is what let a launch failure outrank a real pass.
  assert.equal(outcome.status, 87);
  assert.equal(outcome.diagnostics.status, 3221225794, "the raw code stays in the diagnostics");
  assert.equal(outcome.diagnostics.hostLaunchFailure, true);
  assert.match(errors.join("\n"), /command-failure/);
});

it("a genuine command failure still reports its own status", async () => {
  const plan = { commands: [["pnpm", "test"]] };
  const outcome = await executeLocalIntegrationPlan(plan, {
    spawnSyncImpl: () => ({ status: 1, signal: null }),
    baseEnv: {},
    platform: "linux",
    now: () => 0,
    log: () => {},
    error: () => {},
  });
  assert.equal(outcome.status, 1);
  assert.equal(outcome.diagnostics.hostLaunchFailure, false);
});
});

// BI-27D3DCCD. A STAGE that ran and says it reached no verdict is infrastructure
// evidence, exactly like a command the host could not start. The typecheck
// runner has always exited 86 when its compiler was terminated; nothing read it,
// so the gate recorded a product failure about a diff it never finished reading.
describe("a stage reporting itself inconclusive is not a verdict (BI-27D3DCCD)", () => {
  function runOne(status) {
    return executeLocalIntegrationPlan({ commands: [["node", "scripts/local-ci-typecheck-runner.mjs"]] }, {
      baseEnv: {},
      platform: "win32",
      spawnSyncImpl: () => ({ status, signal: null, error: null }),
      now: () => 0,
      log: () => {},
      error: () => {},
    });
  }

  it("maps the stage's inconclusive code onto the gate's infrastructure code", async () => {
    // 87 is EXIT_CHILD_SIGNAL_DEATH, the code classifyGateOutcome already reads
    // as infrastructure evidence rather than a verdict about the diff.
    assert.equal((await runOne(EXIT_STAGE_INCONCLUSIVE)).status, 87);
  });

  it("leaves an ordinary failure alone, so a real type error still fails the gate", async () => {
    assert.equal((await runOne(2)).status, 2);
    assert.equal((await runOne(1)).status, 1);
  });

  it("does NOT touch 86, which is the vitest runner's own termination code", async () => {
    // Both runners are commands in this plan. 86 is EXIT_VITEST_RUNNER_TERMINATION,
    // which classifyGateOutcome deliberately classifies as `failed` with its own
    // summary about inspecting the attempt diagnostics. A rule keyed on 86 here
    // would silently move that decision.
    assert.equal((await runOne(86)).status, 86);
  });

  it("still names the command that ended the run, so the log is not weaker", async () => {
    const result = await runOne(EXIT_STAGE_INCONCLUSIVE);
    assert.deepEqual(result.failedCommand, ["node", "scripts/local-ci-typecheck-runner.mjs"]);
    assert.equal(result.completedCommandCount, 0);
  });
});

describe("production build delegated to the merge queue (BI-3A14308C)", () => {
  const base = {
    candidateBranch: "fix/example",
    siblingBranches: [],
    mode: "single-branch",
  };

  it("is the default on every host: the plan ends at vitest and builds nothing", () => {
    for (const hostPlatform of ["win32", "linux", "darwin"]) {
      const plan = createLocalIntegrationPlan({ ...base, hostPlatform, env: {} });
      assert.equal(plan.buildStrategy, DELEGATED_BUILD_STRATEGY);
      const flat = plan.commands.map((command) => command.join(" "));
      assert.ok(flat.some((command) => command.includes("local-ci-vitest-runner.mjs")));
      assert.ok(!flat.some((command) => command.includes("local-ci-bounded-build.mjs")), hostPlatform);
      assert.ok(!flat.some((command) => / next build$/.test(command)), hostPlatform);
      assert.match(plan.commands.at(-1).join(" "), /local-ci-vitest-runner\.mjs/);
    }
  });

  it("builds locally only when the operator asks", () => {
    assert.equal(defaultBuildStrategy("win32", { DPF_LOCAL_CI_BUILD_STRATEGY: "local" }), "docker-build");
    assert.equal(defaultBuildStrategy("linux", { DPF_LOCAL_CI_BUILD_STRATEGY: "local" }), "host-next");
    assert.equal(defaultBuildStrategy("linux", { DPF_LOCAL_CI_BUILD_STRATEGY: "docker-build" }), "docker-build");
    assert.equal(defaultBuildStrategy("win32", { DPF_LOCAL_CI_BUILD_STRATEGY: "nonsense" }), DELEGATED_BUILD_STRATEGY);
    assert.equal(localBuildStrategy("win32"), "docker-build");
  });

  it("names the merge queue as the build owner instead of inventing an artifact", () => {
    const artifact = createProductionArtifactIdentity({ buildStrategy: DELEGATED_BUILD_STRATEGY, integrationTreeSha: "abc" });
    assert.equal(artifact.kind, "delegated");
    assert.equal(artifact.identity, DELEGATED_BUILD_STRATEGY);
    assert.ok(buildIsDelegated(DELEGATED_BUILD_STRATEGY));
    assert.ok(!buildIsDelegated("docker-build"));
  });

  it("never reuses a verdict across delegated and local runs", () => {
    const delegated = createToolchainFingerprint({ buildStrategy: DELEGATED_BUILD_STRATEGY });
    const local = createToolchainFingerprint({ buildStrategy: "docker-build" });
    assert.notEqual(delegated.toolchainFingerprint, local.toolchainFingerprint);
  });
});

// BI-FCC1DCB2. A candidate that does not merge cleanly onto origin/main used to
// leave this runner with git's raw exit 1. The wrapper read that as a product
// failure, demanded a completion checkpoint the stopped run could not have, and
// rewrote it to `blocked_control_plane_starvation`, so authors retried for
// hours a gate that only needed them to merge main. These cases use a REAL git
// repository, because the contract is what git does on a conflict.
describe("a candidate that conflicts with the base is a typed merge-conflict verdict (BI-FCC1DCB2)", () => {
  const GIT_ISOLATION = [
    "-c", "core.hooksPath=/dev/null",
    "-c", "user.email=gate@test.invalid",
    "-c", "user.name=gate-test",
    "-c", "commit.gpgsign=false",
  ];

  function git(cwd, ...args) {
    const result = spawnSync("git", [...GIT_ISOLATION, ...args], { cwd, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout.trim();
  }

  /** main and topic both edit f.txt and g.json; topic also adds clean.txt. */
  function conflictingRepo() {
    const dir = mkdtempSync(join(tmpdir(), "dpf-merge-conflict-"));
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "f.txt"), "a\n");
    writeFileSync(join(dir, "g.json"), "{\"v\":0}\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
    git(dir, "checkout", "-qb", "topic");
    writeFileSync(join(dir, "f.txt"), "topic\n");
    writeFileSync(join(dir, "g.json"), "{\"v\":1}\n");
    writeFileSync(join(dir, "clean.txt"), "clean\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "topic");
    const topicSha = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "f.txt"), "main\n");
    writeFileSync(join(dir, "g.json"), "{\"v\":2}\n");
    git(dir, "commit", "-qam", "main moved");
    git(dir, "checkout", "-qB", "local-integration/slot-0/topic", "main");
    return { dir, topicSha };
  }

  async function runIn(dir, plan) {
    const errors = [];
    const outcome = await executeLocalIntegrationPlan(plan, {
      baseEnv: process.env,
      platform: process.platform,
      now: () => 0,
      log: () => {},
      error: (line) => errors.push(line),
      spawnSyncImpl: (command, args, options) => spawnSync(
        command,
        command === "git" ? [...GIT_ISOLATION, ...args] : args,
        { ...options, cwd: dir, stdio: options?.stdio === "inherit" ? "ignore" : options?.stdio },
      ),
    });
    return { outcome, errors };
  }

  it("exits the merge-conflict code and names every conflicting path", async () => {
    const { dir, topicSha } = conflictingRepo();
    try {
      const { outcome, errors } = await runIn(dir, {
        baseRef: "origin/main",
        commands: [
          ["git", "merge", "--no-ff", "--no-edit", "--signoff", topicSha],
          ["node", "-e", "process.exit(0)"],
        ],
      });

      assert.equal(outcome.status, EXIT_CANDIDATE_MERGE_CONFLICT);
      assert.deepEqual(outcome.mergeConflict, {
        mergedRef: topicSha,
        baseRef: "origin/main",
        paths: ["f.txt", "g.json"],
      });
      assert.equal(outcome.completedCommandCount, 0, "nothing after the merge runs");
      assert.match(errors.join("\n"), /merge-conflict/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("CLI coverage diffs the pinned SHA while conflict and payload keep the readable base ref", (t) => {
    const { dir, topicSha } = conflictingRepo();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    git(dir, "config", "user.email", "gate@test.invalid");
    git(dir, "config", "user.name", "gate-test");
    git(dir, "config", "core.hooksPath", join(dir, "no-hooks"));
    git(dir, "config", "commit.gpgsign", "false");
    const accepted = git(dir, "rev-parse", "main");
    git(dir, "switch", "main");
    writeFileSync(join(dir, "later.txt"), "not in the admitted base\n");
    git(dir, "add", "later.txt");
    git(dir, "commit", "-qm", "base ref advanced after admission");
    const moved = git(dir, "rev-parse", "HEAD");
    assert.notEqual(moved, accepted);
    git(dir, "update-ref", "refs/remotes/origin/main", moved);
    git(dir, "switch", "local-integration/slot-0/topic");
    const trace = join(dir, "git-trace.jsonl");
    const metadata = join(dir, "gate-metadata.json");
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("../local-integration-ci.mjs", import.meta.url)),
      "--candidate", "topic", "--candidate-sha", topicSha,
      "--base-ref", "origin/main", "--base-sha", accepted,
      "--build-strategy", "merge-queue", "--metadata-out", metadata,
    ], {
      cwd: dir, encoding: "utf8", env: {
        ...process.env,
        GIT_TRACE2_EVENT: trace,
        GIT_NO_LAZY_FETCH: "1",
        ...(process.platform === "win32" ? {} : { DPF2_CI_SLOT_LOCK: join(dir, "no-reservation") }),
      },
    });
    assert.equal(result.status, EXIT_CANDIDATE_MERGE_CONFLICT, result.stdout + result.stderr);
    const payload = JSON.parse(readFileSync(metadata, "utf8"));
    assert.equal(payload.baseRef, "origin/main");
    assert.equal(payload.baseSha, accepted);
    assert.equal(payload.execution.mergeConflict.baseRef, "origin/main");
    const coverageDiffs = readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse)
      .filter((entry) => entry.event === "start" && entry.argv.includes("--name-only")
        && entry.argv.some((arg) => arg.endsWith("...HEAD")))
      .map((entry) => entry.argv.at(-1));
    assert.deepEqual(coverageDiffs, [`${accepted}...HEAD`], result.stdout + result.stderr);
    assert.equal(payload.integrationCommitSha, accepted);
  });

  it("leaves the scratch workspace out of the half-merged state", async () => {
    const { dir, topicSha } = conflictingRepo();
    try {
      await runIn(dir, { baseRef: "origin/main", commands: [["git", "merge", "--no-ff", "--no-edit", "--signoff", topicSha]] });
      const mergeHead = spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: dir, encoding: "utf8" });
      assert.notEqual(mergeHead.status, 0, "MERGE_HEAD must not survive the conflict");
      assert.equal(git(dir, "status", "--porcelain"), "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a git merge that fails WITHOUT unmerged paths keeps git's own status", async () => {
    const { dir } = conflictingRepo();
    try {
      const { outcome } = await runIn(dir, {
        baseRef: "origin/main",
        commands: [["git", "merge", "--no-ff", "--no-edit", "--signoff", "no-such-ref"]],
      });
      assert.notEqual(outcome.status, 0);
      assert.notEqual(outcome.status, EXIT_CANDIDATE_MERGE_CONFLICT);
      assert.equal(outcome.mergeConflict ?? null, null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
