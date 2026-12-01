import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, test } from "vitest";
import { verifiesWorkflowAdmission } from "../../../../scripts/lib/pr-head-verification-admission.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const pin = join(root, ".node-version");
const workflow = readFileSync(new URL("../../../../.github/workflows/pull-request-head-verification.yml", import.meta.url), "utf8");
const runner = fileURLToPath(new URL("../../../../scripts/pr-head-verification.mjs", import.meta.url));
const guardIds = ["sbom-divergence", "new-dependency", "singleton-safety"];
const report = (failure: string | null = null) => ({
  profile: "dependency-source",
  ok: failure === null,
  entries: guardIds.map((id) => ({ id, name: id, status: failure === id ? "failed" : "passed" })),
});

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "pr-verify-test-"));
  temporary.push(dir);
  return dir;
}

function compare(head: unknown, base: unknown) {
  const dir = scratch();
  writeFileSync(join(dir, "head.json"), JSON.stringify(head));
  writeFileSync(join(dir, "base.json"), JSON.stringify(base));
  return spawnSync(process.execPath, [runner, "compare", join(dir, "head.json"), join(dir, "base.json")], { encoding: "utf8" });
}

test("a guard in entries that fails only on the head makes the verifier red", () => {
  const run = compare(report("new-dependency"), report());
  assert.equal(run.status, 1, run.stderr);
});

test("refuses the legacy results field, empty entries, and cancelled guards", () => {
  for (const broken of [{ results: [] }, { ...report(), entries: [] },
    { ...report(), entries: [{ id: "sbom-divergence", name: "sbom-divergence", status: "cancelled" }, ...report().entries.slice(1)] }]) {
    const r = compare(broken, report());
    assert.equal(r.status, 2, r.stderr);
  }
});

test("admits only signed exact first-attempt protected-main dispatches from the configured actor", () => {
  assert.ok(existsSync(runner), "workflow must have an executable verifier admission");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const now = Date.now();
  const identity = { repository: "o/r", prNumber: 123, headSha: "a".repeat(40), baseSha: "b".repeat(40), requestId: "ab13a1da-c7e4-4ca2-9803-a20be3344368" };
  const packet = (claims = {}) => {
    const payload = Buffer.from(JSON.stringify({ v: 1, ...identity, expiresAt: now + 60_000, ...claims })).toString("base64url");
    return payload + "." + sign(null, Buffer.from(payload), privateKey).toString("base64url");
  };
  const trust = { actorId: "1234567", publicKey: publicKey.export({ type: "spki", format: "pem" }) };
  const env = {
    GITHUB_REPOSITORY: "o/r", GITHUB_REF: "refs/heads/main", GITHUB_REF_PROTECTED: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_ACTOR_ID: "1234567",
    VERIFY_DISPATCH_ACTOR_ID: trust.actorId, VERIFY_PUBLIC_KEY: trust.publicKey,
  };
  const dir = scratch();
  const eventFile = join(dir, "event.json");
  const admitCli = ({ admission = packet(), request_id = identity.requestId, pr_number = "123",
    head_sha = identity.headSha, base_sha = identity.baseSha, ...overrides }: Record<string, string | undefined> = {}) => {
    writeFileSync(eventFile, JSON.stringify({ inputs: { admission, request_id, pr_number, head_sha, base_sha } }));
    return spawnSync(process.execPath, [runner, "admit"], {
      env: { ...env, ...overrides, GITHUB_EVENT_PATH: eventFile, NODE_ENV: "test" }, encoding: "utf8",
    });
  };
  assert.equal(admitCli().status, 2, "ambient actor and public key cannot enable the unprovisioned runner");
  const admit = ({ admission = packet(), request_id = identity.requestId, pr_number = "123",
    head_sha = identity.headSha, base_sha = identity.baseSha, ...overrides }: Record<string, string | undefined> = {}) =>
    verifiesWorkflowAdmission({ ...env, ...overrides, VERIFY_ADMISSION: admission, VERIFY_REQUEST_ID: request_id,
      VERIFY_PR: pr_number, VERIFY_HEAD: head_sha, VERIFY_BASE: base_sha }, now, trust);
  assert.equal(admit(), true);

  for (const values of [
    { admission: "" }, { admission: packet({ expiresAt: now - 1 }) },
    { admission: packet({ expiresAt: now + 6 * 60_000 }) },
    { admission: packet().replace(/\.[A-Za-z0-9_-]/, (x) => x === ".A" ? ".B" : ".A") },
    { GITHUB_ACTOR_ID: "9" }, { GITHUB_RUN_ATTEMPT: "2" }, { GITHUB_REF: "refs/heads/other" },
    { GITHUB_REF_PROTECTED: "false" }, { GITHUB_REPOSITORY: "o/other" }, { pr_number: "124" },
    { head_sha: "c".repeat(40) }, { base_sha: "d".repeat(40) }, { request_id: "" },
  ]) assert.equal(admit(values), false, JSON.stringify(Object.keys(values)));
});

