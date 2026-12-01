// BI-616132D0: a verification of a head reserves its own "verify" slot and
// dispatches CI, not the Workroom runtime. That reservation must not read as
// intervening runtime work, or a verification would silently block the repair
// startup retry the reconciler is entitled to on the same head.
import { describe, expect, it, vi } from "vitest";

import { productionWorkroomRepairDeps, readRepairStartupProof } from "./pr-custody-repair-runtime";
import { repairReservationKey } from "./pr-custody-contract";

const HEAD = "29f7612a3a3f443fed43e3aa8b0e784b2e152021";
type Row = Record<string, unknown>;

/** Enough of Prisma's where semantics for the startup-proof queries. */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Row[]).some((c) => matches(row, c));
    if (key === "NOT") return !matches(row, cond as Row);
    const value = row[key];
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("startsWith" in c) return typeof value === "string" && value.startsWith(c.startsWith as string);
      if ("gt" in c) return typeof value === "number" && value > (c.gt as number);
      if ("not" in c) return value !== c.not;
      return false;
    }
    return value === cond;
  });
}

function fakeDb(rows: Row[]) {
  return { workroomActivity: { findFirst: async ({ where }: { where: Row }) => {
    const hits = rows.filter((row) => matches(row, where)).sort((a, b) => (b.sequence as number) - (a.sequence as number));
    return (hits[0] ?? null) as never;
  } } } as never;
}

const target = { roomId: "room-1", capsuleId: "WC-1", headSha: HEAD, prNumber: 7184, prUrl: "https://github.com/o/r/pull/7184" };
const startupFailure: Row = {
  workCapsuleId: "room-1", kind: "evidence", recordedById: null, recordedByAgentId: null, sequence: 10,
  summary: `[not-dispatched head=${HEAD}] runtime_unavailable: Policy Guards`, recordedAt: new Date("2026-12-01T21:00:30Z"),
  payload: { prNumber: 7184, prUrl: target.prUrl, headSha: HEAD, error: "runtime_unavailable", startupPhase: "before-session-open", phase: "startup-retry" },
};

describe("repair startup proof and verification reservations", () => {
  it("does not treat a later verification reservation as intervening runtime work", async () => {
    const verify = { ...repairReservationKey("room-1", HEAD, "verify"), sequence: 11 };
    await expect(readRepairStartupProof(fakeDb([startupFailure, verify]), target)).resolves.toBe("proven");
  });

  it("still treats a later repair reservation as intervening work", async () => {
    const repair = { ...repairReservationKey("room-1", HEAD, "startup-retry"), sequence: 11 };
    await expect(readRepairStartupProof(fakeDb([startupFailure, repair]), target)).resolves.toBe("unsafe");
  });
});

describe("verification claims and a live repair session", () => {
  it("reserves a verification while a repair session is supervised, and still refuses a cold repair claim", async () => {
    const updatedAt = new Date("2026-12-01T21:00:00Z");
    const room = {
      id: "room-1", capsuleId: "WC-1", status: "ready", archivedAt: null, executorKind: "build-studio", featureBuildId: null,
      repositoryFullName: "o/r", baseBranch: "main", headBranch: "bot/x", headSha: HEAD, updatedAt,
      pullRequestNumber: 7184, pullRequestUrl: "https://github.com/o/r/pull/7184",
      workspaceState: {
        runtimeSession: { provider: "codex", threadId: "thr", tokenId: "tok", status: "supervised", openedAt: "x", cwd: "/workspace" },
        prCustody: { mode: "build-studio-custody", recoveryReason: null, repositoryFullName: "o/r", prNumber: 7184,
          prUrl: "https://github.com/o/r/pull/7184", headRepositoryFullName: "o/r", headRef: "bot/x", baseBranch: "main",
          isDraft: false, accountableOwnerPrincipalId: "prin-owner" },
      },
    };
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
      workroom: { findUnique: vi.fn().mockResolvedValue(room) },
      workroomActivity: { findFirst: vi.fn().mockResolvedValue(null), createMany },
    };
    vi.doMock("@dpf/db", () => ({ prisma }));
    try {
      const claim = productionWorkroomRepairDeps(undefined).claimDispatch!;
      await expect(claim("room-1", HEAD, "initial", false, updatedAt)).resolves.toBe(false);
      expect(createMany).not.toHaveBeenCalled();
      await expect(claim("room-1", HEAD, "verify", false, updatedAt)).resolves.toBe(true);
      expect(createMany).toHaveBeenCalledWith(expect.objectContaining({
        data: [expect.objectContaining(repairReservationKey("room-1", HEAD, "verify"))], skipDuplicates: true,
      }));
    } finally {
      vi.doUnmock("@dpf/db");
    }
  });
});
