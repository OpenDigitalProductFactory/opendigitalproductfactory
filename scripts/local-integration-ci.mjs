#!/usr/bin/env node
import { parseArgs as utilParseArgs } from "node:util";
import { scriptArgv } from "./lib/script-argv.mjs";
import { spawnSync } from "node:child_process";
import { GATE_EXIT } from "./lib/gate-exit-classification.mjs";
import { waitForDpf2Reservation } from "./lib/local-convergence-lock.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  collectToolchainFingerprint,
  createLocalIntegrationPlan,
  createProductionArtifactIdentity,
  projectLocalCiEvidence,
  dockerBuildTag,
  executeLocalIntegrationPlan,
  resolveGitRevision,
} from "./lib/local-integration-ci.mjs";
import { changedFilesAgainst } from "./lib/local-ci-vitest-selection.mjs";
import { checkHostDiskSpace } from "./lib/disk-space-preflight.mjs";

// strict: false keeps the old tolerance: flags this script does not read are ignored.
const { values: cliValues } = utilParseArgs({
  args: scriptArgv(),
  strict: false,
  allowPositionals: true,
  options: {
    "candidate": { type: "string" },
    "base-ref": { type: "string" },
    "candidate-sha": { type: "string" },
    "base-sha": { type: "string" },
    "base-freshness-status": { type: "string" },
    "base-resolved-at": { type: "string" },
    "base-fetch-mode": { type: "string" },
    "metadata-out": { type: "string" },
    "evidence-plan-out": { type: "string" },
    "mode": { type: "string" },
    "build-strategy": { type: "string" },
    "slot-key": { type: "string" },
    sibling: { type: "string", multiple: true },
    "fetch-base": { type: "boolean" },
    "migrate-deploy": { type: "boolean" },
  },
});

function valueAfter(flag) {
  const value = cliValues[flag.replace(/^--/, "")];
  return value === undefined ? "" : typeof value === "string" ? value : undefined;
}

