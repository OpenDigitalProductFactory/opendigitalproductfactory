import { createHash } from "node:crypto";
import { isNonprodEnvironmentKey } from "@/lib/nonprod/environment-lease-lock";
// Shared nonproduction environment lease tool pack — BI-ARCH-TOOLPACKS.
//
// Drains the self-contained "nonproduction environment lease" domain out of the
// mcp-tools.ts executeTool switch: the four tools agents use to coordinate the
// governed shared localhost environments instead of spinning up unmanaged
// servers (list admitted/queued leases, request admission, release/cancel,
// heartbeat/renew a held lease). Each handler lazy-imports the lease service and
// reproduces the former switch case verbatim, so behaviour is identical when the
// tool is invoked over MCP.
//
// Definitions moved verbatim out of the inline PLATFORM_TOOLS array; grants
// mirror agent-grants.ts TOOL_TO_GRANTS, which stays the gating source.

import type { ToolResult } from "@/lib/mcp-tool-types";
import type { LocalCiHostPressure } from "@/lib/nonprod/local-ci-pool-policy";
import { localCiClaimSampleIssue } from "@/lib/nonprod/local-ci-claim-evidence";
import type { HostResourceLeaseEvidence } from "@/lib/nonprod/environment-lease-pool-policy";
import { isHeavyResourceClass } from "@/lib/nonprod/host-resource-policy";
import { getErrorMessage } from "@/lib/shared/get-error-message";
import { isRecord } from "@/lib/shared/coerce";
import { resolveLeaseRequestTiming } from "@/lib/nonprod/environment-lease-timing";
import type { ToolPack, ToolPackHandler } from "../tool-pack";
import { nonprodLeaseDefinitions as definitions } from "./nonprod-lease-definitions";
import { listNonprodEnvironmentLeases, toolSafeLease } from "@/lib/nonprod/lease-queries";

// Per-key trimmed string coercer — a copy of the inline helper the former switch
// cases used, so the pack owns its inputs without depending on mcp-tools.ts
// internals.
function stringValueFor(params: Record<string, unknown>) {
  return (key: string) => (typeof params[key] === "string" ? String(params[key]).trim() : "");
}

const objectValue = (value: unknown) => isRecord(value) ? value : undefined;

function leaseTimingRefusal(code: string): ToolResult {
  return {
    success: false, disposition: "refused", error: code,
    message: code === "nonprod_lease_request_expired"
      ? "This resource request expired before admission. Nothing was allocated. Submit a new request if the work is still needed."
      : "This resource request needs a bounded duration and a future admission deadline. Nothing was allocated. Submit a new request with valid timing.",
    data: { admission: { status: "refused" }, retryable: false },
  };
}

function positivePorts(value: unknown): number[] {
  return Array.isArray(value)
    ? value
      .map((entry) => typeof entry === "number" ? entry : Number(entry))
      .filter((entry) => Number.isInteger(entry) && entry > 0)
    : [];
}

function positiveNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function nonnegativeNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}


function normalizedSlotBinding(value: unknown): {
  manifestVersion: 1;
  slotKey: "slot-0" | "slot-1";
  url: string;
  ports: number[];
  cleanupCommand: string;
} | undefined {
  const binding = objectValue(value);
  if (!binding) return undefined;
  const ports = positivePorts(binding.ports);
  if (
    binding.manifestVersion !== 1
    || (binding.slotKey !== "slot-0" && binding.slotKey !== "slot-1")
    || typeof binding.url !== "string"
    || binding.url.trim().length === 0
    || ports.length === 0
    || typeof binding.cleanupCommand !== "string"
    || binding.cleanupCommand.trim().length === 0
  ) {
    return undefined;
  }
  return {
    manifestVersion: 1,
    slotKey: binding.slotKey,
    url: binding.url.trim(),
    ports,
    cleanupCommand: binding.cleanupCommand.trim(),
  };
}


