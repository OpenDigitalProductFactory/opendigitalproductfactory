// BI-8BCC6681. The main CI workflow's Merge Readiness gate owns every CI job (enforced by
// check-no-merge-readiness-policy-drift.mjs). The queue's DCO shim is separate.
const CI = ".github/workflows/ci.yml";
const QUEUE_DCO = ".github/workflows/dco-merge-group.yml";
const NOT_GREEN = new Set(["cancelled", "failure", "timed_out", "startup_failure"]);
const SHA = /^[0-9a-f]{40}$/;
const QUEUE_REF = /^gh-readonly-queue\/(.+)\/pr-(\d+)-[0-9a-f]{40}$/;
const RUNNER_LOST = /^The (?:hosted )?runner lost communication with the server\b/i;
const EXECUTION_TIMEOUT = /^The job has exceeded the maximum execution time of ((?:\d+h)?(?:\d+m)?\d+s)\.?$/i;

function bindCurrentPr(pr, run, queue, repositoryId, readQueue) {
  if (pr?.state !== "open" || pr.draft) return { reason: "PR is closed or draft" };
  if (pr.base?.repo?.id !== repositoryId || !SHA.test(pr.head?.sha)) {
    return { reason: "PR head or repository identity could not be verified" };
  }
  const headSha = pr.head.sha;
  if (queue) {
    if (pr.base.ref !== queue[1]) return { reason: "PR base no longer matches the queue ref" };
    // The suffix in the ref identifies a base, NOT the PR head. Only the
    // current queue entry can attest that this synthetic SHA tests this head.
    // Delayed attribution after ejection belongs to BI-6401919E.
    const entry = readQueue();
    if (!entry?.mergeQueueEntry) return { reason: "no current merge-queue entry to verify the PR head (BI-6401919E)" };
    if (entry.headRefOid !== headSha) return { reason: "stale PR head: queue and PR disagree" };
    if (entry.mergeQueueEntry.headCommit?.oid !== run.head_sha) {
      return { reason: "queue entry tests a different merge-group SHA" };
    }
    return { headSha };
  }
  if (pr.base.ref !== "main") return { reason: "PR no longer targets main" };
  if (headSha !== run.head_sha || pr.head.ref !== run.head_branch || pr.head.repo?.id !== run.head_repository?.id) {
    return { reason: "stale PR head: the current PR source does not match the run" };
  }
  if (pr.auto_merge) return { headSha };
  const entry = readQueue();
  if (!entry?.mergeQueueEntry) return { reason: "auto-merge is disarmed and the PR is not in the queue" };
  return entry.headRefOid === headSha ? { headSha } : { reason: "stale PR head: queue and PR disagree" };
}

function matchingCompletion(run, current) {
  return current?.id === run.id && current.run_attempt === run.run_attempt
    && current.status === "completed" && current.conclusion === run.conclusion;
}

function endpoint(prefix, query) {
  return prefix + "?" + new URLSearchParams(query);
}

/** Resolve the event to current PR heads and exact-run GitHub job evidence. */
export function findCancelledRequiredChecks({ payload, repo, api, pages, readQueue, skip }) {
  const run = payload.workflow_run;
  const repositoryId = payload.repository?.id;
  if (payload.action !== "completed" || !run || !Number.isSafeInteger(repositoryId)
      || ![run.id, run.run_attempt, run.workflow_id].every(Number.isSafeInteger)
      || !SHA.test(run.head_sha) || !NOT_GREEN.has(run.conclusion)) return [];
  const queue = run.event === "merge_group" ? QUEUE_REF.exec(run.head_branch ?? "") : null;
  if (run.event === "merge_group") {
    if (!queue || run.head_repository?.id !== repositoryId) return [];
  } else if (!["pull_request", "workflow_dispatch"].includes(run.event)) return [];
  if (run.path !== CI && !(queue && run.path === QUEUE_DCO)) return [];

  const root = `repos/${repo}`;
  const candidates = queue ? [{ number: Number(queue[2]) }] : run.pull_requests?.length
    ? run.pull_requests
    : pages(`${root}/commits/${run.head_sha}/pulls?per_page=100`).flat();
  const numbers = [...new Set(candidates.map((p) => p.number))].filter(Number.isSafeInteger);
  if (!numbers.length) skip(null, run.id, "no associated PR");
  const readHead = (number) => bindCurrentPr(
    api(`${root}/pulls/${number}`), run, queue, repositoryId, () => readQueue(number),
  );
  const targets = numbers.flatMap((number) => {
    const { headSha, reason } = readHead(number);
    if (reason) skip(number, run.id, reason);
    return headSha ? [{ number, headSha }] : [];
  });
  if (!targets.length) return [];
  const skipTargets = (reason) => {
    for (const { number } of targets) skip(number, run.id, reason);
    return [];
  };

  // A completion that has already been replaced or rerun should not page the
  // author. Queue attempts share a PR ref but have distinct synthetic SHAs.
  if (!matchingCompletion(run, api(`${root}/actions/runs/${run.id}`))) {
    return skipTargets("run attempt is no longer current");
  }
  const newest = api(endpoint(`${root}/actions/workflows/${run.workflow_id}/runs`, {
    branch: run.head_branch, ...(queue ? { event: "merge_group" } : { head_sha: run.head_sha }), per_page: "1",
  }));
  if (!matchingCompletion(run, newest.workflow_runs?.[0])) {
    return skipTargets("completion was superseded by a newer workflow run or could not be confirmed as latest");
  }

  const evidence = [];
  const jobsPath = `${root}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;
  for (const job of pages(jobsPath).flatMap((page) => page.jobs)) {
    if (!Number.isSafeInteger(job.id) || job.run_id !== run.id || !NOT_GREEN.has(job.conclusion)) continue;
    if (run.path === QUEUE_DCO && job.name !== "DCO") continue;
    let reason = job.conclusion === "cancelled" ? "cancelled by GitHub Actions (cause not reported)" : null;
    // Runner loss is recorded as failure, not necessarily as cancelled, and
    // does not reliably leave a job log. Read the check annotation instead.
    try {
      const annotations = pages(`${root}/check-runs/${job.id}/annotations?per_page=100`).flat()
        .filter((row) => row.path === ".github" && row.annotation_level === "failure");
      const timeout = annotations.map((row) => EXECUTION_TIMEOUT.exec(row.message)).find(Boolean);
      if (timeout) reason = `job exceeded the maximum execution time of ${timeout[1]}`;
      else if (annotations.some((row) => RUNNER_LOST.test(row.message))) {
        reason = "hosted runner lost communication with GitHub";
      }
    } catch (error) {
      if (!reason) throw error;
      // The terminal job conclusion is still usable when annotation reads fail.
    }
    if (reason) evidence.push({ id: job.id, name: job.name ?? "job", reason });
  }

  if (!evidence.length) return skipTargets("no required CI job reported an interruption");
  return targets.map(({ number, headSha }) => ({
    number, headSha, queueSha: queue ? run.head_sha : null,
    runId: run.id, evidence,
    isCurrent: () => {
      const current = readHead(number);
      if (current.headSha === headSha) return true;
      skip(number, run.id, current.reason ?? "stale PR head: the head changed before commenting");
      return false;
    },
  }));
}
