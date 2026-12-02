import { getSelfUpgradeConfig } from "@/lib/self-upgrade/config";
import { resolveReleaseBatchStatus } from "@/lib/self-upgrade/release-batch-status";
import { getLatestRun } from "@/lib/self-upgrade/run-store";
import { isEligibleRecoveryPredecessor } from "@/lib/self-upgrade/recovery-eligibility";
import {
  admitSelfUpgrade,
  resolveCurrentSelfUpgradeTarget,
} from "@/lib/self-upgrade/admission";
import { validateExactUpgradeConfirmation, type ExactUpgradeConfirmation } from "./exact-confirmation";
import { readSelfUpgradeSupport } from "@/lib/self-upgrade/support";
import { prisma } from "@dpf/db";
import { loadInstanceStance, prismaInstanceStanceStore } from "@/lib/install/instance-stance";
import {
  decideUpgradeTiming,
  deferUpgradeToWindow,
  withWindowBypass,
  type UpgradeDeferralReason,
  type UpgradeRequesterKind,
  type UpgradeTimingDecision,
} from "@/lib/self-upgrade/upgrade-timing";

type RequestActorKind = UpgradeRequesterKind;

type RoutineUpgradeRequest = {
  requestedBy: string;
  actorKind: RequestActorKind;
  now?: Date;
  exact?: never;
};
type RequestSelfUpgradeInput = RoutineUpgradeRequest | (
  Omit<RoutineUpgradeRequest, "actorKind" | "exact"> & {
    actorKind: "agent";
    exact: { confirmation: ExactUpgradeConfirmation; agentId?: string };
  }
);

export type RequestSelfUpgradeResult =
  | {
      success: true;
      status: "queued";
      runId: string;
      triggeredBy: string;
      eventIds: string[];
      dispatchStatus:
        | "admission_pending"
        | "dispatching"
        | "dispatched"
        | "indeterminate"
        | "dispatch_failed";
    }
  | {
      success: true;
      status: "already_active";
      runId: string;
    }
  | {
      success: true;
      /**
       * BI-2128872C: an agent asked outside the maintenance window (or during an
       * operator blackout). Nothing runs now; the request is recorded and the
       * scheduled upgrade picks it up at `runAt`.
       */
      status: "deferred_to_window";
      reason: UpgradeDeferralReason;
      runAt: string | null;
      nextWindowStart: string | null;
      message: string;
    }
  | {
      success: true;
      status: "human_override_required";
      reason: "no-window-needs-timezone" | "terminal-recovery-needs-operator-binding";
      message: string;
    }
  | {
      success: true;
      status: "batch_below_threshold";
      message: string;
      /** Merged upstream PRs accumulated so far, or null when uncomputable. */
      pendingPrCount: number | null;
      /** Batch size a routine upgrade waits for. */
      batchMinPendingPrs: number;
      /** Bounded-staleness valve (hours); 0 = disabled. */
      batchMaxWaitHours: number;
      /** ISO time of the oldest pending merged commit, or null. */
      oldestPendingAt: string | null;
    }
  | {
      success: true;
      status: "unsupported_install_mode";
      reason: "install-identity-unverified";
      targetKind: "unknown";
      message: string;
    }
  | { success: false; status: "exact_confirmation_refused"; reason: string; message: string }
  | {
      success: false;
      status: "dispatch_failed";
      runId: string;
      message: string;
    };

const exactConfirmationMessages: Record<string, string> = {
  "human-override-required": "Only a human operator can confirm this release from /ops/self-upgrade on this installation.",
  "self-upgrade-grant-required": "The requesting coworker needs a current self-upgrade grant on this installation.",
  "target-unavailable": "No verified release target is available. Read the self-upgrade queue status again.",
  "target-binding-invalid": "The exact release binding is invalid. Read the self-upgrade queue status again.",
  "target-changed": "The release changed. Read the self-upgrade queue status and review the new target.",
  "maintenance-limit-changed": "Refresh and review the new maintenance limit before installing.",
  disabled: "Self-upgrade is disabled on this installation.",
  "outside-window": "This exact release was not queued. Re-read the release and confirm inside the maintenance window.",
  "blackout-period": "This exact release was not queued. Re-read the release and confirm after the operator blackout.",
};

function refuseExactConfirmation(reason: string): RequestSelfUpgradeResult {
  return { success: false, status: "exact_confirmation_refused", reason, message: exactConfirmationMessages[reason] ?? "The exact upgrade confirmation was refused." };
}

const ACTIVE_RUN_STATUSES = new Set(["running", "queued", "pending"]);

const NEEDS_TIMEZONE_MESSAGE =
  "Self-upgrade cannot determine a safe off-hours window because the install needs a timezone. Use /ops/self-upgrade for a human override.";

type SelfUpgradeAdmission =
  | { kind: "terminal"; result: RequestSelfUpgradeResult }
  | { kind: "ready"; now: Date; timing: Exclude<UpgradeTimingDecision, { kind: "needs-timezone" }> };

