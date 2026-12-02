import { projectVitestCoverage, resolveVitestExhaustiveReason } from "./local-ci-vitest-selection.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolveHostCommandInvocation } from "./host-command-invocation.mjs";
import { GATE_EXIT } from "./gate-exit-classification.mjs";
import { EXIT_CANDIDATE_MERGE_CONFLICT, EXIT_CHILD_SIGNAL_DEATH, missingGitObjectIds, sourceObjectPreview } from "./sandbox-freshness.mjs";

/**
 * The exit code a local-CI STAGE uses to say it ran but reached no verdict
 * (BI-27D3DCCD). Distinct from EXIT_CHILD_SIGNAL_DEATH, which says the host
 * could not start or keep a process at all: this one is a stage reporting on
 * itself. Both mean the same thing to the gate — infrastructure evidence, not a
 * judgement about the diff — so this is mapped onto that code here.
 *
 * Declared by scripts/local-ci-typecheck-runner.mjs as TSC_TERMINATED_EXIT_CODE.
 *
 * NOT 86: that is EXIT_VITEST_RUNNER_TERMINATION, which classifyGateOutcome
 * deliberately classifies as `failed` with its own summary. The vitest runner
 * and the typecheck runner are both commands in this plan, so a rule keyed on
 * 86 would move a decision somebody else made on purpose.
 */
export const EXIT_STAGE_INCONCLUSIVE = 88;

export function integrationBranchName(candidateBranch, slotKey = "") {
  const prefix = slotKey ? `local-integration/${slotKey}` : "local-integration";
  return `${prefix}/${
    candidateBranch
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
  }`;
}

/**
 * BI-3A14308C (WWMD DI-ED547297DC9F, AGENTS.md section 4: "the heavy build runs
 * once, in the cloud"). The merge queue's required `pnpm --filter web build`
 * job is the binding production-build evidence (.github/workflows/ci.yml), so
 * the local gate delegates that build by default. It no longer reserves
 * 14+ GiB of builder memory before typecheck and vitest can start, on hosts
 * where that reserve closed the pool for every session.
 */
export const DELEGATED_BUILD_STRATEGY = "merge-queue";

/** The strategy a gate uses when it DOES build locally, per host. */
export function localBuildStrategy(hostPlatform = process.platform) {
  return hostPlatform === "win32" ? "docker-build" : "host-next";
}

/**
 * The build strategy for this gate. Delegated to the merge queue unless the
 * operator asks for a local build with DPF_LOCAL_CI_BUILD_STRATEGY: `local`
 * (the host's local strategy), `docker-build` or `host-next`. The strategy is
 * part of the toolchain fingerprint, so a delegated run never reuses a verdict
 * minted by a run that built, or the reverse.
 */
export function defaultBuildStrategy(hostPlatform = process.platform, env = process.env) {
  const requested = env?.DPF_LOCAL_CI_BUILD_STRATEGY;
  if (requested === "local") return localBuildStrategy(hostPlatform);
  if (requested === "docker-build" || requested === "host-next") return requested;
  return DELEGATED_BUILD_STRATEGY;
}

/** Whether a strategy builds nothing locally (the merge queue owns the build). */
export function buildIsDelegated(buildStrategy) {
  return buildStrategy === DELEGATED_BUILD_STRATEGY;
}

export function dockerBuildTag(candidateBranch, slotKey = "") {
  return `dpf-${integrationBranchName(candidateBranch, slotKey).replace(/\//g, "-")}-build`;
}

// V8 heap headroom for the host-next production build (BI-B5011ACE). With the
// node 24 default heap, the Next build worker intermittently dies with SIGABRT
// during the TypeScript phase — an exit that is indistinguishable from a red
// product build, so it poisons gate evidence exactly like sandbox staleness
// did (and the freshness gate correctly stays green, so nothing else catches
// it). Re-verified 2026-08-01 after the stock coverage routes landed: 12 GiB
// still aborts during the Next TypeScript phase; 16 GiB completes cleanly.
export const HOST_BUILD_NODE_OPTIONS = "NODE_OPTIONS=--max-old-space-size=16384";
export const HOST_BUILD_NODE_ENV = "NODE_ENV=production";

