import { describe, expect, it } from "vitest";
import { s5LaunchProjectionSchema } from "./s5-launch";
import {
  matchS5GovernedOperation, s5GovernedLaunchSchema, s5GovernedOperationSchema,
  s5GovernedWireJsonSchema, s5WriterApprovalSchema,
} from "./s5-governed-operations";
import ws3 from "./s5-launch.v2.ws3.fixture.json";
import published from "./s5-launch.v2.schema.json";

const coordinator = s5GovernedLaunchSchema.parse(ws3.coordinator);
const writer = s5GovernedLaunchSchema.parse(ws3.writer);
const delegate = s5GovernedOperationSchema.parse(ws3.delegate);
const edit = s5GovernedOperationSchema.parse(ws3.edit);
const approval = s5WriterApprovalSchema.parse(ws3.approval);
const coordinatorState = { launch: coordinator, operation: delegate,
  now: coordinator.issuedAt + 1, epoch: coordinator.epoch, unusedOperationId: delegate.operationId, writerApproval: null };
const writerState = { launch: writer, operation: edit,
  now: writer.issuedAt + 1, epoch: writer.epoch, unusedOperationId: edit.operationId, writerApproval: approval };

describe("S5 v2 governed operations (synthetic, no live authority)", () => {
  it("represents the two exact WS3 job ceilings in one room", () => {
    expect([coordinator, writer].map((launch) => launch.workroomId)).toEqual([ws3.coordinator.workroomId, ws3.coordinator.workroomId]);
    expect([coordinator, writer].map(({ permittedOperations }) => permittedOperations))
      .toEqual([["get_workroom", "delegate_task"], ["get_workroom", "edit_source"]]);
    expect(coordinator.subject.gaid).not.toBe(writer.subject.gaid);
    expect(coordinator.stageAttemptRef).not.toBe(writer.stageAttemptRef);
    expect(coordinator.authority.bindingRef).not.toBe(writer.authority.bindingRef);
    expect(s5LaunchProjectionSchema.safeParse(coordinator).success).toBe(false);
    expect(s5LaunchProjectionSchema.safeParse(writer).success).toBe(false);
  });

  it("publishes the same structural JSON Schema as the TS contract", () => {
    expect(published).toEqual(s5GovernedWireJsonSchema());
  });

  it("refuses duplicate, implicit, or unconfined tools", () => {
    for (const permittedOperations of [["t3_thread_send", "t3_thread_send"], ["shell"], ["edit_source"]]) {
      expect(s5GovernedLaunchSchema.safeParse({ ...coordinator, permittedOperations }).success).toBe(false);
    }
  });

  const thread = { kind: "thread", environmentRef: "environment:a", projectRef: "project:a", threadRef: "thread:a" };
  const pr = { kind: "pull-request", repositoryRef: "repo:a", number: 5, expectedHeadSha: "b".repeat(40) };
  it.each([
    ["get_workroom", { kind: "workroom", workroomId: coordinator.workroomId }],
    ["delegate_task", ws3.delegate.target],
    ["t3_thread_send", thread],
    ["t3_thread_read", thread],
    ["t3_thread_steer", { ...thread, kind: "thread-run", runRef: "run:a" }],
    ["pull_request_create", { kind: "pull-request-branch", repositoryRef: pr.repositoryRef,
      baseRef: "refs/heads/main", headRef: "refs/heads/topic", expectedHeadSha: pr.expectedHeadSha }],
    ["pull_request_review", pr],
    ["pull_request_merge", pr],
    ["edit_source", ws3.edit.target],
  ])("requires the exact target type and an authority grant for %s", (operation, target) => {
    const call = { ...ws3.delegate, operation, target };
    expect(s5GovernedOperationSchema.safeParse(call).success).toBe(true);
    expect(s5GovernedOperationSchema.safeParse({ ...call, target: { ...target, url: "https://fixture.invalid" } }).success).toBe(false);
    expect(s5GovernedOperationSchema.safeParse({ ...call, authority: { ...call.authority, grantKey: "" } }).success).toBe(false);
  });

  it("does not accept raw URLs, noncanonical branches, or merge bypass arguments", () => {
    const read = { ...ws3.delegate, operation: "t3_thread_read", target: thread };
    expect(s5GovernedOperationSchema.safeParse({ ...read, target: { ...thread, threadRef: "https://fixture.invalid/thread" } }).success).toBe(false);
    const merge = { ...ws3.delegate, operation: "pull_request_merge", target: pr };
    expect(s5GovernedOperationSchema.safeParse({ ...merge, direct: true }).success).toBe(false);
    const create = { ...ws3.delegate, operation: "pull_request_create", target: {
      kind: "pull-request-branch", repositoryRef: pr.repositoryRef, baseRef: "refs/heads/main",
      headRef: "refs/heads/../main", expectedHeadSha: pr.expectedHeadSha,
    } };
    expect(s5GovernedOperationSchema.safeParse(create).success).toBe(false);
  });

  it("refuses substitution of any attempt field, normalized target, grant or immutable command", () => {
    expect(matchS5GovernedOperation(delegate, coordinatorState)).toBe("matched");
    expect(matchS5GovernedOperation(delegate, { ...coordinatorState, operation: null })).toBe("operation-not-admitted");
    for (const field of ["issuer", "audience", "hostRef", "workroomId", "sessionRef", "stageKey", "stageAttemptRef"] as const) {
      expect(matchS5GovernedOperation({ ...delegate, [field]: "foreign:fixture" }, coordinatorState)).toBe("attempt-mismatch");
    }
    expect(matchS5GovernedOperation({ ...delegate, commandRef: "command:different" }, coordinatorState)).toBe("target-mismatch");
    expect(matchS5GovernedOperation({
      ...delegate, target: { ...ws3.delegate.target, assignmentRef: "assignment:foreign" },
    }, coordinatorState)).toBe("target-mismatch");
    expect(matchS5GovernedOperation({
      ...delegate, authority: { ...delegate.authority, grantKey: "work_room_read" },
    }, coordinatorState)).toBe("authority-mismatch");
    expect(matchS5GovernedOperation(delegate, {
      ...coordinatorState, launch: { ...coordinator, permittedOperations: ["get_workroom"] },
    })).toBe("operation-not-admitted");
  });

  it("refuses old and future epochs and already claimed or unproven IDs", () => {
    for (const epoch of [coordinator.epoch - 1, coordinator.epoch + 1]) {
      expect(matchS5GovernedOperation({ ...delegate, epoch }, coordinatorState)).toBe("stale-epoch");
    }
    expect(matchS5GovernedOperation(delegate, { ...coordinatorState, epoch: coordinator.epoch + 1 })).toBe("stale-epoch");
    expect(matchS5GovernedOperation(delegate, { ...coordinatorState, unusedOperationId: null })).toBe("replay-or-unproven-id");
  });

  it("reuses one exact writer-session approval for distinct calls", () => {
    const nextId = "room-operation:00000000-0000-4000-8000-000000000013";
    const next = { ...edit, operationId: nextId, commandRef: "command:next-edit" };
    expect(matchS5GovernedOperation(edit, writerState)).toBe("matched");
    expect(matchS5GovernedOperation(next, { ...writerState, unusedOperationId: nextId, operation: next })).toBe("matched");
    for (const writerApproval of [null, { ...approval, epoch: approval.epoch - 1 },
      { ...approval, sessionRef: "session:sibling" }, { ...approval, expiresAt: writerState.now },
      { ...approval, scopeRef: "scope:other" }, { ...approval, subject: coordinator.subject }]) {
      expect(matchS5GovernedOperation(edit, { ...writerState, writerApproval })).toBe("writer-approval-required");
    }
  });
});