function readJsonIfPresent(path) {
  if (!path || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function resolveGitRevisionOrNull(ref) {
  try {
    return resolveGitRevision(ref);
  } catch {
    return null;
  }
}

const candidateBranch = valueAfter("--candidate");
const baseRef = valueAfter("--base-ref") || "origin/main";
const candidateSha = valueAfter("--candidate-sha");
const baseSha = valueAfter("--base-sha");
const baseFreshnessStatus = valueAfter("--base-freshness-status")
  || (cliValues["fetch-base"] ? "remote-current" : "offline-accepted");
const baseResolvedAt = valueAfter("--base-resolved-at");
const baseFetchMode = valueAfter("--base-fetch-mode");
const metadataOut = valueAfter("--metadata-out");
const evidencePlanOut = valueAfter("--evidence-plan-out")
  || (metadataOut ? join(dirname(metadataOut), "dpf-ci-evidence-plan.json") : "");
const mode = valueAfter("--mode") || "single-branch";
const buildStrategy = valueAfter("--build-strategy");
const slotKey = valueAfter("--slot-key") || process.env.DPF_LOCAL_CI_SLOT_KEY || "";
const fetchBase = Boolean(cliValues["fetch-base"]);
const siblingBranches = (cliValues.sibling ?? []).filter((branch) => typeof branch === "string");

if (!candidateBranch) {
  console.error("Usage: node scripts/local-integration-ci.mjs --candidate BRANCH [--base-ref REF] [--candidate-sha SHA] [--base-sha SHA] [--slot-key SLOT] [--metadata-out PATH] [--evidence-plan-out PATH] [--fetch-base] [--mode single-branch|sibling-set|post-merge-main] [--sibling=BRANCH] [--migrate-deploy]");
  process.exit(2);
}

const plan = createLocalIntegrationPlan({
  candidateBranch,
  candidateSha: candidateSha || undefined,
  baseRef,
  baseSha: baseSha || undefined,
  mode,
  siblingBranches,
  buildStrategy: buildStrategy || undefined,
  fetchBase,
  evidencePlanOutput: evidencePlanOut || undefined,
  includeMigrateDeploy: Boolean(cliValues["migrate-deploy"]),
  slotKey: slotKey || undefined,
});

const diskCheck = checkHostDiskSpace();
if (!diskCheck.ok) {
  console.error(diskCheck.message);
  process.exit(1);
}

const startedAt = new Date().toISOString();
const execution = await executeLocalIntegrationPlan(plan, {
  beforeCommand: async () => (await waitForDpf2Reservation()) === "clear"
    ? 0
    : GATE_EXIT.DPF2_RESERVATION_TIMEOUT,
});
if (execution.sourcePreflight) {
  // No stage ran. Keep only source facts before any coverage or artifact reads.
  if (metadataOut) {
    writeFileSync(metadataOut, `${JSON.stringify({
      schemaVersion: 3,
      candidateRef: candidateBranch,
      candidateSha: candidateSha || resolveGitRevisionOrNull(candidateBranch),
      baseRef,
      baseSha: baseSha || resolveGitRevisionOrNull(baseRef),
      sourcePreflight: execution.sourcePreflight,
      runLeaseId: process.env.DPF_NONPROD_LEASE_ID || null,
      completedAt: new Date().toISOString(),
    }, null, 2)}\n`);
  }
  process.exit(execution.status);
}
if (metadataOut) {
  const evidencePlan = readJsonIfPresent(evidencePlanOut);
  const vitestDiagnostics = readJsonIfPresent(
    process.env.DPF_LOCAL_CI_VITEST_DIAGNOSTICS_FILE || `${metadataOut}.vitest.json`,
  );
  const typecheckDiagnostics = readJsonIfPresent(
    process.env.DPF_LOCAL_CI_TYPECHECK_RECEIPT_FILE || `${metadataOut}.typecheck.json`,
  );
  const buildDiagnostics = readJsonIfPresent(
    process.env.DPF_LOCAL_CI_BUILD_RECEIPT_FILE || `${metadataOut}.build.json`,
  );
  const integrationCommitSha = resolveGitRevisionOrNull("HEAD");
  const synthesizedTreeSha = resolveGitRevisionOrNull("HEAD^{tree}");
  const imageTag = plan.buildStrategy === "docker-build"
    ? dockerBuildTag(candidateBranch, slotKey)
    : "";
  const imageInspect = imageTag
    ? spawnSync("docker", ["image", "inspect", imageTag, "--format", "{{.Id}}"], {
      encoding: "utf8",
      shell: process.platform === "win32",
    })
    : null;
  let nextBuildId = "";
  try {
    nextBuildId = readFileSync(join(process.cwd(), "apps", "web", ".next", "BUILD_ID"), "utf8").trim();
  } catch {
    // Docker builds do not materialize the build output in the host checkout.
  }
  const productionArtifact = execution.status === 0
    ? createProductionArtifactIdentity({
        buildStrategy: plan.buildStrategy,
        integrationTreeSha: synthesizedTreeSha,
        dockerImageTag: imageTag,
        dockerImageId: imageInspect?.status === 0 ? imageInspect.stdout.trim() : "",
        nextBuildId,
      })
    : null;
  const coverage = projectLocalCiEvidence({ evidencePlan, evidencePlanPath: evidencePlanOut,
    vitestReceipt: vitestDiagnostics, integrationTreeSha: synthesizedTreeSha,
    baseRef, changedFiles: changedFilesAgainst(baseSha || baseRef), initialWorkers: plan.testProfile.initialWorkers });
  const payload = {
    schemaVersion: 3,
    bi: "BI-76551B2D",
    mode,
    candidateRef: candidateBranch,
    candidateSha: candidateSha || resolveGitRevisionOrNull(candidateBranch),
    baseRef,
    fetchBase: baseFreshnessStatus === "remote-current" || fetchBase,
    baseFreshness: {
      status: baseFreshnessStatus,
      resolvedAt: baseResolvedAt || null,
      fetchMode: baseFetchMode || null,
    },
    baseSha: baseSha || resolveGitRevisionOrNull(baseRef),
    integrationBranch: plan.integrationBranch,
    slotKey: slotKey || null,
    integrationCommitSha,
    synthesizedTreeSha,
    buildStrategy: plan.buildStrategy,
    plannedExecutionLane: coverage.plannedExecutionLane,
    productionArtifact,
    execution: {
      status: execution.status === 0 ? "passed"
        : execution.status === GATE_EXIT.DPF2_RESERVATION_TIMEOUT ? "blocked" : "failed",
      exitCode: execution.status,
      completedCommandCount: execution.completedCommandCount,
      failedCommand: execution.failedCommand?.join(" ") ?? null,
      failureDiagnostics: execution.diagnostics,
      // BI-FCC1DCB2: the paths a candidate merge left unmerged, so the gate
      // and pregate:status can name them. Null when the merge succeeded.
      mergeConflict: execution.mergeConflict ?? null,
      typecheck: typecheckDiagnostics,
      vitest: vitestDiagnostics,
      vitestCoverage: coverage.vitestCoverage,
      productionBuild: buildDiagnostics,
    },
    evidencePlan: coverage.evidencePlan,
    ...collectToolchainFingerprint({ buildStrategy: plan.buildStrategy }),
    commands: plan.commands.map((command) => command.join(" ")),
    startedAt,
    completedAt: new Date().toISOString(),
    // BI-465B3D60 — the RUN's identity, not the commit's. Re-running the gate on
    // an unchanged SHA produces several runs whose candidateSha is identical, so
    // a SHA cannot tell them apart; a reader comparing SHAs concludes this
    // metadata describes the current run when it describes a previous one. The
    // lease is per-run, so it is the thing that actually distinguishes them.
    // Null when the runner is invoked outside a governed lease.
    runLeaseId: process.env.DPF_NONPROD_LEASE_ID || null,
  };
  writeFileSync(metadataOut, `${JSON.stringify(payload, null, 2)}\n`);
  const artifactOut = process.env.DPF_LOCAL_CI_ARTIFACT_FILE;
  if (artifactOut) {
    if (productionArtifact) {
      writeFileSync(artifactOut, `${JSON.stringify(productionArtifact, null, 2)}\n`);
    }
  }
  console.log(`[local-integration-ci] metadata ${metadataOut}`);
}
if (execution.status !== 0) {
  process.exit(execution.status);
}