// Node 26 exposes experimental host localStorage/sessionStorage accessors even
// when no backing file is configured. Those undefined host values shadow the
// web storage that jsdom installs in Vitest fork workers. Disable only Node's
// host implementation at process start so jsdom remains the environment owner.
export const HOST_TEST_NODE_OPTIONS = "NODE_OPTIONS=--no-experimental-webstorage";
export const HOST_TEST_INITIAL_WORKERS = "4";
export const HOST_TEST_RETRY_WORKERS = "2";

export function resolveLocalCiTestProfile(env = process.env) {
  const requested = env?.DPF_LOCAL_CI_TEST_WORKERS;
  if (requested !== undefined && !/^[1-4]$/.test(requested)) {
    throw new Error("DPF_LOCAL_CI_TEST_WORKERS must be an integer from 1 to 4");
  }
  const initialWorkers = Number(requested ?? HOST_TEST_INITIAL_WORKERS);
  const exhaustiveReason = resolveVitestExhaustiveReason(env);
  return { initialWorkers, retryWorkers: Math.min(Number(HOST_TEST_RETRY_WORKERS), initialWorkers),
    ...(exhaustiveReason ? { exhaustiveReason } : {}) };
}

export function resolveCommandInvocation(command, baseEnv = process.env) {
  if (command[0] !== "env") {
    return { command: command[0], args: command.slice(1), env: baseEnv };
  }

  const env = { ...baseEnv };
  let commandIndex = 1;
  while (commandIndex < command.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(command[commandIndex])) {
    const assignment = command[commandIndex];
    const separator = assignment.indexOf("=");
    env[assignment.slice(0, separator)] = assignment.slice(separator + 1);
    commandIndex += 1;
  }
  if (commandIndex < command.length && command[commandIndex].includes("=")) {
    throw new Error(`invalid environment assignment in local-CI command: ${command[commandIndex]}`);
  }
  if (commandIndex >= command.length) {
    throw new Error("environment-prefixed local-CI command is missing an executable");
  }
  return {
    command: command[commandIndex],
    args: command.slice(commandIndex + 1),
    env,
  };
}

const SENSITIVE_COMMAND_ARG = /(?:token|secret|password|authorization|api[-_]?key|database[-_]?url)/i;

function redactCommandArgs(args) {
  let redactNext = false;
  return args.map((arg) => {
    if (redactNext) {
      redactNext = false;
      return "[REDACTED]";
    }
    const separator = arg.indexOf("=");
    if (separator > 0 && SENSITIVE_COMMAND_ARG.test(arg.slice(0, separator))) {
      return `${arg.slice(0, separator)}=[REDACTED]`;
    }
    if (arg.startsWith("-") && SENSITIVE_COMMAND_ARG.test(arg)) {
      redactNext = true;
    }
    return arg;
  });
}

/**
 * BI-1669E08A. Did the HOST fail to start the process, rather than the process
 * failing?
 *
 * `0xC0000142` (3221225794, STATUS_DLL_INIT_FAILED) is Windows reporting that
 * process initialisation never completed. Nothing ran, so nothing was graded —
 * yet the raw code used to travel out of here as an ordinary command failure,
 * the gate recorded `failed`, and that superseded a real PASS for the same tree
 * (observed 2026-09-10: the `git merge` step died 7 ms in with exactly this
 * code). A gate that could not run is not a verdict.
 *
 * The runner already held this concept — `classifyTypecheckResult` calls status
 * null/-1/4294967295 `runner-termination` — but it never covered the launch
 * failure, and never reached the integration plan's own commands. Kept as one
 * exported predicate so the two lanes cannot drift apart the way BI-C59AC8AF's
 * four copies of a status set did.
 */
export function isHostProcessLaunchFailure(status) {
  return status === null
    || status === undefined
    || status === -1
    || status === 4294967295 // the wrapper-terminated sentinel
    || status === 3221225794; // 0xC0000142 STATUS_DLL_INIT_FAILED
}

