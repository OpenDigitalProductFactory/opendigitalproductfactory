// apps/web/lib/queue/functions/deliberation-run.ts
// Task 6.9 — Async Inngest runner for a DeliberationRun.
//
// Mirrors the brand-extract.ts pattern: a pure core (`runDeliberation`)
// that tests exercise directly, plus an Inngest function wrapper that
// ships it through the queue.
//
// Responsibilities:
//   1. Mark TaskRun.status = "working" at start (idempotent; orchestrator
//      already sets it on bootstrap, but the resume-path may not have).
//   2. Wrap pipeline-v2 with a BranchDispatcher instance so the
//      orchestrator can dispatch each branch through the existing routing
//      pipeline — no parallel routing path (spec §9.7).
//   3. Persist per-branch routeDecision on the TaskNode.
//   4. Resume an incomplete run without re-running completed branches.
//   5. Emit pushThreadProgress events on queue, dispatch, completion,
//      degradation, and finish.

import { resolveLocalServedContextTokens } from "@/lib/inference/local-model-context-reconcile";
import { jobs } from "@/lib/jobs";
import type { Prisma } from "@dpf/db";
import { gateBetweenSteps, type GateBetweenStepsRunner } from "../quiescence-gates";
import { sealDeliberationOnRoom } from "@/lib/deliberation/deliberation-room-bridge.server";
import { describeCapacityDeferral } from "@/lib/build/capacity-deferral";
import { withInferenceOrigin } from "@/lib/inference/inference-admission";

/* -------------------------------------------------------------------------- */
/* Public input                                                               */
/* -------------------------------------------------------------------------- */

export type RunDeliberationInput = {
  userId: string;
  deliberationRunId: string;
  taskRunId: string; // TaskRun.taskRunId (the external id, not the db cuid)
  threadId: string | null;
  /** When true, resumes the existing DeliberationRun — skipping branches
   *  already marked completed. When false, assumes the orchestrator has
   *  just created the run and dispatches everything. */
  resume?: boolean;
};

/* -------------------------------------------------------------------------- */
/* Pure core                                                                  */
/* -------------------------------------------------------------------------- */

