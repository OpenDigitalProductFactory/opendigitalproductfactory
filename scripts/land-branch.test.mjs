// Self-test for the landing orchestrator and the obligation banner (BI-4CE4F52F).
//
// What matters here is NOT that the happy path works — it is that the two
// mechanisms which replace remembered prose actually carry their payload:
//
//   1. gate:context must surface the GENERATE COMMAND for a stale derived
//      artifact, not just its path. Without the command, a reader still has to
//      know the repo, which is the gap that made the old pointer useless.
//   2. `land` must refuse to invent a PR-body attestation. A tool that silently
//      wrote "Seed-Fit-Decision: global-default" would be worse than the manual
//      process it replaces.
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync, cpSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

import { buildGateContext } from "./lib/gate-context.mjs";
import { run, STEPS, bodyRequiredTrailers, missingBodyAttestations, parseContext, syncAction, parseGateStatus, gateFailureSite, recordedPassAction, publish, localCiGateAction, landingPrevention, verifyCandidate, publishDeclared, declarationBaseRefusal, readOptionalMessage } from "./land-branch.mjs";
import * as land from "./land-branch.mjs";
import { parseArgs as gateLocalArgs } from "./gate-local.mjs";
import { obligationLines } from "./pregate-preflight.mjs";

test("a stale derived artifact carries the command that regenerates it", () => {
  // agent_registry.json is a source of the capability-completeness measure.
  const context = buildGateContext({
    changedFiles: ["packages/db/data/agent_registry.json"],
    repoRoot: process.cwd(),
  });
  const entry = (context.derivedArtifacts ?? []).find((d) => d.id === "capability-completeness");
  assert.ok(entry, "expected the capability-completeness group to be affected");
  assert.ok(Array.isArray(entry.generate) && entry.generate.length > 0,
    "generate command must be surfaced, not just the artifact paths");
  assert.match(entry.generate.join(" "), /measure-capability-completeness/);
  // The paths are still there — this adds to the contract, it does not replace it.
  assert.ok(entry.artifacts.some((a) => a.endsWith(".generated.json")));
});

test("the obligation banner names the attestation AND where it goes", () => {
  const context = buildGateContext({
    changedFiles: ["packages/db/data/agent_registry.json"],
    repoRoot: process.cwd(),
  });
  const seedFit = (context.trailers ?? []).find((t) => /Seed-Fit/.test(t.trailer ?? ""));
  assert.ok(seedFit, "a canonical seed change must require Seed-Fit-Decision");
  // The distinction that is easy to get wrong and expensive to miss: this gate
  // reads the push-event body, so the same text in a commit trailer does not
  // satisfy it.
  assert.match(seedFit.note ?? "", /PR BODY/i);
});

test("the banner renders without throwing, and stays silent when there is nothing to say", () => {
  const lines = obligationLines(process.cwd());
  assert.ok(Array.isArray(lines));
  // A refusal banner that throws would mask the guard failure it explains.
  assert.doesNotThrow(() => obligationLines("/nonexistent-path-for-this-test"));
  assert.deepEqual(obligationLines("/nonexistent-path-for-this-test"), []);
});

test("land refuses to invent a PR-body attestation", () => {
  const context = {
    trailers: [
      { trailer: "Seed-Fit-Decision:", level: "required", because: "seed changed",
        note: "this one goes in the PR BODY" },
      { trailer: "Data-Impact:", level: "required", because: "schema changed", note: "" },
    ],
  };
  assert.deepEqual(bodyRequiredTrailers(context).map((t) => t.trailer), ["Seed-Fit-Decision:"]);
  // Absent from the body → named as missing, never synthesised.
  assert.deepEqual(missingBodyAttestations(context, "some body"), ["Seed-Fit-Decision: (seed changed)"]);
  // Present → satisfied. Only PR-BODY ones are policed here; commit trailers are
  // judged by the gates that read the commit.
  assert.deepEqual(missingBodyAttestations(context, "Seed-Fit-Decision: global-default"), []);
});

test("the landing sequence gates BEFORE it pushes or opens anything", () => {
  // Ordering is the safety property: a PR that exists before its gate passed
  // contradicts "PR creation means ready to merge".
  const i = (s) => STEPS.indexOf(s);
  assert.ok(i("local-gates") < i("commit"), "local gates run against the working tree, pre-commit");
  assert.ok(i("gate") < i("push"), "the gate decides before anything leaves the machine");
  assert.ok(i("push") < i("pull-request"), "push precedes the PR");
  assert.ok(i("pull-request") < i("auto-merge"));
  assert.equal(i("preconditions"), 0, "branch and readiness are checked first");
});

test("drift is merged forward before anything is derived from the tree", () => {
  assert.ok(STEPS.indexOf("sync") < STEPS.indexOf("context"),
    "context and regeneration must see the merged tree, or the gate re-runs on a stale one");
  assert.equal(syncAction({ base: "main", behind: 0 }), "current");
  assert.equal(syncAction({ base: "main", behind: 7 }), "merge");
  // Unknowable drift is a refusal, never read as "current".
  assert.equal(syncAction({ base: "main", behind: null }), "unknown");
  assert.equal(syncAction({ base: "main", behind: Number.NaN }), "unknown");
  assert.equal(syncAction({ base: "release", behind: 3 }), "unsupported-base");
});

test("gate:context output below the floor is unreadable, not empty", () => {
  const ok = { changedFileCount: 2, trailers: [], derivedArtifacts: [] };
  assert.deepEqual(parseContext(`> dpf@ gate:context\n${JSON.stringify(ok)}`), ok);
  // Parses, but lacks the fields: a contract change must not read as "no obligations".
  assert.equal(parseContext(JSON.stringify({ changedFileCount: 2 })), null);
  assert.equal(parseContext("ELIFECYCLE  Command failed"), null);
  assert.equal(parseContext("{ not json"), null);
});

test("a `--` forwarded by pnpm does not swallow the flag after it", () => {
  // pnpm 10 passes `pnpm gate:local -- --message-file m` through as
  // ["--", "--message-file", "m"]; util.parseArgs would read that as positionals.
  assert.equal(gateLocalArgs(["--", "--message-file", "m"]).messageFile, "m");
  assert.equal(gateLocalArgs(["--message-file", "m"]).messageFile, "m");
});