export function createCommandFailureDiagnostics({ invocation, result, elapsedMs }) {
  const error = result.error
    ? {
        name: result.error.name ?? "Error",
        code: result.error.code ?? null,
        message: result.error.message ?? String(result.error),
      }
    : null;
  return {
    command: invocation.command,
    args: redactCommandArgs(invocation.args),
    elapsedMs,
    // The RAW code is kept here on purpose: the diagnostics are the record of
    // what the host actually said, even when the status we return is reclassified.
    status: result.status ?? null,
    signal: result.signal ?? null,
    hostLaunchFailure: isHostProcessLaunchFailure(result.status),
    error,
  };
}

function isGitMergeCommand(command) {
  return command[0] === "git" && command[1] === "merge";
}

/**
 * BI-FCC1DCB2. After a `git merge` exits non-zero, ask git which paths it left
 * unmerged. An empty answer means the merge failed for another reason (an
 * unknown ref, a dirty tree), and the caller keeps git's own status. The probe
 * reads git's index state, never its prose, so a changed message cannot turn a
 * conflict back into a product failure.
 */
export function readUnmergedPaths({ spawnSyncImpl = spawnSync, env } = {}) {
  const result = spawnSyncImpl("git", ["diff", "--name-only", "--diff-filter=U", "-z"], {
    encoding: "utf8",
    shell: false,
    env,
  });
  if (result?.status !== 0 || typeof result.stdout !== "string") return [];
  return [...new Set(result.stdout.split("\0").filter(Boolean))].sort();
}

/**
 * The merge conflict a metadata record carries, only when that record describes
 * the run asking (BI-FCC1DCB2). The lease separates two runs on one commit;
 * the candidate SHA is the fallback when either side predates the lease stamp.
 * A previous run's paths are worse than none: they would send the author to
 * resolve files that no longer conflict.
 */
export function metadataMergeConflictForRun(metadata, { leaseId = "", sha = "" } = {}) {
  const conflict = metadata?.execution?.mergeConflict;
  if (!conflict || !Array.isArray(conflict.paths)) return null;
  const runLease = String(metadata.runLeaseId || "");
  if (leaseId && runLease) return runLease === leaseId ? conflict : null;
  const candidateSha = String(metadata.candidateSha || "");
  if (sha && candidateSha && candidateSha !== sha) return null;
  return conflict;
}

