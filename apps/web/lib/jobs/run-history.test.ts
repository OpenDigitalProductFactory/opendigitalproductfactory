import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), findFirst: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: { jobRun: mocks } }));

import { readJobRuns } from "./run-history";

describe("PR delivery case receipts in existing job history", () => {
  afterEach(() => vi.resetAllMocks());

  it("reads only validated receipt fields for the completed reconciler, not raw output", async () => {
    const now = new Date("2026-11-29T00:42:09Z");
    const subject = { repository: "o/r", prNumber: 7259, headSha: "c67a101fb2d924ca93e4e28c0ebd211c6508c16d" };
    const valid = { ...subject, kind: "repair-accepted", receiptRef: "activity-42" };
    const held = { ...subject, prNumber: 7261, kind: "held", reason: "disarmed", accountableAction: "workroom-owner-resolve-hold", recheck: "next-delivery-reconcile" };
    mocks.findMany.mockResolvedValue([{
      id: "job-1", status: "completed", error: null, finishedAt: now, trigger: { ts: now },
      output: { caseOutcomes: [{ ...valid, privateLog: "do not expose" }, held, { ...valid, headSha: "stale" }] },
    }]);
    mocks.findFirst.mockResolvedValue({ trigger: { ts: now } });

    const sameJob = await readJobRuns({ functionKey: "build/pr-delivery-reconcile", until: now });
    const unrelatedJob = await readJobRuns({ functionKey: "different/job", until: now });

    expect(sameJob.runs[0]?.caseOutcomes).toEqual([valid, held]);
    expect(unrelatedJob.runs[0]).not.toHaveProperty("caseOutcomes");
  });
});
