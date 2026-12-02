/**
 * BI-D2DFD4B9 — the receiving side of the landing tool's framing rule.
 *
 * `pnpm land` refuses a declared `Prevents BI-x` when a commit body in the PR
 * (or a subject, the planned message or the PR title) contains NUL, U+001E or U+001F, because this reader (readTrunkCommits, through
 * readTrunkPullRequestCommit) frames git's output with those characters. These
 * tests run the REAL reader against REAL commits to show the hazard is real: the
 * exact `Prevents` line the completion gate looks for is read whole from a clean
 * body and is lost when the body carries a separator, including one inside a rendered
 * squash-bullet subject ("* subject" lines are part of the body the server reads). If the reader is ever
 * reframed to be NUL-safe, the three "lost" cases (U+001E, U+001F and a separator in a squash-bullet subject) will go red and the landing
 * tool's refusal (scripts/lib/prevention-declaration.mjs) can be relaxed with them.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readTrunkPullRequestCommit } from "./merge-delivery-signal";

const execFileAsync = promisify(execFile);
const LINE = "Prevents BI-8FA70D85";

async function git(root: string, args: string[]) {
  return execFileAsync("git", ["-C", root, ...args], { windowsHide: true });
}

/** Commit with an exact message (including control characters) through a file. */
async function commit(root: string, message: string): Promise<void> {
  const file = path.join(root, ".msg");
  await writeFile(file, message);
  await git(root, ["add", "-A", "--", ".", ":!.msg"]);
  await git(root, ["commit", "-q", "--allow-empty", "-F", file]);
}

const hasExactLine = (body: string) => body.split(/\r?\n/).some((line) => line.trim() === LINE);

describe("the squash body the completion gate reads (BI-D2DFD4B9)", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "dpf-prevents-body-"));
    await git(root, ["init", "-q", "--initial-branch=main"]);
    await git(root, ["config", "user.email", "test@example.invalid"]);
    await git(root, ["config", "user.name", "Test"]);
    await git(root, ["config", "commit.gpgsign", "false"]);
    await git(root, ["config", "core.hooksPath", "/dev/null"]);
    await commit(root, "chore: base (#700)");
    await commit(root, `fix(x): clean body (#701)\n\n* fix: guard\n\nBacklog: BI-8FA70D85\n${LINE}\n`);
    await commit(root, `fix(x): record separator (#702)\n\nnoise\x1e\n${LINE}\n`);
    await commit(root, `fix(x): field separator (#703)\n\nnoise\x1f\n${LINE}\n`);
    await commit(root, `fix(x): ${LINE} (#704)\n`);
    // A squash body carries every branch commit subject as a "* " bullet: a separator in one of those
    // rendered subjects sits in the body the server reads, ahead of the declaration.
    await commit(root, `fix(x): bullet subject (#705)\n\n* fix: guard\x1e the mirror\n\n* test: pin it\n\nBacklog: BI-8FA70D85\n${LINE}\n`);
    const tip = (await git(root, ["rev-parse", "HEAD"])).stdout.trim();
    await git(root, ["update-ref", "refs/remotes/origin/main", tip]);
  }, 60_000);

  afterAll(async () => { await rm(root, { recursive: true, force: true }).catch(() => {}); });

  const read = async (pr: number) => {
    const commit = await readTrunkPullRequestCommit(root, pr);
    expect(commit).toBeTruthy();
    return commit as { subject: string; body: string };
  };

  it("reads the exact Prevents line from a clean body", async () => {
    expect(hasExactLine((await read(701)).body)).toBe(true);
  });

  it("loses the line when the body carries U+001E, the record separator", async () => {
    expect(hasExactLine((await read(702)).body)).toBe(false);
  });

  it("loses the line when the body carries U+001F, the field separator", async () => {
    expect(hasExactLine((await read(703)).body)).toBe(false);
  });

  it("loses the line when a rendered squash-bullet subject carries a separator", async () => {
    const found = await read(705);
    expect(found.body).toContain("* fix: guard");
    expect(hasExactLine(found.body)).toBe(false);
  });

  it("does not read a subject-only declaration as a body line", async () => {
    const found = await read(704);
    expect(found.subject).toContain(LINE);
    expect(hasExactLine(found.body)).toBe(false);
  });
});