export async function executeLocalIntegrationPlan(plan, {
  beforeCommand,
  spawnSyncImpl = spawnSync,
  baseEnv = process.env,
  platform = process.platform,
  now = Date.now,
  log = console.log,
  error = console.error,
} = {}) {
  let completedCommandCount = 0;
  for (const command of plan.commands) {
    const blocked = await beforeCommand?.(command);
    if (blocked) return { status: blocked, completedCommandCount, failedCommand: null, diagnostics: null };
    log(`[local-integration-ci] ${command.join(" ")}`);
    const logicalInvocation = resolveCommandInvocation(command, baseEnv);
    const hostInvocation = resolveHostCommandInvocation(
      logicalInvocation.command,
      logicalInvocation.args,
      { platform, env: logicalInvocation.env },
    );
    const invocation = {
      ...logicalInvocation,
      ...hostInvocation,
    };
    const sourceCommand = command[0] === "git" && ["checkout", "merge"].includes(command[1]);
    const commandStartedAt = now();
    const result = spawnSyncImpl(invocation.command, invocation.args, {
      stdio: sourceCommand ? ["inherit", "inherit", "pipe"] : "inherit",
      ...(sourceCommand ? { encoding: "utf8" } : {}),
      shell: false,
      env: invocation.env,
    });
    if (sourceCommand && result.stderr) error(result.stderr.trimEnd());
    if (result.status !== 0) {
      const diagnostics = createCommandFailureDiagnostics({
        invocation,
        result,
        elapsedMs: now() - commandStartedAt,
      });
      error(`[local-integration-ci] command-failure ${JSON.stringify(diagnostics)}`);
      const missing = sourceCommand && result.status === 128 ? missingGitObjectIds(result.stderr) : [];
      if (missing.length) {
        error(`local-ci-source-objects-missing: ${sourceObjectPreview(missing).missingObjectIds.join(" ")}`);
        return {
          status: GATE_EXIT.SOURCE_OBJECTS_MISSING,
          completedCommandCount,
          failedCommand: [...command],
          diagnostics,
          sourcePreflight: { kind: "local-ci-source-objects-missing", missingObjectIds: missing },
        };
      }
      // BI-FCC1DCB2: a merge that stopped on conflicts is a verdict about the
      // branch, with a remedy the author owns. Name the paths, put the scratch
      // workspace back on the base, and exit the code that says so.
      const unmergedPaths = !diagnostics.hostLaunchFailure && isGitMergeCommand(command)
        ? readUnmergedPaths({ spawnSyncImpl, env: invocation.env })
        : [];
      if (unmergedPaths.length > 0) {
        spawnSyncImpl("git", ["merge", "--abort"], { stdio: "ignore", shell: false, env: invocation.env });
        const mergeConflict = {
          mergedRef: command.at(-1),
          baseRef: plan.baseRef ?? "origin/main",
          paths: unmergedPaths,
        };
        error(`[local-integration-ci] merge-conflict ${JSON.stringify(mergeConflict)}`);
        return {
          status: EXIT_CANDIDATE_MERGE_CONFLICT,
          completedCommandCount,
          failedCommand: [...command],
          diagnostics,
          mergeConflict,
        };
      }
      return {
        // BI-1669E08A: a host that could not START the command graded nothing.
        // EXIT_CHILD_SIGNAL_DEATH is the code classifyGateOutcome already reads
        // as infrastructure evidence rather than a product build failure, so the
        // run is recorded inconclusive and the prior verdict stands.
        //
        // BI-27D3DCCD: the same is true of a stage that RAN and says it reached
        // no verdict. local-ci-typecheck-runner.mjs has always exited
        // EXIT_STAGE_INCONCLUSIVE when its compiler was terminated, but nothing
        // here read it, so the stage's honest "I was killed" was recorded as a
        // product failure about the author's diff. Observed 2026-09-12: two gate
        // attempts failed on a branch containing no TypeScript, with both
        // typecheck programs printing success and zero diagnostics emitted.
        status: diagnostics.hostLaunchFailure || result.status === EXIT_STAGE_INCONCLUSIVE
          ? EXIT_CHILD_SIGNAL_DEATH
          : (result.status ?? 1),
        completedCommandCount,
        failedCommand: [...command],
        diagnostics,
      };
    }
    completedCommandCount += 1;
  }
  return {
    status: 0,
    completedCommandCount,
    failedCommand: null,
    diagnostics: null,
  };
}

