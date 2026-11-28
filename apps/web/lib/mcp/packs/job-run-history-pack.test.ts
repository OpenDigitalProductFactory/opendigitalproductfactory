import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ readJobRuns: vi.fn() }));
vi.mock("@/lib/jobs/run-history", () => ({ readJobRuns: mocks.readJobRuns }));

import { jobRunHistoryPack, listJobRunsHandler } from "./job-run-history-pack";

const empty = (functionKey: string) => ({
  functionKey,
  since: new Date("2026-11-28T00:00:00Z"),
  until: new Date("2026-11-29T00:00:00Z"),
  runs: [],
  earliestRecordedAt: null,
  noRecord: true,
});

describe("list_job_runs", () => {
  beforeEach(() => mocks.readJobRuns.mockReset());

  it("is read-only and grant-gated", () => {
    const def = jobRunHistoryPack.definitions[0]!;
    expect(def.sideEffect).toBe(false);
    expect(jobRunHistoryPack.grants?.["list_job_runs"]).toEqual(["work_capsule_read"]);
  });

  it("resolves a catalog job id to its function id", async () => {
    mocks.readJobRuns.mockResolvedValue(empty("build/pr-delivery-reconcile"));
    await listJobRunsHandler({ job: "build-pr-delivery-reconcile" });
    expect(mocks.readJobRuns).toHaveBeenCalledWith(expect.objectContaining({ functionKey: "build/pr-delivery-reconcile" }));
  });

  it("says no record, never pass or miss, for an empty window", async () => {
    mocks.readJobRuns.mockResolvedValue(empty("build/pr-delivery-reconcile"));
    const r = await listJobRunsHandler({ job: "build/pr-delivery-reconcile" });
    expect(r.success).toBe(true);
    expect(r.message).toContain("No run record");
    expect(r.message).toContain("not proof");
  });

  it("summarises failed and skipped runs", async () => {
    mocks.readJobRuns.mockResolvedValue({
      ...empty("x"),
      noRecord: false,
      runs: [
        { runId: "1", source: "run-record", scheduledAt: new Date(), finishedAt: new Date(), outcome: "failed", detail: "boom" },
        { runId: "2", source: "run-record", scheduledAt: new Date(), finishedAt: new Date(), outcome: "skipped", detail: "disabled-by-operator" },
      ],
    });
    const r = await listJobRunsHandler({ job: "x" });
    expect(r.message).toContain("1 failed, 1 skipped");
  });

  it("rejects a missing job and a bad date", async () => {
    expect((await listJobRunsHandler({})).success).toBe(false);
    expect((await listJobRunsHandler({ job: "x", since: "nope" })).success).toBe(false);
  });
});
