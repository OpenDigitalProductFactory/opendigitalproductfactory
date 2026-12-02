// apps/web/lib/routing/codex-cli-adapter.test.ts
// Tests for codex-cli-adapter — focusing on the stdin-pipe fix for BI-2685C1E5
// and E2BIG spawn error classification.

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "events";

// ── Mocks ────────────────────────────────────────────────────────────────────

vi.mock("@/lib/routing/inference-error", () => {
  class InferenceError extends Error {
    name = "InferenceError";
    constructor(
      message: string,
      public readonly code: string,
      public readonly providerId: string,
    ) {
      super(message);
    }
  }
  return { InferenceError };
});

vi.mock("@/lib/inference/ai-provider-internals", () => ({
  getDecryptedCredential: vi.fn(),
  getProviderBearerToken: vi.fn(),
}));

vi.mock("./execution-adapter-registry", () => ({
  registerExecutionAdapter: vi.fn(),
}));
vi.mock("./cli-pool-status", () => ({ recordCliRateLimit: vi.fn(), clearCliRateLimit: vi.fn() }));

vi.mock("./extract-tool-calls", () => ({
  extractToolCalls: vi.fn().mockReturnValue([]),
}));

// ── Spawn mock infrastructure ─────────────────────────────────────────────────

interface MockProcess extends EventEmitter {
  stdin: {
    write: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  };
  stdout: EventEmitter;
  stderr: EventEmitter;
  kill: ReturnType<typeof vi.fn>;
}

function makeMockProcess(): MockProcess {
  const proc = new EventEmitter() as MockProcess;
  proc.stdin = {
    write: vi.fn((_data: unknown, cb?: (err?: Error | null) => void) => {
      cb?.();
      return true;
    }),
    end: vi.fn(),
  };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = vi.fn();
  return proc;
}


const captureReviewLaunch = vi.hoisted(() => vi.fn(async (_request: unknown, _adapter: string, sandbox: string) => sandbox));
vi.mock("./native-review-closure.server", () => ({ captureSharedNativeReviewLaunch: captureReviewLaunch }));
const mockSpawn = vi.fn();
const mockExecAsync = vi.fn();

vi.mock("@/lib/shared/lazy-node", () => ({
  lazyChildProcess: () => ({
    exec: (
      cmd: string,
      _opts: unknown,
      cb: (err: Error | null, result: { stdout: string; stderr: string }) => void,
    ) => {
      const result = mockExecAsync(cmd);
      if (result instanceof Promise) {
        result
          .then((resolved: { stdout: string; stderr: string }) => cb(null, resolved))
          .catch((error: Error) => cb(error, { stdout: "", stderr: "" }));
      } else {
        cb(null, { stdout: "", stderr: "" });
      }
    },
    spawn: (...args: unknown[]) => mockSpawn(...args),
  }),
  lazyUtil: () => ({
    promisify:
      (fn: Function) =>
      (...args: unknown[]) =>
        new Promise((resolve, reject) => {
          fn(...args, (err: Error | null, result: unknown) => {
            if (err) reject(err);
            else resolve(result);
          });
        }),
  }),
}));

import {
  writeContainerFileViaStdin,
  looksLikeCliAuthFailure,
  looksLikeCliRateLimit,
  looksLikeCliUnsupportedModel,
  cliFailureSignal,
  describeCliFailure,
} from "./codex-cli-adapter";
import type { AdapterRequest } from "./adapter-types";
import type { RoutedExecutionPlan } from "./recipe-types";

// ── Request factory (mirrors cli-adapter.test.ts pattern) ────────────────────

function makePlan(overrides?: Partial<RoutedExecutionPlan>): RoutedExecutionPlan {
  return {
    providerId: "codex",
    modelId: "gpt-4o",
    recipeId: null,
    contractFamily: "conversation",
    executionAdapter: "codex-cli",
    maxTokens: 4096,
    providerSettings: {},
    toolPolicy: {},
    responsePolicy: {},
    ...overrides,
  };
}

function makeRequest(overrides?: Partial<AdapterRequest>): AdapterRequest {
  return {
    providerId: "codex",
    modelId: "gpt-4o",
    plan: makePlan(),
    provider: { baseUrl: "cli://local", headers: {} },
    fetchImpl: globalThis.fetch,
    messages: [{ role: "user", content: "hello" }],
    systemPrompt: "",
    ...overrides,
  };
}

// ── writeContainerFileViaStdin ────────────────────────────────────────────────