test("a refusal before the lease is not reported as a verdict on this SHA", () => {
  // Observed on this branch's first landing: preflight refused, the record was
  // still bound to an older SHA, and the old message sent the reader to it.
  const stale = parseGateStatus(JSON.stringify({ verdict: "STALE", headSha: "b", boundSha: "a" }));
  assert.equal(gateFailureSite(stale, "b"), "preflight");
  const bound = parseGateStatus(JSON.stringify({ verdict: "FAIL", headSha: "b", boundSha: "b" }));
  assert.equal(gateFailureSite(bound, "b"), "verdict");
  assert.equal(gateFailureSite(parseGateStatus("ELIFECYCLE"), "b"), "unknown");
  assert.equal(parseGateStatus(JSON.stringify({ verdict: "PASS" })), null, "below the floor");
});

test("a PASS already recorded for HEAD is landed, not merged forward and re-gated", () => {
  // Observed on PR #6029: gate:wait hit its deadline, the durable resumer later
  // recorded PASS on HEAD, and re-running land would have merged main, minted a
  // new SHA and queued another gate — the merge queue re-tests against main anyway.
  const pass = (boundSha, extra = {}) => parseGateStatus(JSON.stringify(
    { verdict: "PASS", headSha: "head", boundSha, ...extra }));
  const decide = (status, more = {}) =>
    recordedPassAction({ status, headSha: "head", dirty: false, mergeable: "MERGEABLE", ...more }).action;

  // PASS + current: straight to push and PR. No PR yet, or GitHub not done computing, is not a conflict.
  assert.equal(decide(pass("head")), "land-recorded-pass");
  assert.equal(decide(pass("head"), { mergeable: null }), "land-recorded-pass");
  assert.equal(decide(pass("head"), { mergeable: "UNKNOWN" }), "land-recorded-pass");
  // PASS + conflicting: the queue cannot test what does not merge, so merge forward.
  assert.equal(decide(pass("head"), { mergeable: "CONFLICTING" }), "gate");
  // No PASS: the gate has not decided, or decided against.
  assert.equal(decide(parseGateStatus(JSON.stringify({ verdict: "FAIL", headSha: "head", boundSha: "head" }))), "gate");
  assert.equal(decide(parseGateStatus("ELIFECYCLE")), "gate", "unreadable status is never a PASS");
  // A PASS bound to an older SHA says nothing about these bytes.
  assert.equal(decide(pass("older")), "gate");
  assert.equal(decide(pass("")), "gate");
  // Nor does a PASS cover uncommitted changes, or a test stub cover anything.
  assert.equal(decide(pass("head"), { dirty: true }), "gate");
  assert.equal(decide(pass("head", { testStub: true })), "gate");
});

test("publish pushes exactly once, and a refused push is reported, never retried", () => {
  // Plan 2026-10-02 item 9: every `git push` can claim a new gate lease, so a
  // second push "just to read the refusal" can overwrite a recorded PASS.
  const calls = [];
  const failed = publicationScenario({ branch: "b", pushRefused: true });
  const exec = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    return failed.runner(cmd, args);
  };
  const refusal = publish({ branch: "b", base: "main", title: "t", body: "", dry: false, log: () => {}, runner: exec });
  assert.equal(refusal?.step, "push");
  assert.equal(calls.filter(c => c.startsWith("git push")).length, 1);
  assert(!calls.slice(calls.indexOf("git push -u origin b") + 1).some(c => /^git push|^gh pr (?:create|merge)/.test(c)), "no mutation after a refusal");

  calls.length = 0;
  const scenario = publicationScenario({ branch: "b" });
  const okExec = (cmd, args, options) => {
    calls.push([cmd, ...args].join(" "));
    return scenario.runner(cmd, args, options);
  };
  assert.equal(publish({ branch: "b", base: "main", title: "t", body: "x", dry: false, log: () => {}, runner: okExec }), null);
  assert.equal(calls.filter((c) => c.startsWith("git push")).length, 1);
});