async function lookupChangeOriginHandler(params: Record<string, unknown>): Promise<ToolResult> {
  const { lookupChangeOrigin } = await import("@/lib/contributor-change-lanes/origin-lookup");
  const rawShas = params["shas"];
  const shas = Array.isArray(rawShas)
    ? rawShas.filter((s): s is string => typeof s === "string")
    : [];
  const branchName = typeof params["branchName"] === "string" ? params["branchName"] : null;
  const limitRaw = params["limit"];
  const limit = typeof limitRaw === "number" && Number.isFinite(limitRaw) ? limitRaw : undefined;

  if (shas.length === 0 && !branchName) {
    return {
      success: false,
      error: "missing_required",
      message: "Provide at least one commit SHA or a branchName to look up.",
    };
  }

  const result = await lookupChangeOrigin({ shas, branchName, limit });
  const message = result.origin
    ? result.unattributed
      ? `Matched a governed gate record, but its caller was not identifiable (session ${result.origin.sessionId}).`
      : `Origin: ${result.origin.provider ?? "unknown client"} / thread ${result.origin.sessionId} (matched on ${result.origin.matchedOn}).`
    : "No governed gate record on this install matches that change.";
  return { success: true, message, data: result };
}

async function claimNonprodEnvironmentLeaseHandler(
  params: Record<string, unknown>,
  userId: string,
  context?: { agentId?: string; authSource?: string; apiTokenId?: string },
): Promise<ToolResult> {
  const { claimNonprodEnvironmentLease } = await import("@/lib/nonprod/environment-lease");
  const stringValue = stringValueFor(params);
  const environmentKey = stringValue("environmentKey");
  const ownerProvider = stringValue("ownerProvider");
  const ownerSessionId = stringValue("ownerSessionId");
  const purpose = stringValue("purpose");
  const url = stringValue("url");
  const expiresAtText = stringValue("expiresAt");
  const ports = positivePorts(params["ports"]);
  const missing = [
    ["environmentKey", environmentKey],
    ["ownerProvider", ownerProvider],
    ["ownerSessionId", ownerSessionId],
    ["purpose", purpose],
    ["expiresAt", expiresAtText],
  ].filter(([, value]) => !value).map(([key]) => key);
  const hostResourceClaim = environmentKey === "host-heavy-resource";
  if (!hostResourceClaim && !url) missing.push("url");
  if (!hostResourceClaim && ports.length === 0) missing.push("ports");
  if (missing.length > 0) {
    return {
      success: false,
      error: "missing_required",
      message: `Missing required nonproduction lease field(s): ${missing.join(", ")}`,
    };
  }
  if (!isNonprodEnvironmentKey(environmentKey)) {
    return { success: false, error: "invalid_environment_key", message: `Unsupported environmentKey: ${environmentKey}` };
  }
  const { NONPROD_OWNER_PROVIDERS } = await import("@/lib/nonprod/environment-lease");
  if (!(NONPROD_OWNER_PROVIDERS as readonly string[]).includes(ownerProvider)) {
    return { success: false, error: "invalid_owner_provider", message: `Unsupported ownerProvider: ${ownerProvider}` };
  }
  const expiresAt = new Date(expiresAtText);
  if (Number.isNaN(expiresAt.getTime())) {
    return { success: false, error: "invalid_expires_at", message: "expiresAt must be a valid ISO timestamp" };
  }
  const waitDeadlineText = stringValue("waitDeadlineAt") || expiresAtText;
  const waitDeadlineAt = new Date(waitDeadlineText);
  if (Number.isNaN(waitDeadlineAt.getTime())) {
    return {
      success: false,
      error: "invalid_wait_deadline",
      message: "waitDeadlineAt must be a future ISO timestamp when supplied",
    };
  }
  const explicitDuration = params["requestedTtlMs"];
  if (explicitDuration !== undefined) {
    if (typeof explicitDuration !== "number") return leaseTimingRefusal("nonprod_lease_duration_invalid");
    try {
      resolveLeaseRequestTiming(new Date(), {
        expiresAt, requestedTtlMs: explicitDuration,
        waitDeadlineAt: stringValue("waitDeadlineAt") ? waitDeadlineAt : undefined,
      });
    } catch (error) {
      return leaseTimingRefusal(getErrorMessage(error));
    }
  }
  const slotManifestVersion = params["slotManifestVersion"];
  if (
    slotManifestVersion !== undefined
    && slotManifestVersion !== 1
  ) {
    return {
      success: false,
      error: "invalid_slot_manifest_version",
      message: "slotManifestVersion must be 1 when supplied",
    };
  }
  const hostPressure = objectValue(params["hostPressure"]);
  if (environmentKey !== "local-integration-ci" && params["hostPressure"] !== undefined && !hostPressure) {
    return {
      success: false,
      error: "invalid_host_pressure",
      message: "hostPressure must be an object",
    };
  }

  // Refuse a local-CI gate client below the server's revision floor before any
  // lease row is touched. The client runs from the branch, so this is the only
  // place a client defect fixed on main can be retired from un-rebased
  // branches on every install.
  if (environmentKey === "local-integration-ci") {
    const { evaluateGateClientRevision } = await import("@/lib/nonprod/gate-client-revision");
    const refusal = evaluateGateClientRevision({
      clientRevision: params["gateClientRevision"],
      worktreePath: stringValue("worktreePath") || undefined,
      purpose,
    });
    if (refusal) {
      return {
        success: false,
        error: "gate_client_upgrade_required",
        message:
          `This branch's local-CI gate client is revision ${refusal.clientRevision}; this platform requires `
          + `revision ${refusal.minimumRevision} or later on ${refusal.platform} hosts because ${refusal.reason}. `
          + "Rebase the branch onto main and re-run pregate. This is not a verdict on the diff, and retrying "
          + "with the same client will be refused again.",
        data: { admission: { status: "refused", reason: "gate-client-upgrade-required" }, ...refusal },
      };
    }
  }

  const resourceClass = stringValue("resourceClass");
  const expectedMemoryBytes = positiveNumber(params["expectedMemoryBytes"]);
  const ownerProcessId = positiveNumber(params["ownerProcessId"]);
  const ownerProcessIdentity = stringValue("ownerProcessIdentity");
  const hostResourceValue = objectValue(params["hostResource"]);
  let hostResource: HostResourceLeaseEvidence | undefined;
  if (hostResourceClaim) {
    const totalMemoryBytes = positiveNumber(hostResourceValue?.totalMemoryBytes);
    const availableMemoryBytes = nonnegativeNumber(hostResourceValue?.availableMemoryBytes);
    const inferenceResident = hostResourceValue?.inferenceResident;
    if (
      !isHeavyResourceClass(resourceClass)
      || !expectedMemoryBytes
      || !ownerProcessId
      || !ownerProcessIdentity
      || !totalMemoryBytes
      || availableMemoryBytes === undefined
      || typeof inferenceResident !== "boolean"
    ) {
      return {
        success: false,
        error: "invalid_host_resource_contract",
        message: "host-heavy-resource requires a declared resource class, positive memory/PID values, process identity, and measurable host evidence.",
      };
    }
    hostResource = {
      totalMemoryBytes,
      availableMemoryBytes,
      inferenceResident,
      ungovernedProcesses: Array.isArray(hostResourceValue?.ungovernedProcesses)
        ? hostResourceValue.ungovernedProcesses as HostResourceLeaseEvidence["ungovernedProcesses"]
        : undefined,
    };
  } else if (
    params["resourceClass"] !== undefined
    || params["hostResource"] !== undefined
    || params["ownerProcessIdentity"] !== undefined
  ) {
    return {
      success: false,
      error: "invalid_host_resource_contract",
      message: "Host resource fields are valid only for host-heavy-resource claims.",
    };
  }

  const qualificationToken = stringValue("qualificationAdmissionToken");
  const qualificationPlatform = stringValue("qualificationPlatform");
  const qualificationCommand = stringValue("qualificationCommand");
  let qualificationClaim: { digest: string; headSha: string; workroomId: string } | undefined;
  if (qualificationToken) {
    if (!hostResourceClaim || !qualificationCommand || (qualificationPlatform !== "linux" && qualificationPlatform !== "win32")) {
      return { success: false, error: "invalid_qualification_claim",
        message: "Qualification admission is valid only for a canonical host claim with an exact platform and command." };
    }
    const [{ prisma }, qualification, actorModule] = await Promise.all([
      import("@dpf/db"),
      import("@/lib/backlog/initiative-readiness/qualification-research-admission"),
      import("@/lib/work-capsules/handler-actor"),
    ]);
    const verified = qualification.verifyQualificationExperimentAdmission(qualificationToken);
    if (!verified.ok || verified.data.binding.phase !== "verify"
      || verified.data.binding.executorMode !== "workroom-host"
      || verified.data.binding.requiredPlatform !== qualificationPlatform
      || !verified.data.binding.allowedPaths.every((path) => qualificationCommand.replaceAll("\\", "/").includes(path))) {
      return { success: false, error: "invalid_qualification_claim",
        message: "The qualification token, platform, or command does not match the signed verification binding." };
    }
    const binding = verified.data.binding;
    const room = await prisma.workroom.findUnique({ where: { capsuleId: binding.workroomId }, select: {
      workspaceState: true, worktreePath: true, headBranch: true, headSha: true,
    } });
    const workspace = room?.workspaceState && typeof room.workspaceState === "object" && !Array.isArray(room.workspaceState)
      ? room.workspaceState as Record<string, unknown> : null;
    const state = qualification.parseQualificationExperimentState(workspace?.qualificationExperimentAdmission);
    const actor = await actorModule.workCapsuleActor(userId, context);
    if (!room || room.worktreePath?.replaceAll("\\", "/") !== stringValue("worktreePath").replaceAll("\\", "/")
      || room.headBranch !== stringValue("branchName") || room.headSha?.toLowerCase() !== binding.headSha.toLowerCase()
      || !state || state.status !== "started" || state.token !== qualificationToken
      || state.bindingDigest !== verified.data.bindingDigest || state.startCount !== 1
      || actor.principalId !== binding.accountablePrincipalRef) {
      return { success: false, error: "invalid_qualification_claim",
        message: "The live Workroom, principal, source, or one-start state no longer matches the signed qualification binding." };
    }
    qualificationClaim = { digest: verified.data.bindingDigest, headSha: binding.headSha, workroomId: binding.workroomId };
  } else if (params["qualificationPlatform"] !== undefined || params["qualificationCommand"] !== undefined) {
    return { success: false, error: "invalid_qualification_claim",
      message: "Qualification platform and command require a signed qualification admission token." };
  }

  const gateIdentityValue = objectValue(params["gateIdentity"]);
  let gateKey: string | undefined;
  let reviewDiffDigest: string | undefined;
  if (params["gateIdentity"] !== undefined) {
    if (!gateIdentityValue || environmentKey !== "local-integration-ci") {
      return {
        success: false,
        error: "invalid_gate_identity",
        message: "gateIdentity is valid only for local-integration-ci claims.",
      };
    }
    try {
      const { deriveGateKey, normalizeGateRunIdentity } = await import("@/lib/gates/gate-run-identity");
      const identity = normalizeGateRunIdentity({
        repository: String(gateIdentityValue.repository ?? ""),
        integrationTreeSha: String(gateIdentityValue.integrationTreeSha ?? ""),
        evidencePlanDigest: String(gateIdentityValue.evidencePlanDigest ?? ""),
        toolchainFingerprint: String(gateIdentityValue.toolchainFingerprint ?? ""),
        gateKind: gateIdentityValue.gateKind as "local-integration-ci",
        ...(gateIdentityValue.reviewDiffDigest === undefined ? {} : {
          reviewDiffDigest: String(gateIdentityValue.reviewDiffDigest),
        }),
      });
      gateKey = deriveGateKey(identity);
      reviewDiffDigest = identity.reviewDiffDigest;
    } catch (error) {
      return {
        success: false,
        error: "invalid_gate_identity",
        message: getErrorMessage(error),
      };
    }
  }

  if (environmentKey === "local-integration-ci") {
    const sampleIssue = localCiClaimSampleIssue(params["hostPressure"], new Date());
    if (sampleIssue) return {
      success: false,
      disposition: "refused",
      error: "local_ci_host_sample_required",
      message: `The physical-host sample is ${sampleIssue}. No lease was created or changed. `
        + "Use pnpm run pregate for code gates or the governed lease wrapper for your workflow. "
        + "The wrapper collects fresh hostPressure with sampleLocalCiHostPressure on the requesting host. "
        + "Resample on the requesting host before submitting again. Do not retry unchanged.",
      data: { admission: { status: "refused", reason: "local-ci-host-sample-required", sampleIssue }, retryable: false },
    };
  }

  const result = await claimNonprodEnvironmentLease({
    authenticatedUserId: userId, authenticatedAgentId: context?.agentId,
    resumeLeaseId: stringValue("resumeLeaseId") || undefined,
    environmentKey: environmentKey as "active-candidate" | "local-integration-ci" | "host-heavy-resource",
    ownerProvider: ownerProvider as (typeof NONPROD_OWNER_PROVIDERS)[number],
    ownerSessionId,
    claimKey: gateKey ? `gate:${gateKey}` : stringValue("claimKey") || undefined,
    ...(reviewDiffDigest ? { reviewDiffDigest } : {}),
    purpose: qualificationClaim ? `host-resource:qualification:${qualificationClaim.digest}` : purpose,
    url: url || "host://localhost",
    ports,
    expiresAt,
    ...(explicitDuration !== undefined ? { requestedTtlMs: explicitDuration as number } : {}),
    waitDeadlineAt,
    worktreePath: stringValue("worktreePath") || undefined,
    branchName: stringValue("branchName") || undefined,
    buildId: qualificationClaim?.headSha ?? (stringValue("buildId") || undefined),
    taskRunId: qualificationClaim?.workroomId ?? (stringValue("taskRunId") || undefined),
    cleanupCommand: stringValue("cleanupCommand") || undefined,
    slotManifestVersion: slotManifestVersion as 1 | undefined,
    productionBuild: stringValue("productionBuild") === "delegated" ? "delegated" : undefined,
    hostPressure: hostPressure as LocalCiHostPressure | undefined,
    resourceClass: isHeavyResourceClass(resourceClass) ? resourceClass : undefined,
    expectedMemoryBytes,
    ownerProcessId,
    ownerProcessIdentity: ownerProcessIdentity || undefined,
    hostResource,
  }).catch((error: unknown) => {
    // BI-D35B85BF: a resume that would cancel a running or foreign lease is refused, not thrown.
    const code = getErrorMessage(error);
    if (/^nonprod_lease_(?:request_expired|expiry_invalid|duration_invalid|wait_deadline_invalid)$/.test(code)) return { refused: code } as const;
    if (/^nonprod_resume_(?:lease_active|not_owner|identity_mismatch|lease_expired)$/.test(code)) return { refused: code } as const;
    throw error;
  });
  if ("refused" in result) {
    if (result.refused.startsWith("nonprod_lease_")) return leaseTimingRefusal(result.refused);
    return { success: false, error: result.refused, message: "This claim resumes a lease it may not replace; nothing was changed." };
  }
  const toolLease = toolSafeLease(result.lease as unknown as Record<string, unknown>);
  const common = { poolPolicy: result.poolPolicy, gateKey, ...(result.supersededLeaseId ? { supersededLeaseId: result.supersededLeaseId } : {}) };
  if (result.status === "reused") {
    return {
      success: true,
      entityId: result.evidenceRecordId,
      message: `Reused terminal local-CI evidence ${result.evidenceRecordId}.`,
      data: {
        lease: toolLease,
        admission: {
          status: "reused",
          evidenceRecordId: result.evidenceRecordId,
          resultClass: result.resultClass,
          // The caller records this verdict in its own state and must stamp it
          // with the evidence's clock, not the lease's (BI-03E1139A).
          evidenceValidity: result.evidenceValidity,
          // A new client must be able to tell that the server used the digest
          // in the key, rather than silently addressing the legacy cache.
          ...(reviewDiffDigest ? { reviewDiffDigest } : {}),
        },
        ...common,
      },
    };
  }
  if (result.status === "blocked") {
    return {
      success: false,
      entityId: result.lease.leaseId,
      error: "gate_evidence_blocked",
      message: `Canonical local-CI evidence cannot be reused (${result.reason}).`,
      data: {
        lease: toolLease,
        admission: { status: "blocked", reason: result.reason },
        ...common,
      },
    };
  }
  if (result.status === "terminal") {
    if (result.lease.taskRunId) {
      const { settleNonprodLeaseWait } = await import("@/lib/nonprod/durable-wait");
      await settleNonprodLeaseWait({
        db: (await import("@dpf/db")).prisma,
        taskRunId: result.lease.taskRunId,
        leaseId: result.lease.leaseId,
        state: "terminal",
      });
    }
    return {
      success: false,
      entityId: result.lease.leaseId,
      error: "lease_terminal",
      message: `Nonproduction lease request is already ${result.reason}. Do not call again with this claimKey (retryable: false). A new admission needs a new claimKey, and only when the work is still wanted.`,
      data: { lease: toolLease, reason: result.reason, retryable: false, ...common },
    };
  }
  if (result.status === "subscribed") {
    return {
      success: true,
      entityId: result.lease.leaseId,
      message: `Subscribed to canonical nonproduction environment lease ${result.lease.leaseId}.`,
      data: {
        lease: toolLease,
        admission: {
          status: "subscribed",
          executionStatus: result.executionStatus,
        },
        ...common,
      },
    };
  }
  if (result.status === "queued") {
    const { checkpointNonprodLeaseWait } = await import("@/lib/nonprod/durable-wait");
    // A fresh preview checkpoint is already atomic with admission. Repeating it
    // outside the lock could revive a wait that a concurrent release settled.
    const durableWait = result.durableWaitTaskRunId
      ? { taskRunId: result.durableWaitTaskRunId }
      : await checkpointNonprodLeaseWait({
      db: (await import("@dpf/db")).prisma,
      userId,
      lease: result.lease,
      queuePosition: result.queuePosition,
      waitDeadlineAt,
    });
    return {
      success: true,
      entityId: result.lease.leaseId,
      message: `Queued nonproduction environment lease ${result.lease.leaseId} at position ${result.queuePosition}`
        + (result.estimatedWaitMs !== undefined ? `, estimated wait about ${Math.max(1, Math.round(result.estimatedWaitMs / 60_000))} min` : "")
        + (result.queueReason ? `: ${result.queueReason}` : "."),
      data: {
        lease: toolLease,
        admission: {
          status: "queued",
          queuePosition: result.queuePosition,
          waitAgeMs: result.waitAgeMs,
          ...(result.estimatedWaitMs !== undefined ? { estimatedWaitMs: result.estimatedWaitMs } : {}),
          ...(result.queueReason ? { queueReason: result.queueReason } : {}),
          ...(result.policyVersion ? { policyVersion: result.policyVersion } : {}),
          resumeMode: "durable-task",
          taskRunId: durableWait.taskRunId,
        },
        ...common,
      },
    };
  }
  if (result.lease.taskRunId) {
    const { settleNonprodLeaseWait } = await import("@/lib/nonprod/durable-wait");
    const db = (await import("@dpf/db")).prisma;
    await settleNonprodLeaseWait({ db, taskRunId: result.lease.taskRunId, leaseId: result.lease.leaseId, state: "admitted" });
  }
  return {
    success: true,
    entityId: result.lease.leaseId,
    message: `Admitted nonproduction environment lease ${result.lease.leaseId} to ${result.slotKey}.`,
    data: {
      lease: toolLease,
      admission: { status: "admitted", slotKey: result.slotKey, waitAgeMs: result.waitAgeMs },
      ...common,
    },
  };
}