it("fails closed on a native review capture failure before auth, home or CLI preparation", async () => {
  vi.clearAllMocks();
  captureReviewLaunch.mockRejectedValueOnce(new Error("native-review-launch-capture-failed"));
  mockExecAsync.mockRejectedValue(new Error("private home must not be prepared"));
  const { codexCliAdapter } = await import("./codex-cli-adapter");
  await expect(codexCliAdapter.execute(makeRequest())).rejects.toMatchObject({ name: "NativeCliExecutionUncertainError" });
  expect(captureReviewLaunch).toHaveBeenCalledOnce();
  expect(mockExecAsync).not.toHaveBeenCalled();
  expect(mockSpawn).not.toHaveBeenCalled();
});

describe("writeContainerFileViaStdin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses docker exec -i (stdin pipe) — NOT echo arg injection", async () => {
    const proc = makeMockProcess();
    mockSpawn.mockReturnValue(proc);

    const writePromise = writeContainerFileViaStdin("aGVsbG8=", "/tmp/test.txt");
    proc.emit("close", 0);
    await writePromise;

    const [cmd, args] = mockSpawn.mock.calls[0] as [string, string[]];
    expect(cmd).toBe("docker");
    // -i flag is required for stdin piping
    expect(args).toContain("-i");
    // The base64 payload must NEVER appear in the command arguments —
    // that is the exact bug BI-2685C1E5: large payloads hit OS ARG_MAX.
    expect(args.join(" ")).not.toContain("aGVsbG8=");
  });

  it("sends b64 data through stdin.write, then calls stdin.end", async () => {
    const proc = makeMockProcess();
    mockSpawn.mockReturnValue(proc);

    const writePromise = writeContainerFileViaStdin("aGVsbG8=", "/tmp/test.txt");
    proc.emit("close", 0);
    await writePromise;

    expect(proc.stdin.write).toHaveBeenCalledWith("aGVsbG8=", expect.any(Function));
    expect(proc.stdin.end).toHaveBeenCalled();
  });

  it("applies the specified chmod mode in the container sh -c command", async () => {
    const proc = makeMockProcess();
    mockSpawn.mockReturnValue(proc);

    const writePromise = writeContainerFileViaStdin("dGVzdA==", "/tmp/run.sh", "755");
    proc.emit("close", 0);
    await writePromise;

    const shCmd = (mockSpawn.mock.calls[0] as [string, string[]])[1].join(" ");
    expect(shCmd).toContain("chmod 755");
  });

  it("rejects when docker exits with non-zero code", async () => {
    const proc = makeMockProcess();
    mockSpawn.mockReturnValue(proc);

    const writePromise = writeContainerFileViaStdin("dGVzdA==", "/tmp/fail.txt");
    proc.stderr.emit("data", Buffer.from("permission denied"));
    proc.emit("close", 1);

    await expect(writePromise).rejects.toThrow("Container file write failed");
  });

  it("rejects on spawn-level error (e.g. docker not found)", async () => {
    const proc = makeMockProcess();
    mockSpawn.mockReturnValue(proc);

    const writePromise = writeContainerFileViaStdin("dGVzdA==", "/tmp/fail.txt");
    proc.emit("error", new Error("spawn ENOENT"));

    await expect(writePromise).rejects.toThrow("spawn ENOENT");
  });

  it("kills the process and rejects after the 10 s write timeout", async () => {
    const proc = makeMockProcess();
    mockSpawn.mockReturnValue(proc);

    const writePromise = writeContainerFileViaStdin("dGVzdA==", "/tmp/slow.txt");

    vi.advanceTimersByTime(11_000);

    await expect(writePromise).rejects.toThrow("timed out");
    expect(proc.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("does not double-reject when both timeout and close fire", async () => {
    const proc = makeMockProcess();
    mockSpawn.mockReturnValue(proc);

    const writePromise = writeContainerFileViaStdin("dGVzdA==", "/tmp/double.txt");

    vi.advanceTimersByTime(11_000);
    // Subsequent close or error must be silently swallowed by the settled flag
    proc.emit("close", 1);

    await expect(writePromise).rejects.toThrow("timed out");
  });
});

describe("Codex CLI unsupported-model classification", () => {
  it("recognizes the account-entitlement rejection as model_not_found", () => {
    expect(looksLikeCliUnsupportedModel(
      "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account.",
    )).toBe(true);
  });

  it("does not confuse auth or capacity failures with an unsupported model", () => {
    expect(looksLikeCliUnsupportedModel("401 unauthorized")).toBe(false);
    expect(looksLikeCliUnsupportedModel("You've hit your weekly usage limit")).toBe(false);
  });
});

// ── E2BIG spawn error classification ─────────────────────────────────────────

describe("codexCliAdapter — E2BIG spawn error classification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /**
   * Runs execute() with a mock where:
   *  - auth returns apikey mode (no file write)
   *  - the first two spawns (prompt + runner file writes) succeed immediately
   *  - the third spawn (the actual codex exec) emits the given error
   */
  async function runAndGetSpawnErrorCode(spawnErrMsg: string): Promise<string> {
    const { getDecryptedCredential } = await import("@/lib/inference/ai-provider-internals");
    vi.mocked(getDecryptedCredential).mockResolvedValue({
      secretRef: "sk-test",
      cachedToken: null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    let spawnCallCount = 0;
    mockSpawn.mockImplementation(() => {
      spawnCallCount++;
      const proc = makeMockProcess();
      if (spawnCallCount <= 3) {
        // Prompt + runner file writes — succeed synchronously on nextTick
        process.nextTick(() => proc.emit("close", 0));
      } else {
        // The actual codex exec spawn fails with the given error
        process.nextTick(() => proc.emit("error", new Error(spawnErrMsg)));
      }
      return proc;
    });

    // execAsync for archive copy and cleanup — succeed silently
    mockExecAsync.mockResolvedValue({ stdout: "", stderr: "" });

    const { codexCliAdapter } = await import("./codex-cli-adapter");
    try {
      await codexCliAdapter.execute(makeRequest());
      return "no-error";
    } catch (err: unknown) {
      return (err as { code?: string }).code ?? "unknown";
    }
  }

  it("classifies ENOMEM (typical E2BIG surface) as request_too_large", async () => {
    expect(await runAndGetSpawnErrorCode("spawn ENOMEM")).toBe("request_too_large");
  });

  it("classifies 'argument list too long' as request_too_large", async () => {
    expect(await runAndGetSpawnErrorCode("argument list too long")).toBe("request_too_large");
  });

  it("classifies ENOENT (docker not found) as network", async () => {
    expect(await runAndGetSpawnErrorCode("spawn ENOENT")).toBe("network");
  });

  it("classifies ECONNREFUSED as network", async () => {
    expect(await runAndGetSpawnErrorCode("spawn ECONNREFUSED")).toBe("network");
  });
});

describe("Codex native effect replay fence", () => {
  it.each(["close", "error", "structured-error", "empty-result"])("holds an effect-first execution followed by %s", async (event) => {
    vi.clearAllMocks();
    const { getDecryptedCredential } = await import("@/lib/inference/ai-provider-internals");
    vi.mocked(getDecryptedCredential).mockResolvedValue({ secretRef: "fake-test-key", cachedToken: null } as never);
    mockExecAsync.mockResolvedValue({ stdout: "", stderr: "" });
    let calls = 0, effects = 0;
    mockSpawn.mockImplementation(() => {
      const proc = makeMockProcess();
      const isExecution = ++calls === 4;
      process.nextTick(() => {
        if (!isExecution) { proc.emit("close", 0); return; }
        effects++;
        proc.emit("spawn");
        if (event === "empty-result") { proc.emit("close", 0); return; }
        if (event === "structured-error") {
          proc.stdout.emit("data", Buffer.from("Invalid API key · Fix external API key"));
          proc.emit("close", 0); return;
        }
        proc.stderr.emit("data", Buffer.from("ERROR: authentication failed after native effect"));
        if (event === "close") proc.emit("close", 1);
        else proc.emit("error", new Error("kill ESRCH"));
      });
      return proc;
    });
    const { codexCliAdapter } = await import("./codex-cli-adapter");
    await expect(codexCliAdapter.execute(makeRequest())).rejects.toMatchObject({ name: "NativeCliExecutionUncertainError" });
    expect(effects).toBe(1);
    expect(calls).toBe(4);
  });
});

// BI-PIR-0371f80d: from 2026-10-27 every Codex run failed with exit 1 and the
// CLI's verdict ("You've hit your usage limit ... try again at Nov 2nd, 2026
// 6:13 AM") was dropped: the run stayed uncertain, the log said only
// "stderrPresent: true", and the provider still read as available.
describe("Codex CLI failure verdict is never hidden", () => {
  const USAGE_LIMIT = "ERROR: You\u2019ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Nov 2nd, 2026 6:13 AM.";

  async function runFailing(stderr: string) {
    vi.clearAllMocks();
    const { getDecryptedCredential } = await import("@/lib/inference/ai-provider-internals");
    vi.mocked(getDecryptedCredential).mockResolvedValue({ secretRef: "fake-test-key", cachedToken: null } as never);
    mockExecAsync.mockResolvedValue({ stdout: "", stderr: "" });
    let calls = 0;
    mockSpawn.mockImplementation(() => {
      const proc = makeMockProcess();
      const isExecution = ++calls === 4;
      process.nextTick(() => {
        if (!isExecution) { proc.emit("close", 0); return; }
        proc.emit("spawn");
        proc.stderr.emit("data", Buffer.from(stderr));
        proc.emit("close", 1);
      });
      return proc;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { codexCliAdapter } = await import("./codex-cli-adapter");
    const error = await codexCliAdapter.execute(makeRequest()).catch((e: unknown) => e);
    const logged = warn.mock.calls.map((c) => c.join(" ")).join("\n");
    warn.mockRestore();
    return { error: error as { name: string; diagnostics?: Record<string, unknown> }, logged };
  }

  it("logs the CLI's own error line, classifies it, and records the subscription cap", async () => {
    const { recordCliRateLimit } = await import("./cli-pool-status");
    const { error, logged } = await runFailing(`Human: PRIVATE_PROMPT discussing 401 Unauthorized\n${USAGE_LIMIT}\n`);
    expect(error.name).toBe("NativeCliExecutionUncertainError");
    expect(error.diagnostics).toMatchObject({ exitCode: 1, cliFailureHint: "quota" });
    expect(logged).toContain("hit your usage limit");
    expect(logged).toContain("hint=quota");
    expect(logged).not.toContain("PRIVATE_PROMPT");
    expect(recordCliRateLimit).toHaveBeenCalledWith("codex-cli", "codex", expect.stringContaining("try again at Nov 2nd, 2026 6:13 AM"), undefined);
  });

  it("classifies the CLI's auth verdict without recording a rate limit", async () => {
    const { recordCliRateLimit } = await import("./cli-pool-status");
    const { error, logged } = await runFailing("ERROR: Your access token could not be refreshed. Please sign in again.\n");
    expect(error.diagnostics).toMatchObject({ cliFailureHint: "auth" });
    expect(logged).toContain("hint=auth");
    expect(recordCliRateLimit).not.toHaveBeenCalled();
  });

  it("bounds and redacts what it logs", async () => {
    const { logged } = await runFailing(`ERROR: ${"x".repeat(5_000)} upstream rejected Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl key sk-proj-ABCDEFGHIJKLMNOP\n`);
    expect(logged).not.toMatch(/eyJhbGci|sk-proj-ABCDEFGH/);
    expect(logged).toContain("[redacted]");
    expect(logged.length).toBeLessThan(1_200);
  });
});

describe("Codex inference context isolation", () => {
  it("keeps simultaneous account credentials in distinct private homes", async () => {
    vi.clearAllMocks();
    const { getDecryptedCredential } = await import("@/lib/inference/ai-provider-internals");
    vi.mocked(getDecryptedCredential).mockImplementation(async (_provider, connectionId) => ({ secretRef: connectionId === "account-a" ? "test-key-a" : "test-key-b", cachedToken: null } as never));
    mockExecAsync.mockResolvedValue({ stdout: "", stderr: "" });
    const writes: Array<{ path: string; content: string }> = [];
    mockSpawn.mockImplementation((_command: string, args: string[]) => {
      const proc = makeMockProcess();
      if (args.includes("-i")) {
        proc.stdin.write.mockImplementation((data: string, cb?: () => void) => {
          writes.push({ path: args.at(-1)!, content: Buffer.from(data, "base64").toString("utf8") }); cb?.(); return true;
        });
        proc.stdin.end.mockImplementation(() => process.nextTick(() => proc.emit("close", 0)));
      } else {
        process.nextTick(() => { proc.stdout.emit("data", Buffer.from("Completed")); proc.emit("close", 0); });
      }
      return proc;
    });
    const { codexCliAdapter } = await import("./codex-cli-adapter");
    await Promise.all(["account-a", "account-b"].map(providerConnectionId => codexCliAdapter.execute(makeRequest({ plan: makePlan({ providerConnectionId }) }))));
    expect(getDecryptedCredential).toHaveBeenCalledWith("codex", "account-a");
    expect(getDecryptedCredential).toHaveBeenCalledWith("codex", "account-b");
    const homes = writes.filter(write => write.content.includes("const config =")).map(write => JSON.parse(write.content.match(/const config = (.+);/)![1]!).env.CODEX_HOME as string);
    expect(new Set(homes).size).toBe(2);
    for (const key of ["test-key-a", "test-key-b"]) {
      const staged = writes.find(write => write.path.endsWith("auth.json") && JSON.parse(write.content).OPENAI_API_KEY === key)!;
      expect(homes.some(home => staged.path.includes(`${home}/auth.json`))).toBe(true);
      expect(mockExecAsync.mock.calls.some(([command]) => command.includes(key))).toBe(false);
    }
  });
  it("runs outside the shared checkout and cleans up its own context directory", async () => {
    vi.clearAllMocks();
    const { getDecryptedCredential } = await import("@/lib/inference/ai-provider-internals");
    vi.mocked(getDecryptedCredential).mockResolvedValue({ secretRef: "sk-test", cachedToken: null } as never);
    mockExecAsync.mockResolvedValue({ stdout: "", stderr: "" });
    const writes: string[] = [];
    mockSpawn.mockImplementation((_command: string, args: string[]) => {
      const proc = makeMockProcess();
      if (args.includes("-i")) {
        proc.stdin.write.mockImplementation((data: string, cb?: () => void) => {
          writes.push(Buffer.from(data, "base64").toString("utf8"));
          cb?.();
          return true;
        });
        proc.stdin.end.mockImplementation(() => process.nextTick(() => proc.emit("close", 0)));
      } else {
        process.nextTick(() => {
          proc.stdout.emit("data", Buffer.from('{"decision":"pass"}'));
          proc.emit("close", 0);
        });
      }
      return proc;
    });
    const { codexCliAdapter } = await import("./codex-cli-adapter");
    await codexCliAdapter.execute(makeRequest());
    const runner = writes.find(value => value.includes("const config ="))!;
    const config = JSON.parse(runner.match(/const config = (.+);/)![1]!);
    expect(config.env.CODEX_HOME).toMatch(/^\/tmp\/dpf-codex-auth-/);
    expect(runner).not.toContain("sk-test");
    expect(config.cwd).toBe(config.env.CODEX_HOME);
    expect(config.cwd).not.toContain("/workspace");
    expect(mockSpawn.mock.calls.some(([, args]) => args.includes("node"))).toBe(true);
  });
});

// ── Auth-vs-rate classification (routing-resilience spec D2) ─────────────────
// An expired OAuth token must classify as `auth` (→ provider disable + reconnect
// surfacing) even when the CLI also emits throttle-looking text, so the fallback
// chain does not loop on a 30s wait against a provider that cannot succeed.
describe("looksLikeCliAuthFailure", () => {
  it.each([
    "Not logged in",
    "ERROR: unexpected status 401 Unauthorized: Missing bearer",
    "Re-authentication required. Re-authenticate via Admin > AI Workforce.",
    "reauthenticate to continue",
    "Please log in to continue",
    "session expired",
    "your token has expired",
    "not authenticated",
    "Invalid API key · Fix external API key",
  ])("classifies %j as an auth failure", (text) => {
    expect(looksLikeCliAuthFailure(text)).toBe(true);
  });

  it.each([
    "Codex CLI rate limited: Reading prompt from stdin...",
    "429 Too Many Requests",
    "Reading prompt from stdin...",
    "model produced an empty response",
  ])("does NOT classify pure rate-limit/other text %j as auth", (text) => {
    expect(looksLikeCliAuthFailure(text)).toBe(false);
  });

  it("treats re-auth text as auth even when throttle words co-occur (D2)", () => {
    // The dangerous case: token expired, but stderr also mentions 'rate'. Auth
    // must win so the provider is disabled rather than retried.
    expect(
      looksLikeCliAuthFailure("Re-authentication required (rate of failed auth attempts high)"),
    ).toBe(true);
  });
});

describe("looksLikeCliRateLimit", () => {
  it.each([
    "ERROR: unexpected status 429 Too Many Requests",
    "rate_limit_exceeded",
    "Codex CLI rate limited",
    "You've hit your weekly limit · resets 4pm (UTC)",
    "usage limit reached; retry after 30 seconds",
  ])("classifies genuine capacity exhaustion %j", (text) => {
    expect(looksLikeCliRateLimit(text)).toBe(true);
  });

  it.each([
    "The gpt-5.3-codex model is not supported when using Codex with a ChatGPT account. Please use a supported model (for example, gpt-5.4) or use Codex with an API key. ChatGPT subscription account access can degrade performance.",
    "model produced an empty response",
    "Reading prompt from stdin...",
  ])("does not misclassify non-capacity stderr %j", (text) => {
    expect(looksLikeCliRateLimit(text)).toBe(false);
  });
});

// BI-18AF9BA0 (live, 2026-09-24, FB-1FAAA146): the Codex CLI echoes the whole prompt into
// stderr. An architecture-review prompt that discussed "401 Unauthorized" and
// "token expired" made a usage-limit failure classify as auth, and the fallback
// chain DISABLED the codex provider — while the sibling chatgpt provider on the
// same account was correctly marked rate_limited until the quota reset.
describe("cliFailureSignal — classify the CLI's own error, not the echoed prompt", () => {
  const stderr = [
    "Reading prompt from stdin...",
    "OpenAI Codex v0.149.1",
    "--------",
    "workdir: /workspace/.builds/FB-1FAAA146",
    "model: gpt-5.6-luna",
    "session id: 01a0d3c2-fd98-75d1-bd06-373f21c19644",
    "--------",
    "user",
    "You are the Enterprise Architect. Review the plan: the endpoint must return 401 Unauthorized when the",
    "session expired or the token has expired, and prompt the user to re-authenticate.",
    "ERROR: You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 30th, 2026 4:01 AM.",
    "tokens used",
    "39,484",
  ].join("\n");

  it("classifies a usage limit as a rate limit even when the prompt talks about auth", () => {
    const signal = cliFailureSignal(stderr);
    expect(looksLikeCliAuthFailure(signal)).toBe(false);
    expect(looksLikeCliRateLimit(signal)).toBe(true);
  });

  it("still classifies the CLI's own auth error as auth", () => {
    const expired = stderr.replace(/ERROR: You've hit[^\n]*/, "ERROR: unexpected status 401 Unauthorized: Missing bearer");
    expect(looksLikeCliAuthFailure(cliFailureSignal(expired))).toBe(true);
  });

  // BI-07EC0FB4 (live, 2026-10-14 00:07–00:20Z): a revoked OpenAI sign-in. The 401s
  // sit only on timestamped `... ERROR codex_models_manager` lines, which the
  // signal drops; the CLI's own ERROR: line says "sign in again", which no
  // pattern matched, so 39 Workroom turns failed as provider_error and the
  // provider was never disabled or flagged for re-auth.
  it("classifies a refresh-token failure that asks to sign in again as auth", () => {
    const revoked = [
      "Reading prompt from stdin...",
      "2026-10-14T00:16:54.477268Z ERROR codex_models_manager::manager: failed to refresh available models: unexpected status 401 Unauthorized: Your authentication token has expired. Please try refreshing it.",
      "OpenAI Codex v0.162.1",
      "--------",
      "model: gpt-5.6-luna",
      "--------",
      "user",
      "You are executing one stage of a standing Workroom activity.",
      "ERROR: Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.",
      "ERROR: Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.",
    ].join("\n");
    const signal = cliFailureSignal(revoked);
    expect(looksLikeCliAuthFailure(signal)).toBe(true);
    expect(looksLikeCliRateLimit(signal)).toBe(false);
  });

  it.each([
    "ERROR: Please sign in again.",
    "ERROR: please sign in to continue",
    "ERROR: Your access token could not be refreshed.",
  ])("classifies sign-in phrasing %j as auth", (text) => {
    expect(looksLikeCliAuthFailure(cliFailureSignal(text))).toBe(true);
  });

  // BI-F7D06E2D (live, 2026-11-13 05:23Z): `codex exec` exited 0 with empty
  // stdout on a scheduled marketing run. With no ERROR line the signal is the
  // stderr tail, which opens inside the echoed prompt. The log line kept the
  // head of that tail, so it showed tool schema JSON and cut off what codex
  // printed after the prompt.
  it("logs the end of a failure with no ERROR line, where the CLI's own output is", () => {
    const stderr = [
      "user",
      `Tools:\n- save_marketing_review: Parameters: ${JSON.stringify({ body: "x".repeat(2_500) })}`,
      "Your turn: output the next tool_use JSON object, or your final answer.",
      "codex",
      "warning: model returned no final message",
      "tokens used",
      "41,207",
    ].join("\n");
    const { logLine } = describeCliFailure(stderr);
    expect(logLine).toContain("warning: model returned no final message");
    expect(logLine).toContain("tokens used");
    expect(logLine.length).toBeLessThanOrEqual(501);
  });

  it("falls back to the tail when the CLI printed no ERROR line", () => {
    const text = "x".repeat(10_000) + "\nnot logged in";
    expect(cliFailureSignal(text)).toContain("not logged in");
    expect(cliFailureSignal(text).length).toBeLessThanOrEqual(2_000);
  });
});


describe("governed read-only Codex MCP transport", () => {
  it("attaches only the bound native readers, never the bearer in argv or the archived prompt", async () => {
    vi.clearAllMocks();
    const { getDecryptedCredential } = await import("@/lib/inference/ai-provider-internals");
    vi.mocked(getDecryptedCredential).mockResolvedValue({ secretRef: "test-provider-key", cachedToken: null } as never);
    mockExecAsync.mockResolvedValue({ stdout: "", stderr: "" });
    const writes: Array<{path: string; content: string}> = [];
    mockSpawn.mockImplementation((_command: string, args: string[]) => {
      const proc = makeMockProcess();
      if (args.includes("-i")) {
        proc.stdin.write.mockImplementation((data: string, cb?: () => void) => {
          writes.push({path: args.at(-1)!, content: Buffer.from(data,"base64").toString("utf8")}); cb?.(); return true;
        });
        proc.stdin.end.mockImplementation(() => process.nextTick(() => proc.emit("close",0)));
      } else process.nextTick(() => {proc.stdout.emit("data",Buffer.from('{"summary":"real native result"}'));proc.emit("close",0);});
      return proc;
    });
    const names = ["read_source_at_version", "wiki_query", "search_ux_critique_corpus"];
    const mintReadOnlySession = vi.fn(async()=>"test-session-secret");
    const { codexCliAdapter } = await import("./codex-cli-adapter");
    const result = await codexCliAdapter.execute(makeRequest({
      messages:[{role:"user",content:[{type:"text",text:"Inspect rendered input"},{type:"image_url",image_url:{url:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHNcAAAAASUVORK5CYII="}}]}],
      tools: names.map(name => ({type:"function",function:{name,parameters:{type:"object",properties:{}}}})),
      mcpSession: {userId:"human",agentId:"ux-design-critic",threadId:"thread",taskRunId:"TR-original",
        taskExecutionFence:{schemaVersion:1,reservation:"reserved",dispatchClaim:"claimed",authorityDigest:null,requestDigest:"a".repeat(64)},
        readOnlyToolNames:names,mintReadOnlySession},
    }));
    expect(mintReadOnlySession).toHaveBeenCalledExactlyOnceWith();
    const config = writes.find(w=>w.path.endsWith("/config.toml"));
    expect(config?.content).toContain('[mcp_servers.dpf]');
    expect(config?.content).toContain('required = true');
    expect(config?.content).toContain('enabled_tools = ["read_source_at_version","wiki_query","search_ux_critique_corpus"]');
    expect(config?.content).toContain('shell_tool = false');
    expect(config?.content).toContain('multi_agent = false');
    expect(config?.content).toContain('apps = false');
    expect(config?.content).toContain('test-session-secret');
    const prompt = writes.find(w=>w.path.endsWith("-prompt.txt"))!.content;
    expect(prompt).not.toContain('test-session-secret');
    expect(prompt).not.toContain('Available tools. To invoke a tool, output ONE JSON');
    const runner = writes.find(w=>w.content.includes("const config ="))!.content;
    expect(runner).not.toContain("test-session-secret");
    expect(runner).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(runner).toContain('read-only');
    expect(runner).toContain('--image');
    expect(writes.find(w=>w.path.endsWith('/image-1.png'))).toBeDefined();
    expect(prompt).not.toContain('iVBORw0KGgo');
    expect(prompt).toContain('[Attached image 1]');
    expect(runner).toContain("fs.rmSync(config.home, { recursive: true, force: true })");
    expect(result.toolCalls).toEqual([]);
    expect(mockExecAsync.mock.calls.some(([cmd])=>cmd.includes("test-session-secret"))).toBe(false);
  });
});

// BI-F7D06E2D — a production install, 2026-11-12 14:10 CST, TR-SCHED-AB4EF624. The
// marketing run on codex/gpt-5.6-luna emitted get_marketing_summary as text
// JSON in 37 s. The next turn ran 120 s inside `codex exec`, which still had
// its own shell, apps, plugins, browser and computer-use tools, and ended:
// "the campaign action controls were unavailable". The platform tools exist
// only as described JSON, so every native agent tool is a place to look for
// them and not find them. Text-tool mode now runs codex as inference only,
// the way the bound read transport already does.
describe("codex text-tool mode runs codex as inference only", () => {
  async function runTextToolTurn() {
    vi.clearAllMocks();
    const { getDecryptedCredential } = await import("@/lib/inference/ai-provider-internals");
    vi.mocked(getDecryptedCredential).mockResolvedValue({ secretRef: "test-provider-key", cachedToken: null } as never);
    mockExecAsync.mockResolvedValue({ stdout: "", stderr: "" });
    const writes: Array<{ path: string; content: string }> = [];
    mockSpawn.mockImplementation((_command: string, args: string[]) => {
      const proc = makeMockProcess();
      if (args.includes("-i")) {
        proc.stdin.write.mockImplementation((data: string, cb?: () => void) => {
          writes.push({ path: args.at(-1)!, content: Buffer.from(data, "base64").toString("utf8") }); cb?.(); return true;
        });
        proc.stdin.end.mockImplementation(() => process.nextTick(() => proc.emit("close", 0)));
      } else process.nextTick(() => { proc.stdout.emit("data", Buffer.from("done")); proc.emit("close", 0); });
      return proc;
    });
    const { codexCliAdapter } = await import("./codex-cli-adapter");
    await codexCliAdapter.execute(makeRequest({
      messages: [
        { role: "user", content: "Advance the current campaign." },
        { role: "assistant", content: '{"type":"tool_use","id":"s1","name":"get_marketing_summary","input":{}}', toolCalls: [{ id: "s1", name: "get_marketing_summary", arguments: {} }] },
        { role: "tool", content: '{"draftable":[{"assetTaskId":"t1"}]}', toolCallId: "s1" },
      ],
      tools: ["get_marketing_summary", "draft_marketing_asset"].map((name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } })),
    }));
    return {
      runner: writes.find((w) => w.content.includes("const config ="))!.content,
      prompt: writes.find((w) => w.path.endsWith("-prompt.txt"))!.content,
    };
  }

  it("switches off codex's own agent tools, so the described tools are the only way to act", async () => {
    const { runner } = await runTextToolTurn();
    for (const feature of ["shell_tool", "unified_exec", "apps", "plugins", "browser_use", "computer_use", "multi_agent", "goals", "hooks", "image_generation"]) {
      expect(runner).toContain(`features.${feature}=false`);
    }
    expect(runner).toContain('web_search=\\"disabled\\"');
    expect(runner).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(runner).toContain("read-only");
  });

  it("ends the prompt by asking for the next turn: one tool_use object or the final answer", async () => {
    const { prompt } = await runTextToolTurn();
    expect(prompt.trimEnd()).toMatch(/Your turn: output the next tool_use JSON object, or your final answer\.$/);
    expect(prompt).toMatch(/run by the platform when you output that JSON/);
  });
});

// BI-F7D06E2D (live, 2026-11-13 05:23Z): a scheduled marketing run on codex
// read its summary, then `codex exec` exited 0 with an empty final message.
// The adapter held that as an uncertain native execution, which stops the
// fallback chain, so the run failed with no draft while Claude was eligible.
// Text-tool mode runs codex read-only with its own tools off: it cannot have
// changed anything, so its failure is a provider error the chain moves past.
describe("a codex text-tool failure falls through to the next provider", () => {
  async function runTextToolFailure(outcome: { stdout?: string; stderr?: string; code: number }) {
    vi.clearAllMocks();
    const { getDecryptedCredential } = await import("@/lib/inference/ai-provider-internals");
    vi.mocked(getDecryptedCredential).mockResolvedValue({ secretRef: "test-provider-key", cachedToken: null } as never);
    mockExecAsync.mockResolvedValue({ stdout: "", stderr: "" });
    mockSpawn.mockImplementation((_command: string, args: string[]) => {
      const proc = makeMockProcess();
      if (args.includes("-i")) {
        proc.stdin.write.mockImplementation((_data: string, cb?: () => void) => { cb?.(); return true; });
        proc.stdin.end.mockImplementation(() => process.nextTick(() => proc.emit("close", 0)));
      } else process.nextTick(() => {
        proc.emit("spawn");
        if (outcome.stderr) proc.stderr.emit("data", Buffer.from(outcome.stderr));
        if (outcome.stdout) proc.stdout.emit("data", Buffer.from(outcome.stdout));
        proc.emit("close", outcome.code);
      });
      return proc;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { codexCliAdapter } = await import("./codex-cli-adapter");
    const error = await codexCliAdapter.execute(makeRequest({
      messages: [{ role: "user", content: "Advance the current campaign." }],
      tools: ["get_marketing_summary", "draft_marketing_asset"].map((name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } })),
    })).catch((e: unknown) => e);
    warn.mockRestore();
    return error as { name: string; code?: string };
  }

  it("raises a provider error, not an uncertain execution, when codex returns no final message", async () => {
    const error = await runTextToolFailure({ stderr: "user\nAdvance the current campaign.\ncodex\ntokens used\n41,207\n", code: 0 });
    expect(error.name).toBe("InferenceError");
    expect(error.code).toBe("provider_error");
  });

  it("raises a provider error when codex exits non-zero", async () => {
    const error = await runTextToolFailure({ stderr: "ERROR: stream disconnected before completion\n", code: 1 });
    expect(error.name).toBe("InferenceError");
    expect(error.code).toBe("provider_error");
  });
});

it("holds before Codex preparation when the native review capture module cannot be loaded", async () => {
  vi.clearAllMocks();
  mockExecAsync.mockRejectedValue(new Error("private home must not be prepared"));
  const loadCapture = vi.fn(() => { throw new Error("fixture capture module unavailable"); });
  const { codexCliAdapter } = await import("./codex-cli-adapter");
  vi.doMock("./native-review-closure.server", loadCapture);
  try {
    await expect(codexCliAdapter.execute(makeRequest())).rejects.toMatchObject({ name: "NativeCliExecutionUncertainError" });
    expect(loadCapture).toHaveBeenCalledOnce();
    expect(mockExecAsync).not.toHaveBeenCalled();
    expect(mockSpawn).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock("./native-review-closure.server");
  }
});
