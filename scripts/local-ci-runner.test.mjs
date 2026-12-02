import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  LOCAL_CI_MISSING_DATABASE_URL,
  createLocalIntegrationChildInvocation,
  planPostgresOwnership,
  SLOT_POSTGRES_RESTART_POLICY,
  slotPostgresProvisionArgs,
  slotPostgresReuseCommands,
  preparePinnedPnpmEnvironment,
  executableOnPath,
  resolveLocalCiPnpmInvocation,
  resetOwnedSlotDatabase,
  SlotDatabaseResetError,
  clearStaleStageReceipts,
  resolveChildExit,
} from "./local-ci-runner.mjs";
import { EXIT_CHILD_SIGNAL_DEATH, EXIT_RUNNER_PREREQUISITE_UNAVAILABLE } from "./lib/sandbox-freshness.mjs";

const cli = fileURLToPath(new URL("./local-ci-runner.mjs", import.meta.url));

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function dryRun(slotKey, extraArgs = [], env = {}) {
  const candidate = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  const result = spawnSync(
    process.execPath,
    [cli, "--candidate", candidate, "--slot-key", slotKey, "--dry-run", ...extraArgs],
    { encoding: "utf8", env: { ...process.env, ...env } },
  );
  assert.equal(result.status, 0, result.stderr);
  return Object.fromEntries(
    result.stdout
      .split(/\r?\n/)
      .filter((line) => line.includes("="))
      .map((line) => {
        const separator = line.indexOf("=");
        return [line.slice(0, separator), line.slice(separator + 1)];
      }),
  );
}

test("dry-run resolves all runner identities from the admitted slot", () => {
  const slot0 = dryRun("slot-0");
  const slot1 = dryRun("slot-1");

  assert.equal(slot0.manifestVersion, "1");
  assert.equal(slot1.manifestVersion, "1");
  for (const key of [
    "workspace",
    "composeProject",
    "portalUrl",
    "postgresContainer",
    "postgresDatabase",
    "metadataFile",
  ]) {
    assert.notEqual(slot0[key], slot1[key], `${key} must be slot-scoped`);
  }
  assert.match(slot0.plan, /--slot-key slot-0/);
  assert.match(slot1.plan, /--slot-key slot-1/);
});

test("online current-main refresh is the default and is resolved before the child plan", () => {
  const run = dryRun("slot-0");

  assert.equal(run.baseFreshnessPolicy, "remote-required");
  assert.equal(run.baseFreshnessStatus, "pending-admission-refresh");
  assert.equal(run.fetchBase, "1");
  assert.doesNotMatch(run.plan, /--fetch-base/);
});

test("offline accepted-base operation requires an explicit flag", () => {
  const run = dryRun("slot-0", ["--offline-accepted-base"]);

  assert.equal(run.baseFreshnessPolicy, "offline-accepted");
  assert.equal(run.baseFreshnessStatus, "offline-accepted");
  assert.equal(run.fetchBase, "0");
  assert.doesNotMatch(run.plan, /--fetch-base/);
});

