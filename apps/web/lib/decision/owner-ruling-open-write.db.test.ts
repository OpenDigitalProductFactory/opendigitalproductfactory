// BI-713DF34D fourth review, M3: the owner-ruling rule executed by the real
// Prisma client on PostgreSQL. The SQL predicate (queue read and conditional
// write) must agree with the in-process rule on every row, including legacy
// rows with a NULL gateKey or routeContext and rows holding JSON null, and an
// owner's answer to such a row must be recorded, not refused as withdrawn.
// Runs in an isolated scratch schema on a test database; skips without one.
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "../../../../packages/db/generated/client/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: undefined as unknown as PrismaClient }));
vi.mock("@dpf/db", async () => ({
  Prisma: (await import("../../../../packages/db/generated/client/client")).Prisma,
  prisma: new Proxy({}, { get: (_target, key) => {
    const value = state.db[key as keyof PrismaClient];
    return typeof value === "function" ? value.bind(state.db) : value;
  } }),
}));
vi.mock("@dpf/db/wiki-store", () => ({ upsertWikiPage: vi.fn(), appendRevision: vi.fn() }));
vi.mock("@/lib/decision-perspective/stance-promotion", () => ({ promoteStanceMaterial: vi.fn() }));
vi.mock("@/lib/wiki/embeddings", () => ({ storeWikiPage: vi.fn() }));
vi.mock("@/lib/wiki/page-links", () => ({ syncWikiPageLinks: vi.fn() }));
// No embedding provider in this test: clustering takes its exact-lexical
// fallback, the same function the review page runs.
vi.mock("@/lib/inference/embedding", () => ({ generateEmbedding: async () => null }));

import {
  OWNER_RULING_OPEN_SELECT,
  isOpenForOwnerRuling,
  isOwnerRulingQueueRow,
  ownerRulingOpenWriteWhere,
  ownerRulingQueueWhere,
} from "@/lib/decision-perspective/owner-ruling-queue";
import { captureOrgDecisionOutcomeAs } from "./owner-ruling-capture";
import { clusterDecisionReviewRowsSemantic } from "./review-clustering";
import { openForOwnerRuling } from "@/lib/decision-perspective/owner-ruling-queue";
import { issueReviewDisclosure, REVIEW_DISCLOSURE_TTL_MS } from "./review-disclosure";

const leased = process.env.DPF_NONPROD_LEASE_ID && process.env.DATABASE_URL
  && /^\/dpf_local_ci_\d+$/.test(new URL(process.env.DATABASE_URL).pathname) ? process.env.DATABASE_URL : undefined;
const url = process.env.DPF_SQL_TEST_DATABASE_URL ?? process.env.DPF_LOCAL_CI_TEST_DATABASE_URL ?? leased;
const schema = `owner_ruling_test_${randomUUID().replaceAll("-", "")}`;
const tables = ["DecisionInteraction", "EscalationCapture", "DeferralCapture", "DecisionPerspectiveProfile", "Organization"];
const ORG = ["org-profile"];
const NULLS = { AnyNull: Prisma.AnyNull, JsonNull: Prisma.JsonNull };

const cases: Array<[string, Record<string, unknown>, { queue: boolean; open: boolean }]> = [
  ["a current row", {}, { queue: true, open: true }],
  ["a legacy row with a NULL gateKey", { gateKey: null }, { queue: true, open: true }],
  ["a legacy row with a NULL routeContext", { routeContext: null }, { queue: true, open: true }],
  ["a legacy row with both NULL", { gateKey: null, routeContext: null }, { queue: true, open: true }],
  ["a row whose outcomePayload is JSON null", { outcomePayload: Prisma.JsonNull }, { queue: true, open: true }],
  ["a row whose humanOutcome is JSON null", { humanOutcome: Prisma.JsonNull }, { queue: true, open: true }],
  ["a profession gate", { gateKey: "profession" }, { queue: false, open: false }],
  ["a kernel consult", { domainClass: "kernel-consult" }, { queue: false, open: false }],
  ["a principle_decide route", { routeContext: "mcp:principle_decide/fixture" }, { queue: false, open: false }],
  ["a task-bound row", { taskRunId: "task-fixture" }, { queue: false, open: false }],
  ["another profile's row", { profileId: "foreign-profile" }, { queue: false, open: false }],
  ["an answered row", { humanOutcome: { type: "escalation" } }, { queue: false, open: false }],
  ["a withdrawn row", { outcomePayload: { retraction: { retractedAt: "2026-12-01T00:00:00.000Z" } } }, { queue: true, open: false }],
];

