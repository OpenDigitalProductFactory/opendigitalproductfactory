// apps/web/lib/build/pr-custody-repair-runtime.ts
//
// The PR-only custody side of the PR CI repair launch: the room identity, the
// runtime dependencies, and the room-locked reservation and receipt readers.
// Split out of pr-ci-repair.ts (BI-616132D0) so the repair launch's no-write
// verification mode (pr-ci-verify.ts) reuses exactly these without importing
// the FeatureBuild gauntlet path, which closes an import cycle through the MCP
// tool registry. pr-ci-repair.ts re-exports everything here; behaviour is unchanged.
import { admitPrRepair } from "./pr-repair-admission";
import { isRecord } from "@/lib/shared/coerce";
import type { RuntimeProvider } from "@/lib/executor-drivers/types";
import { isEligiblePrCustodyRoom, notDispatchedPrefix, repairDispatchDeadline, repairReservationKey, type DispatchPhase, type PrRepairBinding } from "./pr-custody-contract";
import type { WorkCapsuleActor } from "@/lib/work-capsules/work-capsule-store-types";

import { PR_CI_REPAIR_TOOL } from "./pr-ci-repair-markers";
export const TERMINAL_ROOM_STATUSES = new Set(["complete", "abandoned", "archived"]);
const DEPENDENCY_BOT_LOGINS = new Set([
  "dependabot[bot]",
  "dependabot",
  "app/dependabot",
  "renovate[bot]",
  "renovate",
  "app/renovate",
]);

export { isEligiblePrCustodyRoom, readPrCustodyRecord, type PrCustodyRecord } from "./pr-custody-contract";

/** Identifies known dependency bots so repair briefs preserve their proposed dependency intent. */
export function isDependencyBotAuthor(input: { authorLogin?: string | null; authorType?: string | null }): boolean {
  const login = input.authorLogin?.trim().toLowerCase() ?? "";
  return Boolean(login) && DEPENDENCY_BOT_LOGINS.has(login);
}

export type WorkroomPrRepairRoomIdentity = {
  id: string;
  capsuleId: string;
  status: string;
  archivedAt: Date | null;
  executorKind: string | null;
  featureBuildId: string | null;
  repositoryFullName: string | null;
  baseBranch: string | null;
  headBranch: string | null;
  headSha: string | null;
  updatedAt: Date;
  pullRequestNumber: number | null;
  pullRequestUrl: string | null;
  workspaceState: unknown;
};

export type WorkroomPrCiRepairDeps = {
  readRoomIdentity(capsuleId: string): Promise<WorkroomPrRepairRoomIdentity | null>;
  readJobLog(jobId: number): Promise<string | null>;
  resolveActor(principalId: string): Promise<WorkCapsuleActor | null>;
  findAdmittedCoordinator?(roomId: string): Promise<string | null>;
  isSessionLive(capsuleId: string): boolean;
  readAcceptedDispatch?(roomId: string, capsuleId: string, commandId: string): Promise<boolean>;
  readReservationProgress?(target: RepairReservationTarget): Promise<RepairReservationProgress>;
  claimDispatch?(roomId: string, headSha: string, phase: DispatchPhase, reuseLive: boolean, expectedUpdatedAt: Date): Promise<boolean | "authority-changed" | "in-flight" | "interrupted">;
  selectProviderAccount(): Promise<{ provider: RuntimeProvider; connectionId: string } | null>;
  startSession(input: {
    capsuleId: string;
    provider: RuntimeProvider;
    connectionId: string;
    actor: WorkCapsuleActor;
    prompt: string;
    prRepair: PrRepairBinding;
    repairCommandId: string;
  }): Promise<{ success: boolean; error?: string; message: string; data?: Record<string, unknown> }>;
  sendTurn(input: {
    capsuleId: string;
    prompt: string;
    prRepair: PrRepairBinding;
    repairCommandId: string;
  }): Promise<{ success: boolean; error?: string; message: string; data?: Record<string, unknown> }>;
  recordActivity(input: {
    roomId: string;
    summary: string;
    payload: Record<string, unknown>;
  }): Promise<string | void>;
};

