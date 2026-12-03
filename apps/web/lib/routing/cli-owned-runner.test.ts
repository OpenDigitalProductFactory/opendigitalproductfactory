import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderOwnedCliRunner } from "./cli-owned-runner";

async function runFixture(secret: string, timeoutMs: number, delayMs: number, missingAuth = false) {
  const home = await mkdtemp(join(tmpdir(), "dpf-cli-auth-"));
  const prompt = join(home, "prompt");
  const key = join(home, "key");
  await writeFile(prompt, "fixture");
  await writeFile(key, secret, { mode: 0o600 });
  const script = renderOwnedCliRunner({ command: process.execPath,
    args: ["-e", `process.stdout.write(process.env.OPENAI_API_KEY); setTimeout(() => process.stdout.write('settled'), ${delayMs});`],
    home, cwd: home, promptFile: prompt, timeoutMs, env: { CODEX_HOME: home },
    secretFile: { path: missingAuth ? join(home, "missing") : key, variable: "OPENAI_API_KEY" } });
  const result = await new Promise<{ code: number | null; output: string; error: string }>((resolve, reject) => {
    const proc = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "", error = "";
    proc.stdout.on("data", data => { output += data.toString(); });
    proc.stderr.on("data", data => { error += data.toString(); });
    proc.on("error", reject);
    proc.on("close", code => resolve({ code, output, error }));
  });
  const retained = await readFile(key).then(() => true, () => false);
  await rm(home, { recursive: true, force: true });
  return { ...result, retained, home, script };
}