async function releaseNonprodEnvironmentLeaseHandler(params: Record<string, unknown>, userId: string,
  context?: { agentId?: string; approvedAuthorityEnvelopeId?: string | null }): Promise<ToolResult> {
  const { releaseNonprodEnvironmentLease } = await import("@/lib/nonprod/environment-lease");
  const leaseId = typeof params["leaseId"] === "string" ? params["leaseId"].trim() : "";
  const ownerSessionId = typeof params["ownerSessionId"] === "string"
    ? params["ownerSessionId"].trim()
    : "";
  if (!leaseId) {
    return {
      success: false,
      error: "missing_required",
      // BI-MCP-EFF-85398F73: stop blind retries without a real leaseId.
      message:
        "leaseId is required (the id returned by claim_nonprod_environment_lease). " +
        "Do NOT pass environmentKey alone. Do NOT retry without a leaseId (retryable: false).",
      data: { retryable: false },
    };
  }
  try {
    const lease = await releaseNonprodEnvironmentLease({
      leaseId, authenticatedUserId: userId, authenticatedAgentId: context?.agentId,
      approvedAuthorityEnvelopeId: context?.approvedAuthorityEnvelopeId,
      ...(ownerSessionId ? { ownerSessionId } : {}),
    });
    return {
      success: true,
      entityId: lease.leaseId,
      message: lease.status === "cancelled"
        ? `Cancelled queued nonproduction environment lease ${lease.leaseId}.`
        : `Released nonproduction environment lease ${lease.leaseId}.`,
      data: { lease: toolSafeLease(lease as unknown as Record<string, unknown>) },
    };
  } catch (error) {
    const detail = getErrorMessage(error);
    if (detail === "nonprod_lease_not_found") {
      return {
        success: false,
        error: "not_found",
        message:
          `No nonprod lease ${leaseId}. Call list_nonprod_environment_leases for live ids; ` +
          "do NOT retry the same leaseId (retryable: false).",
        data: { retryable: false, leaseId },
      };
    }
    if (detail === "nonprod_release_wait_settlement_contended") {
      return { success: false, error: detail, message: "Release rolled back because wait settlement was contended.",
        data: { retryable: true, leaseId } };
    }
    const errorCode = detail === "nonprod_lease_not_owner" ? detail : "release_failed";
    return {
      success: false,
      error: errorCode,
      message: `Could not release lease ${leaseId}: ${detail}. Do not blind-retry (retryable: false).`,
      data: { retryable: false, leaseId },
    };
  }
}

