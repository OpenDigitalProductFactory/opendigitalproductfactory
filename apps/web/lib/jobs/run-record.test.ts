import { describe, expect, it, vi } from "vitest";

import { withRunRecord, type RunRecordInput } from "./run-record";

const ctx = { event: { id: "evt-1", ts: Date.parse("2026-11-28T14:27:00Z") }, attempt: 0 };

function harness(handler: (c: typeof ctx) => unknown) {
  const record = vi.fn(async (_: RunRecordInput) => undefined);
  return { record, run: withRunRecord("build/pr-delivery-reconcile", handler, record) };
}

describe("withRunRecord", () => {
  it("carries only the reconciler's bounded case receipts into the run record", async () => {
    const receipt = { repository: "o/r", prNumber: 7259, headSha: "c67a101fb2d924ca93e4e28c0ebd211c6508c16d", kind: "observation-only", reason: "fork-pull-request" };
    const result = { caseOutcomes: [{ ...receipt, privateLog: "omit" }] };
    const { record, run } = harness(() => result);
    await expect(run(ctx)).resolves.toBe(result);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ caseOutcomes: [receipt] }));
    await withRunRecord("different/job", () => result, record)(ctx);
    expect(record.mock.calls[1]?.[0]).not.toHaveProperty("caseOutcomes");
  });

  it("records a completed run with the trigger time and returns the result unchanged", async () => {
    const { record, run } = harness(async () => ({ observed: 3 }));
    await expect(run(ctx)).resolves.toEqual({ observed: 3 });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ functionKey: "build/pr-delivery-reconcile", eventId: "evt-1", outcome: "completed", scheduledAt: new Date("2026-11-28T14:27:00Z") }),
    );
  });

  it("records a gate skip with its reason", async () => {
    const { record, run } = harness(async () => ({ skipped: true, reason: "quiescing(draining)" }));
    await run(ctx);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ outcome: "skipped", detail: "quiescing(draining)" }));
  });

  it("records a thrown error and rethrows it", async () => {
    const { record, run } = harness(async () => {
      throw new Error("github 502");
    });
    await expect(run(ctx)).rejects.toThrow("github 502");
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed", detail: "github 502" }));
  });

  it("does not record engine control flow as a failure", async () => {
    const interrupt = Object.assign(new Error("pause"), { name: "StepInterrupt" });
    const { record, run } = harness(async () => {
      throw interrupt;
    });
    await expect(run(ctx)).rejects.toBe(interrupt);
    expect(record).not.toHaveBeenCalled();
  });

  it("records nothing when the event has no id", async () => {
    const { record, run } = harness(async () => "ok");
    await run({ event: {} } as never);
    expect(record).not.toHaveBeenCalled();
  });
});

describe("recordJobRun", () => {
  it("stores the run on the durable-engine tables, already fanned out, and survives a db failure", async () => {
    vi.resetModules();
    const jobEventUpsert = vi.fn(async (_args: { create: { fannedOutAt: unknown } }) => ({}));
    const jobRunUpsert = vi.fn(async (_args: { create: Record<string, unknown> }) => ({}));
    vi.doMock("@dpf/db", () => ({
      prisma: {
        jobEvent: { upsert: jobEventUpsert, deleteMany: vi.fn(async () => ({})) },
        jobRun: { upsert: jobRunUpsert, deleteMany: vi.fn(async () => ({})) },
      },
    }));
    const { recordJobRun } = await import("./run-record");
    await recordJobRun({ functionKey: "f", eventId: "e1", scheduledAt: new Date("2026-11-28T14:27:00Z"), outcome: "skipped", detail: "disabled-by-operator" });
    expect(jobEventUpsert.mock.calls[0]![0].create.fannedOutAt).toBeInstanceOf(Date);
    const run = jobRunUpsert.mock.calls[0]![0].create;
    expect(run).toMatchObject({ functionKey: "f", eventId: "e1", status: "completed", output: { skipped: true, reason: "disabled-by-operator" } });
    const caseOutcomes = [{ repository: "o/r", prNumber: 7259, headSha: "c67a101fb2d924ca93e4e28c0ebd211c6508c16d", kind: "unknown", reason: "no-case-disposition" }] as const;
    await recordJobRun({ functionKey: "build/pr-delivery-reconcile", eventId: "evt-pr", scheduledAt: new Date(), outcome: "completed", caseOutcomes: [...caseOutcomes] });
    expect(jobRunUpsert.mock.calls[1]?.[0].create).toMatchObject({ output: { caseOutcomes } });

    jobEventUpsert.mockRejectedValueOnce(new Error("db down"));
    await expect(recordJobRun({ functionKey: "f", eventId: "e2", scheduledAt: new Date(), outcome: "failed", detail: "x" })).resolves.toBeUndefined();
    vi.doUnmock("@dpf/db");
  });
});