export async function runDeliberation(input: RunDeliberationInput): Promise<void | { deferredCapacity: true; message: string }> {
  const { prisma } = await import("@dpf/db");
  const { pushThreadProgress } = await import("@/lib/tak/thread-progress");
  const { synthesizeDeliberation } = await import("@/lib/deliberation/synthesizer");
  const { buildBranchRequestContract } = await import(
    "@/lib/deliberation/request-contract"
  );
  const { extractRoleRecipes, getPattern } = await import(
    "@/lib/deliberation/registry"
  );
  const { computeActualDiversity } = await import("@/lib/deliberation/orchestrator");
  const { routeEndpointV2 } = await import("@/lib/routing/pipeline-v2");

  // Mark TaskRun working (idempotent). Uses the canonical A2A "working"
  // state via markTaskRunWorking() so lastHeartbeatAt is set atomically and
  // the stall-detection watchdog (BI-4ab6be39) can do its job. Was previously
  // writing the non-canonical "active" — pre-existing rows in that state are
  // still caught because the watchdog accepts both values.
  try {
    const { markTaskRunWorking } = await import("@/lib/observability/heartbeat");
    const moved = await markTaskRunWorking(input.taskRunId);
    if (!moved) {
      // Terminal or parked already — never resurrect it (BI-D208E70C).
      console.warn(
        `[deliberation-run] TaskRun ${input.taskRunId} is not in a working-entry state; leaving its status untouched`,
      );
    }
  } catch (err) {
    console.warn(
      "[deliberation-run] failed to mark TaskRun working",
      input.taskRunId,
      err instanceof Error ? err.message : err,
    );
  }

  // Load the DeliberationRun plus its branch TaskNodes and the pattern row.
  const run = await prisma.deliberationRun.findUnique({
    where: { id: input.deliberationRunId },
    include: {
      pattern: { select: { slug: true, providerStrategyHints: true } },
      branchNodes: {
        select: {
          id: true,
          taskNodeId: true,
          workerRole: true,
          status: true,
          routeDecision: true,
          outputSnapshot: true,
        },
      },
    },
  });

  if (!run) {
    console.warn(
      `[deliberation/runner] deliberationRun=${input.deliberationRunId} not found; aborting`,
    );
    return;
  }

  const pattern = await getPattern(run.pattern.slug);
  const recipes = pattern ? extractRoleRecipes(pattern) : new Map();

  await pushThreadProgress(input.threadId, input.taskRunId, {
    type: "deliberation:queued",
    deliberationRunId: run.id,
    patternSlug: run.pattern.slug,
  });

  // Determine role per branch; use the workerRole on the TaskNode as the
  // reverse mapping key. author/reviewer/skeptic/debater/adjudicator live
  // at deliberation-level; TaskNode.workerRole maps to those.
  const priorProviderIds: string[] = [];
  const priorModelIds: string[] = [];
  let degradationEmitted = false;
  let budgetHalted = false;
  let branchBudgetUsed = 0;
  /** Each branch's parsed position, keyed by node id, for the synthesizer. */
  const branchPositions = new Map<string, import("@/lib/deliberation/branch-execution").BranchPosition>();
  const runMeta = (run.metadata ?? {}) as Prisma.InputJsonObject;
  const runBrief = typeof runMeta.brief === "string" ? runMeta.brief : null;
  const runSubject = typeof runMeta.subject === "string" ? runMeta.subject : null;

  // Sort: worker branches (everyone except adjudicator/summarizer) first.
  const workerBranches = run.branchNodes.filter(
    (b) => b.workerRole !== "summarizer",
  );
  const adjudicatorBranches = run.branchNodes.filter(
    (b) => b.workerRole === "summarizer",
  );

  // Account for every persisted call before dispatching any resumed work,
  // including incomplete answers which consumed tokens but supplied no position.
  if (input.resume) {
    for (const branch of workerBranches) {
      const saved = branch.outputSnapshot as { inputTokens?: unknown; outputTokens?: unknown } | null;
      if (saved) branchBudgetUsed += estimateBranchCostUsd(Number(saved.inputTokens), Number(saved.outputTokens));
    }
    budgetHalted = typeof run.budgetUsd === "number" && run.budgetUsd > 0 && branchBudgetUsed >= run.budgetUsd;
  }

  for (const branch of workerBranches) {
    // Resume: skip already-completed branches.
    if (input.resume && branch.status === "completed") {
      const saved = branch.outputSnapshot as { raw?: unknown; providerId?: unknown; modelId?: unknown; inputTokens?: unknown; outputTokens?: unknown } | null;
      if (saved && typeof saved.raw === "string") {
        const { parseBranchPosition } = await import("@/lib/deliberation/branch-execution");
        branchPositions.set(branch.id, parseBranchPosition(saved.raw));
        if (typeof saved.providerId === "string") priorProviderIds.push(saved.providerId);
        if (typeof saved.modelId === "string") priorModelIds.push(saved.modelId);
      }
      continue;
    }
    if (input.resume && branch.status === "failed" &&
      (branch.outputSnapshot as { error?: unknown } | null)?.error === "incomplete-answer") continue;
    if (budgetHalted) {
      await prisma.taskNode.update({
        where: { id: branch.id },
        data: { status: "cancelled", completedAt: new Date() },
      });
      continue;
    }

    const roleId = reverseRoleFromWorkerRole(branch.workerRole);
    const contract = buildBranchRequestContract({
      roleId,
      strategyProfile: run.strategyProfile as Parameters<
        typeof buildBranchRequestContract
      >[0]["strategyProfile"],
      diversityMode: run.diversityMode as Parameters<
        typeof buildBranchRequestContract
      >[0]["diversityMode"],
      artifactType: run.artifactType,
      recipeHint: recipes.get(roleId),
      priorProviderIds: [...priorProviderIds],
      priorModelIds: [...priorModelIds],
    });

    await prisma.taskNode.update({
      where: { id: branch.id },
      data: {
        status: "running",
        startedAt: new Date(),
        requestContract: JSON.parse(JSON.stringify(contract)),
      },
    });

    await pushThreadProgress(input.threadId, input.taskRunId, {
      type: "deliberation:branch_dispatched",
      deliberationRunId: run.id,
      branchNodeId: branch.id,
      role: roleId,
    });

    // Dispatch through pipeline-v2.
    try {
      const { loadEndpointManifests, loadPolicyRules, loadOverrides } = await import(
        "@/lib/routing/loader"
      );
      const [manifests, policies, overrides] = await Promise.all([
        loadEndpointManifests(Date.now(), resolveLocalServedContextTokens),
        loadPolicyRules(),
        loadOverrides(contract.taskType),
      ]);

      const decision = await routeEndpointV2(manifests, contract, policies, overrides);

      const providerId = decision.selectedEndpoint
        ? (manifests.find((m) => m.id === decision.selectedEndpoint)?.providerId ?? null)
        : null;
      const modelId = decision.selectedModelId ?? null;

      if (!decision.selectedEndpoint) {
        await prisma.taskNode.update({
          where: { id: branch.id, deliberationRunId: run.id },
          data: {
            status: "failed",
            completedAt: new Date(),
            routeDecision: JSON.parse(JSON.stringify(decision)),
          },
        });
        await pushThreadProgress(input.threadId, input.taskRunId, {
          type: "deliberation:branch_completed",
          deliberationRunId: run.id,
          branchNodeId: branch.id,
          role: roleId,
          success: false,
        });
        continue;
      }

      if (providerId) priorProviderIds.push(providerId);
      if (modelId) priorModelIds.push(modelId);

      // Diversity degradation surfaces when later branches are forced onto a
      // less diverse provider than requested.
      if (
        !degradationEmitted &&
        priorProviderIds.length >= 2 &&
        run.diversityMode === "multi-provider-heterogeneous" &&
        new Set(priorProviderIds).size === 1
      ) {
        degradationEmitted = true;
        await pushThreadProgress(input.threadId, input.taskRunId, {
          type: "deliberation:degraded_diversity",
          deliberationRunId: run.id,
          from: "multi-provider-heterogeneous",
          to: "multi-model-same-provider",
          reason: "routing layer could not return a distinct provider",
        });
      }

      // Routing chose WHERE this branch runs. Now run it: a branch that is
      // routed but never called produces no position, and a panel of silent
      // branches can only ever synthesize "insufficient evidence".
      const { buildBranchTurn, parseBranchPosition } = await import(
        "@/lib/deliberation/branch-execution"
      );
      const { routeAndCall } = await import("@/lib/inference/routed-inference");

      const turn = buildBranchTurn({
        role: roleId,
        persona: personaFor(roleId),
        brief: runBrief,
        subject: runSubject,
      });

      const called = await withInferenceOrigin("autonomous", () => routeAndCall(turn.messages, turn.systemPrompt, "internal", {
        taskType: contract.taskType,
        ...(providerId ? { preferredProviderId: providerId } : {}),
        ...(modelId ? { preferredModelId: modelId } : {}),
      }));

      branchBudgetUsed += estimateBranchCostUsd(called.inputTokens, called.outputTokens);
      budgetHalted = typeof run.budgetUsd === "number" && run.budgetUsd > 0 && branchBudgetUsed >= run.budgetUsd;
      if (called.truncated || !called.content.trim()) {
        await prisma.taskNode.update({
          where: { id: branch.id, deliberationRunId: run.id },
          data: { status: "failed", completedAt: new Date(),
            routeDecision: JSON.parse(JSON.stringify(decision)),
            outputSnapshot: { error: "incomplete-answer", truncated: called.truncated ?? false,
              raw: called.content, providerId: called.providerId, modelId: called.modelId,
              inputTokens: called.inputTokens, outputTokens: called.outputTokens },
          },
        });
        await pushThreadProgress(input.threadId, input.taskRunId, {
          type: "deliberation:branch_completed", deliberationRunId: run.id,
          branchNodeId: branch.id, role: roleId, success: false,
        });
        continue;
      }

      const position = parseBranchPosition(called.content);

      await prisma.taskNode.update({
        where: { id: branch.id, deliberationRunId: run.id },
        data: {
          status: "completed",
          completedAt: new Date(),
          routeDecision: JSON.parse(JSON.stringify(decision)),
          outputSnapshot: {
            recommendation: position.recommendation,
            rationale: position.rationale,
            raw: position.raw,
            providerId: called.providerId,
            modelId: called.modelId,
            inputTokens: called.inputTokens,
            outputTokens: called.outputTokens,
          },
        },
      });
      branchPositions.set(branch.id, position);
      // Budget is enforced on observed usage rather than a placeholder, so a
      // cap actually halts a panel instead of reading as free.

      await pushThreadProgress(input.threadId, input.taskRunId, {
        type: "deliberation:branch_completed",
        deliberationRunId: run.id,
        branchNodeId: branch.id,
        role: roleId,
        success: true,
      });

      // Budget cap: halt remaining worker branches if we exceed budgetUsd.
      if (
        typeof run.budgetUsd === "number" &&
        run.budgetUsd !== null &&
        run.budgetUsd > 0 &&
        branchBudgetUsed >= run.budgetUsd
      ) {
        budgetHalted = true;
      }
    } catch (err) {
      const deferral = describeCapacityDeferral(err);
      if (deferral) {
        await prisma.taskNode.update({ where: { id: branch.id },
          data: { status: "queued", completedAt: null } });
        await prisma.deliberationRun.update({ where: { id: run.id },
          data: { metadata: { ...runMeta, capacityDeferred: true, capacityMessage: deferral.message } } });
        await pushThreadProgress(input.threadId, input.taskRunId, {
          type: "deliberation:queued", deliberationRunId: run.id, patternSlug: run.pattern.slug,
        });
        return { deferredCapacity: true, message: deferral.message };
      }
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[deliberation/runner] branch dispatch failed run=${run.id} branch=${branch.id}: ${message}`,
      );
      await prisma.taskNode.update({
        where: { id: branch.id },
        data: { status: "failed", completedAt: new Date() },
      });
      await pushThreadProgress(input.threadId, input.taskRunId, {
        type: "deliberation:branch_completed",
        deliberationRunId: run.id,
        branchNodeId: branch.id,
        role: roleId,
        success: false,
      });
    }
  }

  // Record honest diversity.
  const actualDiversity = computeActualDiversity(
    run.diversityMode as Parameters<typeof computeActualDiversity>[0],
    priorProviderIds,
    priorModelIds,
  );
  await prisma.deliberationRun.update({
    where: { id: run.id },
    data: {
      metadata: {
        ...runMeta,
        capacityDeferred: false,
        capacityWaitExhausted: false,
        requestedDiversity: run.diversityMode,
        actualDiversity,
        budgetHalted,
      },
    },
  });

  // Completed positions include persisted answers rehydrated on resume.
  const completedWorkers = await prisma.taskNode.findMany({
    where: {
      deliberationRunId: run.id,
      workerRole: { not: "summarizer" },
    },
    select: { id: true, workerRole: true, status: true },
  });

  const branchArtifacts = completedWorkers.map((b) => ({
    branchNodeId: b.id,
    role: reverseRoleFromWorkerRole(b.workerRole),
    completed: b.status === "completed",
    ...(branchPositions.get(b.id)?.recommendation
      ? { recommendation: branchPositions.get(b.id)!.recommendation! }
      : {}),
    ...(branchPositions.get(b.id)?.rationale
      ? { rationale: branchPositions.get(b.id)!.rationale! }
      : {}),
    failureReason:
      b.status === "failed"
        ? "dispatch failed"
        : b.status === "cancelled"
          ? "budget-halted"
          : undefined,
  }));

  const { compactSummary } = await synthesizeDeliberation({
    deliberationRunId: run.id,
    artifactType: run.artifactType,
    branches: branchArtifacts,
    budgetHalted,
    degradedDiversity: actualDiversity === "constrained",
  });

  // Mark adjudicator nodes completed now that synthesis is done.
  for (const adj of adjudicatorBranches) {
    await prisma.taskNode.update({
      where: { id: adj.id },
      data: { status: "completed", completedAt: new Date() },
    });
  }

  // EP-DELIBERATION-ROOMS (BI-F8C5444A): seal the verdict onto a finite Work Room,
  // NON-FATALLY — the deliberation stands even if room-sealing fails.
  try {
    const adjudicator = adjudicatorBranches[0];
    if (adjudicator?.taskNodeId) {
      await sealDeliberationOnRoom({
        deliberationRunId: run.id,
        adjudicatorTaskNodeId: adjudicator.taskNodeId,
        consensusState: compactSummary.consensusState,
      });
    }
  } catch (err) {
    console.warn(
      `[deliberation-run] room seal skipped for ${run.id}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  await pushThreadProgress(input.threadId, input.taskRunId, {
    type: "deliberation:completed",
    deliberationRunId: run.id,
    consensusState: compactSummary.consensusState,
  });

  // Mark TaskRun completed when the deliberation is its only work: a run the
  // orchestrator bootstrapped for this deliberation (whatever routeContext the
  // caller passed — the /build review path passes "/build", BI-D208E70C), or a
  // caller-owned run whose routeContext says deliberation is all it does.
  try {
    const { isBootstrappedDeliberationTaskRunId } = await import(
      "@/lib/deliberation/bootstrapped-task-run"
    );
    const tr = await prisma.taskRun.findUnique({
      where: { taskRunId: input.taskRunId },
      select: { routeContext: true },
    });
    if (
      tr?.routeContext === "deliberation" ||
      isBootstrappedDeliberationTaskRunId(input.taskRunId)
    ) {
      await prisma.taskRun.update({
        where: { taskRunId: input.taskRunId },
        data: { status: "completed", completedAt: new Date() },
      });
    }
  } catch (err) {
    console.warn(
      `[deliberation-run] failed to mark TaskRun ${input.taskRunId} completed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Worker-role → deliberation roleId reverse map                              */
/* -------------------------------------------------------------------------- */

function reverseRoleFromWorkerRole(workerRole: string): string {
  switch (workerRole) {
    case "planner":
      return "author";
    case "reviewer":
      return "reviewer";
    case "skeptical_reviewer":
      return "skeptic";
    case "researcher":
      return "debater";
    case "summarizer":
      return "adjudicator";
    default:
      return "reviewer";
  }
}

/* -------------------------------------------------------------------------- */
/* Inngest wrapper                                                            */
/* -------------------------------------------------------------------------- */

export const deliberationRun = jobs.createFunction(
  {
    id: "deliberation/run",
    retries: 1,
    concurrency: [{ key: "event.data.deliberationRunId", limit: 1 }],
    triggers: [{ event: "deliberation/run.start" }, { event: "deliberation/run.resume" }],
  },
  async ({ event, step }) => {
    // A deliberation that arrives during a drain waits for it to clear
    // (BI-F9EE05E5 slice B); it used to return "skipped" and the start event
    // was lost. In-flight deliberations complete naturally (runDeliberation is
    // a single step.run, so there is no mid-flow boundary to suspend at).
    const gate = await gateBetweenSteps(step as unknown as GateBetweenStepsRunner, "deliberation-entry");
    if (gate.reason) return { skipped: true, reason: gate.reason };

    const data = event.data as unknown as RunDeliberationInput;
    const resume = event.name === "deliberation/run.resume";
    for (let attempt = 0; attempt <= 10; attempt++) {
      const result = await step.run(`run-deliberation-${attempt}`, () =>
        runDeliberation({ ...data, resume: resume || attempt > 0 }));
      if (!result?.deferredCapacity) return { ok: true };
      if (attempt === 10) {
        await step.run("park-capacity-deferred-deliberation", async () => {
          const { prisma } = await import("@dpf/db");
          const parkedRun = await prisma.deliberationRun.findUnique({ where: { id: data.deliberationRunId }, select: { metadata: true } });
          await prisma.deliberationRun.update({ where: { id: data.deliberationRunId },
            data: { metadata: { ...((parkedRun?.metadata ?? {}) as Prisma.InputJsonObject), capacityDeferred: true, capacityWaitExhausted: true, capacityMessage: result.message } } });
          const { isBootstrappedDeliberationTaskRunId } = await import("@/lib/deliberation/bootstrapped-task-run");
          const tr = await prisma.taskRun.findUnique({ where: { taskRunId: data.taskRunId }, select: { routeContext: true } });
          if (tr?.routeContext === "deliberation" || isBootstrappedDeliberationTaskRunId(data.taskRunId)) {
            await prisma.taskRun.updateMany({ where: { taskRunId: data.taskRunId, status: { in: ["working", "submitted"] } },
              data: { status: "input-required", progressPayload: { message: result.message } } });
          }
        });
        return { ok: false, deferredCapacity: true };
      }
      await step.sleep(`wait-local-capacity-${attempt}`, "30s");
      const retryGate = await gateBetweenSteps(step as unknown as GateBetweenStepsRunner, `deliberation-retry-${attempt}`);
      if (retryGate.reason) return { skipped: true, reason: retryGate.reason };
    }
    return { ok: false };
  },
);


/**
 * Persona guidance for a role, when the install has seeded none.
 *
 * `DeliberationRoleProfile` is empty on every install checked, so a panel that
 * waited for seeded personas would never speak. These are deliberately terse:
 * the role's job, not a character sketch.
 */
function personaFor(roleId: string): string | null {
  switch (roleId) {
    case "debater":
      return "You are a domain specialist on a review panel. Argue the reading your profession would give this question, and commit to a recommendation even when the evidence is partial.";
    case "skeptic":
      return "You are the skeptic on a review panel. Name the strongest reason the obvious answer is wrong, then give the recommendation you would still stand behind.";
    case "reviewer":
      return "You are a reviewer. Judge the proposal on its merits and recommend accept, change, or reject.";
    case "author":
      return "You are the author. State the case for the proposal as clearly as you can, including what would change your mind.";
    case "adjudicator":
      return "You are the adjudicator. Weigh the branch positions and give the single recommendation the panel stands behind.";
    default:
      return null;
  }
}

/**
 * Cost of one branch, in USD, from observed token usage.
 *
 * A blended rate, not a per-model price book: this exists so `budgetUsd`
 * actually halts a panel. It previously accumulated zero, which made every cap
 * unreachable and every panel read as free.
 */
const BLENDED_INPUT_USD_PER_1K = 0.003;
const BLENDED_OUTPUT_USD_PER_1K = 0.015;

function estimateBranchCostUsd(inputTokens: number, outputTokens: number): number {
  const inTok = Number.isFinite(inputTokens) ? Math.max(0, inputTokens) : 0;
  const outTok = Number.isFinite(outputTokens) ? Math.max(0, outputTokens) : 0;
  return (inTok / 1000) * BLENDED_INPUT_USD_PER_1K + (outTok / 1000) * BLENDED_OUTPUT_USD_PER_1K;
}
