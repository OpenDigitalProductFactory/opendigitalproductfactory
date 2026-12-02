import { getErrorMessage } from "@/lib/shared/get-error-message";
import { lazyChildProcess, lazyFsPromises, lazyOs, lazyUtil } from "@/lib/shared/lazy-node";

const { execFile } = lazyChildProcess();
const { promisify } = lazyUtil();
const execFileAsync = promisify(execFile);
const RECENT_BRANCH_DAYS = 45;

export type WorktreeInfo = {
  path: string;
  headSha: string | null;
  branch: string | null;
};

export type GitDirtySummary = {
  modifiedCount: number;
  untrackedCount: number;
};

export type AdoptableBranchDecision = {
  hasOpenPr: boolean;
  dirtyCount: number;
  aheadCount: number;
  lastCommitAt: Date | null;
  now: Date;
};

export function parseGitStatusPorcelain(output: string): GitDirtySummary {
  let modifiedCount = 0;
  let untrackedCount = 0;

  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (line.startsWith("??")) untrackedCount += 1;
    else modifiedCount += 1;
  }

  return { modifiedCount, untrackedCount };
}

export function parseWorktreeList(output: string): WorktreeInfo[] {
  const records = output
    .split(/\r?\n\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  return records
    .map((record) => {
      const row: WorktreeInfo = { path: "", headSha: null, branch: null };
      for (const line of record.split(/\r?\n/)) {
        if (line.startsWith("worktree ")) row.path = line.slice("worktree ".length).trim();
        if (line.startsWith("HEAD ")) row.headSha = line.slice("HEAD ".length).trim();
        if (line.startsWith("branch refs/heads/")) {
          row.branch = line.slice("branch refs/heads/".length).trim();
        }
      }
      return row;
    })
    .filter((row) => row.path.length > 0);
}

export function parseBranchList(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function parsePrUrlFromText(text: string | null | undefined): string | null {
  const match = text?.match(/https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+/);
  return match?.[0] ?? null;
}

export function shouldSurfaceAdoptableBranch(input: AdoptableBranchDecision): boolean {
  if (input.hasOpenPr) return true;
  if (input.dirtyCount > 0) return true;
  if (input.aheadCount <= 0 || !input.lastCommitAt) return false;

  const ageMs = input.now.getTime() - input.lastCommitAt.getTime();
  return ageMs <= RECENT_BRANCH_DAYS * 24 * 60 * 60 * 1000;
}

export async function scanGitWorktrees(repoRoot: string): Promise<WorktreeInfo[]> {
  const { stdout } = await execFileAsync("git", ["-C", repoRoot, "worktree", "list", "--porcelain"], {
    timeout: 5000,
    windowsHide: true,
  });
  return parseWorktreeList(stdout);
}

export async function listLocalBranches(repoRoot: string): Promise<Set<string>> {
  const { stdout } = await execFileAsync("git", ["-C", repoRoot, "branch", "--format=%(refname:short)"], {
    timeout: 5000,
    windowsHide: true,
  });
  return new Set(parseBranchList(stdout));
}

export async function getWorktreeDirtySummary(worktreePath: string): Promise<GitDirtySummary> {
  const { stdout } = await execFileAsync("git", ["-C", worktreePath, "status", "--porcelain"], {
    timeout: 5000,
    windowsHide: true,
  });
  return parseGitStatusPorcelain(stdout);
}

/**
 * `git -C <root>` with a trust exception for exactly that root (BI-DC2758DE).
 *
 * The merge signal probes the portal's workspace clone, which a different uid
 * owns (the portal runs as root; /sandbox-workspace belongs to uid 1000). Git
 * refuses every command in such a repository as "dubious ownership", so the
 * probe could never answer and every merged item stayed unclosable. The code
 * graph already reads the same clone this way (code-graph/git-snapshot.ts): one
 * `-c safe.directory=<root>` per invocation, never a global or `*` exception.
 */
export function trustedGitArgs(repoRoot: string, args: readonly string[]): string[] {
  return ["-c", `safe.directory=${repoRoot}`, "-C", repoRoot, ...args];
}

export type TrunkRefreshResult =
  | { status: "refreshed" }
  | { status: "failed"; error: string };

/** The merge mirror uses only its own Git config, with no inherited auth prompts. */
export function anonymousTrunkGitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of ["GIT_ASKPASS", "SSH_ASKPASS", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_SSL_NO_VERIFY"]) {
    delete env[key];
  }
  return {
    ...env,
    HOME: lazyOs().tmpdir(),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_TERMINAL_PROMPT: "0",
  };
}

/**
 * Bring `origin/main` in a local clone up to date (BI-DC2758DE, founder decision
 * on DI-B26D16D64C62: a scheduled refresh plus one before completion).
 *
 * The portal's workspace clone is fetched only when Build Studio starts a build,
 * so it drifts hours or days behind. Every reader of it then sees an old trunk:
 * the merge signal reports merged work as not merged, reviewers cannot read
 * recent artifacts (BI-B61B4FF3), and the code graph indexes an old main.
 *
 * Only the trunk ref moves: no checkout, no working-tree change, no tags. The
 * fetch runs as the clone's OWNER. The portal runs as root and the clone belongs
 * to uid 1000, so a root fetch would leave root-owned objects that Build Studio's
 * own git could no longer write next to. Best-effort and bounded: it never
 * throws, and a failure leaves the trunk exactly as it was.
 */
export async function refreshTrunkRef(
  repoRoot: string,
  options: { timeoutMs?: number; remote?: string; branch?: string; anonymousHttps?: boolean } = {},
): Promise<TrunkRefreshResult> {
  const remote = options.remote ?? "origin";
  const branch = options.branch ?? "main";
  try {
    const owner = await lazyFsPromises().stat(repoRoot);
    const runningAsRoot = typeof process.getuid === "function" && process.getuid() === 0;
    const asOwner = runningAsRoot && owner.uid !== 0 ? { uid: owner.uid, gid: owner.gid } : {};
    await execFileAsync(
      "git",
      trustedGitArgs(repoRoot, [
        ...(options.anonymousHttps ? [
          "-c", "credential.helper=", "-c", "core.askPass=", "-c", "http.extraHeader=",
          "-c", "http.followRedirects=false", "-c", "http.sslVerify=true",
          "-c", "protocol.allow=never", "-c", "protocol.https.allow=always",
        ] : []),
        "fetch", "--quiet", "--no-tags", "--no-write-fetch-head",
        remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`,
      ]),
      {
        timeout: options.timeoutMs ?? 30_000,
        windowsHide: true,
        ...asOwner,
        // The owner cannot read root's HOME, and git fails on an unreadable
        // global config. A scratch HOME keeps the fetch independent of both.
        env: options.anonymousHttps ? anonymousTrunkGitEnvironment()
          : { ...process.env, HOME: lazyOs().tmpdir(), GIT_TERMINAL_PROMPT: "0" },
      },
    );
    return { status: "refreshed" };
  } catch (error) {
    if (options.anonymousHttps) return { status: "failed", error: "Anonymous HTTPS trunk fetch failed." };
    const stderr = (error as { stderr?: unknown } | null)?.stderr;
    const message = typeof stderr === "string" && stderr.trim()
      ? stderr.trim()
      : getErrorMessage(error);
    return { status: "failed", error: message.slice(0, 500) };
  }
}

/**
 * True when the trunk ref (default `origin/main`) resolves in this local repo —
 * i.e. reachability checks here are meaningful. False when there is no local git
 * repo, no fetched trunk, or git is unavailable (the portal-runtime case), so a
 * caller can skip a whole batch of {@link isReachableFromTrunk} calls rather than
 * fan out hundreds of failing spawns.
 */
export async function trunkRefExists(repoRoot: string, trunkRef = "origin/main"): Promise<boolean> {
  try {
    await execFileAsync("git", trustedGitArgs(repoRoot, ["rev-parse", "--verify", "--quiet", `${trunkRef}^{commit}`]), {
      timeout: 5000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * When the trunk ref's tip commit was authored, or null when it cannot be read.
 *
 * A reachability check is only as current as the trunk it is measured against.
 * Reachability is monotone — once a commit is an ancestor it stays one — so a
 * POSITIVE answer from a stale trunk is still true. A NEGATIVE is not: a trunk
 * that has not been fetched since before the merge will report perfectly
 * confidently that merged work never landed. Callers use this to decide whether
 * a negative is a measurement or just an old ref (BI-043946C5).
 */
export async function trunkRefCommittedAt(repoRoot: string, trunkRef = "origin/main"): Promise<Date | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      trustedGitArgs(repoRoot, ["log", "-1", "--format=%cI", trunkRef]),
      { timeout: 5000, windowsHide: true },
    );
    const parsed = new Date(stdout.trim());
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  } catch {
    return null;
  }
}

/**
 * True when `headSha` is an ancestor of the trunk (`git merge-base --is-ancestor`
 * exits 0) — i.e. the branch's work has landed and the room is DELIVERED. This is
 * the workroom-closeout "done" signal, computed PROCEDURALLY from the LOCAL repo:
 * no GitHub PR API, no LLM, and it still answers when the network / external
 * providers are down. Returns null when it cannot decide (missing sha, sha not
 * fetched locally, or git error) so the caller withholds the delivered verdict
 * rather than guessing. Reads objects only — never touches a worktree.
 */
/**
 * True when the trunk carries the squash/merge commit of pull request
 * `prNumber` — the subject GitHub writes is "<title> (#N)". This is the
 * delivery signal for work that landed WITHOUT a Workroom recording its head
 * (BI-AFE8BB73, design §4 "delivery evidence is the trunk, not a manifest"):
 * the item's linked PR, resolved procedurally from the local clone, no API.
 * `null` when git cannot answer (no clone, no trunk), never a false "merged".
 */
export async function trunkHasMergedPullRequest(
  repoRoot: string,
  prNumber: number | null | undefined,
  trunkRef = "origin/main",
): Promise<boolean | null> {
  if (!prNumber || !Number.isInteger(prNumber) || prNumber <= 0) return null;
  try {
    const { stdout } = await execFileAsync(
      "git",
      trustedGitArgs(repoRoot, ["log", trunkRef, "--fixed-strings", `--grep=(#${prNumber})`, "-1", "--format=%H"]),
      { timeout: 5000, windowsHide: true },
    );
    return stdout.trim().length > 0;
  } catch {
    return null;
  }
}

export async function isReachableFromTrunk(
  repoRoot: string,
  headSha: string | null | undefined,
  trunkRef = "origin/main",
): Promise<boolean | null> {
  if (!headSha) return null;
  try {
    await execFileAsync(
      "git",
      trustedGitArgs(repoRoot, ["merge-base", "--is-ancestor", headSha, trunkRef]),
      { timeout: 5000, windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" } },
    );
    return true; // exit 0 → headSha is reachable from trunk (merged)
  } catch (err) {
    // exit 1 → definitively NOT an ancestor (unmerged). Any other failure
    // (unknown sha, bad ref, git missing) → indeterminate, withhold judgment.
    const code = (err as { code?: number } | null)?.code;
    if (code === 1) return false;
    return null;
  }
}
