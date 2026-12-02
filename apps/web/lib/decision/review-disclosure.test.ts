import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MAX_REVIEW_DISCLOSURE_LENGTH,
  REVIEW_DISCLOSURE_TTL_MS,
  issueReviewDisclosure,
  questionHash,
  verifyReviewDisclosure,
} from "./review-disclosure";

// BI-713DF34D: a review card's "also closes" list is signed by the server for
// one person and one question, and comes back only as that signature.
const shown = [
  { interactionId: "DI-3", question: "Should we refund them?" },
  { interactionId: "DI-2", question: "Refund the customer?" },
];
const expected = { actor: "user-1", selected: "DI-1" };
const issuedAt = new Date("2026-12-01T12:00:00.000Z");
const later = (ms: number) => new Date(issuedAt.getTime() + ms);

beforeEach(() => {
  vi.stubEnv("DPF_DECISION_DISCLOSURE_SECRET", "");
  vi.stubEnv("AUTH_SECRET", "fixture-session-secret");
});
afterEach(() => vi.unstubAllEnvs());

const issue = (overrides: Partial<{ actor: string; selected: string }> = {}, now = issuedAt) =>
  issueReviewDisclosure({ ...expected, ...overrides, shown }, { now })!;

describe("review disclosure", () => {
  it("returns exactly what it signed, sorted, with a hash of each question as shown", () => {
    expect(verifyReviewDisclosure(issue(), expected, { now: later(60_000) })).toEqual({
      ok: true,
      data: [
        { interactionId: "DI-2", questionHash: questionHash("Refund the customer?") },
        { interactionId: "DI-3", questionHash: questionHash("Should we refund them?") },
      ],
    });
  });

  it("refuses another person's list and another question's list", () => {
    expect(verifyReviewDisclosure(issue({ actor: "user-2" }), expected, { now: later(0) })).toMatchObject({ ok: false, reason: "actor" });
    expect(verifyReviewDisclosure(issue({ selected: "DI-9" }), expected, { now: later(0) })).toMatchObject({ ok: false, reason: "selected" });
  });

  it("lives 30 minutes, and refuses a list dated in the future", () => {
    expect(REVIEW_DISCLOSURE_TTL_MS).toBe(30 * 60 * 1000);
    expect(verifyReviewDisclosure(issue(), expected, { now: later(REVIEW_DISCLOSURE_TTL_MS) }).ok).toBe(true);
    expect(verifyReviewDisclosure(issue(), expected, { now: later(REVIEW_DISCLOSURE_TTL_MS + 1) })).toMatchObject({ ok: false, reason: "expired" });
    expect(verifyReviewDisclosure(issue(), expected, { now: later(-1) })).toMatchObject({ ok: false, reason: "expired" });
  });

  it("refuses an edited list, a list signed under another key, and junk", () => {
    const [encoded, signature] = issue().split(".");
    const payload = JSON.parse(Buffer.from(encoded!, "base64url").toString("utf8"));
    payload.shown.push({ id: "DI-4", q: payload.shown[0].q });
    const edited = `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${signature}`;
    expect(verifyReviewDisclosure(edited, expected, { now: later(0) })).toMatchObject({ ok: false, reason: "signature" });
    const otherKey = issueReviewDisclosure({ ...expected, shown }, { now: issuedAt, secret: "another-secret" })!;
    expect(verifyReviewDisclosure(otherKey, expected, { now: later(0) })).toMatchObject({ ok: false, reason: "signature" });
    for (const junk of ["", "no-separator", "trailing.", ".leading", "x".repeat(MAX_REVIEW_DISCLOSURE_LENGTH + 1)]) {
      expect(verifyReviewDisclosure(junk, expected, { now: later(0) }).ok).toBe(false);
    }
  });

  it("signs with the dedicated key when one is set and no longer accepts the session secret", () => {
    const sessionSigned = issue();
    vi.stubEnv("DPF_DECISION_DISCLOSURE_SECRET", "dedicated-secret");
    expect(verifyReviewDisclosure(issue(), expected, { now: later(0) }).ok).toBe(true);
    expect(verifyReviewDisclosure(sessionSigned, expected, { now: later(0) })).toMatchObject({ ok: false, reason: "signature" });
  });

  // No list sent (the decision page, a coworker's proposal): not a refusal,
  // just nothing else to close, decided inside the verifier.
  it("reports an absent list as verified-empty, with no refusal", () => {
    const result = verifyReviewDisclosure(null, expected, { now: later(0) });
    expect(result).toMatchObject({ ok: true, data: [], absent: true });
    expect(result).not.toHaveProperty("reason");
  });

  it("issues nothing when no signing secret is configured", () => {
    vi.stubEnv("AUTH_SECRET", "");
    vi.stubEnv("NEXTAUTH_SECRET", "");
    expect(issueReviewDisclosure({ ...expected, shown })).toBeNull();
  });
});