type RepairReservationTarget = { roomId: string; headSha: string; phase: DispatchPhase; prNumber: number; prUrl: string };
type RepairReservationProgress = "none" | "in-flight" | "failed" | "authority-changed" | "interrupted";

export async function readAcceptedRepairDispatch(
  db: Pick<typeof import("@dpf/db").prisma, "workroomActivity">,
  roomId: string, capsuleId: string, commandId: string,
): Promise<boolean> {
  const receipt = await db.workroomActivity.findFirst({
    where: { workCapsuleId: roomId, commandScopeKey: `workroom-runtime:${capsuleId}`, commandKey: commandId, kind: "command-accepted" },
    select: { payload: true },
  });
  const payload = receipt?.payload;
  if (!isRecord(payload) || !isRecord(payload.result) || !isRecord(payload.result.reply)) return false;
  const reply = payload.result.reply;
  return (payload.commandType === "workroom-runtime.session.open" && typeof reply.threadId === "string")
    || (payload.commandType === "workroom-runtime.turn.request" && (reply.outcome === "started" || reply.outcome === "queued"));
}

/** Use under the room lock for final writes. An expired reservation is a
 * fenced interruption, not permission to start a second attempt. */
export async function readRepairReservationProgress(
  db: Pick<typeof import("@dpf/db").prisma, "workroomActivity">,
  target: RepairReservationTarget,
  now: Date = new Date(),
): Promise<RepairReservationProgress> {
  const { roomId, headSha, phase, prNumber, prUrl } = target;
  const reservation = await db.workroomActivity.findFirst({
    where: repairReservationKey(roomId, headSha, phase),
    select: { sequence: true, recordedAt: true },
  });
  if (!reservation) return "none";
  const deadline = repairDispatchDeadline(reservation.recordedAt);
  const outcome = reservation.sequence == null ? null : await db.workroomActivity.findFirst({
    where: { workCapsuleId: roomId, kind: "evidence", recordedById: null, recordedByAgentId: null,
      sequence: { gt: reservation.sequence }, recordedAt: { lt: deadline },
      summary: { startsWith: notDispatchedPrefix(phase, headSha) },
      payload: { path: ["phase"], equals: phase } },
    orderBy: { sequence: "desc" }, select: { payload: true },
  });
  const data = outcome?.payload;
  if (!isRecord(data) || data.prNumber !== prNumber || data.prUrl !== prUrl || data.headSha !== headSha || data.phase !== phase) {
    return now >= deadline ? "interrupted" : "in-flight";
  }
  if (data.error === "repair_authority_changed") return "authority-changed";
  if (data.error === "repair_dispatch_interrupted") return now >= deadline ? "interrupted" : "in-flight";
  return "failed";
}

