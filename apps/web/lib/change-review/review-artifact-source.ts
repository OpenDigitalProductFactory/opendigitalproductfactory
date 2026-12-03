import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashReviewDiff, reviewDiffArgs, REVIEW_DIFF_FLAGS } from "../../../../scripts/lib/semantic-review-gate.mjs";
import { CANONICAL_UPSTREAM_OWNER, CANONICAL_UPSTREAM_REPO } from "@/lib/build/contribution-egress";
import { ok, type ActionSuccess } from "@/lib/shared/action-result";

/**
 * Read a review artifact from the install's own source checkout (BI-FC2AF393).
 *
 * `review_semantic_change` needs the exact committed full-index binary diff.
 * Requiring the caller to paste it blocked in-limit PRs whose diff a client
 * cannot carry in one turn (#6845, 147 KB; #6849, 132 KB), and every
 * republish repeated the paste. Given the range, the server reads the same
 * bytes from a source root that holds both commits and checks them against the
 * caller's trees and digest before anything is reviewed. Artifacts over the
 * packet budget stay with BI-8FFEA2AA's reference representation.
 */
export type ReviewArtifactSource = { baseSha: string; headSha: string };

export type ReviewArtifactRead =
  | ActionSuccess<{ artifact: string; root: string }>
  | { ok: false; code: ReviewArtifactRefusal; message: string; serverDigest?: string };

export type ReviewArtifactRefusal =
  | "review-source-commit-unavailable" | "review-source-tree-mismatch" | "review-artifact-digest-mismatch"
  | "review-artifact-too-large" | "review-artifact-not-utf8";

/** Leaves room for the rest of the 2 MiB request packet. */
export const REVIEW_ARTIFACT_SOURCE_MAX_BYTES = 1_800_000;

const SHA = /^[a-f0-9]{40}$/;

export function parseReviewArtifactSource(value: unknown): ReviewArtifactSource | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  if (Object.keys(entry).some((key) => key !== "baseSha" && key !== "headSha")) return null;
  const { baseSha, headSha } = entry;
  return typeof baseSha === "string" && typeof headSha === "string" && SHA.test(baseSha) && SHA.test(headSha)
    && baseSha !== headSha ? { baseSha, headSha } : null;
}

type GitRunner = (root: string, args: string[], maxBuffer: number, isolated?: boolean) => Promise<Buffer>;

async function runGit(root: string, args: string[], maxBuffer: number, isolated = false): Promise<Buffer> {
  const [{ execFile }, { promisify }, { anonymousTrunkGitEnvironment, trustedGitArgs }] = await Promise.all([
    import("node:child_process"), import("node:util"), import("@/lib/work-capsules/git-scanner")]);
  const env = isolated ? anonymousTrunkGitEnvironment() : { ...process.env };
  if (isolated) {
    // No inherited Git directory, object store, config injection, or credentials.
    const kept = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_ALLOW_PROTOCOL", "GIT_TERMINAL_PROMPT"]);
    for (const key of Object.keys(env)) if (key.startsWith("GIT_") && !kept.has(key)) delete env[key];
  }
  if (isolated || args[0] === "rev-parse") env.GIT_NO_LAZY_FETCH = "1";
  const { stdout } = await promisify(execFile)("git", trustedGitArgs(root, args),
    { env, encoding: "buffer", maxBuffer, timeout: 30_000, windowsHide: true });
  return stdout as Buffer;
}

async function sourceRoots(): Promise<string[]> {
  const { repositoryReadRoots } = await import("@/lib/backlog/initiative-readiness/merge-delivery-signal");
  return repositoryReadRoots();
}

async function commitTree(git: GitRunner, root: string, sha: string): Promise<string | null> {
  try { return (await git(root, ["rev-parse", "--verify", "--quiet", `${sha}^{tree}`], 4096)).toString("utf8").trim() || null; }
  catch { return null; }
}