test("admitted guard execution has read-only input, no network and no shared cache", () => {
  assert.match(workflow, /needs: admit/);
  assert.match(workflow, /docker run.*--network none --read-only/);
  assert.match(workflow, /--mount .*target=\/snapshot,readonly/);
  assert.doesNotMatch(workflow, /actions\/cache|pnpm install|working-directory: head|contents: write/);
});

test("runs the real main-owned dependency guards on clean and changed data and reports head-only failure", () => {
  const snapshot = scratch();
  const base = join(snapshot, "base");
  const head = join(snapshot, "head");
  const sha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const bare = join(snapshot, "objects");
  const init = spawnSync("git", ["init", "--bare", bare], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  const fetch = spawnSync("git", ["-C", bare, "fetch", "--no-tags", "--no-recurse-submodules", "--no-auto-maintenance", "--depth=1", "--", root, sha], { encoding: "utf8" });
  assert.equal(fetch.status, 0, fetch.stderr);
  for (const dest of [head, base]) {
    const capture = spawnSync(process.execPath, [runner, "snapshot", bare, sha, dest], { encoding: "utf8" });
    assert.equal(capture.status, 0, capture.stderr);
  }
  // The trusted New Dependency Gate runs the same disposition renderer as
  // ordinary source CI. A stale matrix on the head is an actual guard failure.
  appendFileSync(join(head, "sbom", "dependency-disposition-matrix.md"), "\nStale synthetic matrix entry.\n");
  const run = (source: string) => {
    const result = spawnSync(process.execPath, [runner, "diagnose", source, pin], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const reports = [run(head), run(base)];
  assert.equal(reports[1].entries.find((x: { id: string }) => x.id === "new-dependency").status, "passed");
  assert.equal(reports[0].entries.find((x: { id: string }) => x.id === "new-dependency").status, "failed");
  const result = compare(...reports as [unknown, unknown]);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).introduced, ["new-dependency"]);

  // A truncated lockfile must not look like a smaller, passing dependency graph.
  writeFileSync(join(head, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  const incomplete = spawnSync(process.execPath, [runner, "diagnose", head, pin], { encoding: "utf8" });
  assert.equal(incomplete.status, 2);
  assert.equal(incomplete.stdout, "");
});

test("never checks out the head or base, even during authenticated data acquisition", () => {
  assert.doesNotMatch(workflow, /ref:\s*\$\{\{\s*inputs\./);
  assert.equal((workflow.match(/uses: actions\/checkout@/g) ?? []).length, 2);
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, 2);
  assert.match(workflow, /git init --bare/);
  assert.doesNotMatch(workflow, /(?:git checkout|git switch|contents: write|actions: write)/);
});


test("uses no mutable repository variables for trust", () => {
  assert.doesNotMatch(workflow, /\bvars\s*(?:\.|\[)/);
  assert.match(workflow, /concurrency:[\s\S]*group:.*inputs\.pr_number.*inputs\.head_sha/);
});

test("proves base ancestry in the exact trusted main checkout, rejecting a retargeted sibling", () => {
  const repo = scratch();
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("commit", "--allow-empty", "-m", "older main");
  const older = git("rev-parse", "HEAD");
  git("branch", "untrusted-base");
  git("commit", "--allow-empty", "-m", "trusted main tip");
  const main = git("rev-parse", "HEAD");
  git("switch", "untrusted-base");
  git("commit", "--allow-empty", "-m", "retargeted failing base");
  const sibling = git("rev-parse", "HEAD");
  git("switch", "main");
  const confirm = (base: string, pin = main) => spawnSync(process.execPath, [runner, "verify-base", repo, base, pin], { encoding: "utf8" });
  assert.equal(confirm(older).status, 0);
  assert.equal(confirm(sibling).status, 2);
  assert.equal(confirm(older, sibling).status, 2);
  assert.match(workflow, /node trusted\/scripts\/pr-head-verification\.mjs verify-base/);
});