/** The latest exact-head startup evidence is a recovery hint, never an authority grant. */
export async function readRepairStartupProof(
  db: Pick<typeof import("@dpf/db").prisma, "workroomActivity">,
  target: { roomId: string; capsuleId: string; headSha: string; prNumber: number; prUrl: string },
): Promise<"none" | "proven" | "unsafe"> {
  const { roomId, capsuleId, headSha, prNumber, prUrl } = target;
  const receipt = await db.workroomActivity.findFirst({
    where: {
      workCapsuleId: roomId, kind: "evidence", recordedById: null, recordedByAgentId: null,
      sequence: { not: null },
      OR: [
        { summary: { startsWith: `[not-dispatched head=${headSha}]` } },
        { summary: { startsWith: `[dispatched head=${headSha}]` } },
      ],
    },
    orderBy: { sequence: "desc" },
    select: { sequence: true, summary: true, payload: true, recordedAt: true },
  });
  if (!receipt) return "none";
  const data = receipt.payload;
  if (receipt.sequence == null || !receipt.summary.startsWith(`[not-dispatched head=${headSha}]`)
    || !isRecord(data) || data.prNumber !== prNumber || data.prUrl !== prUrl || data.headSha !== headSha
    || data.error !== "runtime_unavailable"
    || !(data.startupPhase === "before-session-open"
      || (data.provider === "codex" && typeof data.detail === "string"
        && /^The codex runtime could not start: initialize: the runtime exited \(\d+\)$/.test(data.detail)))) return "unsafe";
  if (data.phase === "initial") {
    const reservation = await db.workroomActivity.findFirst({
      where: repairReservationKey(roomId, headSha, "initial"),
      select: { recordedAt: true },
    });
    if (!reservation || receipt.recordedAt >= repairDispatchDeadline(reservation.recordedAt)) return "unsafe";
  }
  const later = await db.workroomActivity.findFirst({
    where: {
      workCapsuleId: roomId, sequence: { gt: receipt.sequence },
      OR: [
        { commandScopeKey: `workroom-runtime:${capsuleId}`, OR: [
          { commandKey: { startsWith: "session-open:" } },
          { commandKey: { startsWith: "turn:" } },
          { commandKey: { startsWith: "repair-dispatch:" } },
        ] },
        // A verification reservation (BI-616132D0) dispatches CI, not this runtime: it is not intervening runtime work.
        { kind: "repair-dispatch-reserved", commandKey: headSha, NOT: { commandScopeKey: repairReservationKey(roomId, headSha, "verify").commandScopeKey } },
      ],
    },
    select: { id: true },
  });
  return later ? "unsafe" : "proven";
}

export type PrCiRepairGithub = { owner: string; repo: string; token: string };

async function fetchGithubJobLog(github: PrCiRepairGithub | undefined, jobId: number): Promise<string | null> {
  if (!github) return null;
  const response = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(github.owner)}/${encodeURIComponent(github.repo)}/actions/jobs/${jobId}/logs`,
    { headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${github.token}`, "User-Agent": "dpf-pr-ci-repair" } },
  );
  return response.ok ? (await response.text()).slice(-200_000) : null;
}