async function runBackpressuredFixture(id: number, exitCode = 0) {
  const home = await mkdtemp(join(tmpdir(), "dpf-cli-auth-"));
  const promptFile = join(home, "prompt");
  try {
    await writeFile(promptFile, "synthetic prompt");
    const terminal = JSON.stringify({ type: "turn.completed", id, summary: "settled ✓" }) + "\n";
    const child = `
      const fs = require('node:fs');
      fs.readFileSync(0); // Wait for the supervisor to start feeding the prompt.
      const burst = Buffer.alloc(4096, 'x');
      try {
        for (let i = 0; i < 512; i++) fs.writeSync(2, burst);
        fs.writeSync(2, '\\nlast diagnostic for run ${id}\\n');
      } catch (error) {
        fs.writeSync(1, error.code + '\\n');
        process.exit(101);
      }
      if (${exitCode} === 0) fs.writeSync(1, ${JSON.stringify(terminal)});
      process.exitCode = ${exitCode};
    `;
    const runner = renderOwnedCliRunner({
      command: process.execPath, args: ["-e", child],
      home, cwd: home, promptFile, timeoutMs: 5000, env: {},
    });
    // Model an outer transport switching its end's write descriptor to
    // non-blocking after spawn. libuv can reset inherited fds during spawn.
    // Leave the production supervisor's spawn arguments and lifetime intact.
    const transport = `
      const transportCp = require('node:child_process');
      const transportSpawn = transportCp.spawn;
      transportCp.spawn = (...args) => {
        const child = transportSpawn(...args);
        process.stderr._handle.setBlocking(false);
        return child;
      };
    `;
    return await new Promise<{ code: number | null; stdout: string; stderr: Buffer }>((resolve, reject) => {
      const proc = spawn(process.execPath, ["-e", transport + runner], { stdio: ["ignore", "pipe", "pipe"] });
      const stdout: Buffer[] = [], stderr: Buffer[] = [];
      proc.stdout.on("data", chunk => stdout.push(chunk));
      const resume = () => proc.stderr.resume();
      let drain = setTimeout(resume, 250);
      proc.stderr.on("data", chunk => {
        stderr.push(chunk);
        // Keep draining more slowly than the synchronous child can write.
        proc.stderr.pause();
        clearTimeout(drain);
        drain = setTimeout(resume, 5);
      });
      proc.stderr.pause();
      proc.once("error", error => { clearTimeout(drain); reject(error); });
      proc.once("close", code => {
        clearTimeout(drain);
        resolve({ code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr) });
      });
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function runSplitOutputFixture(closeOuterStdout: boolean) {
  const home = await mkdtemp(join(tmpdir(), "dpf-cli-auth-"));
  const promptFile = join(home, "prompt");
  const continueFile = join(home, "continue");
  try {
    await writeFile(promptFile, "synthetic prompt");
    const child = `
      const fs = require('node:fs');
      // Let the fixture exit normally even if the supervisor requests TERM.
      process.on('SIGTERM', () => {});
      fs.readFileSync(0);
      fs.writeSync(1, Buffer.from([0xe2]));
      const wait = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(continueFile)})) return;
        clearInterval(wait);
        fs.writeSync(1, Buffer.from([0x9c, 0x93, 0x00, 0xff]));
      }, 5);
    `;
    const runner = renderOwnedCliRunner({
      command: process.execPath, args: ["-e", child],
      home, cwd: home, promptFile, timeoutMs: 3000, env: {},
    });
    const outcome = await new Promise<{ code: number | null; stdout: Buffer }>((resolve, reject) => {
      const proc = spawn(process.execPath, ["-e", runner], { stdio: ["ignore", "pipe", "ignore"] });
      const stdout: Buffer[] = [];
      proc.stdout.once("data", () => {
        if (closeOuterStdout) proc.stdout.destroy();
        // Release the second write only after the first byte traversed the supervisor.
        void writeFile(continueFile, "").catch(reject);
      });
      proc.stdout.on("data", chunk => stdout.push(chunk));
      proc.once("error", reject);
      proc.once("close", code => resolve({ code, stdout: Buffer.concat(stdout) }));
    });
    const retained = await readFile(promptFile).then(() => true, () => false);
    return { ...outcome, retained };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

describe("owned CLI lifetime", () => {
  it.skipIf(process.platform === "win32")("isolates concurrent child stderr from a backpressured non-blocking transport", async () => {
    const results = await Promise.all([1, 2, 3].map(id => runBackpressuredFixture(id)));
    expect(results.map(({ code, stdout }) => ({ code, stdout }))).toEqual([1, 2, 3].map(id => ({
      code: 0, stdout: JSON.stringify({ type: "turn.completed", id, summary: "settled ✓" }) + "\n",
    })));
    for (const [index, { stderr }] of results.entries()) {
      expect(stderr.length).toBe(64 * 1024);
      expect(stderr.subarray(0, 3).toString("ascii")).toBe("...");
      expect(stderr.toString()).toMatch(new RegExp(`last diagnostic for run ${index + 1}\\n$`));
    }
  }, 10_000);

  it.skipIf(process.platform === "win32")("preserves a genuine post-start nonzero exit after draining stderr", async () => {
    const result = await runBackpressuredFixture(4, 17);
    expect(result).toMatchObject({ code: 17, stdout: "" });
    expect(result.stderr.toString()).toMatch(/last diagnostic for run 4\n$/);
  });

  it("relays split UTF-8 and binary stdout without re-encoding", async () => {
    const result = await runSplitOutputFixture(false);
    expect(result).toEqual({ code: 0, stdout: Buffer.from([0xe2, 0x9c, 0x93, 0x00, 0xff]), retained: false });
  });

  it.skipIf(process.platform === "win32")("returns a failure and cleans up when the outer stdout closes mid-run", async () => {
    const result = await runSplitOutputFixture(true);
    expect(result).toEqual({ code: 1, stdout: Buffer.from([0xe2]), retained: false });
  });

  it("removes staged credentials when preparation fails before starting a child", async () => {
    const result = await runFixture("fake-preparation", 5000, 1, true);
    expect(result.code).toBe(1);
    expect(result.output).toBe("");
    expect(result.retained).toBe(false);
  });
  it("runs concurrent credentials in private homes and removes each only after settlement", async () => {
    const [a, b] = await Promise.all([runFixture("fake-a", 5000, 40), runFixture("fake-b", 5000, 40)]);
    expect(a.home).not.toBe(b.home);
    expect(a.output).toBe("fake-asettled");
    expect(b.output).toBe("fake-bsettled");
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    expect(a.retained || b.retained).toBe(false);
    expect(a.script).not.toContain("fake-a");
  });
  it("settles a timed-out owned child before removing its credentials", async () => {
    const result = await runFixture("fake-timeout", 50, 2000);
    expect(result.code).toBe(124);
    expect(result.output).not.toContain("settled");
    expect(result.error).toContain("DPF_CLI_TIMEOUT");
    expect(result.retained).toBe(false);
  });
});
