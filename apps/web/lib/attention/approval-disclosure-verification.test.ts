import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APPROVAL_FIXTURE_WORKROOM_SOURCE,
  assertApprovalVerificationRuntime,
  assertApprovalScenarioBudget,
  bindServedBoundaries,
  verifyApprovalDisclosure,
} from "../../scripts/approval-disclosure-verification";

import { isWorkCapsuleSource } from "../work-capsules";

const ci = {
  CI: "true", GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "12345", GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: "a".repeat(40), DPF_APPROVAL_SCENARIO_CI: "1",
  DATABASE_URL: "postgresql://dpf:ci_test_password@localhost:5432/dpf",
  UX_SWEEP_BASE_URL: "http://localhost:3000",
};

describe("approval scenario fixture boundary", () => {
  it("uses a Workroom source admitted by the canonical database closed set", () => {
    expect(isWorkCapsuleSource(APPROVAL_FIXTURE_WORKROOM_SOURCE)).toBe(true);
  });
  it("accepts the existing explicit GitHub UX measurement runtime", () => {
    expect(assertApprovalVerificationRuntime(ci).origin).toBe("http://localhost:3000");
  });
  it.each([
    { CI: undefined }, { GITHUB_ACTIONS: undefined }, { DPF_APPROVAL_SCENARIO_CI: undefined },
    { GITHUB_RUN_ID: "../other" }, { GITHUB_RUN_ATTEMPT: "../other" }, { GITHUB_SHA: "unbound" },
    { DATABASE_URL: "postgresql://dpf:secret@localhost:5432/dpf" },
    { DATABASE_URL: "postgresql://dpf:ci_test_password@production:5432/dpf" },
    { DATABASE_URL: "postgresql://dpf:ci_test_password@localhost:5432/other" },
    { UX_SWEEP_BASE_URL: "https://production.example" },
    { UX_SWEEP_BASE_URL: "http://localhost:3001" },
    { UX_SWEEP_BASE_URL: "http://localhost:3000/?unbound=true" },
  ])("refuses an undeclared or foreign target before fixture access: %j", (change) => {
    expect(() => assertApprovalVerificationRuntime({ ...ci, ...change })).toThrow();
  });
});


describe("approval scenario acceptance", () => {
  const metrics = { defaultVisibleWords: 376, leadBandWords: 0, primaryActions: 1,
    visibleFields: 0, maxChoicesPerControl: 0, subLegibleControls: 0, buriedPrimaryAction: 0,
    hasLeadBand: false, disclosureRegions: 1, hasNextActionMarker: false, readingGradeLevel: 5 };
  const sample = (overrides = {}) => ({ routePath: "/workspace/inbox", shell: "detail" as const,
    metrics, ariaSnapshot: "actual scenario hierarchy", axeViolations: 2, ...overrides });
  it("accepts a bounded case without adding approval-card accessibility debt", () => {
    expect(() => assertApprovalScenarioBudget(sample(), 0)).not.toThrow();
  });
  it.each([
    { metrics: { ...metrics, defaultVisibleWords: 1000 } },
    { metrics: { ...metrics, primaryActions: 20 } },
    { metrics: { ...metrics, defaultVisibleWords: Number.NaN } },
    { metrics: { ...metrics, subLegibleControls: -1 } },
    { axeViolations: 3 },
  ])("rejects a numeric regression or unavailable measurement: %j", overrides => {
    expect(() => assertApprovalScenarioBudget(sample(overrides), 0)).toThrow();
  });
  it("rejects any serious or critical violation in the approval card", () => {
    expect(() => assertApprovalScenarioBudget(sample(), 1)).toThrow();
  });
});

// The served run releases everything it acquired on any throw: the scoped
// fixture cleanup is still attempted when removing the envelopes fails, the
// browser closes, the database disconnects, and the run's own error is the one
// reported. The real served binding runs over a mocked database and session.
describe("approval scenario run releases what it acquired", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  function served(blockResults = false) {
    const dir = mkdtempSync(join(tmpdir(), "approval-release-"));
    dirs.push(dir);
    // A file where the result directory should be makes the first result write throw.
    const out = blockResults ? join(dir, "results") : dir;
    if (blockResults) writeFileSync(out, "a file, not a directory");
    const tx = {
      coworkerActionEnvelope: { count: vi.fn(async () => 0), deleteMany: vi.fn(async () => ({ count: 0 })) },
      workroom: { count: vi.fn(async () => 0), create: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({ count: 0 })) },
      taskRun: { count: vi.fn(async () => 0), create: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({ count: 0 })) },
      agentThread: { count: vi.fn(async () => 0), create: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({ count: 0 })) },
    };
    const prisma = {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
      $disconnect: vi.fn(async () => {}),
      user: { findUniqueOrThrow: vi.fn(async () => ({ email: "owner@example.test" })) },
      principalAlias: { findFirstOrThrow: vi.fn(async () => ({ principalId: "principal-1" })) },
      coworkerActionEnvelope: { deleteMany: vi.fn(async () => { throw new Error("envelope removal refused"); }) },
    };
    const page = { setContent: vi.fn(async () => { throw new Error("offline page refused"); }) };
    const context = {
      newPage: vi.fn(async () => page),
      route: vi.fn(async () => {}),
      request: { get: vi.fn(async () => ({ ok: () => true,
        json: async () => ({ user: { id: "user-1", email: "owner@example.test" } }) })) },
    };
    const browser = { newContext: vi.fn(async () => context), close: vi.fn(async () => {}) };
    const boundaries = bindServedBoundaries({ origin: "http://localhost:3000", sourceSha: "a".repeat(40), runKey: "ux-approval-1-1" },
      () => "a".repeat(40), prisma as never, out);
    boundaries.launch = vi.fn(async () => browser as never);
    return { boundaries, prisma, tx, browser };
  }

  it("disconnects the database when the browser cannot launch", async () => {
    const run = served();
    run.boundaries.launch = vi.fn(async () => { throw new Error("browser launch refused"); });
    await expect(verifyApprovalDisclosure(run.boundaries)).rejects.toThrow("browser launch refused");
    expect(run.prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it("closes the browser and disconnects when the first result cannot be written", async () => {
    const run = served(true);
    await expect(verifyApprovalDisclosure(run.boundaries)).rejects.toThrow(/EEXIST|ENOTDIR/);
    expect(run.browser.close).toHaveBeenCalledTimes(1);
    expect(run.prisma.$disconnect).toHaveBeenCalledTimes(1);
    expect(run.tx.workroom.create).not.toHaveBeenCalled();
  });

  it("still cleans up the scoped fixtures when removing the envelopes throws, and reports the run's own error", async () => {
    const run = served();
    await expect(verifyApprovalDisclosure(run.boundaries)).rejects.toThrow("offline page refused");
    expect(run.tx.workroom.create).toHaveBeenCalledTimes(1);
    expect(run.prisma.coworkerActionEnvelope.deleteMany).toHaveBeenCalledTimes(1);
    expect(run.tx.workroom.deleteMany).toHaveBeenCalledTimes(1);
    expect(run.tx.coworkerActionEnvelope.deleteMany).toHaveBeenCalledTimes(1);
    expect(run.browser.close).toHaveBeenCalledTimes(1);
    expect(run.prisma.$disconnect).toHaveBeenCalledTimes(1);
  });
});
