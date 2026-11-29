// Job run history (BI-DDA6E7A3, AC-PR-5). Read-only: answers "did this scheduled
// job run in this window, and how did it end?" from the facade's run record.
// An empty window is reported as "no record", never as a pass or a miss.

import type { RegisteredToolDefinition, ToolResult } from "@/lib/mcp-tool-types";
import type { ToolPack } from "../tool-pack";

const definitions: RegisteredToolDefinition[] = [
  {
    name: "list_job_runs",
    description:
      "List recorded runs of one scheduled platform job (for example build/pr-delivery-reconcile) in a time window: run id, scheduled and finished time, and outcome (completed, skipped with reason, failed with error). Use to check whether a job actually ran. An empty result means no run record exists for the window (the run did not finish, did not happen, or predates recording); it is not proof either way. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        job: {
          type: "string",
          description: "The job's function id (build/pr-delivery-reconcile) or its catalog job id (build-pr-delivery-reconcile).",
        },
        since: { type: "string", description: "ISO time. Default: 24 hours before `until`." },
        until: { type: "string", description: "ISO time. Default: now." },
        limit: { type: "number", description: "Max runs (default 50, max 200)." },
      },
      required: ["job"],
    },
    workroomAccess: "outside-workroom",
    requiredCapability: "view_platform",
    executionMode: "immediate",
    sideEffect: false,
  },
];

function parseDate(value: unknown): Date | undefined | null {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function listJobRunsHandler(params: Record<string, unknown>): Promise<ToolResult> {
  const job = typeof params["job"] === "string" ? params["job"].trim() : "";
  if (!job) return { success: false, message: "`job` is required.", error: "invalid_input" };
  const since = parseDate(params["since"]);
  const until = parseDate(params["until"]);
  if (since === null || until === null) {
    return { success: false, message: "`since` and `until` must be ISO date-times.", error: "invalid_input" };
  }
  const { getCatalogEntry } = await import("@/lib/operate/scheduled-jobs/catalog");
  const functionKey = getCatalogEntry(job)?.inngestId ?? job;
  const { readJobRuns } = await import("@/lib/jobs/run-history");
  const history = await readJobRuns({
    functionKey,
    since,
    until,
    limit: typeof params["limit"] === "number" ? params["limit"] : undefined,
  });
  const window = `${history.since.toISOString()} to ${history.until.toISOString()}`;
  if (history.noRecord) {
    const since0 = history.earliestRecordedAt
      ? `Recording for this job began ${history.earliestRecordedAt.toISOString()}.`
      : "No run of this job has ever been recorded.";
    return {
      success: true,
      message: `No run record for ${functionKey} in ${window}. ${since0} This is not proof the job did or did not run.`,
      data: { ...history, runs: [] },
    };
  }
  const failed = history.runs.filter((r) => r.outcome === "failed").length;
  const skipped = history.runs.filter((r) => r.outcome === "skipped").length;
  return {
    success: true,
    message: `${history.runs.length} recorded run(s) of ${functionKey} in ${window}: ${failed} failed, ${skipped} skipped.`,
    data: history,
  };
}

export const jobRunHistoryPack: ToolPack = {
  packId: "job-run-history",
  definitions,
  handlers: { list_job_runs: (params) => listJobRunsHandler(params) },
  grants: { list_job_runs: ["work_capsule_read"] },
};
