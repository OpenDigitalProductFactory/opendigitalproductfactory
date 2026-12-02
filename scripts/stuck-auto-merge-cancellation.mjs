// BI-8BCC6681. The main CI workflow's Merge Readiness gate owns every CI job (enforced by
// check-no-merge-readiness-policy-drift.mjs). The queue's DCO shim is separate.
const CI = ".github/workflows/ci.yml";
const QUEUE_DCO = ".github/workflows/dco-merge-group.yml";
const NOT_GREEN = new Set(["cancelled", "failure", "timed_out", "startup_failure"]);
const SHA = /^[0-9a-f]{40}$/;
const QUEUE_REF = /^gh-readonly-queue\/(.+)\/pr-(\d+)-[0-9a-f]{40}$/;
const RUNNER_LOST = /^The (?:hosted )?runner lost communication with the server\b/i;

function currentPrHead(pr, run, queue, repositoryId, readQueue) {
  if (pr?.state !== "open" || pr.draft || pr.base?.repo?.id !== repositoryId || !SHA.test(pr.head?.sha)) return null;
  const head = pr.head.sha;
  if (queue) {
    if (pr.base.ref !== queue[1]) return null;
    // The suffix in the ref identifies a base, NOT the PR head. Only the
    // current queue entry can attest that this synthetic SHA tests this head.
    // Delayed attribution after ejection belongs to BI-6401919E.
    const entry = readQueue();
    return entry?.headRefOid === head && entry.mergeQueueEntry?.headCommit?.oid === run.head_sha ? head : null;
  }
  if (pr.base.ref !== "main" || head !== run.head_sha || pr.head.ref !== run.head_branch
      || pr.head.repo?.id !== run.head_repository?.id) return null;
  if (pr.auto_merge) return head;
  const entry = readQueue();
  return entry?.headRefOid === head && entry.mergeQueueEntry ? head : null;
}

function matchingCompletion(run, current) {
  return current?.id === run.id && current.run_attempt === run.run_attempt
    && current.status === "completed" && current.conclusion === run.conclusion;
}

function endpoint(prefix, query) {
  return prefix + "?" + new URLSearchParams(query);
}

/** Resolve the event to current PR heads and exact-run GitHub job evidence. */
export function findCancelledRequiredChecks({ payload, repo, api, pages, readQueue }) {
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
  const readHead = (number) => currentPrHead(
    api(`${root}/pulls/${number}`), run, queue, repositoryId, () => readQueue(number),
  );
  const targets = numbers.map((number) => ({ number, headSha: readHead(number) })).filter((p) => p.headSha);
  if (!targets.length) return [];

  // A completion that has already been replaced or rerun should not page the
  // author. Queue attempts share a PR ref but have distinct synthetic SHAs.
  if (!matchingCompletion(run, api(`${root}/actions/runs/${run.id}`))) return [];
  const newest = api(endpoint(`${root}/actions/workflows/${run.workflow_id}/runs`, {
    branch: run.head_branch, ...(queue ? { event: "merge_group" } : { head_sha: run.head_sha }), per_page: "1",
  }));
  if (!matchingCompletion(run, newest.workflow_runs?.[0])) return [];

  const evidence = [];
  const jobsPath = `${root}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;
  for (const job of pages(jobsPath).flatMap((page) => page.jobs)) {
    if (!Number.isSafeInteger(job.id) || job.run_id !== run.id || !NOT_GREEN.has(job.conclusion)) continue;
    if (run.path === QUEUE_DCO && job.name !== "DCO") continue;
    let reason = job.conclusion === "cancelled" ? "cancelled by GitHub Actions (cause not reported)" : null;
    // Runner loss is recorded as failure, not necessarily as cancelled, and
    // does not reliably leave a job log. Read the check annotation instead.
    try {
      const annotations = pages(`${root}/check-runs/${job.id}/annotations?per_page=100`).flat();
      if (annotations.some((row) => row.path === ".github" && row.annotation_level === "failure"
        && RUNNER_LOST.test(row.message))) reason = "hosted runner lost communication with GitHub";
    } catch (error) {
      if (!reason) throw error;
      // The terminal job conclusion is still usable when annotation reads fail.
    }
    if (reason) evidence.push({ id: job.id, name: job.name ?? "job", reason });
  }

  return evidence.length ? targets.map(({ number, headSha }) => ({
    number, headSha, queueSha: queue ? run.head_sha : null,
    runId: run.id, evidence, isCurrent: () => readHead(number) === headSha,
  })) : [];
}