async function renewNonprodEnvironmentLeaseHandler(params: Record<string, unknown>): Promise<ToolResult> {
  const { renewNonprodEnvironmentLease } = await import("@/lib/nonprod/environment-lease");
  const leaseId = typeof params["leaseId"] === "string" ? params["leaseId"].trim() : "";
  const ownerSessionId = typeof params["ownerSessionId"] === "string" ? params["ownerSessionId"].trim() : "";
  if (!leaseId || !ownerSessionId) {
    return {
      success: false,
      error: "missing_required",
      message: "leaseId and ownerSessionId are required",
    };
  }
  const ttlMinutes =
    typeof params["ttlMinutes"] === "number" && params["ttlMinutes"] > 0
      ? params["ttlMinutes"]
      : undefined;
  const slotBinding = normalizedSlotBinding(params["slotBinding"]);
  if (params["slotBinding"] !== undefined && !slotBinding) {
    return {
      success: false,
      error: "invalid_slot_binding",
      message: "slotBinding must be an object",
    };
  }
  const hostPressure = objectValue(params["hostPressure"]);
  if (params["hostPressure"] !== undefined && !hostPressure) {
    return {
      success: false,
      error: "invalid_host_pressure",
      message: "hostPressure must be an object",
    };
  }
  const result = await renewNonprodEnvironmentLease({
    leaseId,
    ownerSessionId,
    ttlMs: ttlMinutes ? ttlMinutes * 60_000 : undefined,
    slotBinding,
    hostPressure: hostPressure as LocalCiHostPressure | undefined,
  });
  if (result.status === "lost") {
    return {
      success: false,
      error: "lease_lost",
      message: result.reason === "yielded"
        ? `This ${result.holdClass} hold reached its bound (${result.holdBoundAt.toISOString()}) while another session was waiting, so it yielded the shared slot. Re-claim to queue again; the overseer orders the queue.`
        : `Lease cannot be renewed (${result.reason}); re-claim if you still need the environment.`,
      data: result.reason === "yielded"
        ? { reason: result.reason, holdClass: result.holdClass, holdBoundAt: result.holdBoundAt.toISOString() }
        : { reason: result.reason },
    };
  }
  return {
    success: true,
    entityId: result.lease.leaseId,
    message: `Renewed nonproduction environment lease ${result.lease.leaseId}.`,
    data: {
      lease: toolSafeLease(result.lease as unknown as Record<string, unknown>),
      poolPolicy: result.poolPolicy,
    },
  };
}