/**
 * The tree of a commit, read from this install's own source checkout, or null
 * when no checkout holds it (BI-7430A9CC). Evidence is bound to bytes: a head
 * rebuilt with the same tree is the same change, whatever its commit id.
 */
export async function readCommitTree(sha: string, options: { roots?: readonly string[]; git?: GitRunner } = {}): Promise<string | null> {
  if (!SHA.test(sha)) return null;
  const git = options.git ?? runGit;
  for (const root of options.roots ?? await sourceRoots()) {
    const tree = await commitTree(git, root, sha);
    if (tree) return tree;
  }
  return null;
}

type ReviewSourceReadInput = {
  source: ReviewArtifactSource;
  baseTreeHash: string;
  headTreeHash: string;
  diffDigest: string;
  /** Optional server-owned Workroom binding. Never copied from tool input. */
  publishedPullRequest?: { repositoryFullName: string; number: number };
  roots?: readonly string[];
  maxBytes?: number;
  git?: GitRunner;
};

export async function readReviewArtifactFromSource(input: ReviewSourceReadInput): Promise<ReviewArtifactRead> {
  const git = input.git ?? runGit;
  const maxBytes = input.maxBytes ?? REVIEW_ARTIFACT_SOURCE_MAX_BYTES;
  for (const root of input.roots ?? await sourceRoots()) {
    const read = await readRange(root, git, input, maxBytes);
    if (read) return read;
  }
  const hydrated = await readPublishedPullRequest(git, input, maxBytes);
  if (hydrated) return hydrated;
  return { ok: false, code: "review-source-commit-unavailable",
    message: "This install could not read both exact commits. Supply the exact committed diff as artifact, or re-sync the Workroom if its recorded PR or head has changed." };
}

async function readRange(root: string, git: GitRunner, input: ReviewSourceReadInput, maxBytes: number,
  prepareDiff?: () => Promise<void>): Promise<ReviewArtifactRead | null> {
  const { baseSha, headSha } = input.source;
  const [baseTree, headTree] = await Promise.all([commitTree(git, root, baseSha), commitTree(git, root, headSha)]);
  if (!baseTree || !headTree) return null;
  if (baseTree !== input.baseTreeHash || headTree !== input.headTreeHash) {
    return { ok: false, code: "review-source-tree-mismatch",
      message: `The commits' trees (base ${baseTree}, head ${headTree}) do not match baseTreeHash/headTreeHash; nothing was reviewed.` };
  }
  await prepareDiff?.();
  let bytes: Buffer;
  try {
    bytes = await git(root, reviewDiffArgs(baseSha, headSha), maxBytes + 1);
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return tooLarge(maxBytes);
    throw error;
  }
  if (bytes.length > maxBytes) return tooLarge(maxBytes);
  const artifact = bytes.toString("utf8");
  if (!Buffer.from(artifact, "utf8").equals(bytes)) {
    return { ok: false, code: "review-artifact-not-utf8",
      message: "The diff is not valid UTF-8 text, so it cannot be carried in a review request; nothing was reviewed." };
  }
  const serverDigest = hashReviewDiff(bytes);
  if (serverDigest !== input.diffDigest) {
    return { ok: false, code: "review-artifact-digest-mismatch", serverDigest,
      message: `The diff read from source has sha256 ${serverDigest}, not the supplied diffDigest; nothing was reviewed. Recompute the digest with git diff ${REVIEW_DIFF_FLAGS.join(" ")} <base> <head>.` };
  }
  return ok({ artifact, root });
}

const PUBLISHED_REPO = `${CANONICAL_UPSTREAM_OWNER}/${CANONICAL_UPSTREAM_REPO}`;
const PUBLISHED_REMOTE = `https://github.com/${PUBLISHED_REPO}.git`;
const PR_TIP = "refs/dpf-review/head";
const FETCH = [
  "-c", "credential.helper=", "-c", "core.askPass=", "-c", "http.extraHeader=",
  "-c", "http.followRedirects=false", "-c", "http.sslVerify=true",
  "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--no-auto-maintenance",
];
const PR_HISTORY_DEPTH = 32;
const MAX_CHANGED_BLOBS = 512;

