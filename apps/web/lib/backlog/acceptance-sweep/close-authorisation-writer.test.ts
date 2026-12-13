import { describe, expect, it } from "vitest";

import { CLOSE_AUTHORISATION_CONFIG_KEY, CLOSE_AUTHORISATION_SCOPE } from "./close-authorisation";
import { writeCloseAuthorisation, type CloseAuthorisationWriterDb } from "./close-authorisation-writer";

// BI-45D3BBF4 AC-1: the governed writer records who, when, why and scope, and a
// revocation keeps the grant's provenance beside its own.

function store(initial?: unknown) {
  const rows = new Map<string, unknown>(initial === undefined ? [] : [[CLOSE_AUTHORISATION_CONFIG_KEY, initial]]);
  const db: CloseAuthorisationWriterDb = {
    platformConfig: {
      findUnique: async ({ where }) => (rows.has(where.key) ? { value: rows.get(where.key) } : null),
      upsert: async ({ where, create, update }) => {
        rows.set(where.key, rows.has(where.key) ? update.value : create.value);
        return {};
      },
    },
  };
  return { rows, db };
}

const GRANT_AT = new Date("2026-10-01T09:00:00.000Z");
const REVOKE_AT = new Date("2026-10-03T09:00:00.000Z");

describe("writeCloseAuthorisation", () => {
  it("records a grant with its provenance and scope", async () => {
    const { rows, db } = store();
    const result = await writeCloseAuthorisation(db, {
      action: "grant", userId: "user-operator", reason: "Operator pre-authorised (BI-8A32EBFF).", now: GRANT_AT, maxClosuresPerRun: 10,
    });
    expect(result.ok).toBe(true);
    expect(rows.get(CLOSE_AUTHORISATION_CONFIG_KEY)).toEqual({
      schemaVersion: 1,
      scope: CLOSE_AUTHORISATION_SCOPE,
      enabled: true,
      setByUserId: "user-operator",
      setAt: GRANT_AT.toISOString(),
      reason: "Operator pre-authorised (BI-8A32EBFF).",
      maxClosuresPerRun: 10,
    });
  });

  it("persists the exact item IDs and authorizing decision on a bounded grant and its revocation", async () => {
    const { rows, db } = store();
    const allowedItemIds = ["BI-A0000001", "BI-A0000002"];
    const expected = {
      scope: "close-allowlisted-items" as const,
      allowedItemIds: [...allowedItemIds],
      authorizingDecisionId: "DI-A00000000001",
      maxClosuresPerRun: 2,
    };
    const grant = {
      action: "grant" as const,
      userId: "user-operator",
      reason: "Operator authorised only these two items.",
      now: GRANT_AT,
      ...expected,
      allowedItemIds,
    };

    expect((await writeCloseAuthorisation(db, grant)).ok).toBe(true);
    allowedItemIds.push("BI-A0000010");
    expect(rows.get(CLOSE_AUTHORISATION_CONFIG_KEY)).toMatchObject({ ...expected, enabled: true });

    const revoked = await writeCloseAuthorisation(db, {
      action: "revoke", userId: "user-second", reason: "Stopping the bounded grant.", now: REVOKE_AT,
    });
    expect(revoked.ok).toBe(true);
    expect(rows.get(CLOSE_AUTHORISATION_CONFIG_KEY)).toMatchObject({ ...expected, enabled: false });
  });

  it("refuses a bounded grant without an authorizing decision ID before writing", async () => {
    const { rows, db } = store();
    const grant = {
      action: "grant" as const,
      scope: "close-allowlisted-items" as const,
      allowedItemIds: ["BI-A0000001"],
      userId: "user-operator",
      reason: "This reason is not an authorizing decision.",
      now: GRANT_AT,
    };

    expect((await writeCloseAuthorisation(db, grant)).ok).toBe(false);
    expect(rows.has(CLOSE_AUTHORISATION_CONFIG_KEY)).toBe(false);
  });

  it.each([
    ["empty item set", [], "DI-A00000000001"],
    ["duplicate item IDs", ["BI-A0000001", "BI-A0000001"], "DI-A00000000001"],
    ["blank decision ID", ["BI-A0000001"], "  "],
  ] as const)("refuses a bounded grant with %s without writing a legacy grant", async (_reason, ids, authorizingDecisionId) => {
    const { rows, db } = store();
    const grant = {
      action: "grant" as const,
      scope: "close-allowlisted-items" as const,
      allowedItemIds: [...ids],
      authorizingDecisionId,
      userId: "user-operator",
      reason: "Apply a bounded grant for this run.",
      now: GRANT_AT,
    };

    expect((await writeCloseAuthorisation(db, grant)).ok).toBe(false);
    expect(rows.has(CLOSE_AUTHORISATION_CONFIG_KEY)).toBe(false);
  });

  it("revokes without erasing who granted it", async () => {
    const { rows, db } = store();
    await writeCloseAuthorisation(db, { action: "grant", userId: "user-operator", reason: "Operator pre-authorised it.", now: GRANT_AT });
    const result = await writeCloseAuthorisation(db, { action: "revoke", userId: "user-second", reason: "Pausing while reviewed.", now: REVOKE_AT });
    expect(result.ok).toBe(true);
    expect(rows.get(CLOSE_AUTHORISATION_CONFIG_KEY)).toMatchObject({
      enabled: false,
      setByUserId: "user-operator",
      setAt: GRANT_AT.toISOString(),
      revokedByUserId: "user-second",
      revokedAt: REVOKE_AT.toISOString(),
      revokeReason: "Pausing while reviewed.",
    });
  });

  it("refuses to revoke when nothing is in force", async () => {
    const { db } = store();
    expect(await writeCloseAuthorisation(db, { action: "revoke", userId: "u", reason: "Nothing to revoke here.", now: REVOKE_AT }))
      .toEqual({ ok: false, error: "There is no pre-authorisation in force to revoke." });
  });

  it("refuses a grant without a reason worth keeping", async () => {
    const { rows, db } = store();
    const result = await writeCloseAuthorisation(db, { action: "grant", userId: "u", reason: "ok", now: GRANT_AT });
    expect(result.ok).toBe(false);
    expect(rows.size).toBe(0);
  });
});
