// What a Review & adjust card showed its owner, signed by the server
// (BI-713DF34D). One answer may close the other open questions the card
// listed as "also closes", and nothing else. The list therefore comes back as
// the server issued it, not as a client-supplied id list: an HMAC over the
// actor, the selected question, each listed question's id and a hash of the
// exact text shown, and the time it was shown. The capture verifies the
// signature, the age, the actor and the selected question before it closes
// any listed question, and then still applies the owner-queue rule, the
// cluster and an unchanged-text check to each one.
//
// Like a reach link this is a pointer, not an authorization: it can only
// narrow what an authenticated owner's own answer closes. It is stateless and
// cannot be revoked before it expires, so its life is short.
//
// Key policy: the established dedicated-key helper (lib/auth/dedicated-signing-key.ts).
// DPF_DECISION_DISCLOSURE_SECRET signs when set; otherwise AUTH_SECRET /
// NEXTAUTH_SECRET, as DPF_QUALIFICATION_ADMISSION_SECRET does today.

import { createHash } from "node:crypto";

import { canonicalJson } from "@dpf/integration-shared/canonical-json";

import { signingKey, verificationKeys } from "@/lib/auth/dedicated-signing-key";
import { err, ok, type ActionFailure, type ActionSuccess } from "@/lib/shared/action-result";
import { equalSignature, signCursor } from "@/lib/shared/signed-cursor";

const SECRET_ENV = "DPF_DECISION_DISCLOSURE_SECRET";

/** How long a shown list may close questions: 30 minutes from when the page rendered. */
export const REVIEW_DISCLOSURE_TTL_MS = 30 * 60 * 1000;

/** Far above any card's list (at most 19 others); a longer value is refused unread. */
export const MAX_REVIEW_DISCLOSURE_LENGTH = 16_384;

export type DisclosedQuestion = { interactionId: string; question: string };

type DisclosurePayload = {
  v: 1;
  actor: string;
  selected: string;
  /** Sorted by interactionId; `q` is the SHA-256 of the exact question text shown. */
  shown: Array<{ id: string; q: string }>;
  iat: number;
};

export type DisclosureRefusal = "malformed" | "signature" | "expired" | "actor" | "selected";

export type VerifiedDisclosure = Array<{ interactionId: string; questionHash: string }>;

export type DisclosureVerification =
  | ActionSuccess<VerifiedDisclosure>
  /** No list was sent (the decision page, a coworker's proposal): nothing else to close, and not a refusal. */
  | (ActionSuccess<VerifiedDisclosure> & { absent: true })
  | (ActionFailure & { reason: DisclosureRefusal });

const REFUSAL_MESSAGE: Record<DisclosureRefusal, string> = {
  malformed: "The list of questions shown could not be read.",
  signature: "The list of questions shown was not issued by this server as sent.",
  expired: "The list of questions shown has expired.",
  actor: "The list of questions shown was issued to someone else.",
  selected: "The list of questions shown belongs to another question.",
};

function refuse(reason: DisclosureRefusal): DisclosureVerification {
  return { ...err(REFUSAL_MESSAGE[reason]), reason };
}

export function questionHash(question: string): string {
  return createHash("sha256").update(question, "utf8").digest("hex");
}

/**
 * Sign what one card shows. Returns null when no signing secret is
 * configured; the card then closes only its own question.
 */
export function issueReviewDisclosure(
  input: { actor: string; selected: string; shown: readonly DisclosedQuestion[] },
  options: { now?: Date; secret?: string } = {},
): string | null {
  const secret = options.secret ?? signingKey(SECRET_ENV)?.secret;
  if (!secret) return null;
  const payload: DisclosurePayload = {
    v: 1,
    actor: input.actor,
    selected: input.selected,
    shown: input.shown
      .map((question) => ({ id: question.interactionId, q: questionHash(question.question) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    iat: (options.now ?? new Date()).getTime(),
  };
  const encoded = Buffer.from(canonicalJson(payload), "utf8").toString("base64url");
  return `${encoded}.${signCursor(encoded, secret)}`;
}

function parse(encoded: string): DisclosurePayload | null {
  try {
    const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<DisclosurePayload>;
    const shownOk = Array.isArray(value.shown)
      && value.shown.every((item) => typeof item?.id === "string" && typeof item?.q === "string");
    return value.v === 1 && typeof value.actor === "string" && typeof value.selected === "string"
      && typeof value.iat === "number" && shownOk ? (value as DisclosurePayload) : null;
  } catch {
    return null;
  }
}

/**
 * Check a returned disclosure against the session actor and the question
 * being answered. The signature is checked before the payload is trusted for
 * anything, its own age included. The session-secret grace key is not
 * accepted: this handle kind is new and was never signed under it.
 */
export function verifyReviewDisclosure(
  token: string | null,
  expected: { actor: string; selected: string },
  options: { now?: Date; secret?: string } = {},
): DisclosureVerification {
  if (token === null) return { ...ok<VerifiedDisclosure>([]), absent: true };
  if (token.length > MAX_REVIEW_DISCLOSURE_LENGTH) return refuse("malformed");
  const separator = token.lastIndexOf(".");
  if (separator <= 0 || separator === token.length - 1) return refuse("malformed");
  const encoded = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  const now = options.now ?? new Date();
  const secrets = options.secret !== undefined
    ? [options.secret]
    : verificationKeys(SECRET_ENV, now).filter((key) => key.source !== "session-secret-grace").map((key) => key.secret);
  if (!secrets.some((secret) => equalSignature(signCursor(encoded, secret), signature))) {
    return refuse("signature");
  }
  const payload = parse(encoded);
  if (!payload) return refuse("malformed");
  const age = now.getTime() - payload.iat;
  if (age < 0 || age > REVIEW_DISCLOSURE_TTL_MS) return refuse("expired");
  if (payload.actor !== expected.actor) return refuse("actor");
  if (payload.selected !== expected.selected) return refuse("selected");
  return ok(payload.shown.map((item) => ({ interactionId: item.id, questionHash: item.q })));
}