function partialSourceFixture(t, { mergeBaseOnly = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dpf-local-ci-partial-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seed = join(dir, "seed");
  const store = join(dir, "store");
  const lane = join(dir, "lane");
  const slots = join(dir, "slots");
  const scratch = join(slots, ".local-ci-runner");
  const metadataFile = join(dir, "metadata.json");
  const traceFile = join(dir, "git-trace.jsonl");
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(dir, "no-global-git-config"),
    GIT_CONFIG_COUNT: "0",
    GIT_NO_LAZY_FETCH: "1",
    DPF2_CI_SLOT_LOCK: join(dir, "no-dpf2-reservation"),
    DPF_WORKTREE_BASE: slots,
    DPF_LOCAL_CI_METADATA_FILE: metadataFile,
  };
  const runGit = (cwd, ...args) => spawnSync("git", args, { cwd, env, encoding: "utf8" });
  const ok = (cwd, ...args) => {
    const result = runGit(cwd, ...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  ok(dir, "init", "-b", "main", seed);
  ok(seed, "config", "user.name", "Checkout Fixture");
  ok(seed, "config", "user.email", "fixture@example.invalid");
  ok(seed, "config", "uploadpack.allowFilter", "true");
  ok(seed, "config", "uploadpack.allowAnySHA1InWant", "true");
  writeFileSync(join(seed, "source.txt"), "obsolete historical content\n");
  ok(seed, "add", "source.txt");
  ok(seed, "commit", "-m", "historic");
  const historicalBlob = ok(seed, "rev-parse", "HEAD:source.txt");
  writeFileSync(join(seed, "source.txt"), "common baseline content\n");
  ok(seed, "commit", "-am", "common baseline");
  const laneBase = ok(seed, "rev-parse", "HEAD");
  const mergeBlob = ok(seed, "rev-parse", "HEAD:source.txt");
  if (mergeBaseOnly) {
    ok(seed, "switch", "-c", "candidate");
    writeFileSync(join(seed, "source.txt"), "candidate-only content\n");
    ok(seed, "commit", "-am", "candidate");
  }
  const candidate = ok(seed, "rev-parse", "HEAD");
  const candidateBlob = ok(seed, "rev-parse", "HEAD:source.txt");
  ok(seed, "switch", "main");
  ok(dir, "clone", "--no-checkout", "--filter=blob:none", pathToFileURL(seed).href, store);
  ok(store, "config", "user.name", "Checkout Fixture");
  ok(store, "config", "user.email", "fixture@example.invalid");
  ok(store, "fetch", "--no-tags", "--no-write-fetch-head", "origin", candidateBlob);
  ok(store, "worktree", "add", "-b", "candidate", lane, candidate);

  writeFileSync(join(seed, "source.txt"), "new accepted content\n");
  ok(seed, "commit", "-am", "new accepted base");
  const accepted = ok(seed, "rev-parse", "HEAD");
  const acceptedBlob = ok(seed, "rev-parse", "HEAD:source.txt");
  ok(lane, "fetch", "--no-tags", "origin", "main");
  assert.equal(ok(lane, "rev-parse", "origin/main"), accepted);
  if (mergeBaseOnly) ok(lane, "fetch", "--no-tags", "--no-write-fetch-head", "origin", acceptedBlob);
  const missing = mergeBaseOnly ? mergeBlob : acceptedBlob;
  const probe = join(dir, "probe");
  ok(store, "worktree", "add", "--detach", probe, mergeBaseOnly ? accepted : candidate);
  const unguarded = mergeBaseOnly
    ? runGit(probe, "merge", "--no-edit", candidate)
    : runGit(probe, "checkout", "--detach", accepted);
  assert.equal(unguarded.status, 128, unguarded.stderr);
  assert.match(unguarded.stderr, new RegExp(missing));
  t.diagnostic(`unguarded ${mergeBaseOnly ? "merge" : "checkout"} exited 128 for ${missing}`);
  assert.equal(runGit(lane, "cat-file", "-e", missing).status, 1);
  assert.equal(runGit(lane, "cat-file", "-e", historicalBlob).status, 1);

  const gate = ({ args = [], extraEnv = {} } = {}) => {
    rmSync(traceFile, { force: true });
    const { GIT_NO_LAZY_FETCH: _fixtureOnly, ...gateEnv } = env;
    const result = spawnSync(process.execPath, [cli, "--candidate", "candidate", ...args], {
      cwd: lane, env: { ...gateEnv, GIT_TRACE2_EVENT: traceFile, ...extraEnv }, encoding: "utf8",
    });
    const output = `${result.stdout}\n${result.stderr}`;
    const fetches = readFileSync(traceFile, "utf8").trim().split("\n").map(JSON.parse)
      .filter((event) => event.event === "start" && event.argv.includes("fetch"));
    return { ...result, output, fetches };
  };
  const assertLaneUnchanged = () => {
    assert.equal(ok(lane, "rev-parse", "HEAD"), candidate);
    assert.equal(ok(lane, "status", "--porcelain"), "");
    assert.equal(ok(store, "rev-parse", "refs/heads/main"), laneBase);
    assert.equal(runGit(lane, "cat-file", "-e", historicalBlob).status, 1);
  };
  return { dir, seed, store, lane, slots, scratch, metadataFile, candidate, accepted, missing,
    runGit, ok, gate, assertLaneUnchanged };
}

function captureHydration(f, { withhold = false } = {}) {
  if (process.platform === "win32") return { extraEnv: {} };
  const bin = join(f.dir, "bin");
  const receivedIds = join(f.dir, "received-ids");
  mkdirSync(bin);
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" });
  assert.equal(realGit.status, 0, realGit.stderr);
  writeFileSync(join(bin, "git"), [
    "#!/bin/sh",
    "fetch=0; stdin=0",
    'for arg do',
    '  case "$arg" in fetch) fetch=1 ;; --stdin) stdin=1 ;; esac',
    "done",
    'if [ "$fetch" = 1 ] && [ "$stdin" = 1 ]; then',
    '  cat > "$FIXTURE_RECEIVED_IDS"',
    '  if [ "$FIXTURE_WITHHOLD_OBJECTS" = 1 ]; then',
    '    printf "%s\\n" "$FIXTURE_PRESENT_BLOB" | "$FIXTURE_REAL_GIT" "$@"',
    '    exit "$?"',
    '  fi',
    '  exec "$FIXTURE_REAL_GIT" "$@" < "$FIXTURE_RECEIVED_IDS"',
    'fi',
    'exec "$FIXTURE_REAL_GIT" "$@"',
    "",
  ].join("\n"), { mode: 0o755 });
  return { receivedIds, extraEnv: {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    FIXTURE_RECEIVED_IDS: receivedIds,
    FIXTURE_REAL_GIT: realGit.stdout.trim(),
    FIXTURE_WITHHOLD_OBJECTS: withhold ? "1" : "0",
    FIXTURE_PRESENT_BLOB: f.ok(f.lane, "rev-parse", "HEAD:source.txt"),
  } };
}

for (const mergeBaseOnly of [false, true]) {
  test(`explicitly hydrates a missing ${mergeBaseOnly ? "merge-base" : "accepted"} blob without lazy fetching`, (t) => {
    const f = partialSourceFixture(t, { mergeBaseOnly });
    const capture = captureHydration(f);
    const fetchHead = f.ok(f.lane, "rev-parse", "--path-format=absolute", "--git-path", "FETCH_HEAD");
    // The fixture already refreshed origin/main to this exact tip, so the
    // gate's normal base refresh moves nothing in these snapshots.
    const fetchHeadBefore = readFileSync(fetchHead, "utf8");
    const refsBefore = f.ok(f.lane, "for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes");
    const result = f.gate({ extraEnv: capture.extraEnv });
    // No package manifest: the real runner must pass source preflight and set
    // up scratch, then stop before PNPM, Docker or test execution.
    assert.equal(f.runGit(f.lane, "cat-file", "-e", f.missing).status, 0, result.output);
    assert.match(result.output, /ENOENT.*package\.json/);
    assert.equal(f.ok(f.scratch, "rev-parse", "HEAD"), f.accepted);
    assert.equal(result.fetches.length, 2, JSON.stringify(result.fetches));
    const [refresh, hydration] = result.fetches;
    assert.ok(refresh.argv.includes("main"));
    assert.ok(hydration.argv.includes("--stdin"));
    assert.ok(hydration.argv.includes("--no-write-fetch-head"));
    assert.ok(!hydration.argv.some((arg) => arg.startsWith("refs/") || arg.includes(":refs/")));
    for (const fetch of result.fetches) assert.doesNotMatch(fetch.sid, /\//, JSON.stringify(fetch));
    if (capture.receivedIds) assert.equal(readFileSync(capture.receivedIds, "utf8").trim(), f.missing);
    assert.equal(readFileSync(fetchHead, "utf8"), fetchHeadBefore);
    assert.equal(f.ok(f.lane, "for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes"), refsBefore);
    f.assertLaneUnchanged();
  });
}

test("a second online gate hydrates an advanced base into existing owned scratch", (t) => {
  const f = partialSourceFixture(t);
  const first = f.gate();
  const firstScratchSha = f.ok(f.scratch, "rev-parse", "HEAD");
  const firstBlobPresent = f.runGit(f.lane, "cat-file", "-e", f.missing).status === 0;
  writeFileSync(join(f.seed, "source.txt"), "a second accepted change\n");
  f.ok(f.seed, "commit", "-am", "advance accepted base again");
  const advanced = f.ok(f.seed, "rev-parse", "HEAD");
  const advancedBlob = f.ok(f.seed, "rev-parse", "HEAD:source.txt");
  assert.equal(f.runGit(f.lane, "cat-file", "-e", advancedBlob).status, 1);
  const capture = captureHydration(f);
  const second = f.gate({ extraEnv: capture.extraEnv });
  const advancedBlobPresent = f.runGit(f.lane, "cat-file", "-e", advancedBlob).status === 0;
  assert.equal(f.ok(f.lane, "rev-parse", "origin/main"), advanced);
  assert.deepEqual({
    firstScratchSha, firstBlobPresent,
    secondScratchSha: f.ok(f.scratch, "rev-parse", "HEAD"), advancedBlobPresent,
  }, {
    firstScratchSha: f.accepted, firstBlobPresent: true,
    secondScratchSha: advanced, advancedBlobPresent: true,
  }, `${first.output}\n${second.output}`);
  assert.match(second.output, /ENOENT.*package\.json/);
  assert.equal(second.fetches.filter(({ argv }) => argv.includes("--stdin")).length, 1);
  if (capture.receivedIds) {
    assert.deepEqual(readFileSync(capture.receivedIds, "utf8").trim().split(/\r?\n/), [advancedBlob]);
  }
  f.assertLaneUnchanged();
});

test("an offline runner reports the missing object and leaves scratch uncreated", (t) => {
  const f = partialSourceFixture(t);
  const result = f.gate({ args: ["--offline-accepted-base"] });
  assert.equal(result.status, EXIT_RUNNER_PREREQUISITE_UNAVAILABLE, result.output);
  assert.match(result.output, /local-ci-source-objects-unavailable/);
  assert.ok(result.output.includes(f.missing));
  assert.deepEqual(result.fetches, []);
  assert.equal(existsSync(f.slots), false);
  assert.equal(f.runGit(f.lane, "cat-file", "-e", f.missing).status, 1);
  f.assertLaneUnchanged();
});

test("a successful but incomplete explicit fetch gives a persistent source refusal", {
  skip: process.platform === "win32" ? "Git executable shim requires a POSIX shell" : false,
}, (t) => {
  const f = partialSourceFixture(t);
  const { receivedIds, extraEnv } = captureHydration(f, { withhold: true });
  const result = f.gate({ extraEnv });
  // The shim records the requested IDs and lets real Git fetch an already
  // present blob instead. A successful fetch still leaves the requested
  // object missing, so the runner must not issue a second batch.
  assert.equal(result.status, 12, result.output);
  assert.match(result.output, /local-ci-source-objects-missing/);
  assert.ok(result.output.includes(f.missing));
  assert.equal(result.fetches.filter(({ argv }) => argv.includes("--stdin")).length, 1);
  assert.deepEqual(readFileSync(receivedIds, "utf8").trim().split(/\r?\n/), [f.missing]);
  const receipt = JSON.parse(readFileSync(f.metadataFile, "utf8"));
  assert.deepEqual(receipt.sourcePreflight.missingObjectIds, [f.missing]);
  assert.equal(receipt.candidateSha, f.candidate);
  assert.equal(receipt.baseSha, f.accepted);
  assert.equal(receipt.execution, undefined);
  assert.equal(existsSync(f.slots), false);
  assert.equal(f.runGit(f.lane, "cat-file", "-e", f.missing).status, 1);
  f.assertLaneUnchanged();
});

test("a populated common root never receives lane-only object hydration", (t) => {
  const f = partialSourceFixture(t);
  f.ok(f.store, "reset", "--hard", "main");
  const result = f.gate();
  assert.equal(result.status, 12, result.output);
  assert.match(result.output, /local-ci-source-objects-missing.*(?:separate|independent|isolated) lane/i);
  assert.ok(result.output.includes(f.missing));
  assert.equal(JSON.parse(readFileSync(f.metadataFile, "utf8")).sourcePreflight.reason, "lane-store-not-independent");
  assert.equal(existsSync(f.slots), false);
  assert.equal(result.fetches.filter(({ argv }) => argv.includes("--stdin")).length, 0);
  assert.equal(f.runGit(f.lane, "cat-file", "-e", f.missing).status, 1);
  f.assertLaneUnchanged();
});

for (const linked of [true, false]) {
  test(`foreign scratch ownership refuses a ${linked ? "linked worktree" : "standalone repository"} without fetching objects or touching the foreign checkout`, (t) => {
    const f = partialSourceFixture(t);
    const foreign = linked ? join(f.dir, "foreign") : f.scratch;
    mkdirSync(f.slots);
    f.ok(f.dir, "init", "-b", "main", foreign);
    f.ok(foreign, "config", "user.name", "Foreign Scratch Fixture");
    f.ok(foreign, "config", "user.email", "fixture@example.invalid");
    f.ok(foreign, "commit", "--allow-empty", "-m", "foreign main");
    if (linked) {
      f.ok(foreign, "worktree", "add", "-b", "foreign-scratch", f.scratch);
      assert.match(readFileSync(join(f.scratch, ".git"), "utf8"), /^gitdir: .*worktrees[/\\]/m);
    }
    const worktreesBefore = f.ok(foreign, "worktree", "list", "--porcelain");
    const foreignHead = f.ok(foreign, "rev-parse", "HEAD");
    const sentinel = join(f.scratch, "foreign-untracked.txt");
    writeFileSync(sentinel, "untouched\n");
    const result = f.gate();
    assert.deepEqual({
      exit: result.status,
      worktrees: f.ok(foreign, "worktree", "list", "--porcelain"),
      main: f.ok(foreign, "rev-parse", "HEAD"),
      scratch: f.ok(f.scratch, "rev-parse", "HEAD"),
      sentinel: existsSync(sentinel) ? readFileSync(sentinel, "utf8") : null,
    }, { exit: 13, worktrees: worktreesBefore, main: foreignHead, scratch: foreignHead, sentinel: "untouched\n" }, result.output);
    assert.match(result.output, /local-ci-foreign-scratch.*DPF_WORKTREE_BASE/);
    assert.equal(readFileSync(sentinel, "utf8"), "untouched\n");
    assert.equal(f.ok(f.scratch, "status", "--porcelain"), "?? foreign-untracked.txt");
    assert.equal(f.runGit(f.lane, "cat-file", "-e", f.missing).status, 1);
    assert.equal(result.fetches.filter(({ argv }) => argv.includes("--stdin")).length, 0);
    f.assertLaneUnchanged();
  });
}

test("child local-integration invocation uses only the runner-owned test database", () => {
  const base = {
    repoTop: "/repo",
    candidate: "feat/topic",
    baseRef: "refs/dpf/integration/main",
    candidateSha: "candidate-sha",
    baseSha: "base-sha",
    baseFreshness: {
      status: "remote-current",
      resolvedAt: "2026-08-01T00:00:00.000Z",
      fetchMode: "fetch",
    },
    slotKey: "slot-0",
    metadataFile: "/repo/.git/dpf-local-ci-metadata.json",
  };

  const withOwnedDb = createLocalIntegrationChildInvocation({
    ...base,
    testDatabaseUrl: "postgresql://dpf:dpf_dev@127.0.0.1:15432/dpf_local_ci_slot_0",
    env: { DATABASE_URL: "postgresql://dpf:dpf_dev@127.0.0.1:5432/root", DPF_LOCAL_CI_TEST_WORKERS: "2" },
  });

  assert.ok(withOwnedDb.args.includes("--migrate-deploy"));
  assert.equal(withOwnedDb.env.GIT_NO_LAZY_FETCH, "1");
  assert.equal(withOwnedDb.env.DPF_LOCAL_CI_TEST_WORKERS, "2");
  assert.equal(
    withOwnedDb.env.DATABASE_URL,
    "postgresql://dpf:dpf_dev@127.0.0.1:15432/dpf_local_ci_slot_0",
  );

  const withoutOwnedDb = createLocalIntegrationChildInvocation({
    ...base,
    testDatabaseUrl: "",
    env: { DATABASE_URL: "postgresql://dpf:dpf_dev@127.0.0.1:5432/root" },
  });

  assert.ok(!withoutOwnedDb.args.includes("--migrate-deploy"));
  assert.equal(withoutOwnedDb.env.DATABASE_URL, LOCAL_CI_MISSING_DATABASE_URL);
});

test("a foreign listener never satisfies manifest Postgres ownership", () => {
  assert.equal(
    planPostgresOwnership({
      hasDocker: true,
      manifestContainerExists: false,
      manifestContainerUsesPgvector: false,
      assignedPortReachable: true,
    }),
    "foreign-port-conflict",
  );
  assert.equal(
    planPostgresOwnership({
      hasDocker: true,
      manifestContainerExists: true,
      manifestContainerUsesPgvector: true,
      assignedPortReachable: true,
    }),
    "reuse",
  );
});

test("a provisioned slot Postgres survives a host or Docker restart (BI-277ECBDB)", () => {
  const args = slotPostgresProvisionArgs({
    container: "dpf-local-ci-postgres-0",
    hostPort: 55432,
    volume: "dpf-local-ci-postgres-0",
    database: "dpf_local_ci_0",
  });
  const at = args.indexOf("--restart");
  assert.notEqual(at, -1, "docker run must set a restart policy");
  assert.equal(args[at + 1], SLOT_POSTGRES_RESTART_POLICY);
  assert.equal(SLOT_POSTGRES_RESTART_POLICY, "unless-stopped");
  assert.equal(args.at(-1), "pgvector/pgvector:pg16");
});

test("a reused slot Postgres is brought up to the restart policy before it is started", () => {
  assert.deepEqual(slotPostgresReuseCommands("dpf-local-ci-postgres-1"), [
    ["update", "--restart", "unless-stopped", "dpf-local-ci-postgres-1"],
    ["start", "dpf-local-ci-postgres-1"],
  ]);
});

test("an admitted runner resets only its manifest-owned disposable slot database", () => {
  const calls = [];
  resetOwnedSlotDatabase({
    container: "dpf-local-ci-postgres-0",
    database: "dpf_local_ci_0",
    run: (command, args) => {
      calls.push([command, args]);
      return { status: 0, stdout: "", stderr: "" };
    },
  });

  assert.deepEqual(calls, [
    ["docker", ["exec", "dpf-local-ci-postgres-0", "dropdb", "--if-exists", "--force", "-U", "dpf", "dpf_local_ci_0"]],
    ["docker", ["exec", "dpf-local-ci-postgres-0", "createdb", "-U", "dpf", "-O", "dpf", "dpf_local_ci_0"]],
  ]);
});

test("slot database reset rejects non-manifest identities before invoking Docker", () => {
  let called = false;
  assert.throws(
    () => resetOwnedSlotDatabase({
      container: "postgres",
      database: "production",
      run: () => { called = true; return { status: 0 }; },
    }),
    /refusing non-slot Postgres reset/,
  );
  assert.equal(called, false);
});

// BI-AE87D2BE: two resets of one slot interleave into a createdb duplicate-key
// error, which failed gates before any test ran.
test("slot database reset retries a lost race from the drop and then succeeds", () => {
  const calls = [];
  let createFailures = 1;
  resetOwnedSlotDatabase({
    container: "dpf-local-ci-postgres-0",
    database: "dpf_local_ci_0",
    pause: () => {},
    run: (_cmd, args) => {
      calls.push(args[2]);
      if (args[2] === "createdb" && createFailures-- > 0) {
        return { status: 1, stdout: "", stderr: 'createdb: error: database creation failed: ERROR:  duplicate key value violates unique constraint "pg_database_datname_index"' };
      }
      return { status: 0 };
    },
  });
  assert.deepEqual(calls, ["dropdb", "createdb", "dropdb", "createdb"]);
});

test("a race that persists fails as a slot reset error", () => {
  assert.throws(
    () => resetOwnedSlotDatabase({
      container: "dpf-local-ci-postgres-0",
      database: "dpf_local_ci_0",
      pause: () => {},
      run: (_cmd, args) => (args[2] === "createdb"
        ? { status: 1, stdout: "", stderr: 'database "dpf_local_ci_0" already exists' }
        : { status: 0 }),
    }),
    (error) => error instanceof SlotDatabaseResetError && /already exists/.test(error.message),
  );
});

test("a non-race reset error is not retried", () => {
  let calls = 0;
  assert.throws(
    () => resetOwnedSlotDatabase({
      container: "dpf-local-ci-postgres-0",
      database: "dpf_local_ci_0",
      pause: () => {},
      run: () => { calls += 1; return { status: 1, stdout: "", stderr: "permission denied" }; },
    }),
    SlotDatabaseResetError,
  );
  assert.equal(calls, 1);
});

test("slot database reset fails closed when drop or create fails", () => {
  assert.throws(
    () => resetOwnedSlotDatabase({
      container: "dpf-local-ci-postgres-1",
      database: "dpf_local_ci_1",
      run: () => ({ status: 1, stdout: "", stderr: "database busy" }),
    }),
    /could not reset disposable slot database.*database busy/,
  );
});

// BI-785B3253. These fixtures used to let preparePinnedPnpmEnvironment run the
// REAL spawnSync against a `#!/bin/sh` fake pnpm. They already passed `platform`
// to make the branch under test deterministic, but not `spawnSyncImpl`, so the
// EXECUTION still depended on the host having a POSIX shell. On Windows the
// spawn fails, the guard reports `local CI could not inspect host pnpm: unknown
// error` (a failed spawn leaves stdout and stderr empty), and both tests are red
// on every Windows host while staying green in CI — the same green-in-CI,
// red-on-Windows shape as BI-5CC4159D. Windows is a GA target.
//
// The version probe is now stubbed, so what these assert is the pinning
// DECISION on every host. The one thing that genuinely needs a POSIX shell —
// executing the generated shim — is its own test below, skipped with a reason
// rather than silently.
const PNPM_HOST_VERSION = "11.19.0";
const PNPM_PINNED_VERSION = "10.33.2";

/**
 * Stands in for the fake pnpm the fixture puts on PATH, without a shell.
 * Mirrors that script's contract: a bare `--version` reports the host version,
 * and `with <pinned> --version` reports the pinned one. Matches on the joined
 * argv so it answers both the POSIX shape (pnpm ...) and the Windows shape
 * (node pnpm.cjs ...).
 */
function fakePnpmSpawn({ hostVersion = PNPM_HOST_VERSION, pinnedVersion = PNPM_PINNED_VERSION } = {}) {
  return (command, args = []) => {
    const line = [command, ...args].join(" ");
    if (!line.includes("--version")) return { status: 9, stdout: "", stderr: "" };
    const version = line.includes(`with ${pinnedVersion}`) ? pinnedVersion : hostVersion;
    return { status: 0, stdout: `${version}\n`, stderr: "" };
  };
}

function pinnedShimFixture() {
  const fixture = mkdtempSync(join(tmpdir(), "dpf-local-ci-pnpm-"));
  const hostBin = join(fixture, "host-bin");
  const toolchainDir = join(fixture, "toolchain");
  const hostPnpm = join(hostBin, "pnpm");
  mkdirSync(hostBin, { recursive: true });
  // The file must exist for executableOnPath to resolve it; only its EXECUTION
  // is stubbed, and the POSIX-shell test below runs this same script for real.
  writeFileSync(hostPnpm, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${PNPM_HOST_VERSION}; exit 0; fi\nif [ "$1" = "with" ] && [ "$2" = "${PNPM_PINNED_VERSION}" ]; then shift 2; if [ "$1" = "--version" ]; then echo ${PNPM_PINNED_VERSION}; exit 0; fi; fi\nexit 9\n`);
  chmodSync(hostPnpm, 0o755);
  return { fixture, hostBin, toolchainDir, hostPnpm };
}

test("local CI shadows pnpm 11 with the repository-pinned version", () => {
  const { hostBin, toolchainDir } = pinnedShimFixture();

  const prepared = preparePinnedPnpmEnvironment({
    packageManager: "pnpm@10.33.2+sha512.fixture",
    toolchainDir,
    env: { PATH: `${hostBin}${delimiter}/usr/bin:/bin` },
    platform: "darwin",
    spawnSyncImpl: fakePnpmSpawn(),
  });

  assert.equal(prepared.mode, "pinned-shim");
  assert.equal(prepared.expectedVersion, "10.33.2");
  assert.equal(prepared.actualVersion, "11.19.0");
  assert.equal(prepared.env.PATH.split(delimiter)[0], toolchainDir);
  assert.match(readFileSync(join(toolchainDir, "pnpm"), "utf8"), /with.*10\.33\.2/);
});

// The shim is a `#!/bin/sh` script, so only a POSIX host can prove it runs.
// Named and skipped explicitly: a silently-absent assertion is how a platform
// gap survives.
test("the generated POSIX shim executes and reports the pinned version", {
  skip: process.platform === "win32"
    ? "needs a POSIX shell to execute a #!/bin/sh shim"
    : false,
}, () => {
  const { hostBin, toolchainDir } = pinnedShimFixture();

  const prepared = preparePinnedPnpmEnvironment({
    packageManager: "pnpm@10.33.2+sha512.fixture",
    toolchainDir,
    env: { PATH: `${hostBin}${delimiter}/usr/bin:/bin` },
    platform: "darwin",
  });

  const pinned = spawnSync("pnpm", ["--version"], { encoding: "utf8", env: prepared.env });
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.equal(pinned.stdout.trim(), "10.33.2");
});

// The branch a Windows host actually takes had no coverage at all, which is how
// the POSIX-only fixtures went unnoticed: every pinning test exercised the
// other side.
test("on Windows the pinned JS shim forwards to the exact host pnpm without a shell", () => {
  const fixture = mkdtempSync(join(tmpdir(), "dpf-local-ci-pnpm-win-"));
  const hostBin = join(fixture, "host-bin");
  const toolchainDir = join(fixture, "toolchain");
  mkdirSync(hostBin, { recursive: true });
  const hostPnpm = join(hostBin, "pnpm.CMD");
  writeFileSync(hostPnpm, "@echo off\r\n");
  mkdirSync(join(hostBin, "node_modules/pnpm/bin"), { recursive: true });
  writeFileSync(join(hostBin, "node_modules/pnpm/bin/pnpm.cjs"), "console.log(JSON.stringify(process.argv.slice(2)));\n");

  const prepared = preparePinnedPnpmEnvironment({
    packageManager: "pnpm@10.33.2+sha512.fixture",
    toolchainDir,
    env: { Path: hostBin, PATHEXT: ".CMD", ComSpec: "C:\\Windows\\System32\\cmd.exe" },
    platform: "win32",
    spawnSyncImpl: fakePnpmSpawn(),
  });

  assert.equal(prepared.mode, "pinned-shim");
  assert.equal(prepared.actualVersion, "11.19.0");
  assert.equal(prepared.hostPnpm, hostPnpm);
  // No `pnpm` extensionless shim on Windows — cmd.exe would not run it.
  assert.equal(existsSync(join(toolchainDir, "pnpm")), false);
  const cmdShim = readFileSync(join(toolchainDir, "pnpm.cmd"), "utf8");
  assert.ok(cmdShim.includes("pnpm.cjs"));
  const jsShim = readFileSync(join(toolchainDir, "pnpm.cjs"), "utf8");
  assert.match(jsShim, /"with","10\.33\.2"/);
  assert.ok(jsShim.includes(JSON.stringify(join(hostBin, "node_modules/pnpm/bin/pnpm.cjs"))));
  assert.match(jsShim, /shell: false/);
  const literals = ["space here", "%PATH%", "!NAME!", "a&b", '\"|echo injected', ""];
  const invocation = resolveLocalCiPnpmInvocation(join(toolchainDir, "pnpm.cmd"), literals, { platform: "win32" });
  const forwarded = spawnSync(invocation.command, invocation.args, { encoding: "utf8", shell: false });
  assert.equal(forwarded.status, 0, forwarded.stderr);
  assert.deepEqual(JSON.parse(forwarded.stdout), ["with", "10.33.2", ...literals]);

});

test("Windows executable lookup accepts the canonical Path environment key", () => {
  const fixture = mkdtempSync(join(tmpdir(), "dpf-local-ci-path-case-"));
  const shim = join(fixture, "pnpm.CMD");
  writeFileSync(shim, "@echo off\r\n");

  assert.equal(
    executableOnPath("pnpm", {
      env: { Path: fixture, PATHEXT: ".CMD" },
      platform: "win32",
    }),
    shim,
  );
});

test("Windows pnpm execution honors the selected spaced installation path", () => {
  const fixture = mkdtempSync(join(tmpdir(), "dpf pnpm spaced-"));
  const script = join(fixture, "pnpm.cjs");
  writeFileSync(script, "");
  writeFileSync(join(fixture, "pnpm.cmd"), "");
  try {
    assert.deepEqual(resolveLocalCiPnpmInvocation(join(fixture, "pnpm.cmd"), ["--version", "%PATH%"], {
      platform: "win32", env: {},
    }), { command: process.execPath, args: [script, "--version", "%PATH%"] });
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});

test("local CI keeps an already-matching pnpm without a shim", () => {
  const fixture = mkdtempSync(join(tmpdir(), "dpf-local-ci-pnpm-match-"));
  const hostBin = join(fixture, "host-bin");
  mkdirSync(hostBin, { recursive: true });
  const hostPnpm = join(hostBin, "pnpm");
  writeFileSync(hostPnpm, `#!/bin/sh\necho ${PNPM_PINNED_VERSION}\n`);
  chmodSync(hostPnpm, 0o755);
  const originalPath = `${hostBin}${delimiter}/usr/bin:/bin`;
  const toolchainDir = join(fixture, "toolchain");

  const prepared = preparePinnedPnpmEnvironment({
    packageManager: "pnpm@10.33.2",
    toolchainDir,
    env: { PATH: originalPath },
    platform: "darwin",
    // A host already at the pinned version: the probe answers it directly.
    spawnSyncImpl: fakePnpmSpawn({ hostVersion: PNPM_PINNED_VERSION }),
  });

  assert.equal(prepared.mode, "host-match");
  assert.equal(prepared.env.PATH, originalPath);
  // host-match must not provision a toolchain at all.
  assert.equal(existsSync(toolchainDir), false);
});

// BI-F22B4EEE. `result.status ?? 1` was the defect: a signal death reports
// status null, so SIGKILL became exit 1 — indistinguishable from a failing test
// suite. Observed live after 25,447 tests passed, with no build receipt and no
// error text anywhere.
test("resolveChildExit reports a signal death as its own code", () => {
  assert.equal(resolveChildExit({ status: null, signal: "SIGKILL" }), EXIT_CHILD_SIGNAL_DEATH);
  assert.equal(resolveChildExit({ status: null, signal: "SIGTERM" }), EXIT_CHILD_SIGNAL_DEATH);
});

test("resolveChildExit passes an ordinary exit code straight through", () => {
  assert.equal(resolveChildExit({ status: 0, signal: null }), 0);
  assert.equal(resolveChildExit({ status: 1, signal: null }), 1);
  assert.equal(resolveChildExit({ status: 86, signal: null }), 86);
});

test("resolveChildExit does not claim a signal it did not observe", () => {
  // Spawn failure: no status and no signal. Still a failure, but reporting it as
  // a signal death would be inventing evidence.
  assert.equal(resolveChildExit({ status: null, signal: null }), 1);
  assert.equal(resolveChildExit({ status: null, signal: null, error: new Error("ENOENT") }), 1);
});

test("a signal death outranks a status, so a partially-reported kill is not read as a pass", () => {
  assert.equal(resolveChildExit({ status: 0, signal: "SIGKILL" }), EXIT_CHILD_SIGNAL_DEATH);
});

// BI-F22B4EEE, second fault. local-integration-ci reads the per-stage receipts
// back when it assembles evidence, and they were never cleared between runs — so
// a run could find a previous run's receipts and treat those stages as done.
// Observed live: a 32-second "gate" that ran only the guard loop and still
// emitted a verdict, beside receipts from a different tree saying `passed`.
test("clearStaleStageReceipts removes every per-stage receipt", () => {
  const removed = [];
  const cleared = clearStaleStageReceipts("/tmp/meta.json", { rm: (p) => removed.push(p) });

  assert.deepEqual(removed, [
    "/tmp/meta.json",
    "/tmp/meta.json.vitest.json",
    "/tmp/meta.json.typecheck.json",
    "/tmp/meta.json.build.json",
  ]);
  assert.equal(cleared.length, 4);
});

test("clearStaleStageReceipts is best-effort and never throws", () => {
  // Failing the gate because a stale receipt could not be deleted would trade
  // one wrong verdict for another.
  assert.doesNotThrow(() => clearStaleStageReceipts("/tmp/meta.json", {
    rm: () => { throw new Error("EPERM"); },
  }));
  assert.deepEqual(clearStaleStageReceipts("/tmp/meta.json", {
    rm: () => { throw new Error("EPERM"); },
  }), []);
});

test("clearStaleStageReceipts actually deletes on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "dpf-stage-receipts-"));
  const meta = join(dir, "dpf-local-ci-metadata.json");
  writeFileSync(meta, JSON.stringify({ candidateSha: "old", execution: { status: "passed" } }));
  for (const suffix of [".vitest.json", ".typecheck.json", ".build.json"]) {
    writeFileSync(`${meta}${suffix}`, JSON.stringify({ status: "passed" }));
  }

  clearStaleStageReceipts(meta);

  assert.equal(existsSync(meta), false, "metadata record must not survive into the next run (BI-F22B4EEE)");
  for (const suffix of [".vitest.json", ".typecheck.json", ".build.json"]) {
    assert.equal(existsSync(`${meta}${suffix}`), false, `${suffix} must not survive into the next run`);
  }
});

test("a prerequisite the runner could not set up exits as infrastructure, not 1", () => {
  // Observed 2026-10-02: "required origin/main refresh failed: ... Could not
  // resolve host" exited 1 and was recorded as a reasonless `failed`.
  // classifyGateOutcome maps EXIT_RUNNER_PREREQUISITE_UNAVAILABLE to a
  // blocked_* status; this keeps each network/Docker/disk setup failure on it.
  const source = readFileSync(cli, "utf8");
  assert.match(source, /function dieUnavailable\(message\) \{\s*die\(message, EXIT_RUNNER_PREREQUISITE_UNAVAILABLE\);/);
  for (const prerequisite of [
    "could not provision ${manifest.postgres.container}",
    "could not start ${manifest.postgres.container}",
    "slot PostgreSQL ${manifest.postgres.container} never became ready",
    "could not create scratch workspace",
    "required origin/main refresh failed",
  ]) {
    const at = source.indexOf(prerequisite);
    assert.ok(at > 0, `expected the runner to name: ${prerequisite}`);
    assert.match(source.slice(Math.max(0, at - 40), at), /dieUnavailable\(`$/, `${prerequisite} must exit as infrastructure`);
  }
});
