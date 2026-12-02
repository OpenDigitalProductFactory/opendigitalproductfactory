// scripts/check-stuck-auto-merge.test.mjs
// node --test (no vitest). Covers the pure findStuckPullRequests() — the
// auto-merge + merge-state + failing-check predicate, the pending-check
// transient rule, the threshold clock — and shouldComment() idempotency.

import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import * as alarm from "./check-stuck-auto-merge.mjs";

import {
  classifyCheck,
  commentBody,
  findStuckPullRequests,
  markerFor,
  shouldComment,
} from "./check-stuck-auto-merge.mjs";

const NOW = Date.parse("2026-09-18T12:00:00Z");
const ago = (h) => new Date(NOW - h * 3600 * 1000).toISOString();
const SHA = "00635db841371af0b8599f70e81815e6a27fffe9";

const failingCheck = (at, name = "Typecheck") => ({
  __typename: "CheckRun", name, workflowName: "CI", status: "COMPLETED",
  conclusion: "FAILURE", completedAt: at, detailsUrl: "https://example.test/run/1",
});
const passingCheck = (at) => ({ __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS", completedAt: at });

function pr(overrides = {}) {
  return {
    number: 5333,
    url: "https://github.com/o/r/pull/5333",
    title: "fix: something",
    isDraft: false,
    state: "OPEN",
    headRefOid: SHA,
    autoMergeRequest: { enabledAt: ago(30), mergeMethod: "SQUASH" },
    mergeStateStatus: "BLOCKED",
    statusCheckRollup: [failingCheck(ago(29)), passingCheck(ago(29))],
    commits: [{ committedDate: ago(31) }],
    ...overrides,
  };
}

test("flags a BLOCKED PR with auto-merge armed and a failing check past the threshold", () => {
  const stuck = findStuckPullRequests([pr()], { now: NOW });
  assert.equal(stuck.length, 1);
  assert.equal(stuck[0].number, 5333);
  assert.equal(stuck[0].mergeStateStatus, "BLOCKED");
  assert.equal(stuck[0].stuckHours, 29); // clock starts at the newest signal: the failing check
  assert.deepEqual(stuck[0].failingChecks.map((c) => c.name), ["CI / Typecheck"]);
});

test("does not flag a PR without auto-merge, a draft, or a closed PR", () => {
  assert.equal(findStuckPullRequests([pr({ autoMergeRequest: null })], { now: NOW }).length, 0);
  assert.equal(findStuckPullRequests([pr({ isDraft: true })], { now: NOW }).length, 0);
  assert.equal(findStuckPullRequests([pr({ state: "MERGED" })], { now: NOW }).length, 0);
});

test("does not flag inside the threshold, and honours a custom threshold", () => {
  const recent = pr({
    autoMergeRequest: { enabledAt: ago(3) },
    statusCheckRollup: [failingCheck(ago(2))],
    commits: [{ committedDate: ago(3) }],
  });
  assert.equal(findStuckPullRequests([recent], { now: NOW }).length, 0); // 2h < 4h default
  assert.equal(findStuckPullRequests([recent], { now: NOW, thresholdHours: 1 }).length, 1);
});

test("a fresh push restarts the clock even when auto-merge was armed long ago", () => {
  const pushed = pr({ commits: [{ committedDate: ago(1) }], statusCheckRollup: [failingCheck(ago(0.5))] });
  assert.equal(findStuckPullRequests([pushed], { now: NOW }).length, 0);
});

test("a pending check is a transient, never a stuck PR", () => {
  const midCi = pr({
    statusCheckRollup: [failingCheck(ago(10)), { __typename: "CheckRun", name: "build", status: "IN_PROGRESS", conclusion: null }],
  });
  assert.equal(findStuckPullRequests([midCi], { now: NOW }).length, 0);
});

test("a check hung IN_PROGRESS past the threshold is stuck, and is named", () => {
  const hung = pr({
    statusCheckRollup: [
      passingCheck(ago(10)),
      { __typename: "CheckRun", name: "Production Build", workflowName: "CI", status: "IN_PROGRESS", conclusion: null, startedAt: ago(9), completedAt: "0001-01-01T00:00:00Z" },
    ],
  });
  const [f] = findStuckPullRequests([hung], { now: NOW });
  assert.ok(f);
  assert.deepEqual(f.failingChecks.map((c) => c.name), ["CI / Production Build (still running after 9h)"]);
  // ...but not while another check is genuinely fresh.
  hung.statusCheckRollup.push({ __typename: "CheckRun", name: "lint2", status: "QUEUED", startedAt: ago(0.1) });
  assert.equal(findStuckPullRequests([hung], { now: NOW }).length, 0);
});

test("BLOCKED with all checks green (e.g. unresolved threads) is still stuck; CLEAN with green checks is not", () => {
  const blockedNoFail = pr({ statusCheckRollup: [passingCheck(ago(20))] });
  const flagged = findStuckPullRequests([blockedNoFail], { now: NOW });
  assert.equal(flagged.length, 1);
  assert.deepEqual(flagged[0].failingChecks, []);
  assert.equal(findStuckPullRequests([pr({ mergeStateStatus: "CLEAN", statusCheckRollup: [passingCheck(ago(20))] })], { now: NOW }).length, 0);
});

test("DIRTY and BEHIND count as stuck; a failing check makes UNSTABLE stuck too", () => {
  for (const s of ["DIRTY", "BEHIND", "dirty"]) {
    assert.equal(findStuckPullRequests([pr({ mergeStateStatus: s, statusCheckRollup: [] })], { now: NOW }).length, 1, s);
  }
  assert.equal(findStuckPullRequests([pr({ mergeStateStatus: "UNSTABLE" })], { now: NOW }).length, 1);
});

test("a PR with no usable timestamp is never flagged (no fabricated age)", () => {
  const noTime = pr({ autoMergeRequest: { enabledAt: "not-a-date" }, commits: [], statusCheckRollup: [] });
  assert.equal(findStuckPullRequests([noTime], { now: NOW }).length, 0);
});

test("classifyCheck handles StatusContext rows and non-blocking conclusions", () => {
  assert.equal(classifyCheck({ __typename: "StatusContext", context: "dco", state: "FAILURE" }).verdict, "failing");
  assert.equal(classifyCheck({ __typename: "StatusContext", context: "dco", state: "PENDING" }).verdict, "pending");
  assert.equal(classifyCheck({ __typename: "CheckRun", name: "x", status: "COMPLETED", conclusion: "SKIPPED" }).verdict, "passing");
  assert.equal(classifyCheck({ __typename: "CheckRun", name: "x", status: "COMPLETED", conclusion: "TIMED_OUT" }).verdict, "failing");
});

test("shouldComment is idempotent per head SHA and re-arms on a new head", () => {
  assert.equal(shouldComment([], SHA), true);
  assert.equal(shouldComment([{ body: "unrelated" }], SHA), true);
  assert.equal(shouldComment([{ body: `${markerFor(SHA)}\nstuck` }], SHA), false);
  assert.equal(shouldComment([{ body: `${markerFor("ffff")}\nstuck` }], SHA), true);
});

test("commentBody carries the marker, the failing checks and the runbook link", () => {
  const [f] = findStuckPullRequests([pr()], { now: NOW });
  const body = commentBody(f, { repo: "o/r" });
  assert.ok(body.startsWith(markerFor(SHA)));
  assert.match(body, /CI \/ Typecheck/);
  assert.ok(body.includes("(https://github.com/o/r/blob/main/docs/architecture/build-gate-runbook.md)"));
  assert.match(body, /pnpm pr:health 5333/);
});

describe("completion-event fast path", () => {
  const head = "a".repeat(40);
  const synthetic = "b".repeat(40);
  const queueBase = "c".repeat(40);
  const repo = "owner/project";
  const run = {
    id: 42, run_attempt: 1, workflow_id: 12, event: "pull_request", status: "completed",
    path: ".github/workflows/ci.yml", conclusion: "failure",
    head_branch: "fix/build", head_sha: head, head_repository: { id: 55 },
    pull_requests: [{ number: 7334 }],
  };
  const pr = {
    state: "open", draft: false, auto_merge: { enabled_at: "2026-12-02T22:00:00Z" },
    head: { sha: head, ref: "fix/build", repo: { id: 55 } }, base: { ref: "main", repo: { id: 55 } },
  };
  const cancelled = { id: 101, run_id: 42, name: "Production Build", conclusion: "cancelled" };
  const ux = { id: 102, run_id: 42, name: "UX Route Sweep Runtime / UX Route Sweep Runtime", conclusion: "failure" };
  const lost = [{ path: ".github", annotation_level: "failure", message: "The hosted runner lost communication with the server." }];

  async function observe({
    event = run, currentRun = event, latestRun = currentRun, currentPr = pr, prAtComment = currentPr,
    jobs = [cancelled, ux], annotations = { 102: lost }, comments = [], dryRun = false,
    queueEntry = { headRefOid: head, mergeQueueEntry: null },
  } = {}) {
    const writes = [];
    let commentsRead = false;
    const api = (endpoint) => {
      if (endpoint === `repos/${repo}/pulls/7334`) return commentsRead ? prAtComment : currentPr;
      if (endpoint === `repos/${repo}/actions/runs/42`) return currentRun;
      if (endpoint.startsWith(`repos/${repo}/actions/workflows/12/runs?`)) return { workflow_runs: [latestRun] };
      throw Error(`Unexpected read ${endpoint}`);
    };
    const pages = (endpoint) => {
      if (endpoint.startsWith(`repos/${repo}/actions/runs/42/attempts/1/jobs?`)) return [{ jobs }];
      if (endpoint.includes("/annotations?")) return [annotations[Number(endpoint.match(/check-runs\/(\d+)/)[1])] ?? []];
      if (endpoint.endsWith("/pulls?per_page=100")) return [[{ number: 7334 }]];
      if (endpoint.includes("/issues/7334/comments?")) {
        commentsRead = true;
        return [comments];
      }
      throw Error(`Unexpected paginated read ${endpoint}`);
    };
    const log = [];
    await alarm.runCancellationAlarm({ payload: { action: "completed", repository: { id: 55 }, workflow_run: event },
      repo, api, pages, readQueue: () => queueEntry, post: (number, body) => writes.push({ number, body }), log: (line) => log.push(line), dryRun });
    return { writes, log };
  }

  it("names the current head, cancelled build and annotated runner loss in one comment without waiting for age", async () => {
    const { writes } = await observe();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].number, 7334);
    for (const value of [markerFor(head), "PR #7334", "Production Build", "cancelled", "UX Route Sweep Runtime", "runner lost communication", "/actions/runs/42/job/102"]) {
      assert.ok(writes[0].body.includes(value), value);
    }
  });

  it("still flags runner loss and does not mistake an ordinary job failure for it", async () => {
    assert.equal((await observe({ jobs: [ux] })).writes.length, 1);
    assert.deepEqual((await observe({ jobs: [ux], annotations: { 102: [{ path: ".github", annotation_level: "failure", message: "Process completed with exit code 1." }] } })).writes, []);
  });

  it("names the run and reason for each stale, disarmed, or superseded skip", async () => {
    for (const [options, reason] of [
      [{ currentPr: { ...pr, head: { ...pr.head, sha: synthetic } } }, "stale PR head"],
      [{ currentPr: { ...pr, auto_merge: null } }, "auto-merge is disarmed"],
      [{ currentRun: { ...run, run_attempt: 2 } }, "run attempt is no longer current"],
      [{ latestRun: { ...run, id: 43 } }, "superseded by a newer workflow run"],
    ]) {
      const { writes, log } = await observe(options);
      assert.deepEqual(writes, []);
      assert.equal(log.length, 1);
      assert.match(log[0], /PR #7334.*run 42.*skipped/);
      assert.ok(log[0].includes(reason), log[0]);
    }
  });

  it("names the hosted timeout when GitHub records it on a cancelled job", async () => {
    const { writes } = await observe({ jobs: [cancelled], annotations: { 101: [{
      path: ".github", annotation_level: "failure", message: "The job has exceeded the maximum execution time of 45m0s",
    }] } });
    assert.equal(writes.length, 1);
    assert.match(writes[0].body, /exceeded the maximum execution time of 45m0s/);
    assert.doesNotMatch(writes[0].body, /cause not reported/);
  });

  it("rechecks the PR head after reading comments and logs a concurrent push", async () => {
    const { writes, log } = await observe({ prAtComment: { ...pr, head: { ...pr.head, sha: synthetic } } });
    assert.deepEqual(writes, []);
    assert.equal(log.length, 1);
    assert.match(log[0], /PR #7334.*run 42.*skipped.*stale PR head/);
  });

  it("binds a queue run using the active entry, not the ref suffix or the synthetic SHA as the PR head", async () => {
    const event = { ...run, event: "merge_group", pull_requests: [], head_sha: synthetic,
      head_branch: `gh-readonly-queue/main/pr-7334-${queueBase}` };
    const queueEntry = { headRefOid: head, mergeQueueEntry: { headCommit: { oid: synthetic } } };
    const queuedPr = { ...pr, auto_merge: null };
    const { writes } = await observe({ event, currentPr: queuedPr, queueEntry });
    assert.equal(writes.length, 1);
    assert.ok(writes[0].body.includes(markerFor(head)));
    assert.ok(writes[0].body.includes(synthetic));
    const ejected = await observe({ event, currentPr: queuedPr });
    assert.deepEqual(ejected.writes, []);
    assert.equal(ejected.log.length, 1);
    assert.match(ejected.log[0], /PR #7334.*run 42.*skipped.*no current merge-queue entry.*BI-6401919E/);
    const mismatch = await observe({ event, currentPr: queuedPr,
      queueEntry: { headRefOid: head, mergeQueueEntry: { headCommit: { oid: queueBase } } },
    });
    assert.deepEqual(mismatch.writes, []);
    assert.equal(mismatch.log.length, 1);
    assert.match(mismatch.log[0], /PR #7334.*run 42.*skipped.*queue entry tests a different merge-group SHA/);
    assert.deepEqual((await observe({ event, currentPr: { ...queuedPr, head: { ...pr.head, sha: synthetic } }, queueEntry })).writes, []);
    assert.equal((await observe({ currentPr: queuedPr, queueEntry })).writes.length, 1); // PR event while queued
  });

  it("handles a dispatch with no PR attachment and ignores unrelated workflows even if they have a cancelled job", async () => {
    const event = { ...run, event: "workflow_dispatch", pull_requests: [] };
    assert.equal((await observe({ event })).writes.length, 1);
    assert.deepEqual((await observe({ event: { ...event, path: ".github/workflows/unrelated.yml" } })).writes, []);
  });

  it("shares the hourly alarm's marker and honors dry run", async () => {
    assert.deepEqual((await observe({ comments: [{ body: markerFor(head) }] })).writes, []);
    const { writes, log } = await observe({ dryRun: true });
    assert.deepEqual(writes, []);
    assert.match(log.join("\n"), /dry-run.*PR #7334/);
  });
});