test("Windows landing invokes a real pnpm shim with literal argv and preserves child failure", { skip: process.platform !== "win32" }, async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "dpf land shim "));
  try {
    const command = join(dir, "pnpm.cmd");
    writeFileSync(command, "@exit /b 99\r\n");
    writeFileSync(join(dir, "pnpm.cjs"), "process.stdout.write(JSON.stringify(process.argv.slice(2))); process.exit(process.argv.includes('--fail') ? 7 : 0);");
    const args = ["space value", "a&b", "%PATH%", 'quote"literal'];
    const passed = run(command, args, { capture: true });
    assert.equal(passed.ok, true, passed.out);
    assert.deepEqual(JSON.parse(passed.out), args);
    const failed = run(command, [...args, "--fail"], { capture: true, allowFail: true });
    assert.equal(failed.ok, false);
    assert.equal(failed.status, 7);
    assert.deepEqual(JSON.parse(failed.out), [...args, "--fail"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("landing retains spawn errors when callers inspect failures", () => {
  for (const allowFail of [false, true]) {
    const result = run("dpf-nonexistent-executable-for-test-101b1d22", [], { capture: true, allowFail });
    assert.equal(result.ok, false);
    assert.equal(result.status, null);
    assert.match(result.out, /ENOENT/);
  }
});
// Real command shapes and API fields, with every external action intercepted.
const PUBLISH_HEAD = 'a'.repeat(40);
function publicationScenario(options = {}) {
  const branch = options.branch ?? 'codex/publication-test';
  const calls = [], messages = [];
  let created = false, enabled = false, raced = false;
  const pushOptions = [];
  const pr = { number: 7051, state: 'OPEN', headRefName: branch, baseRefName: 'main',
    headRefOid: options.observedHead ?? PUBLISH_HEAD, isCrossRepository: false };
  const runner = (command, args, execution) => {
    calls.push([command, ...args]);
    const ok = out => ({ ok: true, status: 0, out });
    if (command === 'git' && args[0] === 'push') {
      pushOptions.push(execution);
      if (options.pushRaced) { raced = true; return { ok: false, status: 1, out: 'remote: error: GH006: protected branch hook declined' }; }
      if (options.pushRefused) return { ok: false, status: 1, out: 'remote refused push' };
    }
    if (command === 'git') return ok(args[0] === 'rev-parse' ? PUBLISH_HEAD : args[0] === 'remote' ? 'https://github.com/OpenDigitalProductFactory/opendigitalproductfactory.git' : '');
    if (command === process.execPath) return options.policyRefused
      ? { ok: false, status: 1, out: 'stale-receipt' } : ok('fresh-receipt');
    if (args[0] === 'repo') return ok('OpenDigitalProductFactory/opendigitalproductfactory');
    if (args[0] === 'pr' && args[1] === 'view') return ok(args.includes('.number') ? '7008' : '');
    if (args[0] === 'pr' && args[1] === 'list') {
      if (options.listFailed) return { ok: false, status: 1, out: 'unavailable' };
      return ok(JSON.stringify(options.ambiguous ? [pr, { ...pr, number: 7052 }]
        : options.historicalOnly && !created ? [] : [pr]));
    }
    if (args[0] === 'pr' && args[1] === 'create') {
      created = true; return ok('https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/pull/7051');
    }
    if (args[0] === 'pr' && args[1] === 'merge') {
      enabled = true;
      return options.enableRefused ? { ok: false, status: 1, out: 'request refused' } : ok('');
    }
    if (args[0] === 'api') {
      if (options.observationFailed) return ok(JSON.stringify({ errors: [{ message: 'unavailable' }], data: null }));
      const state = raced ? 'queued' : enabled ? options.after ?? 'queued' : options.before ?? 'unconfirmed';
      const row = { ...pr, ...(options.changesRequested ? { reviewDecision: 'CHANGES_REQUESTED' } : {}), state: state === 'merged' ? 'MERGED' : 'OPEN',
        autoMergeRequest: state === 'auto' ? { mergeMethod: 'SQUASH' } : null,
        mergeQueueEntry: state === 'queued' ? { id: 'MQE-test', state: 'AWAITING_CHECKS', position: 1 } : null };
      if (state === 'partial') delete row.autoMergeRequest;
      return ok(JSON.stringify({ data: { repository: { pullRequest: row } } }));
    }
    throw new Error('Unexpected intercepted command: ' + command + ' ' + args.join(' '));
  };
  return { branch, calls, messages, pushOptions, runner, log: value => messages.push(value),
    publish() { return publish({ branch, base: 'main', title: 'fix: publication', body: 'reviewed body', dry: false, log: this.log, runner }); } };
}

test('historical merged PR is excluded; a new current OPEN PR is created and explicitly targeted', () => {
  const fixture = publicationScenario({ historicalOnly: true });
  assert.equal(fixture.publish(), null);
  assert(fixture.calls.some(call => call[0] === 'gh' && call[1] === 'pr' && call[2] === 'create'));
  assert(!fixture.calls.some(call => call.includes('.number')), 'never reuse historical implicit pr view');
  const selection = fixture.calls.find(call => call[1] === 'pr' && call[2] === 'list');
  assert(selection.includes('--state') && selection.includes('open') && selection.includes(fixture.branch));
  const request = fixture.calls.find(call => call[1] === 'pr' && call[2] === 'merge');
  assert(request.includes('7051'), 'enqueue the exact observed current PR');
});

for (const before of ['queued', 'auto']) test(`replacement of a past ${before} head refuses before push or queue mutation`, () => {
  const old = 'b'.repeat(40);
  const fixture = publicationScenario({ observedHead: old, before });
  const refusal = fixture.publish();
  assert.equal(refusal.step, 'push');
  assert.match(refusal.message, /7051.*bbbbbbbbbbbb.*aaaaaaaaaaaa/);
  assert.match(refusal.next, /authorized PR owner/);
  assert(!fixture.calls.some(call => call.includes('push') || call.includes('merge')));
});

test('GH006 racing with queue admission streams push output and reads back without retry', () => {
  const fixture = publicationScenario({ observedHead: 'b'.repeat(40), pushRaced: true });
  const stopped = fixture.publish();
  assert.equal(stopped.step, 'push');
  assert.match(stopped.message, /7051.*merge queue.*bbbbbbbbbbbb/);
  assert.match(fixture.messages.join('\n'), /GH006/);
  assert.equal(fixture.pushOptions.length, 1);
  assert.notEqual(fixture.pushOptions[0]?.capture, true, 'normal Git hook progress is streamed');
  assert.equal(fixture.calls.filter(c => c.includes('graphql')).length, 2, 'read-only diagnosis after the refusal');
  assert(!fixture.calls.some(c => c.includes('merge')));
});

test('outstanding changes requested refuses explicit land auto-merge', () => {
  const fixture = publicationScenario({ changesRequested: true });
  assert.equal(fixture.publish()?.step, 'auto-merge');
  assert(!fixture.calls.some(call => call.includes('merge')));
});

test('actual queue entry with null autoMergeRequest is success without another enable', () => {
  const fixture = publicationScenario({ before: 'queued' });
  assert.equal(fixture.publish(), null);
  assert(!fixture.calls.some(call => call[1] === 'pr' && call[2] === 'merge'));
  assert.match(fixture.messages.join('\n'), /queued/i);
  assert.doesNotMatch(fixture.messages.join('\n'), /enable it by hand|did NOT take/);
});

test('actual merged result is distinguished from a queue request', () => {
  const fixture = publicationScenario({ after: 'merged' });
  assert.equal(fixture.publish(), null);
  assert.match(fixture.messages.join('\n'), /merged/i);
});

test('auto-merge requested is observed without inventing queue membership', () => {
  const fixture = publicationScenario({ before: 'auto' });
  assert.equal(fixture.publish(), null);
  assert(!fixture.calls.some(call => call[1] === 'pr' && call[2] === 'merge'));
  assert.match(fixture.messages.join('\n'), /requested/i);
});

for (const [name, options] of [
  ['failed current-PR read', { listFailed: true }],
  ['ambiguous current PR', { ambiguous: true }],
  ['wrong current source', { observedHead: 'b'.repeat(40) }],
  ['failed GraphQL read', { observationFailed: true }],
  ['partial API observation', { before: 'partial' }],
]) test(name + ' refuses instead of claiming publication or enabling', () => {
  const fixture = publicationScenario(options);
  assert(fixture.publish(), 'unproven state must return a refusal');
  assert(!fixture.calls.some(call => call[1] === 'pr' && call[2] === 'merge'));
});

test('a refused enqueue is attempted once and reported as refused', () => {
  const fixture = publicationScenario({ enableRefused: true });
  assert.equal(fixture.publish()?.step, 'auto-merge');
  assert.equal(fixture.calls.filter(call => call[1] === 'pr' && call[2] === 'merge').length, 1);
});

test('successful enable with no confirmed queue or auto-merge remains unconfirmed', () => {
  const fixture = publicationScenario({ after: 'unconfirmed' });
  assert.equal(fixture.publish()?.step, 'auto-merge');
  assert.equal(fixture.calls.filter(call => call[1] === 'pr' && call[2] === 'merge').length, 1);
  assert.doesNotMatch(fixture.messages.join('\n'), /enable it by hand/);
});

test('post-push resume preserves the qualified target and never pushes, gates or reviews again', async () => {
  const landing = await import('./land-branch.mjs');
  assert.equal(typeof landing.resumePublished, 'function');
  const fixture = publicationScenario({ historicalOnly: true });
  const status = { verdict: 'PASS', headSha: PUBLISH_HEAD, boundSha: PUBLISH_HEAD,
    boundBranch: fixture.branch, evidenceId: 'canonical-real-evidence', testStub: false };
  assert.equal(landing.resumePublished({ branch: fixture.branch, base: 'main', title: 'fix: publication', body: 'body',
    headSha: PUBLISH_HEAD, expectedHeadSha: PUBLISH_HEAD, remoteHeadSha: PUBLISH_HEAD, dirty: false, status,
    context: buildGateContext({ changedFiles: [], repoRoot: process.cwd() }), dry: false,
    log: fixture.log, runner: fixture.runner }), null);
  assert(!fixture.calls.some(call => call[0] === 'git' && ['push', 'merge', 'commit'].includes(call[1])));
  assert(!fixture.calls.some(call => call.some(arg => /^(gate:wait|pregate|review_semantic_change)$/.test(arg))));
  assert(fixture.calls.some(call => call[0] === process.execPath && call.some(arg => arg.endsWith('semantic-review-gate.mjs'))),
    'validate the existing semantic receipt under current policy, without a new review');
});

test('resume rejects dirty, mismatched, stale, test-stub and unbound targets before publication', async () => {
  const landing = await import('./land-branch.mjs');
  assert.equal(typeof landing.resumePublished, 'function');
  for (const changes of [{ dirty: true }, { expectedHeadSha: 'b'.repeat(40) }, { remoteHeadSha: null },
    { status: { verdict: 'STALE' } }, { status: { verdict: 'PASS', boundSha: PUBLISH_HEAD, testStub: true } },
    { status: { verdict: 'PASS', boundSha: PUBLISH_HEAD, boundBranch: 'foreign', evidenceId: 'x' } }]) {
    const fixture = publicationScenario();
    const refusal = landing.resumePublished({ branch: fixture.branch, base: 'main', title: 't', body: 'b',
      headSha: PUBLISH_HEAD, expectedHeadSha: PUBLISH_HEAD, remoteHeadSha: PUBLISH_HEAD, dirty: false,
      status: { verdict: 'PASS', headSha: PUBLISH_HEAD, boundSha: PUBLISH_HEAD,
        boundBranch: fixture.branch, testStub: false, evidenceId: 'canonical-real-evidence' },
      context: buildGateContext({ changedFiles: [], repoRoot: process.cwd() }), dry: false,
      log: fixture.log, runner: fixture.runner, ...changes });
    assert(refusal); assert.equal(fixture.calls.length, 0);
  }
});

test('resume stops at existing semantic policy refusal without recording or replaying review', async () => {
  const landing = await import('./land-branch.mjs');
  assert.equal(typeof landing.resumePublished, 'function');
  const fixture = publicationScenario({ policyRefused: true });
  const refusal = landing.resumePublished({ branch: fixture.branch, base: 'main', title: 't', body: 'b',
    headSha: PUBLISH_HEAD, expectedHeadSha: PUBLISH_HEAD, remoteHeadSha: PUBLISH_HEAD, dirty: false,
    status: { verdict: 'PASS', headSha: PUBLISH_HEAD, boundSha: PUBLISH_HEAD,
      boundBranch: fixture.branch, testStub: false, evidenceId: 'canonical-real-evidence' },
    context: buildGateContext({ changedFiles: [], repoRoot: process.cwd() }), dry: false,
    log: fixture.log, runner: fixture.runner });
  assert.equal(refusal?.step, 'semantic-review');
  assert(!fixture.calls.some(call => call[0] === 'gh'));
});

function resumeWorktreeScenario(options = {}) {
  const publication = publicationScenario({ historicalOnly: true });
  const target = '/governed/unchanged-finance-topic';
  const reads = [];
  const runner = (command, args, settings) => {
    assert.equal(settings.cwd, target, 'every child reads the candidate, not the helper checkout');
    reads.push([command, ...args]);
    const key = [command, ...args].join(' ');
    if (key === options.failCommand) return { ok: false, status: 1, out: options.misleadingOutput ?? '' };
    const ok = out => ({ ok: true, status: 0, out });
    if (key === 'git branch --show-current') return ok(publication.branch);
    if (key === 'git rev-parse HEAD') return ok(PUBLISH_HEAD);
    if (key === 'git status --porcelain') return ok(options.dirty ? ' M source.ts' : '');
    if (args[0] === 'ls-remote') return ok(options.remote ?? `${PUBLISH_HEAD}\trefs/heads/${publication.branch}\n`);
    if (args.includes('pregate:status')) return ok(JSON.stringify({ verdict: 'PASS', headSha: PUBLISH_HEAD,
      boundSha: PUBLISH_HEAD, boundBranch: publication.branch, evidenceId: 'real-qualified-evidence', testStub: false }));
    if (args.includes('gate:context')) return ok(JSON.stringify(buildGateContext({ changedFiles: [], repoRoot: process.cwd() })));
    return publication.runner(command, args, settings);
  };
  return { publication, target, reads, runner };
}

test('cross-checkout resume orchestration uses only target reads and explicitly binds the queue mutation', async () => {
  const { resumeFromWorktree } = await import('./land-branch.mjs');
  const scenario = resumeWorktreeScenario();
  assert.equal(resumeFromWorktree({ ...scenario, base: 'main', title: 'fix: resume', body: 'reviewed body',
    expectedHeadSha: PUBLISH_HEAD, dry: false, log: scenario.publication.log,
    readinessProbe: target => { assert.equal(target, scenario.target); return { status: 'compile-ready' }; } }), null);
  const enable = scenario.reads.find(call => call[1] === 'pr' && call[2] === 'merge');
  assert.deepEqual(enable.slice(-2), ['--match-head-commit', PUBLISH_HEAD]);
  assert(!scenario.reads.some(call => call[0] === 'git' && ['push', 'merge', 'commit'].includes(call[1])));
  assert(!scenario.reads.some(call => call.some(arg => ['gate:wait', 'gate:local', 'pregate'].includes(arg))));
});

for (const [name, options] of [
  ['failed cleanliness read', { failCommand: 'git status --porcelain' }],
  ['failed HEAD read with plausible output', { failCommand: 'git rev-parse HEAD', misleadingOutput: PUBLISH_HEAD }],
  ['failed branch read', { failCommand: 'git branch --show-current' }],
  ['dirty candidate', { dirty: true }],
  ['ambiguous remote', { remote: `${PUBLISH_HEAD} refs/heads/codex/current\n${PUBLISH_HEAD} refs/heads/codex/other` }],
  ['wrong remote', { remote: `${'b'.repeat(40)} refs/heads/codex/current` }],
  ['failed status read', { failCommand: 'pnpm -s pregate:status --json' }],
  ['failed context read', { failCommand: 'pnpm -s gate:context --json' }],
]) test('resume orchestration fails closed on ' + name, async () => {
  const { resumeFromWorktree } = await import('./land-branch.mjs');
  const scenario = resumeWorktreeScenario(options);
  const refusal = resumeFromWorktree({ ...scenario, base: 'main', title: 'fix: resume', body: 'b',
    expectedHeadSha: PUBLISH_HEAD, dry: false, log: scenario.publication.log,
    readinessProbe: () => ({ status: 'compile-ready' }) });
  assert(refusal);
  assert(!scenario.reads.some(call => call[0] === 'gh'), 'unqualified reads cannot reach publication');
});

test('resume dry-run observes qualification without any publication or semantic action', async () => {
  const { resumeFromWorktree } = await import('./land-branch.mjs');
  const scenario = resumeWorktreeScenario();
  assert.equal(resumeFromWorktree({ ...scenario, base: 'main', body: '', expectedHeadSha: PUBLISH_HEAD,
    dry: true, log: scenario.publication.log, readinessProbe: () => ({ status: 'compile-ready' }) }), null);
  assert(!scenario.reads.some(call => call[0] === 'gh' || call[0] === process.execPath));
});

test('PR creation preserves the reviewed body bytes using a private temporary body file', async () => {
  const { readFileSync, statSync, existsSync } = await import('node:fs');
  const scenario = publicationScenario({ historicalOnly: true });
  const body = 'Line one\n\nLiteral `code`, $(not-a-command), and ${notAnExpansion}.\n';
  let savedPath;
  const runner = (command, args, settings) => {
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      savedPath = args[args.indexOf('--body-file') + 1];
      assert.equal(readFileSync(savedPath, 'utf8'), body);
      if (process.platform !== 'win32') assert.equal(statSync(savedPath).mode & 0o777, 0o600);
      assert(!args.includes('--body'));
    }
    return scenario.runner(command, args, settings);
  };
  assert.equal(publish({ branch: scenario.branch, base: 'main', title: 'fix: body', body,
    dry: false, log: scenario.log, runner }), null);
  assert(savedPath && !existsSync(savedPath), 'only the helper-owned temporary body is cleaned');
});

test('unready target is refused before any Git or publication command', async () => {
  const { resumeFromWorktree } = await import('./land-branch.mjs');
  const scenario = resumeWorktreeScenario();
  assert(resumeFromWorktree({ ...scenario, base: 'main', expectedHeadSha: PUBLISH_HEAD,
    log: scenario.publication.log, readinessProbe: () => ({ status: 'source-only' }) }));
  assert.equal(scenario.reads.length, 0);
});

test('real CLI rejects incomplete resume identity before invoking target commands', async () => {
  const { spawnSync } = await import('node:child_process');
  for (const args of [['--worktree', '/does-not-exist'],
    ['--resume-publication', '--worktree', '/does-not-exist', '--expected-head', 'invalid']]) {
    const result = spawnSync(process.execPath, ['scripts/land-branch.mjs', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /require --resume-publication|exact qualified commit/);
    assert.doesNotMatch(result.stdout, /pushing|opening the current PR|resuming already-pushed/);
  }
});

test("land skips the local-CI slot only when push-exempt says the diff is exempt", () => {
  assert.equal(localCiGateAction({ exitStatus: 0 }), "skip-local-ci");
  // not exempt (runtime-bound file or stale artifact)
  assert.equal(localCiGateAction({ exitStatus: 1 }), "wait-local-ci");
  // admission error, unreadable merge-base, non-main base: fail closed
  assert.equal(localCiGateAction({ exitStatus: 2 }), "wait-local-ci");
  assert.equal(localCiGateAction({ exitStatus: null }), "wait-local-ci");
});

// BI-D2DFD4B9: the squash is built from commit BODIES, so the declaration must be
// in a body, be checked against the refreshed base and the exact candidate at the
// publication boundary, and rest on a surviving regular added/modified test file.
// These tests use real Git: a stub would only prove the stub.
const preventionValues = (extra = {}) => ({ "break-fix": [], prevents: [], "prevention-elsewhere": [], ...extra });
const DECLARED = preventionValues({ prevents: ["BI-8FA70D85"] });

function scratchRepo() {
  const root = mkdtempSync(join(tmpdir(), "dpf-prevention-"));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };
  const git = (cwd, ...args) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  const origin = join(root, "origin");
  const work = join(root, "work");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  git(origin, "commit", "-q", "--allow-empty", "-m", "base");
  git(root, "clone", "-q", origin, work);
  git(work, "switch", "-q", "-c", "topic");
  const runner = (command, args) => {
    const r = spawnSync(command, args, { cwd: work, encoding: "utf8", env });
    return { ok: r.status === 0, status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  const write = (cwd, path, text = "x\n") => {
    mkdirSync(join(cwd, path, ".."), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  const commit = (cwd, message) => {
    git(cwd, "add", "-A");
    const file = join(root, `msg-${Math.random().toString(16).slice(2)}.txt`);
    writeFileSync(file, message);
    git(cwd, "commit", "-q", "-F", file);
  };
  const head = () => git(work, "rev-parse", "HEAD").trim();
  const advanceOriginTo = (sha) => {
    git(origin, "fetch", "-q", work, `${sha}:refs/heads/incoming`);
    git(origin, "merge", "-q", "--ff-only", "incoming");
  };
  const fetchOrigin = () => git(work, "fetch", "-q", "origin");
  return { root, origin, work, git, runner, write, commit, head, advanceOriginTo, fetchOrigin,
    cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const verify = (r, values = DECLARED) => verifyCandidate({ values, baseRef: "origin/main", headRef: "HEAD", runner: r.runner });
const declaredCommit = (r, extra = "") => {
  r.write(r.work, "scripts/x.mjs");
  r.write(r.work, "scripts/x.test.mjs");
  r.commit(r.work, `fix: guard\n\nPrevents BI-8FA70D85\n${extra}`);
};

test("land writes a declared Prevents line into the commit body and the committed body verifies", () => {
  const r = scratchRepo();
  try {
    const plan = landingPrevention({ values: DECLARED, message: "fix: isolate\n\nBacklog: BI-8FA70D85\n" });
    assert.equal(plan.ok, true);
    assert.match(plan.message, /\n\nBacklog: BI-8FA70D85\nPrevents BI-8FA70D85\n$/);
    r.write(r.work, "scripts/x.mjs");
    r.write(r.work, "scripts/x.test.mjs");
    r.commit(r.work, plan.message);
    assert.equal(verify(r).ok, true);
  } finally { r.cleanup(); }
});

test("the early preflight reads no Git at all: stale local refs cannot refuse valid work (Codex P2)", () => {
  const plan = landingPrevention({ values: DECLARED, message: "fix: restores a test\n", runner: () => { throw new Error("no Git read allowed"); } });
  assert.equal(plan.ok, true);
  assert.match(plan.message, /^Prevents BI-8FA70D85$/m);
  const none = landingPrevention({ values: preventionValues(), message: "feat: x\r\n\r\nBacklog: BI-FEAT0001  \r\n" });
  assert.equal(none.message, "feat: x\r\n\r\nBacklog: BI-FEAT0001  \r\n", "ordinary bytes unchanged");
  assert.deepEqual(none.undeclaredCitations, ["BI-FEAT0001"]);
});

test("a subject-only declaration is not verified, because the landed body is empty (Codex P1)", () => {
  const r = scratchRepo();
  try {
    r.write(r.work, "scripts/x.mjs");
    r.write(r.work, "scripts/x.test.mjs");
    r.commit(r.work, "Prevents BI-8FA70D85\n");
    assert.equal(r.git(r.work, "log", "-1", "--format=%b").trim(), "");
    assert.equal(verify(r).ok, false);
  } finally { r.cleanup(); }
});

test("a deleted test, or a symlink named like one, is not a guard (Codex P2, hygiene)", () => {
  const r = scratchRepo();
  try {
    r.write(r.origin, "scripts/x.mjs");
    r.write(r.origin, "scripts/x.test.mjs");
    r.git(r.origin, "add", "-A");
    r.git(r.origin, "commit", "-q", "-m", "tracked test");
    r.git(r.work, "pull", "-q", "origin", "main");
    rmSync(join(r.work, "scripts/x.test.mjs"));
    r.write(r.work, "scripts/x.mjs", "changed\n");
    r.commit(r.work, "fix: thing\n\nPrevents BI-8FA70D85\n");
    assert.equal(verify(r).ok, false, "the committed candidate has no surviving test");
  } finally { r.cleanup(); }
  const link = scratchRepo();
  try {
    link.write(link.work, "scripts/x.mjs");
    symlinkSync("does-not-exist", join(link.work, "scripts/dangling.test.mjs"));
    link.commit(link.work, "fix: thing\n\nPrevents BI-8FA70D85\n");
    assert.equal(verify(link).ok, false, "a dangling symlink is not a regular test file");
  } finally { link.cleanup(); }
});

test("transport-unsafe separators in a landed body refuse the declaration, on real Git output (P2-3)", () => {
  for (const unsafe of ["\x1e", "\x1f"]) {
    const r = scratchRepo();
    try {
      r.write(r.work, "scripts/x.mjs");
      r.write(r.work, "scripts/x.test.mjs");
      r.commit(r.work, `fix: guard\n\nnoise${unsafe}\nPrevents BI-8FA70D85\n`);
      assert.equal(verify(r).ok, false, JSON.stringify(unsafe));
      assert.equal(verify(r, preventionValues()).ok, true, "nothing declared, nothing examined");
    } finally { r.cleanup(); }
  }
});

test("a path with spaces or a newline is read whole, not split (NUL framing)", () => {
  const r = scratchRepo();
  try {
    r.write(r.work, "scripts/odd name\nwith newline.test.mjs");
    r.commit(r.work, "fix: x\n\nPrevents BI-8FA70D85\n");
    assert.equal(verify(r).ok, true);
  } finally { r.cleanup(); }
});

test("the declaration is checked against the refreshed base: a moved base empties the range (Codex P1)", () => {
  const r = scratchRepo();
  try {
    declaredCommit(r);
    r.write(r.work, "docs/unrelated.md");
    r.commit(r.work, "docs: unrelated\n");
    assert.equal(verify(r).ok, true, "stale origin/main: still looks fine");
    r.advanceOriginTo(r.git(r.work, "rev-parse", "HEAD~1").trim());
    r.fetchOrigin();
    const refreshed = verify(r);
    assert.equal(refreshed.ok, false);
    assert.match(refreshed.message, /refreshed base/);
  } finally { r.cleanup(); }
});

// ── the publication boundary: what main() calls after any gate wait ─────────
// The wait can move the base ref (the local-CI runner refreshes it) and can
// replace HEAD; the claim must be re-checked against the exact SHAs published.
function boundary(r, overrides = {}) {
  const published = [];
  const refreshes = [];
  const args = {
    values: DECLARED, base: "main", branch: "topic", title: "t", body: "", dry: false, log: () => {},
    expectedHead: r.head(), runner: r.runner,
    refreshBase: () => { refreshes.push("refresh"); r.fetchOrigin(); },
    publisher: (input) => { published.push(input); return null; },
    ...overrides,
  };
  return { args, published, refreshes, run: () => publishDeclared(args) };
}

test("boundary: an unchanged qualified candidate publishes exactly the verified SHA", () => {
  const r = scratchRepo();
  try {
    declaredCommit(r);
    const b = boundary(r);
    assert.equal(b.run(), null);
    assert.equal(b.published.length, 1);
    assert.equal(b.published[0].pinnedHeadSha, r.head());
    assert.deepEqual(b.refreshes, ["refresh"], "the base is refreshed at the boundary, after any wait");
  } finally { r.cleanup(); }
});

test("boundary: the base moving during the wait refuses before any push (Codex P1-1)", () => {
  const r = scratchRepo();
  try {
    declaredCommit(r);
    r.write(r.work, "docs/unrelated.md");
    r.commit(r.work, "docs: unrelated\n");
    const b = boundary(r, { refreshBase: () => {
      r.advanceOriginTo(r.git(r.work, "rev-parse", "HEAD~1").trim());
      r.fetchOrigin();
    } });
    const refusal = b.run();
    assert.equal(refusal?.step, "prevention");
    assert.equal(b.published.length, 0, "nothing was pushed");
  } finally { r.cleanup(); }
});

test("boundary: a HEAD replaced during the wait, with the identical tree and no declaration, is refused (Codex P1-1)", () => {
  const r = scratchRepo();
  try {
    declaredCommit(r);
    const qualified = r.head();
    const tree = r.git(r.work, "rev-parse", "HEAD^{tree}").trim();
    const replacement = r.git(r.work, "commit-tree", tree, "-p", r.git(r.work, "rev-parse", "HEAD^").trim(), "-m", "fix: guard\n").trim();
    r.git(r.work, "reset", "-q", "--hard", replacement);
    assert.notEqual(r.head(), qualified);
    assert.equal(r.git(r.work, "rev-parse", "HEAD^{tree}").trim(), tree);
    const b = boundary(r, { expectedHead: qualified });
    const refusal = b.run();
    assert.equal(refusal?.step, "prevention");
    assert.match(refusal.message, /qualified|changed/i);
    assert.equal(b.published.length, 0);
  } finally { r.cleanup(); }
});

test("boundary: a failed base refresh refuses a declaration, and an ordinary landing is untouched", () => {
  const r = scratchRepo();
  try {
    declaredCommit(r);
    const failing = boundary(r, { refreshBase: () => { throw new Error("offline"); } });
    assert.equal(failing.run()?.step, "prevention");
    assert.equal(failing.published.length, 0);

    const ordinary = boundary(r, { values: preventionValues(), expectedHead: "unused" });
    assert.equal(ordinary.run(), null);
    assert.equal(ordinary.refreshes.length, 0, "no declaration: no extra fetch, no Git read");
    assert.equal(ordinary.published[0].pinnedHeadSha, undefined, "ordinary publish is not pinned");
  } finally { r.cleanup(); }
});

test("a pinned publish pushes that SHA, and refuses when HEAD is no longer it", () => {
  const sha = "a".repeat(40);
  const calls = [];
  const runner = (command, args) => {
    calls.push([command, ...args].join(" "));
    if (command === "git" && args[0] === "rev-parse") return { ok: true, status: 0, out: `${sha}\n` };
    if (command === "git" && args[0] === "remote") return { ok: true, status: 0, out: "https://github.com/example/repo.git\n" };
    if (command === "gh" && args[0] === "pr" && args[1] === "list") return { ok: true, status: 0, out: "[]" };
    if (command === "git" && args[0] === "push") return { ok: true, status: 0, out: "" };
    return { ok: false, status: 1, out: "" };
  };
  publish({ branch: "b", base: "main", title: "t", body: "", dry: false, log: () => {}, runner, pinnedHeadSha: sha });
  assert.ok(calls.includes(`git push origin ${sha}:refs/heads/b`), calls.join("\n"));
  assert.ok(!calls.includes("git push -u origin b"), "the moving branch name is not re-resolved");

  calls.length = 0;
  const refusal = publish({ branch: "b", base: "main", title: "t", body: "", dry: false, log: () => {}, runner, pinnedHeadSha: "b".repeat(40) });
  assert.equal(refusal?.step, "push");
  assert.ok(!calls.some((c) => c.startsWith("git push")), "no push of a different commit");
});

test("prevention flags are limited to canonical main; ordinary --base is unchanged (P2-2)", () => {
  assert.equal(declarationBaseRefusal(DECLARED, "main"), null);
  assert.equal(declarationBaseRefusal(preventionValues(), "stable"), null);
  const refusal = declarationBaseRefusal(DECLARED, "stable");
  assert.equal(refusal?.step, "prevention");
  assert.match(refusal.message, /main/);
});

test("the optional reminder read is best-effort and never throws", () => {
  const r = scratchRepo();
  try {
    assert.equal(readOptionalMessage(r.root), null, "a directory is not a message");
    assert.equal(readOptionalMessage(join(r.root, "missing.txt")), null);
    const file = join(r.root, "m.txt");
    writeFileSync(file, "a\r\n\r\nb  \r\n");
    assert.equal(readOptionalMessage(file), "a\r\n\r\nb  \r\n", "bytes preserved");
  } finally { r.cleanup(); }
});

test("land refuses a break-fix with no prevention disposition before any gate work", () => {
  const plan = landingPrevention({ values: preventionValues({ "break-fix": ["BI-8FA70D85"] }), message: "fix: isolate\n" });
  assert.equal(plan.ok, false);
  assert.equal(plan.step, "prevention");
});

// ── Codex FAIL c8c27d6b ───────────────────────────────────────────────────
// 1. The base is resolved ONCE inside the boundary and used as a literal SHA.
test("boundary: merge-base, diff and log read one pinned base SHA, never the moving ref (Codex P1)", () => {
  const r = scratchRepo();
  try {
    declaredCommit(r);
    const baseSha = r.git(r.work, "rev-parse", "origin/main").trim();
    const reads = [];
    const spy = (command, args) => { if (command === "git") reads.push(args); return r.runner(command, args); };
    const b = boundary(r, { runner: spy });
    assert.equal(b.run(), null);
    const history = reads.filter((a) => ["merge-base", "diff", "log"].includes(a[0]));
    assert.ok(history.length >= 3, JSON.stringify(history));
    for (const args of history) assert.ok(!args.some((a) => /origin\/main/.test(a)), `a moving ref was read: ${args.join(" ")}`);
    assert.ok(history.some((a) => a.includes(baseSha)), "the literal base SHA is what was read");
  } finally { r.cleanup(); }
});

test("boundary: the tracking ref moving between the reads refuses and pushes nothing (Codex P1)", () => {
  const r = scratchRepo();
  try {
    declaredCommit(r);
    let moved = false;
    const moving = (command, args) => {
      const result = r.runner(command, args);
      if (!moved && command === "git" && args[0] === "merge-base") {
        moved = true;
        r.write(r.origin, "docs/other.md");
        r.git(r.origin, "add", "-A");
        r.git(r.origin, "commit", "-q", "-m", "other work lands on main");
        r.fetchOrigin();
      }
      return result;
    };
    const b = boundary(r, { runner: moving });
    const refusal = b.run();
    assert.equal(moved, true, "the fixture moved the base between reads");
    assert.equal(refusal?.step, "prevention");
    assert.match(refusal.message, /moved|changed/i);
    assert.equal(b.published.length, 0, "nothing was pushed");
  } finally { r.cleanup(); }
});

// 2. The framing rule covers the whole planned message, every committed subject and the PR title.
test("a separator in a committed SUBJECT refuses a declaration on real Git output (Codex P2)", () => {
  for (const unsafe of ["\x1e", "\x1f"]) {
    const r = scratchRepo();
    try {
      r.write(r.work, "scripts/x.mjs");
      r.write(r.work, "scripts/x.test.mjs");
      r.commit(r.work, `fix: guard${unsafe} it\n\nPrevents BI-8FA70D85\n`);
      assert.equal(verify(r).ok, false, JSON.stringify(unsafe));
      assert.equal(verify(r, preventionValues()).ok, true, "nothing declared, nothing examined");
    } finally { r.cleanup(); }
  }
});

test("an unsafe PR title refuses a declaration up front and at the boundary (Codex P2)", () => {
  assert.equal(land.declarationFlagRefusal({ ...DECLARED, title: "fix: x\x1e y" })?.step, "prevention");
  assert.equal(land.declarationFlagRefusal({ ...preventionValues(), title: "fix: x\x1e y" }), null, "nothing declared, nothing examined");
  assert.equal(land.declarationFlagRefusal({ ...DECLARED, title: "fix: x" }), null);
  const r = scratchRepo();
  try {
    declaredCommit(r);
    const b = boundary(r, { title: "fix: t\x1fitle" });
    assert.equal(b.run()?.step, "prevention");
    assert.equal(b.published.length, 0);
  } finally { r.cleanup(); }
});

// 3. Flag and disposition validation runs first, before any gate, on a clean HEAD.
test("flag validation is its own pure step", () => {
  assert.equal(land.declarationFlagRefusal(preventionValues({ "break-fix": ["BI-8FA70D85"] }))?.step, "prevention");
  assert.equal(land.declarationFlagRefusal(preventionValues({ "break-fix": ["BI-8FA70D85"], prevents: ["BI-8FA70D85"] })), null);
  assert.equal(land.declarationFlagRefusal(preventionValues()), null);
});

function cliRefusal(args) {
  const r = scratchRepo();
  try {
    const scripts = fileURLToPath(new URL(".", import.meta.url));
    cpSync(scripts, join(r.work, "scripts"), { recursive: true });
    // land-branch's import graph reaches the skill pack's credential helper.
    mkdirSync(join(r.work, "packages/dpf-skill-pack"), { recursive: true });
    cpSync(join(scripts, "../packages/dpf-skill-pack/scripts"), join(r.work, "packages/dpf-skill-pack/scripts"), { recursive: true });
    r.git(r.work, "add", "-A");
    r.commit(r.work, "chore: a clean HEAD with the landing tool\n");
    assert.equal(r.git(r.work, "status", "--porcelain").trim(), "");
    const shim = join(r.root, "shim");
    mkdirSync(shim);
    const log = join(r.root, "pnpm-calls.log");
    writeFileSync(join(shim, "pnpm"), `#!/bin/sh\necho "$@" >> "${log}"\nexit 1\n`);
    chmodSync(join(shim, "pnpm"), 0o755);
    const result = spawnSync(process.execPath, ["scripts/land-branch.mjs", ...args], {
      cwd: r.work, encoding: "utf8", env: { ...process.env, PATH: `${shim}:${process.env.PATH}` },
    });
    return { result, toolsRan: existsSync(log) };
  } finally { r.cleanup(); }
}

test("CLI: a break-fix with no disposition is refused on a clean HEAD before any gate or tool runs (Codex P2)", { skip: process.platform === "win32" }, () => {
  const { result, toolsRan } = cliRefusal(["--break-fix", "BI-8FA70D85"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /STOPPED at prevention/);
  assert.match(result.stderr, /BI-8FA70D85/);
  assert.equal(toolsRan, false, "no pnpm gate (context, local, wait) was started");
});

test("CLI: an unsafe --title with a declaration is refused up front on a clean HEAD (Codex P2)", { skip: process.platform === "win32" }, () => {
  const { result, toolsRan } = cliRefusal(["--prevents", "BI-8FA70D85", "--title", "fix: a\x1eb"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /STOPPED at prevention/);
  assert.match(result.stderr, /--title/);
  assert.equal(toolsRan, false);
});