/** The repair launch's production dependencies; the verification mode (pr-ci-verify.ts) reuses them. */
export function productionWorkroomRepairDeps(github: PrCiRepairGithub | undefined): WorkroomPrCiRepairDeps {
  const db = async () => (await import("@dpf/db")).prisma;
  const runtime = async () => (await import("@/lib/workroom-runtime/runtime-tools")).workroomRuntimeSupervisor();
  return {
    async readRoomIdentity(capsuleId) {
      return (await db()).workroom.findUnique({
        where: { capsuleId },
        select: {
          id: true,
          capsuleId: true,
          status: true,
          archivedAt: true,
          executorKind: true,
          featureBuildId: true,
          repositoryFullName: true,
          baseBranch: true,
          headBranch: true,
          headSha: true,
          updatedAt: true,
          pullRequestNumber: true,
          pullRequestUrl: true,
          workspaceState: true,
        },
      });
    },
    readJobLog: (jobId) => fetchGithubJobLog(github, jobId),
    async resolveActor(principalId) {
      const prisma = await db();
      const alias = await prisma.principalAlias.findFirst({
        where: { principalId, aliasType: "user", principal: { kind: "human", status: "active" } },
        select: { aliasValue: true },
      });
      if (!alias?.aliasValue) return null;
      const user = await prisma.user.findUnique({
        where: { id: alias.aliasValue },
        select: { id: true, isActive: true, workHandedOverAt: true },
      });
      if (!user?.isActive || user.workHandedOverAt) return null;
      return { userId: user.id, agentId: PR_CI_REPAIR_TOOL, principalId };
    },
    async findAdmittedCoordinator(roomId) {
      const rows = await (await db()).workroomParticipant.findMany({
        where: { workroomId: roomId, lifecycle: "active", roles: { has: "coordinator" } },
        select: { principalId: true, lifecycle: true, roles: true },
        take: 2,
      });
      const active = rows.filter((row) => row.lifecycle === "active" && row.roles.includes("coordinator"));
      return active.length === 1 ? active[0]!.principalId : null;
    },
    isSessionLive(capsuleId) {
      const globalRuntime = globalThis as typeof globalThis & { __dpfWorkroomRuntime?: { isLive(id: string): boolean } };
      return globalRuntime.__dpfWorkroomRuntime?.isLive(capsuleId) === true;
    },
    async readAcceptedDispatch(roomId, capsuleId, commandId) {
      return readAcceptedRepairDispatch(await db(), roomId, capsuleId, commandId);
    },
    async readReservationProgress(target) {
      return readRepairReservationProgress(await db(), target);
    },
    async claimDispatch(roomId, headSha, phase, reuseLive, expectedUpdatedAt) {
      const { readStoredRuntimeSession } = await import("@/lib/workroom-runtime/supervised-session");
      return (await db()).$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "WorkCapsule" WHERE "id" = ${roomId} FOR UPDATE`;
        const room = await tx.workroom.findUnique({ where: { id: roomId } });
        if (!room || room.archivedAt || TERMINAL_ROOM_STATUSES.has(room.status)
          || room.headSha !== headSha || room.updatedAt.getTime() !== expectedUpdatedAt.getTime()
          || !isEligiblePrCustodyRoom(room)) return "authority-changed";
        const runtimeStatus = readStoredRuntimeSession(room.workspaceState)?.status;
        // A verification dispatches CI and opens no runtime session, so runtime state neither grants nor blocks it.
        if (phase !== "verify" && !reuseLive && runtimeStatus === "supervised") return false;
        if (!room.pullRequestUrl || !room.pullRequestNumber) return false;
        const progress = await readRepairReservationProgress(tx, {
          roomId, headSha, phase, prNumber: room.pullRequestNumber, prUrl: room.pullRequestUrl,
        });
        if (progress === "in-flight") return "in-flight";
        if (progress === "authority-changed") return "authority-changed";
        if (progress === "interrupted") return "interrupted";
        if (progress === "failed") return false;
        const proof = await readRepairStartupProof(tx, {
          roomId, capsuleId: room.capsuleId, headSha,
          prNumber: room.pullRequestNumber, prUrl: room.pullRequestUrl,
        });
        // A verification owns its own reservation; repair startup proof neither grants nor blocks it.
        if (phase !== "verify" && (phase === "startup-retry" ? proof !== "proven" : proof !== "none")) return false;
        const claim = await tx.workroomActivity.createMany({
          data: [{
            ...repairReservationKey(roomId, headSha, phase),
            summary: `Reserved ${phase} repair dispatch at ${headSha}.`,
            payload: { headSha, phase },
            recordedAt: new Date(),
          }],
          skipDuplicates: true,
        });
        return claim.count === 1;
      });
    },
    async selectProviderAccount() {
      const { runtimeAccountDriver } = await import("@/lib/workroom-runtime/runtime-account");
      const accounts = await (await db()).aiProviderConnection.findMany({
        where: { status: { not: "disabled" }, credentialEntryId: { not: null } },
        select: { connectionId: true, providerId: true, executionChannel: true, authMethod: true, status: true },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        take: 20,
      });
      for (const account of accounts) {
        if (account.status === "unconfigured") continue;
        const provider = runtimeAccountDriver(account);
        if (provider) return { provider, connectionId: account.connectionId };
      }
      return null;
    },
    async startSession(input) {
      return (await runtime()).start({
        capsuleId: input.capsuleId,
        provider: input.provider,
        connectionId: input.connectionId,
        actor: input.actor,
        prompt: input.prompt,
        admit: admitPrRepair(input.prRepair), commandId: input.repairCommandId,
      });
    },
    async sendTurn(input) {
      return (await runtime()).turn({ capsuleId: input.capsuleId, prompt: input.prompt, steer: false, admit: admitPrRepair(input.prRepair), commandId: input.repairCommandId });
    },
    async recordActivity(input) {
      const activity = await (await db()).workroomActivity.create({
        data: {
          workCapsuleId: input.roomId,
          kind: "evidence",
          summary: input.summary.slice(0, 1000),
          payload: input.payload as import("@dpf/db").Prisma.InputJsonValue,
        },
        select: { id: true },
      }).catch(() => null);
      return activity?.id;
    },
  };
}
