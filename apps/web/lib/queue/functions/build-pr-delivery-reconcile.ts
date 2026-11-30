import { decideAutonomousRecovery } from "@/lib/build/autonomous-recovery-policy";
import { canonicalJson } from "@dpf/integration-shared/canonical-json";
import { cron } from "@/lib/jobs/triggers";
import { jobs } from "@/lib/jobs";
import type { PrDeliveryCaseOutcome } from "@/lib/jobs/run-history";
import { gateAtEntry } from "../quiescence-gates";
import { createPrDeliverySaver } from "./build-pr-delivery-save";
import { selectPrDeliveryRooms } from "./build-pr-delivery-selection";
import type { BuildPrDeliveryStateV1 } from "@/lib/build/build-pr-delivery-state";
import type { GithubPrObservation } from "@/lib/build/github-pr-readiness";
import type { PrRepairDispatchResult, PrRepairPacket } from "@/lib/build/pr-follow-through";
import { isEligiblePrCustodyRoom, readPrCustodyRecord, readRepairStartupProof, readAcceptedRepairDispatch, repairDispatchCommandId, readRepairReservationProgress } from "@/lib/build/pr-ci-repair";
import { isRecord } from "@/lib/shared/coerce";

export const BUILD_PR_DELIVERY_RECONCILE_CRON = "2,7,12,17,22,27,32,37,42,47,52,57 * * * *";
const PR_DELIVERY_CLOSEOUT_ACTOR = {
  userId: "system:build-pr-delivery-reconcile",
  agentId: "build-pr-delivery-reconcile",
  principalId: null,
} as const;

export type PrTerminalCloseoutPlan =
  | {
      kind: "close";
      targetStatus: "archived" | "abandoned";
      outcome: "delivered" | "undelivered";
      reason: string;
      headSha: string;
    }
  | { kind: "retain"; reason: string };

/**
 * Provider-confirmed terminal settlement policy for PR-only custody rooms
 * (BI-C3EBDCEC FLOW-PR-3 / CONTRACT-PR-CLOSE). Never infers delivery from
 * branch title, mergeability, or failed provider reads; preserves rooms that
 * still carry a FeatureBuild, backlog item, task run, or unmerged worktree.
 */
export function planPrTerminalCloseout(input: {
  capsule: {
    capsuleId: string;
    featureBuildId: string | null;
    backlogItemId?: string | null;
    taskRunId?: string | null;
    worktreePath?: string | null;
    pullRequestNumber: number | null;
    pullRequestUrl: string | null;
    workspaceState: unknown;
  };
  observation: Pick<GithubPrObservation, "number" | "url" | "state" | "merged" | "headSha">;
}): PrTerminalCloseoutPlan {
  const { capsule, observation } = input;
  const custody = readPrCustodyRecord(capsule.workspaceState);
  if (!custody) return { kind: "retain", reason: "not-pr-custody-room" };
  const headSha = observation.headSha.trim();
  if (!headSha || observation.number !== capsule.pullRequestNumber || observation.url !== capsule.pullRequestUrl) {
    return { kind: "retain", reason: "provider-identity-mismatch" };
  }
  const hasGovernedWork = Boolean(capsule.featureBuildId || capsule.backlogItemId || capsule.taskRunId);
  if (observation.merged || observation.state === "MERGED") {
    if (hasGovernedWork) return { kind: "retain", reason: "governed-work-linked" };
    return {
      kind: "close",
      targetStatus: "archived",
      outcome: "delivered",
      headSha,
      reason: `Provider confirmed PR #${observation.number} merged at head ${headSha.slice(0, 12)}; archived PR-only custody room as delivered.`,
    };
  }
  if (observation.state === "CLOSED") {
    if (hasGovernedWork || capsule.worktreePath) {
      return { kind: "retain", reason: "outstanding-owned-work" };
    }
    return {
      kind: "close",
      targetStatus: "abandoned",
      outcome: "undelivered",
      headSha,
      reason: `Provider confirmed PR #${observation.number} closed unmerged at head ${headSha.slice(0, 12)}; ended PR-only custody as undelivered with evidence preserved.`,
    };
  }
  return { kind: "retain", reason: "pull-request-open" };
}

/**
 * PR follow-through is a Workroom duty (BI-88341B5D): every non-terminal room
 * with a bound PR is reconciled here, whichever client opened the PR. Build
 * Studio rooms keep their autonomy-eligibility check; every other room acts
 * within its own posture (resolvePrFollowThroughPosture).
 */
/**
 * Whether an observed PR head belongs to the room's current source (#6148): a
 * PR still showing the head a room held before it was re-adopted elsewhere is
 * stale and must not be actuated. One move is the room's own doing and is
 * followed (BI-ECA50241): after this reconciler had GitHub update the branch
 * from the room's head, the PR head is GitHub's merge commit. Refusing that
 * froze the room in "updating" forever. Dispatched PR repairs and PR-only
 * custody rooms without a local checkout likewise follow new commits on their
 * exact bound PR (BI-C3EBDCEC).
 */
