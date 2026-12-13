import { basename, isAbsolute } from "node:path";
import { sanitizeNativeCliDiagnostics, type NativeCliDiagnostics } from "../shared/execution-uncertainty";

type OwnedCliRunnerInput = {
  command: string; args: string[]; home: string; cwd: string; promptFile: string;
  timeoutMs: number; env: Record<string, string>;
  systemPromptFile?: string;
  secretFile?: { path: string; variable: "OPENAI_API_KEY" | "ANTHROPIC_API_KEY" | "CLAUDE_CODE_OAUTH_TOKEN" };
};

/** Native tool effects may have committed before a lost/timeout response. */
export class NativeCliExecutionUncertainError extends Error {
  public readonly diagnostics?: NativeCliDiagnostics;
  constructor(public readonly providerId: string, diagnostics?: NativeCliDiagnostics) {
    super(`Native CLI execution on ${providerId} did not return a settled result. Review the existing execution before retrying.`);
    this.name = "NativeCliExecutionUncertainError";
    this.diagnostics = sanitizeNativeCliDiagnostics(diagnostics);
  }
}

/**
 * Telemetry class for a held native execution (BI-783EBEE6). A validated quota
 * verdict is a usage limit, not an "unknown" failure; the execution itself stays
 * held as uncertain either way.
 */
export function nativeCliTelemetryErrorClass(error: unknown): "rate_limit" | null {
  if (!(error instanceof NativeCliExecutionUncertainError)) return null;
  const terminal = error.diagnostics?.terminalResult;
  return terminal?.status === "error" && terminal.isError === true && terminal.hint === "quota" ? "rate_limit" : null;
}

/** Runs inside the container: the supervisor owns the child, timeout and cleanup. */
export function renderOwnedCliRunner(input: OwnedCliRunnerInput): string {
  if (!isAbsolute(input.home) || !/^dpf-(?:codex|claude|cli)-auth-[a-zA-Z0-9-]+$/.test(basename(input.home))
    || !Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) throw new Error("Invalid private CLI lifetime configuration");
  return String.raw`
const fs = require('node:fs');
const cp = require('node:child_process');
const config = ${JSON.stringify(input)};
function run() {
const env = { ...process.env, ...config.env };
delete env.OPENAI_API_KEY; delete env.CODEX_API_KEY;
delete env.ANTHROPIC_API_KEY; delete env.CLAUDE_CODE_OAUTH_TOKEN;
delete env.ANTHROPIC_AUTH_TOKEN;
const args = [...config.args];
let child;
try {
  if (config.secretFile) env[config.secretFile.variable] = fs.readFileSync(config.secretFile.path, 'utf8');
  if (config.systemPromptFile) args.push('--system-prompt', fs.readFileSync(config.systemPromptFile, 'utf8'));
  // An inherited transport fd can become non-blocking while the child is
  // running. A synchronous CLI write then fails with EAGAIN instead of waiting.
  child = cp.spawn(config.command, args, { cwd: config.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
} catch {
  fs.rmSync(config.home, { recursive: true, force: true });
  process.stderr.write('DPF_CLI_PREPARATION_FAILED\n'); process.exitCode = 1; return;
}
let hardStop, timedOut = false, settled = false, stdoutLost = false;
const stop = () => {
  if (settled) return;
  child.kill('SIGTERM');
  hardStop ??= setTimeout(() => { if (!settled) child.kill('SIGKILL'); }, 5000);
};
const watchdog = setTimeout(() => { timedOut = true; process.stderr.write('DPF_CLI_TIMEOUT\n'); stop(); }, config.timeoutMs);
process.on('SIGTERM', stop); process.on('SIGINT', stop);
// Relay structured stdout byte-for-byte with stream backpressure. Drain stderr
// independently even if the outer transport stalls, retaining a diagnostic tail.
process.stdout.on('error', () => {
  stdoutLost = true;
  if (settled && process.exitCode === 0) process.exitCode = 1;
  stop();
});
process.stderr.on('error', () => { /* The diagnostic transport cannot settle the child. */ });
child.stdout.pipe(process.stdout, { end: false });
const truncationPrefix = '...';
const stderrTail = Buffer.alloc(64 * 1024 - truncationPrefix.length);
let stderrOffset = 0, stderrLength = 0, stderrTruncated = false;
child.stderr.on('data', chunk => {
  const recent = chunk.subarray(Math.max(0, chunk.length - stderrTail.length));
  const first = Math.min(recent.length, stderrTail.length - stderrOffset);
  recent.copy(stderrTail, stderrOffset, 0, first);
  recent.copy(stderrTail, 0, first);
  stderrOffset = (stderrOffset + recent.length) % stderrTail.length;
  stderrTruncated ||= stderrLength + chunk.length > stderrTail.length;
  stderrLength = Math.min(stderrLength + chunk.length, stderrTail.length);
});
child.stdin.on('error', () => stop());
const prompt = fs.createReadStream(config.promptFile);
prompt.on('error', () => stop());
prompt.pipe(child.stdin);
const cleanup = (code) => {
  if (settled) return;
  settled = true;
  clearTimeout(watchdog); clearTimeout(hardStop); prompt.destroy();
  fs.rmSync(config.home, { recursive: true, force: true });
  if (stderrTruncated) {
    // Prefix the cut fragment so it cannot be read as a new verdict line.
    process.stderr.write(Buffer.concat([
      Buffer.from(truncationPrefix), stderrTail.subarray(stderrOffset), stderrTail.subarray(0, stderrOffset),
    ]));
  } else if (stderrLength > 0) {
    process.stderr.write(stderrTail.subarray(0, stderrLength));
  }
  process.exitCode = timedOut ? 124 : stdoutLost && code === 0 ? 1 : code;
};
child.on('error', () => cleanup(1));
child.on('close', code => cleanup(code ?? 1));
}
run();
`;
}
