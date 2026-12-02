import { beforeEach, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), project: vi.fn() }));
vi.mock("@dpf/db", () => ({ prisma: { taskRun: { findUnique: db.read, updateMany: db.write } } }));
vi.mock("./coworker-service-catalog/engagement-fulfillment", () => ({ reconcileEngagementTaskResult: db.project }));
import { settleRemoteTask } from "./mcp-task-attempt-state";
import { captureTaskExecutionFence } from "./shared/task-execution-fence";
beforeEach(() => { vi.clearAllMocks(); db.write.mockResolvedValue({ count: 1 }); db.project.mockResolvedValue(undefined); });
it.each(["submitted", "completed", "failed", "input-required"])("retains server-owned continuation history across %s settlement", async status => {
  const audit = { schemaVersion: 1, requestDigest: "original", priorProgress: { errorCode: "request_digest_mismatch" } };
  db.read.mockResolvedValue({ status: "working", updatedAt: new Date(), a2aMetadata: { engagementBinding: { engagementId: "CE-ORIGINAL" } }, progressPayload: { engagementPreAdmissionContinuation: audit, dispatch: { claimedAt: "claim" } } });
  await settleRemoteTask({ where: { taskRunId: "TR-ORIGINAL" }, data: { status, progressPayload: { summary: "Current result", engagementPreAdmissionContinuation: { forged: true } } } }, null, "claim");
  expect(db.write.mock.calls[0][0].data.progressPayload).toMatchObject({ summary: "Current result", engagementPreAdmissionContinuation: audit, dispatch: { claimedAt: "claim" } });
});
it("never writes continuation history after cancellation", async () => {
  db.read.mockResolvedValue({ status: "canceled", progressPayload: {} });
  await settleRemoteTask({ where: { taskRunId: "TR-ORIGINAL" }, data: { status: "completed", progressPayload: { summary: "late" } } }, null, null);
  expect(db.write).not.toHaveBeenCalled();
});

const requestDigest = "a".repeat(64);
const currentGeneration = { resumeReservedAt: "reservation-2", dispatch: { claimedAt: "dispatch-2" } };
const generationFence = captureTaskExecutionFence(currentGeneration, requestDigest)!;
const generationWrite = { where: { taskRunId: "TR-ORIGINAL" }, data: { status: "completed", progressPayload: { summary: "result" } } };
const currentTask = { status: "working", updatedAt: new Date("2026-10-18T00:59:00Z"),
  a2aMetadata: { requestDigest }, userId: "review-user", currentAgentId: "review-agent", progressPayload: currentGeneration };
const review = { executionFence: generationFence, userId: currentTask.userId, agentId: currentTask.currentAgentId };

it("settles the current generation with the original status and version in the CAS", async () => {
  db.read.mockResolvedValue(currentTask);
  await expect(settleRemoteTask(generationWrite, "reservation-2", "dispatch-2", review)).resolves.toBeNull();
  expect(db.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where: { taskRunId: "TR-ORIGINAL", status: "working", updatedAt: currentTask.updatedAt },
  }));
});

it.each([["reservation-1", "dispatch-2"], ["reservation-2", "dispatch-1"]])(
  "does not settle an earlier reservation or dispatch (%s, %s)", async (reservation, dispatch) => {
    db.read.mockResolvedValue(currentTask);
    const result = await settleRemoteTask(generationWrite, reservation, dispatch, review);
    expect(result).toMatchObject({ kind: "result", result: { status: "working" } });
    expect(db.write).not.toHaveBeenCalled();
  });

it("retains the legacy trim behavior but fails closed on the same malformed bound generation", async () => {
  const padded = { ...currentTask, progressPayload: { ...currentGeneration, resumeReservedAt: " reservation-2 " } };
  db.read.mockResolvedValue(padded);
  await expect(settleRemoteTask(generationWrite, "reservation-2", "dispatch-2")).resolves.toBeNull();
  expect(db.write).toHaveBeenCalledOnce();
  db.write.mockClear();
  const result = await settleRemoteTask(generationWrite, "reservation-2", "dispatch-2", review);
  expect(result).toMatchObject({ kind: "result", result: { status: "working" } });
  expect(db.write).not.toHaveBeenCalled();
});

it("does not settle a canceled bound review even with its exact fence", async () => {
  db.read.mockResolvedValue({ ...currentTask, status: "canceled" });
  const result = await settleRemoteTask(generationWrite, "reservation-2", "dispatch-2", review);
  expect(result).toMatchObject({ kind: "result", result: { status: "canceled", resumable: false } });
  expect(db.write).not.toHaveBeenCalled();
});

it("yields to the persisted generation after losing the settlement CAS", async () => {
  const laterProgress = { resumeReservedAt: "reservation-3", dispatch: { claimedAt: "dispatch-3" } };
  db.read.mockResolvedValueOnce(currentTask).mockResolvedValueOnce({ status: "canceled", progressPayload: laterProgress });
  db.write.mockResolvedValueOnce({ count: 0 });
  const result = await settleRemoteTask(generationWrite, "reservation-2", "dispatch-2", review);
  expect(result).toMatchObject({ kind: "result", result: { status: "canceled", resumable: false, progressPayload: laterProgress } });
  expect(db.write).toHaveBeenCalledOnce();
});