/** Acquire only a public PR's bounded history and the verified range's changed blobs.
 * No requested commit SHA goes to GitHub. The fetched ref must match the room's
 * head; the base must already be in the fetched history and both trees must match.
 */
async function readPublishedPullRequest(git: GitRunner, input: ReviewSourceReadInput, maxBytes: number) {
  const pr = input.publishedPullRequest;
  if (!pr || pr.repositoryFullName.toLowerCase() !== PUBLISHED_REPO.toLowerCase()
    || !Number.isSafeInteger(pr.number) || pr.number <= 0
    || !parseReviewArtifactSource(input.source)) return null;

  let root: string | undefined;
  try {
    const scratch = root = await mkdtemp(join(tmpdir(), "dpf-review-pr-"));
    const isolated: GitRunner = (dir, args, cap) => git(dir, args, cap, true);
    const call = (args: string[], cap = 4096) => isolated(scratch, args, cap);
    await call(["init", "--quiet", "--bare", "--template="]);
    await call([...FETCH, `--depth=${PR_HISTORY_DEPTH}`, "--filter=blob:none",
      PUBLISHED_REMOTE, `refs/pull/${pr.number}/head:${PR_TIP}`]);
    const tip = (await call(["rev-parse", "--verify", `${PR_TIP}^{commit}`])).toString("utf8").trim();
    if (tip !== input.source.headSha) return null;

    return await readRange(scratch, isolated, input, maxBytes, async () => {
      const { baseSha, headSha } = input.source;
      const raw = await call(["diff-tree", "-r", "--no-commit-id", "--no-renames", "--no-abbrev", "--raw", "-z",
        baseSha, headSha, "--"], 256_000);
      const records = raw.toString("utf8").split("\0");
      const blobs = new Set<string>();
      for (let i = 0; i < records.length - 1; i += 2) {
        const record = /^:([0-7]{6}) ([0-7]{6}) ([a-f0-9]{40}) ([a-f0-9]{40}) [A-Z]$/.exec(records[i]!);
        if (!record || !records[i + 1]) throw new Error("Unexpected raw Git diff record");
        for (const [mode, oid] of [[record[1]!, record[3]!], [record[2]!, record[4]!]]) {
          if (mode === "100644" || mode === "100755" || mode === "120000") blobs.add(oid);
        }
      }
      if (blobs.size > MAX_CHANGED_BLOBS) throw new Error("Published review blob limit exceeded");
      if (blobs.size) {
        // A blob-only fetch in a fresh store negotiates no partial commit
        // graph. Join the two scratch stores for the final read, after fetch.
        const content = join(scratch, "blobs");
        await mkdir(content);
        await isolated(content, ["init", "--quiet", "--bare", "--template="], 4096);
        await isolated(content, [...FETCH, PUBLISHED_REMOTE, ...blobs], 4096);
        await writeFile(join(scratch, "objects", "info", "alternates"), "../blobs/objects\n");
      }
    });
  } catch {
    console.warn("[review-artifact-source] Could not hydrate the bounded public PR range", { pullRequestNumber: pr.number });
    return null;
  } finally {
    if (root) await rm(root, { force: true, recursive: true }).catch(() => {
      console.warn("[review-artifact-source] Could not remove a review scratch directory", { pullRequestNumber: pr.number });
    });
  }
}

function tooLarge(maxBytes: number): ReviewArtifactRead {
  return { ok: false, code: "review-artifact-too-large",
    message: `The diff exceeds the ${maxBytes}-byte review budget; large artifacts need the reference representation tracked in BI-8FFEA2AA.` };
}