export function resolveGitRevision(ref, { spawnSyncImpl = spawnSync, cwd } = {}) {
  const result = spawnSyncImpl("git", ["rev-parse", "--verify", ref], {
    cwd,
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`failed to resolve ${ref}: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function stableJson(value) {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function createToolchainFingerprint(input) {
  const toolchain = {
    buildStrategy: input.buildStrategy ?? "unknown",
    nodeVersion: input.nodeVersion ?? "unknown",
    pnpmVersion: input.pnpmVersion ?? "unknown",
    gitVersion: input.gitVersion ?? "unknown",
    platform: input.platform ?? "unknown",
    arch: input.arch ?? "unknown",
    lockfileSha256: input.lockfileSha256 ?? "unknown",
    nodeEnv: input.nodeEnv ?? "",
    nodeOptions: input.nodeOptions ?? "",
    testNodeOptions: input.testNodeOptions ?? "",
  };
  if (input.testProfile && (input.testProfile.initialWorkers !== Number(HOST_TEST_INITIAL_WORKERS) || input.testProfile.exhaustiveReason)) {
    toolchain.testProfile = input.testProfile;
  }
  return {
    toolchain,
    toolchainFingerprint: createHash("sha256").update(stableJson(toolchain)).digest("hex"),
  };
}

export function createProductionArtifactIdentity(input) {
  if (buildIsDelegated(input.buildStrategy)) {
    // Nothing was built here. Name who owns the build rather than inventing
    // an artifact, so no reader mistakes a delegated run for a local build.
    return {
      kind: "delegated",
      integrationTreeSha: input.integrationTreeSha,
      identity: DELEGATED_BUILD_STRATEGY,
      locator: ".github/workflows/ci.yml (merge_group production build)",
    };
  }
  if (input.buildStrategy === "docker-build") {
    return {
      kind: "docker-image",
      integrationTreeSha: input.integrationTreeSha,
      identity: input.dockerImageId || "unresolved",
      locator: input.dockerImageTag || "unresolved",
    };
  }
  return {
    kind: "next-build",
    integrationTreeSha: input.integrationTreeSha,
    identity: input.nextBuildId || "unresolved",
    locator: "apps/web/.next",
  };
}

function commandOutput(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) return "unavailable";
  return (result.stdout || result.stderr).trim();
}

function fileSha256(path) {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return "unavailable";
  }
}

export function collectToolchainFingerprint({ buildStrategy, cwd = process.cwd(), env = process.env } = {}) {
  const testProfile = resolveLocalCiTestProfile(env);
  return createToolchainFingerprint({
    testProfile,
    buildStrategy,
    nodeVersion: process.version,
    pnpmVersion: commandOutput("pnpm", ["--version"]),
    gitVersion: commandOutput("git", ["--version"]),
    platform: process.platform,
    arch: process.arch,
    lockfileSha256: fileSha256(`${cwd}/pnpm-lock.yaml`),
    nodeEnv: HOST_BUILD_NODE_ENV,
    nodeOptions: HOST_BUILD_NODE_OPTIONS,
    testNodeOptions: HOST_TEST_NODE_OPTIONS,
  });
}

export function createLocalIntegrationPlan(input) {
  const testProfile = resolveLocalCiTestProfile(input.env ?? process.env);
  const branch = integrationBranchName(input.candidateBranch, input.slotKey);
  const baseRef = input.baseRef ?? "origin/main";
  const acceptedBase = input.baseSha || baseRef;
  const buildStrategy = input.buildStrategy ?? defaultBuildStrategy(input.hostPlatform, input.env);
  const productionBuildCommand = buildStrategy === "docker-build"
    ? [
        "node",
        "scripts/local-ci-bounded-build.mjs",
        "--tag",
        dockerBuildTag(input.candidateBranch, input.slotKey),
        "--slot-key",
        input.slotKey || "slot-0",
        "--candidate",
        input.candidateBranch,
      ]
    // `env VAR=… cmd` keeps the plan a plain argv (no shell) — host-next is
    // POSIX-only by construction (Windows defaults to docker-build above).
    // The shared sandbox can inherit NODE_ENV from a prior test/dev process.
    // Next requires a production build to run with the canonical production
    // environment; otherwise the same source can fail in framework internals.
    : ["env", HOST_BUILD_NODE_ENV, HOST_BUILD_NODE_OPTIONS, "pnpm", "--filter", "web", "exec", "next", "build"];
  const evidencePlanCommand = [
    "node",
    "scripts/ci-evidence-plan.mjs",
    "--event",
    "local-ci",
    "--base",
    acceptedBase,
    "--head",
    "HEAD",
    ...(input.evidencePlanOutput ? ["--output", input.evidencePlanOutput] : []),
  ];
  const setupCommands = [
    ...(input.fetchBase ? [["node", "scripts/lib/git-fetch-shared-safe.mjs", "fetch"]] : []),
    ["git", "checkout", "-B", branch, acceptedBase],
    // BI-4820A197: sign the merge at creation so the gated HEAD is the HEAD
    // the pre-push DCO hook will accept. BI-E3044AEC: merge the invoking
    // worktree's SHA when supplied, not a branch name that may resolve to
    // origin's (behind) tip inside the shared runner workspace.
    ["git", "merge", "--no-ff", "--no-edit", "--signoff", input.candidateSha || input.candidateBranch],
    ...input.siblingBranches.map((sibling) => ["git", "merge", "--no-ff", "--no-edit", "--signoff", sibling]),
    // Generate the same versioned, digest-bound evidence plan used by GitHub
    // after the exact integration tree exists. Documentation plans are
    // authoritative; other local lanes remain exhaustive during rollout.
    evidencePlanCommand,
  ];
  const guardCommands = [
    ["node", "scripts/gen-doc-index.mjs", "--check"],
    ["node", "scripts/check-doc-links.mjs"],
    ["node", "scripts/check-guards.mjs"],
  ];
  const executionLane = input.evidencePlan?.executionLane ?? "exhaustive";
  const exhaustiveCommands = [
    // Step-zero sandbox freshness gate (BI-ECDF9520): after the merge changes
    // pnpm-lock.yaml, node_modules must be proven to match it before any
    // test/build result counts as product evidence. Exits 3/4 (sandbox drift /
    // not ready) instead of letting a stale install masquerade as a red build.
    [
      "node",
      "scripts/sandbox-freshness-preflight.mjs",
      "--converge",
      "--branch",
      branch,
      ...(input.slotKey ? ["--slot-key", input.slotKey] : []),
    ],
    // CI parity: the workflow runs `prisma generate` explicitly before every
    // typecheck/build (ci.yml). The freshness preflight only converges when the
    // LOCKFILE drifts — a merge that changes schema.prisma without touching
    // dependencies leaves the generated client stale, and tsc then floods with
    // false "Property X does not exist" errors (observed live 2026-07-06 right
    // after #2636 landed a schema change on main). Cheap and idempotent.
    ["pnpm", "--filter", "@dpf/db", "exec", "prisma", "generate"],
    // CI parity (BI-157DC9B2): the Unit Tests job applies migrations before the
    // suite — a handful of web tests exercise real Prisma reads. Callers that
    // resolved a test DATABASE_URL opt in via includeMigrateDeploy.
    ...(input.includeMigrateDeploy
      ? [["pnpm", "--filter", "@dpf/db", "exec", "prisma", "migrate", "deploy"]]
      : []),
    // Fast PR guard parity runs before the expensive test/build gates.
    ...guardCommands,
    // Fail fast on the definitive compile/type-generation proof before spending
    // the shared sandbox on the selected local suite. A red typecheck cannot become
    // green after tests, while successful candidates still execute every gate.
    // Typecheck needs the same heap headroom as the host-next build: with the
    // node 24 default heap, `tsc --noEmit` over apps/web SIGABRTs (exit 134)
    // exactly like the build worker did (BI-B5011ACE) — observed live on the
    // first BI-157DC9B2 gate run, 2026-07-06. The runner interprets the `env`
    // prefix itself, so this heap contract is identical on every host.
    [
      "env",
      HOST_BUILD_NODE_OPTIONS,
      "node",
      "scripts/local-ci-typecheck-runner.mjs",
    ],
    [
      "env",
      HOST_TEST_NODE_OPTIONS,
      "node",
      "scripts/local-ci-vitest-runner.mjs",
      "--initial-workers",
      String(testProfile.initialWorkers),
      "--retry-workers",
      String(testProfile.retryWorkers),
      // The integration base, so the stage can narrow to the tests this
      // candidate can reach (BI-2227C37C). Absent or unreadable => exhaustive.
      "--base",
      acceptedBase,
    ],
    // BI-3A14308C: a delegated plan ends at vitest; the merge queue builds.
    ...(buildIsDelegated(buildStrategy) ? [] : [productionBuildCommand]),
  ];
  const commands = executionLane === "documentation"
    ? [...setupCommands, ...guardCommands]
    : [...setupCommands, ...exhaustiveCommands];
  return {
    mode: input.mode,
    integrationBranch: branch,
    slotKey: input.slotKey ?? "",
    baseRef,
    buildStrategy,
    executionLane,
    testProfile,
    commands,
  };
}

export function projectLocalCiEvidence({ evidencePlan, evidencePlanPath, vitestReceipt, ...input }) {
  return {
    plannedExecutionLane: evidencePlan?.executionLane ?? null,
    evidencePlan: evidencePlan ? {
      path: evidencePlanPath, digest: evidencePlan.digest,
      plannerVersion: evidencePlan.plannerVersion, policyVersion: evidencePlan.policyVersion,
      evidenceTier: evidencePlan.evidenceTier, executionLane: evidencePlan.executionLane,
      fullSuite: evidencePlan.fullSuite, basis: "planned-policy",
    } : null,
    vitestCoverage: projectVitestCoverage({ receipt: vitestReceipt, ...input }),
  };
}