const attestPreviewDatabaseHandler: ToolPackHandler = async (params, userId, context) => {
  const { parsePreviewDatabaseObservation } = await import("@/lib/nonprod/preview-db-attestation");
  const observation = Object.keys(params).some(key => key !== "previewDatabaseObservation")
    ? null : parsePreviewDatabaseObservation(params.previewDatabaseObservation);
  const audit = (reason: string) => ({
    previewDatabaseObservation: {
      leaseId: observation?.leaseId ?? null, userId, agentId: context?.agentId ?? null, reason,
      tupleDigest: observation ? createHash("sha256").update(JSON.stringify([
        observation.database.systemIdentifier, observation.database.databaseOid,
        observation.database.databaseName, observation.database.postmasterStartEpoch,
      ])).digest("hex") : null,
    },
  });
  if (!observation) return { success: false, error: "preview_database_observation_invalid",
    message: "Preview database observation is missing or invalid.", data: audit("preview_database_observation_invalid") };
  try {
    const { attestOwnedPreviewDatabase } = await import("@/lib/nonprod/environment-lease-provenance");
    const { prisma } = await import("@dpf/db");
    const result = await attestOwnedPreviewDatabase({ db: prisma, observation,
      authenticatedUserId: userId, authenticatedAgentId: context?.agentId });
    const success = result === "preview_database_published" || result === "preview_database_unchanged";
    return { success, ...(success ? {} : { error: result }), message: success
      ? "Preview database observation is recorded." : `Preview database observation held (${result}).`, data: audit(result) };
  } catch (error) {
    const reason = "preview_database_attestation_failed";
    const code = isRecord(error) ? error.code : undefined;
    // Do not log arbitrary error messages or codes. They can contain secrets.
    const category = code === "P2034" ? "transaction_conflict"
      : code === "P2024" ? "pool_timeout" : "unclassified_failure";
    const retryable = category !== "unclassified_failure";
    console.warn("[preview-database-attestation] %s: %s", retryable ? code : "unknown", category);
    return { success: false, error: reason, message: "Preview database attestation did not complete.",
      data: { ...audit(reason), retryable } };
  }
};

const handlers: Record<string, ToolPackHandler> = {
  list_nonprod_environment_leases: (params) => listNonprodEnvironmentLeases(params),
  lookup_change_origin: (params) => lookupChangeOriginHandler(params),
  claim_nonprod_environment_lease: (params, userId, context) => claimNonprodEnvironmentLeaseHandler(params, userId, context),
  release_nonprod_environment_lease: (params, userId, context) => releaseNonprodEnvironmentLeaseHandler(params, userId, context),
  attest_preview_database: attestPreviewDatabaseHandler,
  renew_nonprod_environment_lease: (params) => renewNonprodEnvironmentLeaseHandler(params),
};

export const nonprodLeasePack: ToolPack = {
  packId: "nonprod-lease",
  definitions,
  handlers,
  grants: {
    list_nonprod_environment_leases: ["work_capsule_read"],
    lookup_change_origin: ["work_capsule_read"],
    claim_nonprod_environment_lease: ["work_capsule_write"],
    release_nonprod_environment_lease: ["work_capsule_write"],
    renew_nonprod_environment_lease: ["work_capsule_write"],
    attest_preview_database: ["work_capsule_write"],
  },
};
