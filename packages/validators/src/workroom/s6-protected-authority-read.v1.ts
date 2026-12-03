import { z } from "zod";

// Inert wire contract. These validators establish no transport or live authority.
export const S6_PROTECTED_AUTHORITY_READ_VERSION = "s6-protected-authority-read.v1";
const schemaVersion = z.literal(S6_PROTECTED_AUTHORITY_READ_VERSION);
const s5Ref = z.string().min(1).max(256).regex(/^[a-zA-Z0-9][a-zA-Z0-9:._/-]*(?![\s\S])/u);
// Mirrors the existing S6 execution-host reference grammar.
const s6Ref = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,191}(?![\s\S])/u);
const attempt = z.strictObject({
  workroomId: s5Ref,
  sessionRef: s5Ref,
  stageKey: z.string().min(1).max(256).regex(/^\S+(?![\s\S])/u),
  stageAttemptRef: s5Ref,
  epoch: z.int().positive(),
});
const receiver = z.strictObject({
  sourceInstallationRef: s6Ref,
  receiverHostRef: s6Ref,
  receiverRef: s6Ref,
  registrationRef: s6Ref,
});

const keyFields = {
  sourceInstallationRef: s6Ref,
  receiverHostRef: s6Ref,
  authorityScopeRef: s6Ref,
};
const qualificationKey = z.strictObject({ ...keyFields, authorityKind: z.literal("qualification-epoch") });
const subjectKey = z.strictObject({ ...keyFields, authorityKind: z.literal("subject-binding") });
export const s6ProtectedAuthorityKeyV1Schema = z.discriminatedUnion("authorityKind", [qualificationKey, subjectKey]);
export const s6ProtectedAuthorityHoldV1Schema = z.enum([
  "missing", "ambiguous", "stale", "incomplete", "lineage-unavailable",
]);

export const s6ProtectedAuthorityReadRequestV1Schema = z.strictObject({
  schemaVersion, kind: z.literal("read"), attempt, receiver,
});
const complete = z.strictObject({
  schemaVersion, kind: z.literal("complete"), attempt, receiver,
  authorityKeys: z.array(s6ProtectedAuthorityKeyV1Schema).min(3).max(64),
});
const held = z.strictObject({ schemaVersion, kind: z.literal("held"), code: s6ProtectedAuthorityHoldV1Schema });
export const s6ProtectedAuthorityReadResponseV1Schema = z.discriminatedUnion("kind", [complete, held]).superRefine((value, ctx) => {
  if (value.kind !== "complete") return;
  for (const [index, key] of value.authorityKeys.entries()) {
    if (key.authorityKind !== (index === 0 ? "qualification-epoch" : "subject-binding")) {
      ctx.addIssue({ code: "custom", path: ["authorityKeys", index], message: "One qualification key must precede all subject keys" });
    }
    if (key.sourceInstallationRef !== value.receiver.sourceInstallationRef || key.receiverHostRef !== value.receiver.receiverHostRef) {
      ctx.addIssue({ code: "custom", path: ["authorityKeys", index], message: "Authority key partition must match the receiver" });
    }
    if (index > 1 && key.authorityScopeRef <= value.authorityKeys[index - 1]!.authorityScopeRef) {
      ctx.addIssue({ code: "custom", path: ["authorityKeys", index], message: "Subject scope references must be unique and in ASCII order" });
    }
  }
});

export type S6ProtectedAuthorityKeyV1 = z.infer<typeof s6ProtectedAuthorityKeyV1Schema>;
export type S6ProtectedAuthorityHoldV1 = z.infer<typeof s6ProtectedAuthorityHoldV1Schema>;
export type S6ProtectedAuthorityReadRequestV1 = z.infer<typeof s6ProtectedAuthorityReadRequestV1Schema>;
export type S6ProtectedAuthorityReadResponseV1 = z.infer<typeof s6ProtectedAuthorityReadResponseV1Schema>;