describe.skipIf(!url)("owner-ruling rule on PostgreSQL (BI-713DF34D)", () => {
  let admin: Pool, pool: Pool, db: PrismaClient;
  beforeAll(async () => {
    // Disclosures sign with the session secret when no dedicated key is set.
    vi.stubEnv("DPF_DECISION_DISCLOSURE_SECRET", "");
    vi.stubEnv("AUTH_SECRET", "fixture-session-secret");
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public -c statement_timeout=20000`, max: 2 });
    db = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) }); state.db = db;
    // Real column types, defaults and indexes; synthetic rows only.
    for (const table of tables) await pool.query(`CREATE TABLE "${table}" (LIKE public."${table}" INCLUDING ALL)`);
    // Prisma casts enum values to the client's schema, so the scratch schema
    // carries its own copy of each enum the copied columns use.
    const { rows: enums } = await pool.query<{ table: string; column: string; type: string; labels: string[] }>(`
      SELECT c.table_name AS table, c.column_name AS column, c.udt_name AS type,
             array_agg(e.enumlabel ORDER BY e.enumsortorder)::text[] AS labels
      FROM information_schema.columns c
      JOIN pg_type t ON t.typname = c.udt_name JOIN pg_namespace n ON n.oid = t.typnamespace AND n.nspname = 'public'
      JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE c.table_schema = $1 AND c.data_type = 'USER-DEFINED'
      GROUP BY 1, 2, 3`, [schema]);
    for (const { table, column, type, labels } of enums) {
      await pool.query(`DO $$ BEGIN CREATE TYPE "${schema}"."${type}" AS ENUM (${labels.map((label) => `'${label.replaceAll("'", "''")}'`).join(", ")}); EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
      await pool.query(`ALTER TABLE "${table}" ALTER COLUMN "${column}" DROP DEFAULT, ALTER COLUMN "${column}" TYPE "${schema}"."${type}" USING "${column}"::text::"${schema}"."${type}"`);
    }
  });
  beforeEach(async () => {
    await pool.query(`TRUNCATE ${tables.map((table) => `"${table}"`).join(", ")}`);
    await db.decisionPerspectiveProfile.create({ data: { profileId: "org-profile", name: "Fixture business", kind: "organization" } });
    await db.organization.create({ data: { orgId: "ORG-FIXTURE", name: "Fixture", slug: "fixture" } });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.$disconnect(); await pool?.end();
    if (admin && /^owner_ruling_test_[a-f0-9]{32}$/.test(schema)) await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.end();
  });

  const seed = (key: string, overrides: Record<string, unknown> = {}) => db.decisionInteraction.create({
    data: {
      interactionId: `DI-${key}`, profileId: "org-profile", profileVersionId: "version-fixture",
      question: "Refund this customer?", riskTier: "medium", outcomeType: "escalate", escalationRoute: "human",
      routeContext: "/coworker-business", gateKey: "business", domainClass: "risk-assessment", outcomePayload: {},
      ...overrides,
    } as never,
  });
  const read = (id: string) => db.decisionInteraction.findUniqueOrThrow({ where: { id }, select: { ...OWNER_RULING_OPEN_SELECT, id: true } });

  it.each(cases)("%s: the SQL queue and write agree with the in-process rule", async (_label, overrides, expected) => {
    const { id } = await seed("CASE", overrides);
    const row = await read(id);
    expect(isOwnerRulingQueueRow(row, ORG)).toBe(expected.queue);
    expect(isOpenForOwnerRuling(row, ORG)).toBe(expected.open);
    const inQueue = await db.decisionInteraction.count({ where: { AND: [ownerRulingQueueWhere(ORG, Prisma.AnyNull), { id }] } });
    expect(inQueue).toBe(expected.queue ? 1 : 0);
    const written = await db.decisionInteraction.updateMany({ where: ownerRulingOpenWriteWhere(row, ORG, NULLS), data: { chosenOptionId: "probe" } });
    expect(written.count).toBe(expected.open ? 1 : 0);
  });

  it("writes on an equivalent payload and not on a stale one", async () => {
    const { id } = await seed("STALE", { outcomePayload: { a: 1, b: { c: [1, 2] } } });
    const snapshot = await read(id);
    const reordered = { ...snapshot, outcomePayload: { b: { c: [1, 2] }, a: 1 } };
    expect((await db.decisionInteraction.updateMany({ where: ownerRulingOpenWriteWhere(reordered, ORG, NULLS), data: { chosenOptionId: "probe" } })).count).toBe(1);
    await db.decisionInteraction.update({ where: { id }, data: { outcomePayload: { a: 1, retraction: { retractedAt: "2026-12-01T00:00:00.000Z" } } } });
    expect((await db.decisionInteraction.updateMany({ where: ownerRulingOpenWriteWhere(snapshot, ORG, NULLS), data: { chosenOptionId: "late" } })).count).toBe(0);
  });

  // BI-713DF34D: an answer closes only what its owner was shown. Review &
  // adjust signs each card's list (review-disclosure.ts); a client-supplied id
  // list (`alsoCloses`, as the previous version accepted) is ignored.
  /** What Review & adjust shows: newest 20 open rows, clustered as the page clusters them, each card signed. */
  async function reviewPageView(actor = "owner-fixture", now?: Date) {
    const rows = await db.decisionInteraction.findMany({
      where: ownerRulingQueueWhere(ORG, Prisma.AnyNull), orderBy: { createdAt: "desc" }, take: 20,
      select: { ...OWNER_RULING_OPEN_SELECT, id: true, interactionId: true },
    });
    const { clusters } = await clusterDecisionReviewRowsSemantic(openForOwnerRuling(rows, ORG));
    return clusters.map(({ representative, members }) => {
      const shown = members.filter((member) => member.id !== representative.id)
        .map((member) => ({ interactionId: member.interactionId, question: member.question }));
      return {
        interactionId: representative.interactionId, shown,
        disclosure: issueReviewDisclosure({ actor, selected: representative.interactionId, shown }, now ? { now } : {})!,
      };
    });
  }
  const card = async (interactionId: string, actor?: string, now?: Date) =>
    (await reviewPageView(actor, now)).find((view) => view.interactionId === interactionId)!;
  const answer = (interactionId: string, extra: Record<string, unknown> = {}) =>
    captureOrgDecisionOutcomeAs("owner-fixture", { interactionId, answer: "Refund it in full.", makeStanding: false, ...extra } as never);
  const open = async (id: string) => (await db.decisionInteraction.findUniqueOrThrow({ where: { id } })).humanOutcome === null;
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 12, minutes));

  it("records an owner's answer to a legacy row with NULL gateKey and routeContext and its displayed sibling", async () => {
    const { id } = await seed("LEGACY", { gateKey: null, routeContext: null, createdAt: at(5) });
    const sibling = await seed("SIBLING", { gateKey: null, routeContext: "/ops/demand", outcomePayload: Prisma.JsonNull, createdAt: at(1) });
    const view = await card("DI-LEGACY");
    expect(view.shown.map((question) => question.interactionId)).toEqual(["DI-SIBLING"]);
    const result = await answer("DI-LEGACY", { disclosure: view.disclosure });
    expect(result).toMatchObject({ ok: true, status: "captured", resolvedCount: 2, notClosedCount: 0 });
    expect((await db.decisionInteraction.findUniqueOrThrow({ where: { id } })).humanOutcome).toMatchObject({ type: "escalation", answer: "Refund it in full." });
    expect((await db.decisionInteraction.findUniqueOrThrow({ where: { id: sibling.id } })).humanOutcome).toMatchObject({ type: "clustered-owner-answer" });
    expect(await db.escalationCapture.count({ where: { interactionId: id } })).toBe(1);
  });

  it("refuses, and records nothing, when the row was withdrawn after it was read", async () => {
    await seed("RACE", { gateKey: null });
    const original = db.organization.findFirst.bind(db.organization);
    // Withdraw the row after the capture checked it was open, before it writes.
    const spy = vi.spyOn(db.organization, "findFirst").mockImplementation((async (args: never) => {
      const rows = await original(args);
      await pool.query(`UPDATE "DecisionInteraction" SET "outcomePayload" = '{"retraction":{"retractedAt":"2026-12-01T00:00:00.000Z"}}' WHERE "interactionId" = 'DI-RACE'`);
      return rows;
    }) as never);
    const result = await captureOrgDecisionOutcomeAs("owner-fixture", { interactionId: "DI-RACE", answer: "Refund it in full.", makeStanding: false });
    spy.mockRestore();
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toMatch(/already answered or withdrawn/);
    expect(await db.escalationCapture.count()).toBe(0);
  });

  it("leaves open an older match the review page did not show (21 open rows, 20 shown)", async () => {
    const hidden = await seed("HIDDEN", { question: "Approve the vendor contract?", routeContext: "/ops/demand", createdAt: at(0) });
    for (let index = 0; index < 20; index += 1) {
      await seed(`SHOWN-${index}`, { question: index === 0 ? "Approve the vendor contract?" : `Distinct question number ${index}?`, createdAt: at(10 + index) });
    }
    const view = await card("DI-SHOWN-0");
    expect(view.shown).toEqual([]);
    const result = await answer("DI-SHOWN-0", { disclosure: view.disclosure, alsoCloses: ["DI-HIDDEN"] });
    expect(result).toMatchObject({ ok: true, resolvedCount: 1 });
    expect(await open(hidden.id)).toBe(true);
  });

  it("leaves open an exact match created after the page was shown, even when its id is submitted", async () => {
    await seed("SHOWN", { createdAt: at(1) });
    const view = await card("DI-SHOWN");
    const later = await seed("LATER", { createdAt: at(2) });
    const result = await answer("DI-SHOWN", { disclosure: view.disclosure, alsoCloses: ["DI-LATER"] });
    expect(result).toMatchObject({ ok: true, resolvedCount: 1, notClosedCount: 0 });
    expect(await open(later.id)).toBe(true);
  });

  it("does not let an earlier view's list close anything on the current card", async () => {
    await seed("OLDER", { createdAt: at(1) });
    const sibling = await seed("EARLIER-SIBLING", { createdAt: at(0) });
    const earlier = await card("DI-OLDER");
    expect(earlier.shown.map((question) => question.interactionId)).toEqual(["DI-EARLIER-SIBLING"]);
    // A newer match arrives; the current card now leads with it.
    await seed("NEWER", { createdAt: at(3) });
    const result = await answer("DI-NEWER", { disclosure: earlier.disclosure, alsoCloses: ["DI-EARLIER-SIBLING"] });
    expect(result).toMatchObject({ ok: true, resolvedCount: 1, disclosureRefused: "selected" });
    expect(await open(sibling.id)).toBe(true);
  });

  it("does not accept another person's list", async () => {
    await seed("MINE", { createdAt: at(1) });
    const sibling = await seed("THEIRS", { createdAt: at(0) });
    const view = await card("DI-MINE", "someone-else");
    const result = await answer("DI-MINE", { disclosure: view.disclosure, alsoCloses: ["DI-THEIRS"] });
    expect(result).toMatchObject({ ok: true, resolvedCount: 1, disclosureRefused: "actor" });
    expect(await open(sibling.id)).toBe(true);
  });

  it("does not accept a list with an id added after signing", async () => {
    await seed("SIGNED", { createdAt: at(2) });
    await seed("LISTED", { createdAt: at(1) });
    const added = await seed("ADDED", { question: "Refund this customer now?", createdAt: at(0) });
    const view = await card("DI-SIGNED");
    const [encoded, signature] = view.disclosure.split(".");
    const payload = JSON.parse(Buffer.from(encoded!, "base64url").toString("utf8"));
    payload.shown.push({ id: "DI-ADDED", q: payload.shown[0].q });
    const tampered = `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${signature}`;
    const result = await answer("DI-SIGNED", { disclosure: tampered, alsoCloses: ["DI-ADDED"] });
    expect(result).toMatchObject({ ok: true, resolvedCount: 1, disclosureRefused: "signature" });
    expect(await open(added.id)).toBe(true);
  });

  it("does not close a listed question whose wording changed since it was shown", async () => {
    await seed("ASKED", { createdAt: at(1) });
    const reworded = await seed("REWORDED", { createdAt: at(0) });
    const view = await card("DI-ASKED");
    // Same normalized question, so still the same cluster; not the text the owner read.
    await db.decisionInteraction.update({ where: { id: reworded.id }, data: { question: "refund THIS customer?" } });
    const result = await answer("DI-ASKED", { disclosure: view.disclosure, alsoCloses: ["DI-REWORDED"] });
    expect(result).toMatchObject({ ok: true, resolvedCount: 1, notClosedCount: 1 });
    expect(await open(reworded.id)).toBe(true);
  });

  it("closes only the selected question when the list has expired, and says why", async () => {
    await seed("STALE-CARD", { createdAt: at(1) });
    const sibling = await seed("STALE-SIBLING", { createdAt: at(0) });
    const view = await card("DI-STALE-CARD", undefined, new Date(Date.now() - REVIEW_DISCLOSURE_TTL_MS - 60_000));
    const result = await answer("DI-STALE-CARD", { disclosure: view.disclosure, alsoCloses: ["DI-STALE-SIBLING"] });
    expect(result).toMatchObject({ ok: true, resolvedCount: 1, disclosureRefused: "expired" });
    expect(await open(sibling.id)).toBe(true);
  });

  it("closes only the selected row from the decision page, which shows no other questions", async () => {
    await seed("DIRECT");
    const twin = await seed("TWIN");
    const result = await answer("DI-DIRECT");
    expect(result).toMatchObject({ ok: true, resolvedCount: 1, notClosedCount: 0 });
    expect(await open(twin.id)).toBe(true);
  });

  it("still applies the owner-queue rule and the cluster to every listed question", async () => {
    await seed("ANSWERED-ROW");
    const different = await seed("DIFFERENT", { question: "Hire a second technician?" });
    const foreign = await seed("FOREIGN", { profileId: "foreign-profile" });
    const withdrawn = await seed("WITHDRAWN", { outcomePayload: { retraction: { retractedAt: "2026-12-01T00:00:00.000Z" } } });
    // A list the server signed that names rows the rule must still refuse.
    const disclosure = issueReviewDisclosure({ actor: "owner-fixture", selected: "DI-ANSWERED-ROW", shown: [
      { interactionId: "DI-DIFFERENT", question: "Hire a second technician?" },
      { interactionId: "DI-FOREIGN", question: "Refund this customer?" },
      { interactionId: "DI-WITHDRAWN", question: "Refund this customer?" },
      { interactionId: "DI-NO-SUCH-ROW", question: "Refund this customer?" },
    ] })!;
    const result = await answer("DI-ANSWERED-ROW", { disclosure });
    expect(result).toMatchObject({ ok: true, resolvedCount: 1, notClosedCount: 4 });
    for (const { id } of [different, foreign, withdrawn]) expect(await open(id)).toBe(true);
  });
});
