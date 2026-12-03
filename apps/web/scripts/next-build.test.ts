import { describe, expect, test } from "vitest";

import { interpretBuildResult, runBuildChild } from "./next-build.mjs";

// BI-6540EB2B: the production build was killed mid-run by a runner SIGTERM and
// exited 1 — indistinguishable from a real build error, so it silently ejected
// PRs from the merge queue (they still reported mergeStateStatus: CLEAN). These
// lock the retry/attribution policy that makes signal-death (OOM/preemption)
// recoverable while a genuine build error still fails fast.
describe("interpretBuildResult", () => {
  test("status 0 -> ok, no retry", () => {
    const d = interpretBuildResult({ status: 0, signal: null }, { attempt: 0, maxRetries: 1 });
    expect(d.action).toBe("ok");
    expect(d.code).toBe(0);
  });

  test("real build error (non-zero status) -> fail fast, preserves exit code, never retries", () => {
    const d = interpretBuildResult({ status: 2, signal: null }, { attempt: 0, maxRetries: 1 });
    expect(d.action).toBe("fail");
    expect(d.code).toBe(2);
  });

  test("signal death with an attempt remaining -> retry", () => {
    const d = interpretBuildResult({ status: null, signal: "SIGTERM" }, { attempt: 0, maxRetries: 1 });
    expect(d.action).toBe("retry");
    expect(d.signal).toBe("SIGTERM");
  });

  test("signal death with retries exhausted -> fail, marked infra (137)", () => {
    const d = interpretBuildResult({ status: null, signal: "SIGKILL" }, { attempt: 1, maxRetries: 1 });
    expect(d.action).toBe("fail");
    expect(d.code).toBe(137);
    expect(d.reason).toMatch(/OOM|preemption/);
  });

  test("maxRetries=0 -> signal death fails immediately (no retry)", () => {
    const d = interpretBuildResult({ status: null, signal: "SIGTERM" }, { attempt: 0, maxRetries: 0 });
    expect(d.action).toBe("fail");
  });

  test.each([{ signal: "SIGINT" as const, code: 130 }, { signal: "SIGTERM" as const, code: 143 }])(
    "wrapper $signal exits $code without retry even when a child retry remains", ({ signal, code }) => {
      const decision = interpretBuildResult({ status: null, signal, interrupted: signal }, { attempt: 0, maxRetries: 1 });
      expect(decision).toEqual({ action: "fail", code });
    },
  );

  test("spawn error -> fail with code 1", () => {
    const d = interpretBuildResult({ error: new Error("boom") }, { attempt: 0, maxRetries: 1 });
    expect(d.action).toBe("fail");
    expect(d.code).toBe(1);
  });
});

describe("runBuildChild heartbeat", () => {
  test("emits recurring host resource lines while preserving child exit and stopping the timer", async () => {
    const lines: string[] = [];
    const result = await runBuildChild(process.execPath, ["-e", "setTimeout(() => process.exit(7), 160)"], {
      attempt: 2, heartbeatMs: 15, writeHeartbeat: (line: string) => lines.push(line),
    });
    expect(result).toMatchObject({ status: 7, signal: null });
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) {
      expect(line).toMatch(/phase=next-build attempt=2 child_pid=\d+ elapsed_s=\d+ host_mem_free_mib=\d+ host_mem_total_mib=\d+ host_cpu_busy_pct=(?:[\d.]+|unknown)$/);
    }
    expect(lines.some((line) => !line.endsWith("unknown"))).toBe(true);
    const count = lines.length;
    await new Promise((resolve) => setTimeout(resolve, 45));
    expect(lines).toHaveLength(count);
  });

  test("preserves spawn errors and child-only signal deaths", async () => {
    const error = await runBuildChild("/nonexistent-dpf-test-build", []);
    expect(error).toMatchObject({ error: { code: "ENOENT" } });
    if (process.platform !== "win32") {
      const killed = await runBuildChild(process.execPath, ["-e", "process.kill(process.pid, 'SIGTERM')"]);
      expect(killed).toMatchObject({ signal: "SIGTERM" });
    }
  });
});
