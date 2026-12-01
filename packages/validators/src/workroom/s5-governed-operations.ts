import { z } from "zod";
import { s5LaunchProjectionSchema } from "./s5-launch";

/** Compatibility contract only. Wire values never establish live authority. */
export const S5_GOVERNED_WIRE_VERSION = "s5-launch.v2";
const schemaVersion = z.literal(S5_GOVERNED_WIRE_VERSION);
const { shape: v1 } = s5LaunchProjectionSchema.options[1];
const { issuer, audience, hostRef, workroomId, sessionRef, stageKey, stageAttemptRef } = v1;
const binding = { issuer, audience, hostRef, workroomId, sessionRef, stageKey, stageAttemptRef, epoch: z.int().positive() };
const ref = v1.worktreeRef;
const instant = v1.issuedAt;
const fingerprint = z.string().regex(/^[a-f0-9]{40}$/u);
// Canonical IDs may contain single path separators, but never URLs, traversal, or empty segments.
const targetRef = ref.refine((value) => !value.split("/").some((part) => !part || part === "." || part === ".."));
const branchRef = z.string().min(12).max(256).regex(/^refs\/heads\/[A-Za-z0-9._/-]+$/u)
  .refine((value) => !value.includes("..") && !value.endsWith(".")
    && value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock")));

const threadFields = { environmentRef: targetRef, projectRef: targetRef, threadRef: targetRef };
const thread = z.strictObject({ kind: z.literal("thread"), ...threadFields });
const pullRequest = z.strictObject({
  kind: z.literal("pull-request"),
  repositoryRef: targetRef, number: z.int().positive(), expectedHeadSha: fingerprint,
});

/** These are normalized domain targets, not URLs, credentials or provider arguments. */
const targets = {
  get_workroom: z.strictObject({ kind: z.literal("workroom"), workroomId }),
  delegate_task: z.strictObject({ kind: z.literal("delegation"), workroomId, assignmentRef: targetRef }),
  t3_thread_send: thread,
  t3_thread_read: thread,
  t3_thread_steer: z.strictObject({ kind: z.literal("thread-run"), ...threadFields, runRef: targetRef }),
  pull_request_create: z.strictObject({
    kind: z.literal("pull-request-branch"), repositoryRef: targetRef, baseRef: branchRef, headRef: branchRef, expectedHeadSha: fingerprint,
  }),
  pull_request_review: pullRequest,
  pull_request_merge: pullRequest, // Queue admission only, never a direct merge.
  edit_source: z.strictObject({ kind: z.literal("source"), worktreeRef: targetRef, scopeRef: targetRef }),
} as const;
const operation = z.enum(Object.keys(targets) as [keyof typeof targets, ...(keyof typeof targets)[]]);
const permittedOperations = z.array(operation).min(1).max(operation.options.length);

const launchFields = {
  schemaVersion, kind: z.literal("launch"), ...binding, caseKey: v1.caseKey,
  issuedAt: instant, expiresAt: instant, subject: v1.subject, authority: v1.authority, budget: v1.budget,
  permittedOperations, jsi: v1.jsi,
};
export const s5GovernedLaunchSchema = z.discriminatedUnion("mode", [
  z.strictObject({ ...launchFields, mode: z.literal("governed-coordination") }),
  z.strictObject({ ...launchFields, mode: z.literal("bounded-coding"), worktreeRef: ref }),
]).superRefine((launch, ctx) => {
  const issue = (field: string, message: string) => ctx.addIssue({ code: "custom", path: [field], message });
  if (launch.issuedAt >= launch.expiresAt) issue("expiresAt", "Launch expiry must follow issuance");
  if (launch.budget.maxReasoningTokens > launch.budget.maxOutputTokens) issue("budget", "Reasoning must fit within the output limit");
  if (new Set(launch.permittedOperations).size !== launch.permittedOperations.length) issue("permittedOperations", "Operation names must be unique");
  if (!launch.authority.grantKeys.length || new Set(launch.authority.grantKeys).size !== launch.authority.grantKeys.length) {
    issue("authority", "At least one distinct current grant is required");
  }
  if (launch.mode !== "bounded-coding" && launch.permittedOperations.includes("edit_source")) {
    issue("permittedOperations", "Source edit requires the confined worktree mode");
  }
  if (launch.jsi.kind === "eligible" &&
      (launch.jsi.selector.installationId !== launch.issuer || launch.expiresAt > launch.jsi.validUntil)) {
    issue("jsi", "Qualification must cover the issuing installation and launch window");
  }
});
export type S5GovernedLaunch = z.infer<typeof s5GovernedLaunchSchema>;

const callFields = {
  schemaVersion, kind: z.literal("governed-operation"), ...binding,
  operationId: z.string().regex(/^room-operation:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u),
  commandRef: targetRef, // Exact immutable invocation in the canonical command owner. Not model-facing.
  authority: z.strictObject({ bindingRef: ref, permitRef: ref, grantKey: v1.authority.shape.grantKeys.element }),
};
function callSchema<const Key extends keyof typeof targets>(key: Key) {
  return z.strictObject({ ...callFields, operation: z.literal(key), target: targets[key] });
}
export const s5GovernedOperationSchema = z.discriminatedUnion("operation", [
  callSchema("get_workroom"), callSchema("delegate_task"),
  callSchema("t3_thread_send"), callSchema("t3_thread_read"), callSchema("t3_thread_steer"),
  callSchema("pull_request_create"), callSchema("pull_request_review"), callSchema("pull_request_merge"),
  callSchema("edit_source"),
]);
export type S5GovernedOperation = z.infer<typeof s5GovernedOperationSchema>;

export const s5WriterApprovalSchema = z.strictObject({
  schemaVersion, kind: z.literal("writer-session-approval"), ...binding, authority: callFields.authority,
  subject: v1.subject, worktreeRef: targetRef, scopeRef: targetRef, approvalRef: ref, issuedAt: instant, expiresAt: instant,
}).refine((approval) => approval.issuedAt < approval.expiresAt, { path: ["expiresAt"], message: "Approval expiry must follow issuance" });
type S5WriterApproval = z.infer<typeof s5WriterApprovalSchema>;

type LiveOperation = Pick<S5GovernedOperation, "operation" | "target" | "authority" | "commandRef">;
type CheckedState = {
  /** Independently verified current assignment, subject, JSI, host, and tool ceiling. */
  launch: S5GovernedLaunch;
  /** Resolved and allowed by the domain owner for the exact immutable invocation. */
  operation: LiveOperation | null;
  /** Trusted clock and current S6 epoch, independent of the wire values. */
  now: number;
  epoch: number;
  /** Checked for this operation ID by the durable owner's atomic claim. No default. */
  unusedOperationId: string | null;
  /** Independently verified, active decision for this one writer session, or null. */
  writerApproval: S5WriterApproval | null;
};
const sameFields = (left: object, right: object) => {
  const values = right as Record<string, unknown>;
  return Object.keys(left).length === Object.keys(right).length
    && Object.entries(left).every(([key, value]) => Object.hasOwn(right, key) && values[key] === value);
};

/** Reference invariants for the claim transaction. A match is not an effect permit.
 * The durable domain owner must check these and claim the ID atomically. */
export function matchS5GovernedOperation(input: unknown, state: CheckedState) {
  const result = s5GovernedOperationSchema.safeParse(input);
  if (!result.success) return "invalid-operation";
  const call = result.data;
  const { launch, operation: current, now, epoch, writerApproval } = state;
  if (call.epoch !== epoch || launch.epoch !== epoch) return "stale-epoch";
  const fields = Object.keys(binding) as (keyof typeof binding)[];
  if (fields.some((field) => call[field] !== launch[field]) ||
      !Number.isSafeInteger(now) || now < launch.issuedAt || now >= launch.expiresAt) return "attempt-mismatch";
  if (!current || call.operation !== current.operation || !launch.permittedOperations.includes(call.operation)) {
    return "operation-not-admitted";
  }
  if (call.commandRef !== current.commandRef || !sameFields(call.target, current.target) ||
      ((call.operation === "get_workroom" || call.operation === "delegate_task") && call.target.workroomId !== launch.workroomId)) {
    return "target-mismatch";
  }
  if (call.authority.bindingRef !== launch.authority.bindingRef || call.authority.permitRef !== launch.authority.permitRef ||
      !launch.authority.grantKeys.includes(call.authority.grantKey) || !sameFields(call.authority, current.authority)) {
    return "authority-mismatch";
  }
  if (state.unusedOperationId !== call.operationId) return "replay-or-unproven-id";
  if (call.operation === "edit_source") {
    if (launch.mode !== "bounded-coding" || call.target.worktreeRef !== launch.worktreeRef) return "target-mismatch";
    if (!writerApproval || fields.some((field) => writerApproval[field] !== launch[field]) ||
        !sameFields(writerApproval.subject, launch.subject) || !sameFields(writerApproval.authority, call.authority) ||
        writerApproval.worktreeRef !== call.target.worktreeRef || writerApproval.scopeRef !== call.target.scopeRef ||
        now < writerApproval.issuedAt || now >= writerApproval.expiresAt || writerApproval.expiresAt > launch.expiresAt) {
      return "writer-approval-required";
    }
  }
  return "matched";
}

export function s5GovernedWireJsonSchema() {
  return {
    ...z.toJSONSchema(z.union([s5GovernedLaunchSchema, s5GovernedOperationSchema, s5WriterApprovalSchema]), {
      target: "draft-2020-12", io: "input", reused: "ref",
    }),
    $id: "urn:dpf:workroom:s5-launch:v2",
  };
}