/** Shared ordered admission observation. Never creates, defers or dispatches a run. */
export async function readSelfUpgradeAdmission(
  input: RequestSelfUpgradeInput,
): Promise<SelfUpgradeAdmission> {
  const now = input.now ?? new Date();
  const latestRun = await getLatestRun();
  if (latestRun && ACTIVE_RUN_STATUSES.has(String(latestRun.status))) {
    return {
      kind: "terminal",
      result: {
        success: true,
        status: "already_active",
        runId: latestRun.runId,
      },
    };
  }
  // The operator door's rule, not a second one (BI-CC9DB006): only a failure
  // that is still settling, or a never-dispatched failure that needs the exact
  // target binding to recover, needs the operator page. A dispatched failure
  // that ended — e.g. refused at preflight with nothing installed — admits a
  // fresh run here exactly as it does there (AC-SUA-015/016).
  if (latestRun?.status === "failed"
    && (latestRun.completedAt == null || isEligibleRecoveryPredecessor(latestRun as Parameters<typeof isEligibleRecoveryPredecessor>[0]))) {
    return {
      kind: "terminal",
      result: {
        success: true,
        status: "human_override_required",
        reason: "terminal-recovery-needs-operator-binding",
        message: "A terminal upgrade can only be recovered from the operator page with the current authenticated release binding.",
      },
    };
  }

  const config = await getSelfUpgradeConfig();
  const support = await readSelfUpgradeSupport(config.enabled);
  if (!support.supported) {
    return {
      kind: "terminal",
      result: {
        success: true,
        status: "unsupported_install_mode",
        reason: support.reason,
        targetKind: support.targetKind,
        message: support.message,
      },
    };
  }

  if (input.exact && !support.enabled) return { kind: "terminal", result: refuseExactConfirmation("disabled") };

  let instanceStance: Awaited<ReturnType<typeof loadInstanceStance>> | undefined;
  if (input.actorKind === "agent") {
    try {
      instanceStance = await loadInstanceStance(prismaInstanceStanceStore(prisma));
    } catch {
      // Unavailable context retains the existing cautious window policy.
    }
  }
  const timing = await decideUpgradeTiming({ requester: input.actorKind, config, now, instanceStance });
  if (timing.kind === "needs-timezone") {
    return {
      kind: "terminal",
      result: {
        success: true,
        status: "human_override_required",
        reason: "no-window-needs-timezone",
        message: NEEDS_TIMEZONE_MESSAGE,
      },
    };
  }

  if (input.actorKind === "agent") {
    // Release batching: an agent request is a ROUTINE trigger, so it waits for
    // the batch like the scheduled cron does — one merged PR must not drain the
    // portal on its own. Answer with the tally so the agent knows more PRs are
    // still to be tallied and can defer live validation until the batch
    // deploys (or an operator overrides via /ops/self-upgrade). Checked before
    // deferral: a request the batch would decline at the window is not queued.
    const batch = await resolveReleaseBatchStatus({
      fresh: true,
      now: input.now,
      config,
      support,
    });
    if (batch.applicable && !batch.eligible) {
      return {
        kind: "terminal",
        result: {
          success: true,
          status: "batch_below_threshold",
          message: `${batch.summary} The routine upgrade will run once the batch is ready; wait for it before validating live, or ask the operator to use /ops/self-upgrade to deploy now.`,
          pendingPrCount: batch.pendingCount,
          batchMinPendingPrs: batch.minPendingPrs,
          batchMaxWaitHours: batch.maxWaitHours,
          oldestPendingAt: batch.oldestPendingAt?.toISOString() ?? null,
        },
      };
    }
  }

  return { kind: "ready", now, timing };
}

export function requestSelfUpgrade(
  input: RoutineUpgradeRequest,
): Promise<Exclude<RequestSelfUpgradeResult, { status: "exact_confirmation_refused" }>>;
export function requestSelfUpgrade(input: RequestSelfUpgradeInput): Promise<RequestSelfUpgradeResult>;
export async function requestSelfUpgrade(input: RequestSelfUpgradeInput): Promise<RequestSelfUpgradeResult> {
  const confirmed = input.exact
    ? await validateExactUpgradeConfirmation(input.exact.confirmation, input.exact.agentId)
    : null;
  if (confirmed && !confirmed.ok) return refuseExactConfirmation(confirmed.error);
  const admissionCheck = await readSelfUpgradeAdmission(input);
  if (admissionCheck.kind === "terminal") return admissionCheck.result;
  const { now, timing } = admissionCheck;
  const requestedBy = input.requestedBy.trim() || input.actorKind;

  // BI-2128872C AC-1: an agent outside the window is queued for the next one.
  if (timing.kind === "defer") {
    if (input.exact) return refuseExactConfirmation(timing.reason);
    const deferral = await deferUpgradeToWindow({ requestedBy, decision: timing, now });
    return { success: true, status: "deferred_to_window", ...deferral };
  }

  // Preserve the actual requester on any allowed outside-window run.
  const triggeredBy = timing.windowBypassed ? withWindowBypass(requestedBy) : requestedBy;

  const target = confirmed?.data ?? await resolveCurrentSelfUpgradeTarget();
  if (!target) {
    return {
      success: true,
      status: "unsupported_install_mode",
      reason: "install-identity-unverified",
      targetKind: "unknown",
      message: "Self-upgrade could not resolve an immutable target.",
    };
  }
  const admission = await admitSelfUpgrade({
    triggeredBy,
    target,
    requestedForce: false,
    dryRun: false,
    routine: input.actorKind === "agent" && !input.exact,
    impactSummaryId: null,
    ...(input.exact ? { confirmedReadyToSwapMaxMs: input.exact.confirmation.confirmedReadyToSwapMaxMs } : {}),
  });
  if (!admission.admitted) {
    return { success: true, status: "already_active", runId: admission.runId };
  }
  return {
    success: true,
    status: "queued",
    runId: admission.runId,
    triggeredBy,
    eventIds: [],
    dispatchStatus: admission.dispatchStatus,
  };
}