export function observesRoomHead(
  roomHeadSha: string | null | undefined,
  observedHeadSha: string,
  state: (Pick<BuildPrDeliveryStateV1, "status" | "lastObservedHeadSha"> & {
    followThrough?: Pick<BuildPrDeliveryStateV1["followThrough"], "hold" | "judgedHeadSha"> | null;
    pendingQueueUpdate?: BuildPrDeliveryStateV1["pendingQueueUpdate"];
  }) | null | undefined,
  options?: { followPrHead?: boolean },
): boolean {
  if (!roomHeadSha) return true;
  const room = roomHeadSha.toLowerCase();
  if (observedHeadSha.toLowerCase() === room) return true;
  if (options?.followPrHead) return true;
  if ((state?.status === "updating" || state?.pendingQueueUpdate?.fromHeadSha.toLowerCase() === room)
    && state?.lastObservedHeadSha?.toLowerCase() === room) return true;
  return state?.followThrough?.hold === "repairing" && state.followThrough.judgedHeadSha?.toLowerCase() === room;
}

export async function runBuildPrDeliveryReconcile(): Promise<{
  observed: number;
  actuated: number;
  escalated: number;
  compareAndSwapLost: number;
  caseOutcomes?: PrDeliveryCaseOutcome[];
}> {
  const { prisma } = await import("@dpf/db");
  const {
    resolveGithubToken,
  } = await import("@/lib/contributor-change-lanes/github-rest-reader");
  const {
    observeGithubPullRequest,
    rerunFailedWorkflowJobs,
  } = await import("@/lib/build/github-pr-readiness");
  const { refreshFailureReadinessForDelivery } = await import("@/lib/build/failure-readiness-delivery-refresh");
  const { checkWorkroomFailureReadiness } = await import("@/lib/change-review/failure-readiness-publication");
  const { publishFailureReadinessStatus } = await import("@/lib/change-review/failure-readiness-status");
  const {
    carryQueueIntentAcrossAcceptedUpdate,
    executeBuildPrDeliveryAction,
    holdsPrQueueAttempt,
    projectBuildPrDeliveryReadiness, recordPrDeliveryCaseOutcome, resolveBuildPrReconcilerMode,
  } = await import("@/lib/build/build-pr-delivery-reconciler");
  const {
    createBuildPrDeliveryState,
    readBuildPrDeliveryState,
    restoreBuildPrQueueHistory,
    writeBuildPrDeliveryState,
  } = await import("@/lib/build/build-pr-delivery-state");
  const {
    followThroughRouteDisposition,
    planPrFollowThroughAnnouncement,
    PR_FOLLOW_THROUGH_HANDOFF_KEY,
    readPrFollowThroughHandoff,
    resolvePrFollowThroughPosture,
  } = await import("@/lib/build/pr-follow-through-announce");
  const { getWorkroomPostureDefault } = await import("@/lib/work-management/workroom-posture-defaults");
  // Every owner hand-off below passes the escalation gate (BI-5E067004).
  const { routeToHuman } = await import("@/lib/govern/authority/route-to-human");
  const { MAX_UNKNOWN_OBSERVATIONS, resumeClearedEscalation } = await import("@/lib/build/build-pr-delivery-recheck");

  const mode = resolveBuildPrReconcilerMode();
  if (mode === "off") return { observed: 0, actuated: 0, escalated: 0, compareAndSwapLost: 0 };

  const token = await resolveGithubToken(
    prisma as unknown as Parameters<typeof resolveGithubToken>[0],
  );
  if (!token) throw new Error("Build PR delivery reconcile: GitHub credential unavailable");

  const platformDefaultActionBoundary = (await getWorkroomPostureDefault())?.actionBoundary ?? null;

  const capsules = await selectPrDeliveryRooms(prisma);

  let observed = 0;
  let actuated = 0;
  let escalated = 0;
  let compareAndSwapLost = 0;
  const caseOutcomes = new Map<string, PrDeliveryCaseOutcome>();

  for (const capsule of capsules) {
    const prNumber = capsule.pullRequestNumber;
    const prUrl = capsule.pullRequestUrl;
    if (!prNumber || !prUrl) continue;
    const existing = readBuildPrDeliveryState(capsule.workspaceState);
    const repository = existing?.repository || capsule.repositoryFullName || (() => {
      try {
        return new URL(prUrl).pathname.split("/").filter(Boolean).slice(0, 2).join("/");
      } catch {
        return "";
      }
    })();
    const [owner, repo] = repository.split("/");
    if (!owner || !repo) continue;
    let state = existing ?? restoreBuildPrQueueHistory(createBuildPrDeliveryState({ repository, prNumber, prUrl }), capsule.workspaceState);
    const withheldKey = `build-pr-delivery:${prNumber}:autonomous-eligibility-withheld`;

    const prCustodyEligible = isEligiblePrCustodyRoom(capsule);
    const saveDelivery = createPrDeliverySaver(prisma,
      capsule.headSha && prCustodyEligible ? { ...capsule, headSha: capsule.headSha } : null,
      { prNumber, prUrl, initialDelivery: state },
    );

    try {
      const { getAutonomousPlaybookMode } = await import(
        "@/lib/build/build-studio-config"
      );
      const autonomousMode = getAutonomousPlaybookMode();
      let semanticBuildId: string | null = null;
      if (capsule.featureBuildId && autonomousMode !== "off") {
        semanticBuildId = (
          await prisma.featureBuild.findUnique({
            where: { id: capsule.featureBuildId },
            select: { buildId: true },
          })
        )?.buildId ?? null;
        if (!semanticBuildId && autonomousMode === "enforce") {
          throw new Error("autonomous_pr_build_identity_missing");
        }
        if (semanticBuildId) {
          const { resolveAutonomousBuildPhaseEligibility } = await import(
            "@/lib/build/autonomous-build-phase-runtime"
          );
          const autonomy = await resolveAutonomousBuildPhaseEligibility({
            buildId: semanticBuildId,
            checkpoint: "pr",
            gateOutcome: "recommend",
            deliveryStatusOverride: state.status,
          });
          if (autonomousMode === "enforce" && !autonomy.mayAct) {
            const blockers = autonomy.eligibility.blockers;
            // A recorded human gate must still reach a person. The seam treats
            // a missing pattern as ordinary evidence and would hand it to an agent.
            const declarations = blockers.includes("high_sensitivity_requires_human")
              ? { sensitivity: "restricted" as const }
              : blockers.includes("regulatory_ceiling_requires_human")
                ? { regulated: true }
                : undefined;
            if (state.escalationKey == null) {
              const filed = await routeToHuman({
                producer: "build-pr-delivery",
                subject: { kind: "pull-request", id: `#${prNumber}` },
                blockingFacts: blockers.length > 0 ? blockers : ["autonomous-eligibility-withheld"],
                blockerClass: "evidence-withheld",
                ...(declarations ? { declarations } : {}),
                report: {
                  source: "build-studio",
                  severity: "high",
                  title: `Build Studio withheld PR #${prNumber}`,
                  description:
                    `Build Studio will not move PR #${prNumber} (${capsule.capsuleId}) while autonomous eligibility is withheld.\n` +
                    `Blockers: ${blockers.join(", ") || "autonomous-eligibility-withheld"}\nPR: ${prUrl}`,
                  featureBuildId: capsule.featureBuildId,
                  triggerKind: "build-pr-delivery-reconcile",
                  dedupeKey: withheldKey,
                },
                notice: { deepLink: "/admin/issue-reports" },
              });
              if (filed.error) throw new Error(`autonomous-eligibility-route-failed:${filed.error}`);
            }
            const blockedState = {
              ...state,
              status: "escalated" as const,
              escalationKey: state.escalationKey ?? withheldKey,
              lastError: blockers.join(",") || "autonomous-eligibility-withheld",
              lastObservedAt: new Date().toISOString(),
            };
            const saved = await saveDelivery({
              where: { id: capsule.id, updatedAt: capsule.updatedAt, workspaceState: { equals: capsule.workspaceState as import("@dpf/db").Prisma.InputJsonValue } },
              data: {
                workspaceState: writeBuildPrDeliveryState(
                  capsule.workspaceState,
                  blockedState,
                ) as unknown as import("@dpf/db").Prisma.InputJsonValue,
              },
            });
            if (saved.count === 0) compareAndSwapLost += 1;
            else escalated += 1;
            continue;
          }
          if (state.escalationKey === withheldKey) {
            state = {
              ...state,
              status: "checking",
              escalationKey: null,
              lastError: null,
              nextObservationAt: null,
            };
          }
        }
      }
      const custody = readPrCustodyRecord(capsule.workspaceState);
      const followPrHead = Boolean(custody && !capsule.featureBuildId && !capsule.worktreePath);
      let observation = await observeGithubPullRequest({ owner, repo, prNumber, token });
      observed += 1;
      if (!observesRoomHead(capsule.headSha, observation.headSha, existing, { followPrHead })) continue;
      const intentCarried = carryQueueIntentAcrossAcceptedUpdate(state, observation);
      if (intentCarried) {
        // Commit the new room head before any recheck of exact-head review evidence.
        const saved = await saveDelivery({
          where: { id: capsule.id, updatedAt: capsule.updatedAt, workspaceState: { equals: capsule.workspaceState as import("@dpf/db").Prisma.InputJsonValue } },
          data: { headSha: observation.headSha,
            workspaceState: writeBuildPrDeliveryState(capsule.workspaceState, intentCarried) as unknown as import("@dpf/db").Prisma.InputJsonValue },
        }, observation);
        if (saved.count === 0) compareAndSwapLost += 1;
        continue;
      }
      let readiness = projectBuildPrDeliveryReadiness(state, observation);
      // BI-0EDCF2EC: a stopped room the selector handed back is looked at again.
      // A stop whose cause still holds only records that it looked.
      const recheck = resumeClearedEscalation(state, readiness);
      if (recheck.kind === "not-reevaluable") continue;
      if (recheck.kind === "holds") {
        const looked = await saveDelivery({
          where: { id: capsule.id, updatedAt: capsule.updatedAt, workspaceState: { equals: capsule.workspaceState as import("@dpf/db").Prisma.InputJsonValue } },
          data: {
            workspaceState: writeBuildPrDeliveryState(capsule.workspaceState, {
              ...state,
              lastObservedAt: new Date().toISOString(),
            }) as unknown as import("@dpf/db").Prisma.InputJsonValue,
          },
        }, observation);
        if (looked.count === 0) compareAndSwapLost += 1;
        continue;
      }
      const resumedFrom = recheck.kind === "cleared" ? recheck.reason : null;
      if (recheck.kind === "cleared") state = recheck.state;
      const posture = resolvePrFollowThroughPosture({
        scopeClaims: capsule.scopeClaims,
        executorKind: capsule.executorKind,
        platformDefaultActionBoundary,
      });
      // Build Studio rooms were gated by autonomy eligibility above.
      const actuationAllowed = capsule.featureBuildId ? true : posture.actuationAllowed;
      if (mode === "enforce" && actuationAllowed && !holdsPrQueueAttempt(state, readiness, observation)
        && (readiness.kind !== "ready" || (state.queueIntentHeadSha === readiness.headSha
          && state.pendingQueueUpdate?.fromHeadSha !== readiness.headSha))) {
        // A passed review's status expires after an hour (BI-4D0B2AAB); refresh
        // it from the server verdict before queueing or when it is the only red check.
        const refresh = await refreshFailureReadinessForDelivery({
          observation,
          readiness,
          verdict: () => checkWorkroomFailureReadiness(capsule.capsuleId),
          publish: () => publishFailureReadinessStatus(capsule.capsuleId),
          rerun: (workflowRunId) => rerunFailedWorkflowJobs({ owner, repo, workflowRunId, token }),
        });
        readiness = refresh.readiness;
        if (refresh.observeAgain) {
          observation = await observeGithubPullRequest({ owner, repo, prNumber, token });
          if (!observesRoomHead(capsule.headSha, observation.headSha, existing, { followPrHead })) continue;
          readiness = projectBuildPrDeliveryReadiness(state, observation);
        }
      }
      if (prCustodyEligible && capsule.headSha && observation.headSha
        && observation.headSha !== capsule.headSha && observation.number === prNumber && observation.url === prUrl
        && observation.state === "OPEN" && !observation.merged
        && ((readiness.kind === "checking" && readiness.reason === "checks-failing")
          || (readiness.kind === "armed" && readiness.checksFailing))) {
        // Project the new source before a repair judgment can consume its
        // only dispatch slot using the old head's authorization snapshot.
        const saved = await saveDelivery({
          where: { id: capsule.id, updatedAt: capsule.updatedAt, workspaceState: { equals: capsule.workspaceState as import("@dpf/db").Prisma.InputJsonValue } },
          data: { headSha: observation.headSha },
        }, observation);
        if (saved.count === 0) compareAndSwapLost += 1;
        continue;
      }
      const closeoutPlan = planPrTerminalCloseout({ capsule, observation });
      const prOnlyCloseout = closeoutPlan.kind === "close" && closeoutPlan.outcome === "undelivered";
      const accountableOwnerPrincipalId =
        custody?.accountableOwnerPrincipalId
        ?? capsule.leaseHolderPrincipalId
        ?? capsule.requestedByPrincipalId
        ?? capsule.createdByPrincipalId
        ?? null;
      // Build Studio builds and eligible custody rooms retain bounded repair
      // authority unless quiet or advise-only. Other rooms keep their posture.
      const repairAuthority = (capsule.featureBuildId || prCustodyEligible) && posture.authority !== "record"
        ? "dispatch" : posture.authority;
      const repairReceipt: { ref?: string } = {};
      // Older holds only stored the generic proposal key. Admit one retry
      // only when the latest exact-head system receipt proves startup exited
      // before a repair turn. A generic staged/withheld proposal is not proof.
      const observedHead = observation.headSha;
      const follow = state.followThrough;
      let storedStartupRetry: PrRepairDispatchResult | null = null;
      let interruptedDispatch = false;
      const legacyOrPending = follow.hold === "awaiting-person" && follow.judgedHeadSha === observedHead
        && [`follow-through:repair-propose:${observedHead}`, `follow-through:repair-startup-retry-pending:${observedHead}`].includes(follow.attentionKey ?? "");
      const initialUnprojected = follow.judgedHeadSha !== observedHead
        || follow.attentionKey === `follow-through:repair-identity-unavailable:${observedHead}`;
      if (prCustodyEligible && observation.state === "OPEN" && !observation.merged
        && observation.number === prNumber && observation.url === prUrl && observedHead && capsule.headSha === observedHead
        && (legacyOrPending || initialUnprojected)) {
        // A committed repair is evidence even in a now-quiet room. Project
        // its canonical receipt once without relying on best-effort notes.
        const readAccepted = (phase: "initial" | "startup-retry") => readAcceptedRepairDispatch(
          prisma, capsule.id, capsule.capsuleId, repairDispatchCommandId(phase, observedHead),
        );
        const accepted = await readAccepted("startup-retry") || (initialUnprojected && await readAccepted("initial"));
        if (accepted) {
          state = { ...state, followThrough: {
            ...follow, hold: "repairing", judgedHeadSha: observedHead, attentionKey: null,
            attempts: decideAutonomousRecovery({ failureClass: "post-push-ci-failure", state: follow.attempts }).state,
          } };
        } else {
          const readProgress = (phase: "initial" | "startup-retry") => readRepairReservationProgress(prisma, {
            roomId: capsule.id, headSha: observedHead, phase, prNumber, prUrl,
          });
          const retryProgress = await readProgress("startup-retry");
          if (retryProgress === "in-flight") continue;
          if (retryProgress !== "none") {
            if (await readAccepted("startup-retry")) continue;
            interruptedDispatch = retryProgress === "interrupted";
            if (!interruptedDispatch) {
              storedStartupRetry = retryProgress === "authority-changed" ? "repair-authority-changed" : "repair-startup-unavailable";
              state = { ...state, followThrough: { ...follow, hold: "awaiting-person", judgedHeadSha: observedHead,
                attentionKey: `follow-through:repair-startup-retry-pending:${observedHead}` } };
            }
          } else {
            if (initialUnprojected) {
              const initialProgress = await readProgress("initial");
              if (initialProgress === "in-flight") continue;
              if (await readAccepted("initial")) continue;
              interruptedDispatch = initialProgress === "interrupted";
            }
            const proof = !interruptedDispatch && actuationAllowed && mode === "enforce" && repairAuthority === "dispatch"
              && follow.attentionKey !== `follow-through:repair-startup-retry-pending:${observedHead}`
              ? await readRepairStartupProof(prisma, { roomId: capsule.id, capsuleId: capsule.capsuleId, headSha: observedHead, prNumber, prUrl }) : "none";
            if (proof === "unsafe" && await readProgress("startup-retry") === "in-flight") continue;
            if (proof !== "none") state = { ...state, followThrough: {
              ...follow, hold: "awaiting-person", judgedHeadSha: observedHead,
              attentionKey: `follow-through:${proof === "proven" ? "repair-startup-retry-pending" : "repair-propose"}:${observedHead}`,
            } };
          }
        }
      }
      const outcome = await executeBuildPrDeliveryAction({
        state,
        observation,
        readiness,
        mode,
        token,
        owner,
        repo,
        actuationAllowed,
        routeQueueHold: async (hold) => {
          const facts = hold.failingChecks.map((check) =>
            `${check.name} (${check.conclusion})${check.url ? ` — ${check.url}` : ""}`);
          const filed = await routeToHuman({
            producer: "build-pr-delivery",
            subject: { kind: "workroom", id: capsule.capsuleId },
            blockingFacts: [hold.reason, ...facts],
            report: {
              source: capsule.featureBuildId ? "build-studio" : "workroom-pr-follow-through",
              severity: "medium",
              title: `PR #${prNumber} queue follow-through: ${hold.owner}`,
              description: [
                `Workroom ${capsule.capsuleId} observed ${hold.reason} at ${hold.eventAt}.`,
                `Current PR head: ${hold.headSha}. Removed group: ${hold.groupHeadSha ?? "unread"}.`,
                "Queue-group checks are not a verdict on the current author head.",
                facts.length ? facts.join("\n") : "Queue-group failing check details are unread.",
                `Next action for ${hold.owner}: ${hold.nextAction}`,
                "Build Studio checks again on the existing delivery tick. It does not re-arm this request.",
                prUrl,
              ].join("\n"),
              featureBuildId: capsule.featureBuildId,
              triggerKind: "build-pr-delivery-reconcile",
              dedupeKey: `build-pr-delivery:${capsule.capsuleId}:queue-hold:${hold.reason === "disarmed" ? "disarmed" : hold.headSha}:${hold.eventId}`,
            },
          });
          return filed.error ? null : filed.reportId;
        },
        routeConversationHold: async (hold) => {
          const fact = `${hold.count} unresolved review conversation(s) on armed head ${hold.headSha}`;
          const filed = await routeToHuman({
            producer: "build-pr-delivery",
            subject: { kind: "workroom", id: capsule.capsuleId },
            blockingFacts: [hold.reason, fact],
            report: {
              source: capsule.featureBuildId ? "build-studio" : "workroom-pr-follow-through",
              severity: "medium",
              title: `PR #${prNumber} is armed but review conversations are unresolved`,
              description: [
                `Workroom ${capsule.capsuleId}: ${fact}.`,
                ...hold.urls,
                `Next action for the ${hold.owner}: ${hold.nextAction}`,
                "Build Studio will recheck on the existing tick. It will not resolve threads or send a new queue request.",
                prUrl,
              ].join("\n"),
              featureBuildId: capsule.featureBuildId,
              triggerKind: "build-pr-delivery-reconcile",
              dedupeKey: `build-pr-delivery:${capsule.capsuleId}:conversation-hold:${hold.headSha}`,
            },
          });
          return filed.error ? null : filed.reportId;
        },
        prOnlyCustody: prOnlyCloseout,
        repairAuthority,
        ...(capsule.featureBuildId
          ? {
              dispatchRepair: async (packet: PrRepairPacket) => {
                const buildId = semanticBuildId ?? (await prisma.featureBuild.findUnique({
                  where: { id: capsule.featureBuildId! },
                  select: { buildId: true },
                }))?.buildId;
                if (!buildId) return "unavailable" as const;
                const { dispatchBuildPrCiRepair } = await import("@/lib/build/pr-ci-repair");
                return dispatchBuildPrCiRepair({ buildId, packet, github: { owner, repo, token } });
              },
            }
          : prCustodyEligible && accountableOwnerPrincipalId && capsule.headBranch
            ? {
                dispatchRepair: async (packet: PrRepairPacket) => {
                  if (packet.startupRetry && storedStartupRetry) return storedStartupRetry;
                  if (interruptedDispatch) return "repair-dispatch-interrupted" as const;
                  const { dispatchWorkroomPrCiRepair } = await import("@/lib/build/pr-ci-repair");
                  return dispatchWorkroomPrCiRepair({
                    capsuleId: capsule.capsuleId,
                    owner,
                    repo,
                    prNumber,
                    prUrl,
                    baseBranch: capsule.baseBranch ?? custody?.baseBranch ?? "main",
                    headBranch: capsule.headBranch!,
                    accountableOwnerPrincipalId,
                    authorizedUpdatedAt: capsule.updatedAt,
                    authorLogin: custody?.authorLogin ?? null,
                    authorType: custody?.authorType ?? null,
                    packet,
                    github: { owner, repo, token },
                    onAcceptedReceipt: (ref) => { repairReceipt.ref = ref; },
                  });
                },
              }
            : {}),
      });
      if (interruptedDispatch && outcome.state.lastError !== "repair-dispatch-interrupted") {
        // Settled runtime facts are visible even when posture only permits
        // observation. The existing mayRoute boundary still governs notice.
        const reason = "repair-dispatch-interrupted";
        const followThrough = { ...outcome.state.followThrough, hold: "awaiting-person" as const,
          judgedHeadSha: observedHead, attentionKey: `follow-through:${reason}:${observedHead}` };
        outcome.state = { ...outcome.state, lastError: outcome.state.lastError ?? reason, followThrough };
        outcome.followThrough = { kind: "attention", reason, target: "platform-operator", headSha: observedHead, followThrough };
      }
      if (outcome.state.lastError === "repair-dispatch-in-flight") continue;
      if (outcome.actuated) actuated += 1;

      const priorHandoff = readPrFollowThroughHandoff(capsule.workspaceState);
      const authorityKey = JSON.stringify([
        mode, repairAuthority, posture.level, posture.boundary, accountableOwnerPrincipalId, capsule.leaseHolderPrincipalId,
        capsule.executorKind, capsule.featureBuildId, custody?.mode, custody?.standingRoomCapsuleId, repository, prNumber,
      ]);
      const attentionKey = outcome.state.followThrough.attentionKey;
      const headSha = observation.headSha;
      const mayRoute = mode === "enforce" && repairAuthority !== "record" && observation.state === "OPEN"
        && !observation.merged && observation.number === prNumber && observation.url === prUrl
        && headSha !== "" && outcome.state.followThrough.judgedHeadSha === headSha;
      // Older exhausted holds may have the dedupe key but no persisted recovery ask.
      // Rebuild the ask, not the repair attempt, only for the same admitted red head.
      const restoreExhaustedAsk = mayRoute && prCustodyEligible && capsule.headSha === headSha && custody?.headSha === headSha
        && outcome.followThrough.kind === "hold" && !priorHandoff
        && attentionKey === `follow-through:repair-startup-retry-exhausted:${headSha}`
        && observation.checksComplete
        && ((readiness.kind === "checking" && readiness.reason === "checks-failing")
          || (readiness.kind === "armed" && readiness.checksFailing));
      const announcement = planPrFollowThroughAnnouncement({
        room: { id: capsule.id, capsuleId: capsule.capsuleId, featureBuildId: capsule.featureBuildId, prNumber, prUrl },
        priorAttentionKey: restoreExhaustedAsk ? null : state.followThrough.attentionKey,
        decision: restoreExhaustedAsk
          ? { kind: "attention", reason: "repair-startup-retry-exhausted", target: "platform-operator",
              headSha, followThrough: outcome.state.followThrough }
          : outcome.followThrough,
      });
      const handoff = priorHandoff?.headSha === headSha && priorHandoff.attentionKey === attentionKey
        && priorHandoff.authorityKey === authorityKey
        ? priorHandoff
        : mayRoute && announcement?.issue && attentionKey
          ? { headSha, authorityKey, attentionKey, issue: announcement.issue, disposition: { kind: "pending" as const } }
          : null;
      const originalWorkspace = isRecord(capsule.workspaceState) ? capsule.workspaceState : {};
      let workspaceBeforeSave = capsule.workspaceState;
      if (prCustodyEligible && outcome.actuated && outcome.followThrough.kind === "repair") {
        const fresh = await prisma.workroom.findUnique({
          where: { id: capsule.id }, select: { updatedAt: true, headSha: true, workspaceState: true },
        });
        const freshWorkspace = isRecord(fresh?.workspaceState) ? fresh.workspaceState : {};
        if (!fresh || fresh.updatedAt.getTime() !== capsule.updatedAt.getTime()
          || fresh.headSha !== capsule.headSha
          || ["prDelivery", PR_FOLLOW_THROUGH_HANDOFF_KEY, "prCustody"].some(key =>
            canonicalJson(freshWorkspace[key] ?? null) !== canonicalJson(originalWorkspace[key] ?? null))) {
          compareAndSwapLost += 1;
          continue;
        }
        workspaceBeforeSave = fresh.workspaceState;
      }
      const nextWorkspaceState = writeBuildPrDeliveryState(
        closeoutPlan.kind === "close"
          ? {
              ...(isRecord(workspaceBeforeSave) ? workspaceBeforeSave : {}),
              prCloseout: {
                outcome: closeoutPlan.outcome,
                targetStatus: closeoutPlan.targetStatus,
                repository,
                prNumber,
                prUrl,
                headSha: closeoutPlan.headSha,
                providerState: observation.merged ? "MERGED" : observation.state,
                preservedEvidence: true,
                closedAt: new Date().toISOString(),
              },
            }
          : workspaceBeforeSave,
        outcome.state,
      );
      if (handoff || priorHandoff) nextWorkspaceState[PR_FOLLOW_THROUGH_HANDOFF_KEY] = handoff;
      const workspacePayload = nextWorkspaceState as unknown as import("@dpf/db").Prisma.InputJsonValue;
      const saved = await saveDelivery({
        where: { id: capsule.id, updatedAt: capsule.updatedAt, workspaceState: { equals: workspaceBeforeSave as import("@dpf/db").Prisma.InputJsonValue } },
        data: {
          workspaceState: workspacePayload,
          // Never erase a room's recorded head on an observation that lacked one.
          ...(outcome.state.lastObservedHeadSha ? { headSha: outcome.state.lastObservedHeadSha } : {}),
        },
      }, observation);
      if (saved.count === 0) {
        compareAndSwapLost += 1;
        continue;
      }

      recordPrDeliveryCaseOutcome(caseOutcomes, { repository, prNumber, prUrl, headSha,
        observation, outcome, custody, workspaceState: capsule.workspaceState, repairReceipt });
      if (closeoutPlan.kind === "close") {
        const { updateWorkCapsuleStatus } = await import("@/lib/work-capsules/work-capsule-store");
        await updateWorkCapsuleStatus({
          db: prisma as never,
          capsuleId: capsule.capsuleId,
          status: closeoutPlan.targetStatus,
          reason: closeoutPlan.reason,
          actor: PR_DELIVERY_CLOSEOUT_ACTOR,
        });
        await prisma.workroomActivity.create({
          data: {
            workCapsuleId: capsule.id,
            kind: "evidence",
            summary: closeoutPlan.reason,
            payload: {
              event: "workroom-pr-custody-closed",
              outcome: closeoutPlan.outcome,
              targetStatus: closeoutPlan.targetStatus,
              repository,
              prNumber,
              prUrl,
              headSha: closeoutPlan.headSha,
              providerState: observation.merged ? "MERGED" : observation.state,
              preservedEvidence: true,
            } as import("@dpf/db").Prisma.InputJsonValue,
          },
        });
        actuated += 1;
      }

      if (resumedFrom) {
        await prisma.workroomActivity.create({
          data: {
            workCapsuleId: capsule.id,
            kind: "workroom-pr-delivery-resumed",
            summary: `PR #${prNumber} delivery resumed: the stop (${resumedFrom}) no longer holds; GitHub now reports ${readiness.kind}.`,
            payload: { prNumber, clearedStop: resumedFrom, readiness: readiness.kind, headSha: observation.headSha } as import("@dpf/db").Prisma.InputJsonValue,
          },
        });
      }
      if (outcome.state.unknownObservations === MAX_UNKNOWN_OBSERVATIONS) {
        // Told once per head; the room keeps observing under its backoff.
        const surface = capsule.featureBuildId ? "Build Studio" : `Workroom ${capsule.capsuleId}`;
        await routeToHuman({
          producer: "build-pr-delivery",
          subject: { kind: "pull-request", id: `#${prNumber}` },
          blockingFacts: ["merge-state-undecided: GitHub has not decided the merge state"],
          blockerClass: "infrastructure",
          report: {
            source: capsule.featureBuildId ? "build-studio" : "workroom-pr-follow-through",
            severity: "medium",
            title: `${surface}: GitHub has not decided PR #${prNumber}'s merge state`,
            description:
              `GitHub reported an undecided merge state for PR #${prNumber} (${capsule.capsuleId}) ` +
              `${MAX_UNKNOWN_OBSERVATIONS} times in a row at head ${outcome.state.lastObservedHeadSha ?? "unknown"}. ` +
              `The room keeps observing at up to hourly intervals and continues on its own once GitHub decides.\nPR: ${prUrl}`,
            featureBuildId: capsule.featureBuildId,
            triggerKind: "build-pr-delivery-reconcile",
            dedupeKey: `build-pr-delivery:${prNumber}:merge-state-undecided:${outcome.state.lastObservedHeadSha ?? "unknown"}`,
          },
        });
      }

      if (announcement) {
        const { activity } = announcement;
        await prisma.workroomActivity.create({
          data: {
            workCapsuleId: activity.roomId, kind: activity.kind, summary: activity.summary,
            payload: activity.payload as import("@dpf/db").Prisma.InputJsonValue,
          },
        });
      }
      // Re-enter only the existing notice seam on a current red hold. A clean,
      // unreadable, stale or newly governed head does not authorize this ask.
      if (mayRoute && handoff && handoff.disposition.kind !== "routed"
        && (announcement?.issue || outcome.followThrough.kind === "hold" || outcome.followThrough.kind === "attention")) {
        const { issue } = handoff;
        const filed = await routeToHuman({
          producer: "pull-request-follow-through",
          subject: { kind: "workroom", id: capsule.capsuleId },
          blockingFacts: issue.blockingFacts,
          ...(["repair-dispatch-interrupted", "repair-startup-retry-exhausted"].some(
            reason => attentionKey === `follow-through:${reason}:${headSha}`)
            ? { blockerClass: "infrastructure" as const } : {}),
          declarations: { proposeBoundary: issue.proposeBoundary },
          report: {
            source: "workroom-pr-follow-through", severity: "high", title: issue.title, description: issue.description,
            featureBuildId: issue.featureBuildId, triggerKind: "build-pr-delivery-reconcile", dedupeKey: issue.dedupeKey,
          },
          notice: { deepLink: "/admin/issue-reports", requireDelivery: true },
        }).catch(() => null);
        const disposition = followThroughRouteDisposition(filed);
        if (disposition.kind !== handoff.disposition.kind) {
          const receipt = await saveDelivery({
            where: { id: capsule.id, headSha, workspaceState: { equals: workspacePayload } },
            data: { workspaceState: {
              ...nextWorkspaceState, [PR_FOLLOW_THROUGH_HANDOFF_KEY]: { ...handoff, disposition },
            } as unknown as import("@dpf/db").Prisma.InputJsonValue },
          });
          if (receipt.count === 0) compareAndSwapLost += 1;
        }
      }

      if (
        semanticBuildId
        && outcome.state.status === "awaiting-release"
      ) {
        const { resolveAutonomousBuildPhaseEligibility } = await import(
          "@/lib/build/autonomous-build-phase-runtime"
        );
        await resolveAutonomousBuildPhaseEligibility({
          buildId: semanticBuildId,
          checkpoint: "release",
          gateOutcome: "recommend",
          deliveryStatusOverride: "awaiting-release",
        }).catch(() => {});
      }

      if (
        outcome.action.kind === "escalate" &&
        state.escalationKey !== outcome.state.escalationKey
      ) {
        const surface = capsule.featureBuildId ? "Build Studio" : `Workroom ${capsule.capsuleId}`;
        await routeToHuman({
          producer: "build-pr-delivery",
          subject: { kind: "pull-request", id: `#${prNumber}` },
          blockingFacts: [outcome.action.reason],
          // A person closed this PR; reopening or replacing it overrides them.
          declarations: outcome.action.reason === "pull-request-closed-unmerged" ? { consequence: "authority" } : {},
          report: {
            source: capsule.featureBuildId ? "build-studio" : "workroom-pr-follow-through",
            severity: "high",
            title: `${surface} needs a PR delivery decision: #${prNumber}`,
            description:
              `${surface} stopped autonomous PR delivery for ${capsule.capsuleId}.\n\n` +
              `Reason: ${outcome.action.reason}\nHead: ${outcome.action.headSha ?? "unknown"}\nPR: ${prUrl}\n\n` +
              "No direct merge, force-push, or automatic conflict edit was attempted.",
            featureBuildId: capsule.featureBuildId,
            triggerKind: "build-pr-delivery-reconcile",
            dedupeKey: outcome.state.escalationKey ?? `build-pr-delivery:${prNumber}`,
          },
        });
        escalated += 1;
      }
    } catch (error) {
      const failed = {
        ...state,
        reconciliationAttempts: state.reconciliationAttempts + 1,
        lastObservedAt: new Date().toISOString(),
        lastError: String(error instanceof Error ? error.message : error).slice(0, 240),
      };
      const saved = await saveDelivery({
        where: { id: capsule.id, updatedAt: capsule.updatedAt, workspaceState: { equals: capsule.workspaceState as import("@dpf/db").Prisma.InputJsonValue } },
        data: {
          workspaceState: writeBuildPrDeliveryState(
            capsule.workspaceState,
            failed,
          ) as unknown as import("@dpf/db").Prisma.InputJsonValue,
        },
      });
      if (saved.count === 0) compareAndSwapLost += 1;
    }
  }

  return { observed, actuated, escalated, compareAndSwapLost, ...(caseOutcomes.size ? { caseOutcomes: [...caseOutcomes.values()] } : {}) };
}

export const buildPrDeliveryReconcile = jobs.createFunction(
  {
    id: "build/pr-delivery-reconcile",
    retries: 2,
    concurrency: { limit: 1, scope: "fn" },
    triggers: [cron(BUILD_PR_DELIVERY_RECONCILE_CRON)],
  },
  async ({ step }) => {
    const gate = await gateAtEntry(step, "build/pr-delivery-reconcile");
    if (!gate.proceed) return { skipped: true, reason: gate.reason };
    return step.run("reconcile-build-pr-delivery", runBuildPrDeliveryReconcile);
  },
);
