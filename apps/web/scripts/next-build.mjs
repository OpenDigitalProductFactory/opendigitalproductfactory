import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { cpus, freemem, totalmem } from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

// V8 old-space ceiling for the Next.js production build. Overridable via env so
// the CI heap can be tuned from the workflow (per BI-6540EB2B) WITHOUT a code
// change. Why it matters: on a 16 GB hosted runner an 8 GB old-space limit plus
// RSS overhead plus Next's build workers can approach physical RAM. When the OS
// reaps the process the job dies with a SIGTERM "runner received a shutdown
// signal" and the PR is silently ejected from the merge queue while still
// reporting mergeStateStatus: CLEAN. Lowering this ceiling makes an oversized
// build fail as a clean V8 "heap out of memory" (attributable, re-run-safe)
// instead of a runner death.
const maxOldSpaceMb =
  Number.parseInt(process.env.DPF_BUILD_MAX_OLD_SPACE_MB ?? "", 10) || 8192;

// Retries are applied ONLY when the build child is killed by a signal (OOM /
// runner preemption) — never on a real build error, which must fail fast so a
// broken PR is not masked and the 45m job budget is not doubled. Default 1.
const parsedRetries = Number.parseInt(process.env.DPF_BUILD_SIGNAL_RETRIES ?? "", 10);
const maxSignalRetries =
  Number.isFinite(parsedRetries) && parsedRetries >= 0 ? parsedRetries : 1;

/**
 * Decide what to do with a build child result. Pure and exported so the
 * retry/attribution policy is unit-testable without running a real build.
 *
 * @param {{error?: Error, status?: number|null, signal?: string|null, interrupted?: "SIGINT"|"SIGTERM"}} result
 * @param {{attempt: number, maxRetries: number}} ctx  attempt is 0-based.
 * @returns {{action: "ok"|"retry"|"fail", code: number, signal?: string, reason?: string}}
 */
export function interpretBuildResult(result, { attempt, maxRetries }) {
  // A signal delivered to the wrapper is cancellation, even if the forwarded
  // signal killed the child. Only child-only signal deaths can retry.
  if (result.interrupted) {
    return { action: "fail", code: result.interrupted === "SIGINT" ? 130 : 143 };
  }
  if (result.error) {
    return { action: "fail", code: 1, reason: `spawn error: ${result.error.message}` };
  }
  if (result.signal) {
    // Signal death == the OS/runner killed the process (OOM or preemption),
    // NOT a source-level build failure. Retry while attempts remain.
    const canRetry = attempt < maxRetries;
    return {
      action: canRetry ? "retry" : "fail",
      code: 137, // conventional 128+SIGKILL; marks an infra/OOM death, not exit 1
      signal: result.signal,
      reason: `child terminated by signal ${result.signal} (likely runner OOM/preemption, not a source error)`,
    };
  }
  const status = result.status ?? 0;
  return status === 0
    ? { action: "ok", code: 0 }
    : { action: "fail", code: status, reason: `build exited with status ${status}` };
}

function cpuTicks() {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

/** Leave stdio attached to the job and sample the host while Next is running. */
export function runBuildChild(command, args, {
  attempt = 1, heartbeatMs = 60_000, writeHeartbeat = console.log, forwardSignals = false,
} = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: process.env, stdio: "inherit" });
    const startedAt = performance.now();
    let previous = cpuTicks();
    let interrupted;
    const forward = (signal) => {
      interrupted = signal;
      child.kill(signal);
    };
    const signals = ["SIGINT", "SIGTERM"];
    if (forwardSignals) for (const signal of signals) process.on(signal, forward);
    const mib = (bytes) => Math.round(bytes / (1024 * 1024));
    const timer = setInterval(() => {
      const current = cpuTicks();
      const delta = current.total - previous.total;
      const busy = delta > 0 ? (100 * (1 - (current.idle - previous.idle) / delta)).toFixed(1) : "unknown";
      previous = current;
      writeHeartbeat(
        `[production-build] heartbeat phase=next-build attempt=${attempt} child_pid=${child.pid ?? "unknown"} ` +
        `elapsed_s=${Math.floor((performance.now() - startedAt) / 1000)} host_mem_free_mib=${mib(freemem())} ` +
        `host_mem_total_mib=${mib(totalmem())} host_cpu_busy_pct=${busy}`,
      );
    }, heartbeatMs);
    timer.unref();
    const finish = (result) => {
      clearInterval(timer);
      if (forwardSignals) for (const signal of signals) process.off(signal, forward);
      resolve({ ...result, interrupted });
    };
    child.on("error", (error) => finish({ error }));
    child.once("close", (status, signal) => finish({ status, signal }));
  });
}

function runOnce(attempt) {
  // Resolved lazily (not at import time) so tests can import the policy above
  // without `next` being installed in the worktree.
  const nextBin = require.resolve("next/dist/bin/next");
  return runBuildChild(
    process.execPath,
    [`--max-old-space-size=${maxOldSpaceMb}`, nextBin, "build", ...process.argv.slice(2)],
    { attempt: attempt + 1, forwardSignals: true },
  );
}

async function main() {
  for (let attempt = 0; ; attempt += 1) {
    const result = await runOnce(attempt);
    const decision = interpretBuildResult(result, {
      attempt,
      maxRetries: maxSignalRetries,
    });

    if (decision.action === "ok") return 0;

    if (decision.action === "retry") {
      console.error(
        `[production-build] ${decision.reason}; retrying (attempt ${attempt + 2}/${maxSignalRetries + 1})`,
      );
      continue;
    }

    // action === "fail"
    if (decision.signal) {
      console.error(
        `[production-build] FATAL: ${decision.reason}; exhausted ${maxSignalRetries} ` +
          `retr${maxSignalRetries === 1 ? "y" : "ies"}. This is infrastructure (memory/` +
          `preemption), not a code failure — re-run the job, or lower DPF_BUILD_MAX_OLD_SPACE_MB ` +
          `(currently ${maxOldSpaceMb}) / raise the runner size.`,
      );
    } else if (decision.reason) {
      console.error(`[production-build] ${decision.reason}`);
    }
    return decision.code;
  }
}

// Only drive the build when executed directly; importing for tests must not run it.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main();
}
