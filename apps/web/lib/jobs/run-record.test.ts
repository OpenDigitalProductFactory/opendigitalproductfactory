import { describe, expect, it, vi } from "vitest";

import { withRunRecord, type RunRecordInput } from "./run-record";

const ctx = { event: { id: "evt-1", ts: Date.parse("2026-11-28T14:27:00Z") }, attempt: 0 };

function harness(handler: (c: typeof ctx) => unknown) {
  const record = vi.fn(async (_: RunRecordInput) => undefined);
  return { record, run: withRunRecord("build/pr-delivery-reconcile", handler, record) };
}

describe("withRunRecord", () => {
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
