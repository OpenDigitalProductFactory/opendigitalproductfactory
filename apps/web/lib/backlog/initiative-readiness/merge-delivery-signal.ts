// The merge-through-gates signal (EP-4614F35E): did this item's change land on
// the trunk through CI + the merge queue? Extracted from
// backlog-terminal-transition.ts (BI-B04A0203) when the signal learned to read
// the PR the platform itself recorded as delivering the item.

import { execFile } from "node:child_process";
import { mkdir, rmdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

import { prisma } from "@dpf/db";

import { extractDeliveredBacklogItemIds, isDocPullRequest, PR_SUBMIT_ACTUATOR } from "@/lib/backlog/pr-submit-awaiting-acceptance";
import { readImplementationChange, requiresImplementationChange } from "@/lib/backlog/implementation-change";
import { CANONICAL_UPSTREAM_OWNER, CANONICAL_UPSTREAM_REPO } from "@/lib/build/contribution-egress";
import { anonymousTrunkGitEnvironment, isReachableFromTrunk, refreshTrunkRef, trunkHasMergedPullRequest, trunkRefCommittedAt, trunkRefExists, trustedGitArgs, type TrunkRefreshResult } from "@/lib/work-capsules/git-scanner";

const execFileAsync = promisify(execFile);

/**
 * BI-B04A0203 (EP-4614F35E): a PR merged THROUGH the code gates — CI + the merge
 * queue — is the strongest possible delivery evidence. Branch protection means it
 * could not have reached the trunk without passing them, so a direct-merge item
 * whose branch landed does not need a hand-built delivery manifest. Detect it
 * PROCEDURALLY and LOCALLY: the item's Workroom head SHA reachable from origin/main
 * == merged, reusing the room-closeout reachability helper — no GitHub API, no LLM.
 *
 * BI-043946C5: this used to answer `boolean`, and every infrastructure failure —
 * no candidate root is a git repository, the trunk ref does not resolve, the head
 * was never fetched locally — collapsed into `false`, which the caller could not
 * tell apart from a genuine "this never merged". Measured on a live install: the
 * probe's first root `/host-dpf` is the INSTALLED runtime directory, not a source
 * checkout, so `trunkRefExists` was false for every root and the signal was
 * unconditionally and silently false. Two capabilities were dead as a result —
 * merge-as-delivery-evidence (BI-B04A0203) and direct-merge recognition
 * (EP-4614F35E) — with nothing anywhere saying so.
 *
 * So the signal is now three-valued. `not-merged` is a MEASUREMENT: some root
 * answered and said no. `signal-unavailable` means nothing could answer, and the
 * caller must say that out loud rather than report it as a negative.
 */
export type MergeDeliverySignal = "merged" | "not-merged" | "signal-unavailable";

export type ResolveMergeDelivery = (args: {
  itemRowId: string;
  itemId: string;
  /** Lets an attested doc PR count only for a doc item (BI-A0020FAC). */
  workType?: string | null;
}) => Promise<MergeDeliverySignal>;

/** Local checkouts for exact source artifacts and *served* deployment SHAs.
 * These can hold unmerged/private commits that must not enter the trunk mirror.
 * They are not refresh targets or sources of the merge-through-gates signal.
 */
export function repositoryReadRoots(): string[] {
  const roots = [
    process.env.DPF_REPO_ROOT,
    process.env.DPF_HOST_SOURCE_ROOT,
    process.env.PROJECT_ROOT,
    "/host-dpf",
    process.cwd(),
  ];
  return [...new Set(roots.filter((root): root is string => Boolean(root)))];
}

function configuredMergeSignalRoots(): string[] {
  const root = process.env.DPF_MERGE_SIGNAL_ROOT?.trim();
  return root ? [root] : [];
}

const DEFAULT_MERGE_SIGNAL_REMOTE = `https://github.com/${CANONICAL_UPSTREAM_OWNER}/${CANONICAL_UPSTREAM_REPO}.git`;

export type MergeSignalConfigDb = {
  platformDevConfig?: {
    findUnique(args: { where: { id: string }; select: { upstreamRemoteUrl: true } }): Promise<{ upstreamRemoteUrl: string | null } | null>;
  };
};

type MergeSignalReadFailure = "mirror-not-configured" | "mirror-unavailable"
  | "mirror-repository-mismatch" | "mirror-remote-unsupported";

type MergeSignalMirror =
  | { kind: "mirror"; root: string }
  | { kind: "signal-unavailable"; reason: MergeSignalReadFailure };

function repositoryIdentity(url: string): string {
  const trimmed = url.trim();
  // The managed-repository writer stores GitHub HTTPS URLs with .git. Treat
  // equivalent GitHub spelling as the same repository, but do not partially
  // parse arbitrary hosts, paths, query strings, or authenticated remotes.
  const github = /^https:\/\/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(trimmed);
  return github ? `github:${github[1]?.toLowerCase()}` : trimmed;
}

function isAnonymousHttpsRemote(value: string): boolean {
  // Reject embedded user info, tokens in a query/fragment, and alternate Git
  // transports before writing a URL to disk or passing it to a Git child.
  if (!/^https:\/\/[^/@?#\s\\]+\/[^?#\s\\]+$/i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

type MirrorGit = (args: string[]) => Promise<{ stdout: string }>;

async function readLocalMirrorOrigin(git: MirrorGit): Promise<string | null> {
  try {
    return (await git(["config", "--local", "--get-all", "remote.origin.url"])).stdout.trim();
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return null;
    throw error;
  }
}

async function bindEmptyMirrorOrigin(git: MirrorGit, root: string, url: string): Promise<void> {
  // Serialize the first writer across portal processes. After an origin is
  // set it is immutable here, including when a first fetch failed.
  const lock = join(root, ".dpf-origin-binding");
  await mkdir(lock);
  try {
    if (await readLocalMirrorOrigin(git) !== null) return;
    const refs = await git(["for-each-ref", "--count=1", "--format=%(refname)"]);
    if (refs.stdout.trim()) return;
    await git(["symbolic-ref", "--quiet", "HEAD"]); // Refuse a detached head too.
    await git(["config", "--local", "remote.origin.promisor", "true"]);
    await git(["config", "--local", "remote.origin.partialclonefilter", "blob:none"]);
    await git(["config", "--local", "--add", "remote.origin.url", url]);
  } finally {
    await rmdir(lock);
  }
}

async function readMergeSignalMirror(
  roots: readonly string[], db: MergeSignalConfigDb, bindEmpty = false,
): Promise<MergeSignalMirror> {
  if (roots.length === 0) return { kind: "signal-unavailable", reason: "mirror-not-configured" };
  const root = roots[0];
  // git -C alone would still honor a process-level Git directory override.
  // Refuse those overrides so validation, fetch and subsequent reads agree.
  const redirectsGit = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"].some((key) => process.env[key] !== undefined);
  if (roots.length === 1 && root && isAbsolute(root) && !redirectsGit) {
    try {
      // Check the directory itself, never a checkout found by upward Git
      // discovery. A host checkout, its .git directory, and linked worktrees
      // are not bare mirrors. No trunk ref is required on first refresh.
      const { stdout } = await execFileAsync("git", trustedGitArgs(root, [
        "--git-dir=.", "rev-parse", "--is-bare-repository", "--is-shallow-repository",
      ]), { timeout: 5000, windowsHide: true });
      if (stdout.trim().split(/\s+/).join(" ") !== "true false" || !db.platformDevConfig) {
        return { kind: "signal-unavailable", reason: "mirror-unavailable" };
      }
      const cfg = await db.platformDevConfig.findUnique({
        where: { id: "singleton" }, select: { upstreamRemoteUrl: true },
      });
      const url = (cfg?.upstreamRemoteUrl ?? DEFAULT_MERGE_SIGNAL_REMOTE).trim();
      if (!isAnonymousHttpsRemote(url)) return { kind: "signal-unavailable", reason: "mirror-remote-unsupported" };
      const git: MirrorGit = (args) => execFileAsync("git", trustedGitArgs(root, ["--git-dir=.", ...args]), {
        timeout: 5000, windowsHide: true, env: anonymousTrunkGitEnvironment(),
      });
      let configured = await readLocalMirrorOrigin(git);
      if (configured === null && bindEmpty) {
        await bindEmptyMirrorOrigin(git, root, url);
        configured = await readLocalMirrorOrigin(git);
      }
      if (configured === null) return { kind: "signal-unavailable", reason: "mirror-unavailable" };
      const effective = (await git(["remote", "get-url", "--all", "origin"])).stdout.trim();
      // An old ref cannot prove delivery merely because a Git rewrite points
      // its remote at the right repo now. Require both origins to agree.
      const origins = [configured, effective];
      if (origins.some((origin) => /[\r\n]/.test(origin))) {
        return { kind: "signal-unavailable", reason: "mirror-repository-mismatch" };
      }
      if (!origins.every(isAnonymousHttpsRemote)) return { kind: "signal-unavailable", reason: "mirror-remote-unsupported" };
      const expected = repositoryIdentity(url);
      return origins.every((origin) => repositoryIdentity(origin) === expected)
        ? { kind: "mirror", root }
        : { kind: "signal-unavailable", reason: "mirror-repository-mismatch" };
    } catch { /* Missing mount, invalid repository, or Git unavailable. */ }
  }
  return { kind: "signal-unavailable", reason: "mirror-unavailable" };
}

/** The only product-configured root from which to read trunk delivery. */
export async function mergeSignalRoots(db: MergeSignalConfigDb = prisma): Promise<string[]> {
  const mirror = await readMergeSignalMirror(configuredMergeSignalRoots(), db);
  return mirror.kind === "mirror" ? [mirror.root] : [];
}

export type MergeSignalRefreshResult =
  | { kind: "refreshed"; root: string }
  | Exclude<MergeSignalMirror, { kind: "mirror" }>
  | { kind: "signal-unavailable"; reason: "refresh-failed" };

/** Refresh the product's mirror before the completion transaction opens.
 * Do not fetch into any of the source, Build Studio, or current-directory roots.
 */
export async function refreshMergeSignalTrunk(
  roots: readonly string[] = configuredMergeSignalRoots(),
  refresh: (root: string) => Promise<TrunkRefreshResult> = (root) => refreshTrunkRef(root, { timeoutMs: 15_000, anonymousHttps: true }),
  db: MergeSignalConfigDb = prisma,
): Promise<MergeSignalRefreshResult> {
  const mirror = await readMergeSignalMirror(roots, db, true);
  if (mirror.kind !== "mirror") return mirror;
  const result = await refresh(mirror.root);
  return result.status === "refreshed"
    ? { kind: "refreshed", root: mirror.root }
    : { kind: "signal-unavailable", reason: "refresh-failed" };
}

/**
 * How stale a trunk ref may be before a NEGATIVE reachability answer stops
 * counting as a measurement. Positives are unaffected: reachability is monotone,
 * so a stale trunk can only ever miss a merge, never invent one.
 *
 * A refresh can fail or not have run yet. Keep reads local and distinguish
 * an old negative from a measurement against a current trunk (BI-043946C5).
 */
const TRUNK_FRESHNESS_WINDOW_MS = (() => {
  const raw = Number(process.env.DPF_MERGE_SIGNAL_MAX_TRUNK_AGE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 24 * 60 * 60 * 1000;
})();

/**
 * The operator-facing sentence for an unavailable merge signal. It names the
 * measurement (nothing could answer), never a verdict, and the one lever that
 * changes it. Surfaced through `requirementReasons`, which `requirementNextAction`
 * puts at the FRONT of the next action.
 */
export type MergeSignalRefreshFailure = Extract<MergeSignalRefreshResult, { kind: "signal-unavailable" }>["reason"];

export function mergeSignalUnavailableReason(reason?: MergeSignalRefreshFailure): string {
  const guide = "See docs/operations/disaster-recovery.md#merge-read-mirror-recovery.";
  const recovery: Record<MergeSignalRefreshFailure, string> = {
    "mirror-not-configured": "The dedicated DPF_MERGE_SIGNAL_ROOT mirror is not configured.",
    "mirror-unavailable": "Check that DPF_MERGE_SIGNAL_ROOT is a readable, dedicated bare mirror with a current origin/main.",
    "mirror-repository-mismatch": `The mirror does not match the managed repository. Replace only the merge-read volume and let the next refresh bind it to the configured trunk. ${guide}`,
    "mirror-remote-unsupported": "The merge-read mirror requires an HTTPS repository URL without embedded credentials, query strings, or fragments.",
    "refresh-failed": `The mirror could not fetch the configured trunk anonymously. Private repositories cannot refresh through this signal. ${guide}`,
  };
  return "The merge-through-gates signal could not run on this runtime, so whether this work "
    + 'landed on the trunk is UNKNOWN here, not answered "no". '
    + (reason ? `${recovery[reason]} (${reason})` : "Check that DPF_MERGE_SIGNAL_ROOT is a dedicated mirror of the managed repository with a current origin/main.");
}

/** Pull-request numbers named by an item's evidence links (`.../pull/123`). */
export function pullRequestNumbersFromActivities(
  activities: readonly { kind: string; payload: unknown }[],
): number[] {
  const numbers = new Set<number>();
  for (const activity of activities) {
    if (activity.kind !== "evidence") continue;
    const url = (activity.payload as { url?: unknown } | null)?.url;
    const match = typeof url === "string" ? url.match(/\/pull\/(\d+)(?:[/?#]|$)/) : null;
    if (match) numbers.add(Number(match[1]));
  }
  return [...numbers];
}

/**
 * Delivery evidence is the trunk (BI-AFE8BB73, design §4). For a feature,
 * bug, or refactor, reachability must prove an implementation change: the
 * immutable Workroom range for direct work, or the squash diff for PR work.
 * The manifest path stays as the fallback the caller already has.
 */
/**
 * The git half of the merge signal, with no database and no ambient
 * configuration: given the branch identities to look for and the roots to look
 * in, decide whether the work landed.
 *
 * Split out so it can be driven against REAL repositories in a test
 * (BI-043946C5). The defect this function now encodes lived precisely in the
 * boundary between this module and git, and every existing test stubbed the
 * whole resolver, so the suite stayed green while the shipped code could not
 * answer at all on a live install.
 */
export async function resolveMergeSignalFromRefs(input: {
  heads: readonly string[];
  /** Immutable Workroom ranges for heads not bound to a PR. */
  headRanges?: readonly { headSha: string; baseSha: string }[];
  pullRequests: readonly number[];
  /**
   * PRs the server-side PR-submit actuator recorded as delivering the item
   * (BI-B04A0203). Unlike `pullRequests`, these are re-checked against the
   * squash commit on the trunk: it must deliver `item` under the actuator's
   * current rule and must not have been reverted. Read only with `item`.
   */
  attestedPullRequests?: readonly number[];
  item?: { itemId: string; workType: string | null };
  /**
   * The item's latest move back into the coding pool (BI-D9DC902E). A trunk
   * commit from before it cannot close the reopened work. Read only with `item`.
   */
  deliveredAfter?: Date | null;
  roots: readonly string[];
  /** Injectable for tests; defaults to the real clock. */
  now?: Date;
  /** Injectable for tests; defaults to reading the trunk tip's commit date. */
  readTrunkCommittedAt?: (root: string) => Promise<Date | null>;
}): Promise<MergeDeliverySignal> {
  const { heads, pullRequests, roots } = input;
  const needsImplementation = requiresImplementationChange(input.item?.workType);
  const attested = input.item ? [...new Set(input.attestedPullRequests ?? [])] : [];
  const now = input.now ?? new Date();
  const readTrunkCommittedAt = input.readTrunkCommittedAt ?? ((root: string) => trunkRefCommittedAt(root));
  // Nothing to look up: no room recorded a head and no PR is linked, and no item
  // identity to search the trunk for. That is a real measurement about THIS
  // call — there is no identity to find on the trunk — so it stays a negative.
  // With an item, the trunk itself is still searched below (BI-D9DC902E).
  if (heads.length === 0 && pullRequests.length === 0 && attested.length === 0 && !input.item) return "not-merged";
  for (const root of roots) {
    if (!(await trunkRefExists(root))) continue;
    // A root answered. Distinguish "git said no" from "git could not say":
    // isReachableFromTrunk / trunkHasMergedPullRequest already return null for
    // the indeterminate case (sha never fetched, bad ref, git missing), and
    // flattening those to false is the same silent-negative bug one level down.
    let sawDefiniteNegative = false;
    for (const sha of heads) {
      const reachable = await isReachableFromTrunk(root, sha);
      if (reachable === true) {
        if (!needsImplementation) return "merged";
        const range = input.headRanges?.find((candidate) => candidate.headSha === sha);
        if (!range) continue;
        const change = await readImplementationChange(root, sha, range.baseSha);
        if (change === true) return "merged";
        if (change === false) sawDefiniteNegative = true;
      }
      if (reachable === false) sawDefiniteNegative = true;
    }
    for (const prNumber of new Set(pullRequests)) {
      if (needsImplementation) {
        const commit = await readTrunkPullRequestCommit(root, prNumber);
        if (commit === null) continue;
        if (commit && !isDocPullRequest(commit.subject)) {
          const change = await readImplementationChange(root, commit.sha);
          if (change === true) return "merged";
          if (change === null) continue;
        }
        sawDefiniteNegative = true;
        continue;
      }
      const merged = await trunkHasMergedPullRequest(root, prNumber);
      if (merged === true) return "merged";
      if (merged === false) sawDefiniteNegative = true;
    }
    for (const prNumber of attested) {
      const commit = await readTrunkPullRequestCommit(root, prNumber);
      if (commit === null) continue;
      if (commit && input.item && trunkCommitDeliversItem(commit, input.item)) {
        const change = needsImplementation ? await readImplementationChange(root, commit.sha) : true;
        if (change === true) return "merged";
        if (change === null) continue;
      }
      // Absent, reverted, or a squash commit that does not deliver this item:
      // git answered, and the answer is that this PR is not the item's merge.
      sawDefiniteNegative = true;
    }
    // BI-D9DC902E: no recorded identity found the merge. The trunk itself is
    // evidence — a commit on it that DELIVERS the item under the actuator's rule
    // is the item's merge, whether or not any PR was recorded against it.
    if (input.item) {
      const delivered = await trunkHasDeliveringCommit(root, input.item, { after: input.deliveredAfter ?? null });
      if (delivered === true) return "merged";
      if (delivered === false) sawDefiniteNegative = true;
    }
    if (!sawDefiniteNegative) return "signal-unavailable";
    // A negative is only a measurement if the trunk it was measured against is
    // current. An unfetched trunk reports merged work as unmerged, confidently.
    const trunkAt = await readTrunkCommittedAt(root);
    if (!trunkAt) return "signal-unavailable";
    const staleBy = now.getTime() - trunkAt.getTime();
    return staleBy <= TRUNK_FRESHNESS_WINDOW_MS ? "not-merged" : "signal-unavailable";
  }
  // No candidate root is a readable repository.
  return "signal-unavailable";
}

type MergeDeliveryDb = MergeSignalConfigDb & {
  workroom: { findMany(args: unknown): Promise<{ baseSha?: string | null; headSha: string | null; pullRequestNumber: number | null }[]> };
  backlogItemActivity: { findMany(args: unknown): Promise<{ kind: string; payload: unknown; recordedAt?: Date | null }[]> };
};

/**
 * The database half: gather every branch identity the platform holds for the
 * item, then ask git. Injectable so the read itself is tested, not stubbed past.
 */
export async function resolveMergeDeliveryFromDb(
  db: MergeDeliveryDb,
  { itemRowId, itemId, workType }: { itemRowId: string; itemId: string; workType?: string | null },
  options: {
    roots?: readonly string[];
    now?: Date;
    readTrunkCommittedAt?: (root: string) => Promise<Date | null>;
  } = {},
): Promise<MergeDeliverySignal> {
  try {
    const rooms = await db.workroom.findMany({
      where: { backlogItemId: itemId },
      orderBy: { updatedAt: "desc" },
      select: { baseSha: true, headSha: true, pullRequestNumber: true },
    });
    const heads = rooms.map((room) => room.headSha).filter((sha): sha is string => Boolean(sha));
    const evidence = await db.backlogItemActivity.findMany({
      where: { backlogItemId: itemRowId, kind: "evidence" },
      select: { kind: true, payload: true },
      take: 200,
    });
    const pullRequests = [
      ...rooms.map((room) => room.pullRequestNumber).filter((n): n is number => typeof n === "number"),
      ...pullRequestNumbersFromActivities(evidence),
    ];
    // BI-B04A0203: the PR the platform itself recorded when it moved the item
    // to awaiting-acceptance — for most delivered items the only record there is.
    const transitions = await db.backlogItemActivity.findMany({
      where: { backlogItemId: itemRowId, kind: "status_change" },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
      select: { kind: true, payload: true, recordedAt: true },
      take: 200,
    });
    return await resolveMergeSignalFromRefs({
      heads,
      // A PR-bound room is measured by its actual squash, not a branch range
      // that could include code inherited from an earlier base.
      headRanges: rooms.flatMap(({ baseSha, headSha, pullRequestNumber }) =>
        baseSha && headSha && pullRequestNumber == null ? [{ baseSha, headSha }] : []),
      pullRequests,
      attestedPullRequests: deliveryAttemptPullRequests(transitions),
      item: { itemId, workType: workType ?? null },
      deliveredAfter: latestReopenAt(transitions),
      roots: options.roots ?? await mergeSignalRoots(db),
      ...(options.now ? { now: options.now } : {}),
      ...(options.readTrunkCommittedAt ? { readTrunkCommittedAt: options.readTrunkCommittedAt } : {}),
    });
  } catch {
    return "signal-unavailable";
  }
}

/** A move back into the coding pool ends a delivery attempt. */
const REOPENED_TO = new Set(["triaging", "open", "in-progress"]);

/**
 * BI-B04A0203. The pull requests the current delivery attempt was submitted
 * as, read from the `status_change` rows the PR-submit actuator writes
 * (the PR-submit actuator module). Measured 2026-10-06: for 235 of 535
 * direct-merge platform items in awaiting-acceptance this row was the only
 * record of the PR that delivered them, and the signal never read it.
 *
 * Rows must be NEWEST FIRST. Only that actuator's rows count — a status row
 * another writer produced is not an attestation — and the walk stops at the
 * newest reopen, so a PR from an earlier attempt cannot close reopened work
 * (the same rule deployment closure applies).
 */
export function deliveryAttemptPullRequests(
  transitions: readonly { kind: string; payload: unknown }[],
): number[] {
  const numbers: number[] = [];
  for (const row of transitions) {
    if (row.kind !== "status_change") continue;
    const payload = (row.payload ?? {}) as { to?: unknown; actuator?: unknown; pullRequestNumber?: unknown };
    if (typeof payload.to === "string" && REOPENED_TO.has(payload.to)) break;
    const n = payload.pullRequestNumber;
    if (payload.actuator === PR_SUBMIT_ACTUATOR && payload.to === "awaiting-acceptance"
      && typeof n === "number" && Number.isInteger(n) && n > 0 && !numbers.includes(n)) {
      numbers.push(n);
    }
  }
  return numbers;
}

/**
 * BI-D9DC902E. When the item's newest delivery attempt began: the recordedAt of
 * the newest status row that moved it back into the coding pool, or null when
 * it never went back. Rows must be NEWEST FIRST — the order the resolver reads.
 * Same boundary `deliveryAttemptPullRequests` stops at.
 */
export function latestReopenAt(
  transitions: readonly { kind: string; payload: unknown; recordedAt?: Date | null }[],
): Date | null {
  for (const row of transitions) {
    if (row.kind !== "status_change") continue;
    const to = (row.payload as { to?: unknown } | null)?.to;
    if (typeof to === "string" && REOPENED_TO.has(to)) {
      return row.recordedAt instanceof Date && !Number.isNaN(row.recordedAt.getTime()) ? row.recordedAt : null;
    }
  }
  return null;
}

/**
 * Whether a squash commit on the trunk delivers the item, by the actuator's
 * CURRENT rule (BI-A0020FAC): ids in the title, or body ids after a delivery
 * keyword or on a Backlog line — a mere citation does not deliver. Before that
 * fix the actuator moved every BI a PR mentioned, so a recorded PR number alone
 * is not trusted; the immutable trunk commit is re-read instead. A doc PR
 * delivers only a doc item.
 */
export function trunkCommitDeliversItem(
  commit: { subject: string; body: string },
  item: { itemId: string; workType: string | null },
): boolean {
  if (isDocPullRequest(commit.subject) && item.workType !== "doc") return false;
  return extractDeliveredBacklogItemIds(commit.subject, commit.body).includes(item.itemId);
}

/**
 * The merge-queue squash commit for PR `prNumber` on the trunk: the commit
 * whose subject ends `(#N)`. `false` when the trunk has none, or when the trunk
 * also carries a revert of it; `null` when git could not answer.
 */
export async function readTrunkPullRequestCommit(
  root: string,
  prNumber: number,
  trunkRef = "origin/main",
): Promise<TrunkCommit | false | null> {
  if (!Number.isInteger(prNumber) || prNumber <= 0) return null;
  const marker = `(#${prNumber})`;
  try {
    const commits = await readTrunkCommits(root, trunkRef, [marker], 20);
    if (commits.some((c) => c.subject.startsWith("Revert ") && c.subject.includes(marker))) return false;
    const match = commits.find((c) => !c.subject.startsWith("Revert ") && c.subject.endsWith(marker));
    return match && !(await trunkHasRevertOf(root, trunkRef, match)) ? match : false;
  } catch {
    return null;
  }
}

const TRUNK_SEARCH_LIMIT = 50;

/**
 * BI-D9DC902E. Whether the trunk carries a commit that DELIVERS the item, found
 * by the item id itself rather than by a recorded PR. Measured 2026-10-27: 51
 * awaiting-acceptance items had such a commit on main and no record the signal
 * read pointed at it (42 had no PR-submit row; others recorded a different or
 * earlier PR, e.g. BI-1281A164 recorded docs PR #5301 and shipped in
 * #5529/#5530).
 *
 * The rule is not widened: a commit counts only when `trunkCommitDeliversItem`
 * says so (id in the title, or after a delivery keyword / on a Backlog line; a
 * doc commit only for a doc item), it was committed after `after` (the item's
 * latest reopen), and the trunk carries no revert of it. One bounded
 * `git log --grep` per item, local and procedural.
 *
 * `true`/`false` are measurements; `null` means git could not answer.
 */
export async function trunkHasDeliveringCommit(
  root: string,
  item: { itemId: string; workType: string | null },
  options: { after?: Date | null; trunkRef?: string } = {},
): Promise<boolean | null> {
  if (!/^BI-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(item.itemId)) return false;
  const trunkRef = options.trunkRef ?? "origin/main";
  try {
    const candidates = (await readTrunkCommits(root, trunkRef, [item.itemId], TRUNK_SEARCH_LIMIT))
      .filter((c) => !c.subject.startsWith("Revert "))
      .filter((c) => !options.after || c.committedAt.getTime() > options.after.getTime())
      .filter((c) => trunkCommitDeliversItem(c, item));
    let changeUnavailable = false;
    for (const candidate of candidates) {
      if (await trunkHasRevertOf(root, trunkRef, candidate)) continue;
      const change = requiresImplementationChange(item.workType) ? await readImplementationChange(root, candidate.sha) : true;
      if (change === true) return true;
      if (change === null) changeUnavailable = true;
    }
    return changeUnavailable ? null : false;
  } catch {
    return null;
  }
}

type TrunkCommit = { sha: string; parents: string[]; subject: string; body: string; committedAt: Date };

async function readTrunkCommits(root: string, trunkRef: string, patterns: readonly string[], limit: number): Promise<TrunkCommit[]> {
  const { stdout } = await execFileAsync(
    "git",
    trustedGitArgs(root, [
      "log", trunkRef, "--fixed-strings", ...patterns.map((p) => `--grep=${p}`), "-n", String(limit),
      "--format=%H%x1f%P%x1f%cI%x1f%s%x1f%b%x1e",
    ]),
    { timeout: 5000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
  );
  return stdout.split("\x1e").map((entry) => entry.replace(/^\n/, "")).filter(Boolean).map((entry) => {
    const [sha = "", parents = "", date = "", subject = "", body = ""] = entry.split("\x1f");
    return { sha: sha.trim(), parents: parents.trim().split(/\s+/).filter(Boolean), committedAt: new Date(date.trim()), subject: subject.trim(), body };
  });
}

/**
 * A revert on the trunk names the commit it undoes: GitHub's revert PR carries
 * the original squash subject's `(#N)` marker, and `git revert` writes
 * "This reverts commit <sha>". Either one means the commit is not delivery.
 */
async function trunkHasRevertOf(root: string, trunkRef: string, commit: TrunkCommit): Promise<boolean> {
  const marker = commit.subject.match(/\(#\d+\)$/)?.[0];
  const patterns = [commit.sha, ...(marker ? [marker] : [])];
  const reverts = (await readTrunkCommits(root, trunkRef, patterns, 20)).filter((c) => c.subject.startsWith("Revert "));
  return reverts.some((r) => (marker && r.subject.includes(marker)) || r.body.includes(`This reverts commit ${commit.sha}`));
}

/**
 * BI-CE661173. The squash commit on the trunk that delivered the item: what a
 * post-implementation review reviews once the work has merged. The signal
 * above answers only "did it land"; a reviewer needs the exact commit, so this
 * names it, under the same rules:
 *
 * - a commit whose message DELIVERS the item (`trunkCommitDeliversItem`), or
 *   the merge-queue squash commit of a PR a room bound to the item recorded;
 * - committed after the item's latest reopen;
 * - not reverted on the trunk;
 * - exactly one parent, so `parent..commit` is the whole delivered change.
 *
 * More than one standing delivering commit is reported, never narrowed to a
 * convenient one. They are returned oldest first: a delivery split across PRs
 * is reviewed as the ordered union of its ranges (BI-46E344FE).
 * `null` means git could not answer.
 */
export type MergedDeliveryCommit = { sha: string; parentSha: string; subject: string };

export async function findMergedDeliveryCommits(
  root: string,
  item: { itemId: string; workType: string | null },
  options: {
    roomPullRequests?: readonly number[];
    /**
     * BI-46E344FE: PRs the PR-submit actuator recorded for the CURRENT attempt
     * (`deliveryAttemptPullRequests`, which stops at the latest reopen). That
     * record postdates the reopen, so its squash commit counts even when it was
     * merged before the reopen, provided it delivers the item by message.
     */
    attestedPullRequests?: readonly number[];
    after?: Date | null;
    trunkRef?: string;
  } = {},
): Promise<MergedDeliveryCommit[] | null> {
  const trunkRef = options.trunkRef ?? "origin/main";
  const after = options.after ?? null;
  const standing = (c: TrunkCommit) => !c.subject.startsWith("Revert ")
    && (!after || c.committedAt.getTime() > after.getTime());
  try {
    const candidates = new Map<string, TrunkCommit>();
    if (/^BI-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(item.itemId)) {
      for (const c of await readTrunkCommits(root, trunkRef, [item.itemId], TRUNK_SEARCH_LIMIT)) {
        if (standing(c) && trunkCommitDeliversItem(c, item)) candidates.set(c.sha, c);
      }
    }
    for (const prNumber of new Set(options.roomPullRequests ?? [])) {
      if (!Number.isInteger(prNumber) || prNumber <= 0) continue;
      const marker = `(#${prNumber})`;
      for (const c of await readTrunkCommits(root, trunkRef, [marker], 20)) {
        if (standing(c) && c.subject.endsWith(marker)) candidates.set(c.sha, c);
      }
    }
    for (const prNumber of new Set(options.attestedPullRequests ?? [])) {
      if (!Number.isInteger(prNumber) || prNumber <= 0) continue;
      const marker = `(#${prNumber})`;
      for (const c of await readTrunkCommits(root, trunkRef, [marker], 20)) {
        if (!c.subject.startsWith("Revert ") && c.subject.endsWith(marker) && trunkCommitDeliversItem(c, item)) candidates.set(c.sha, c);
      }
    }
    const delivered: MergedDeliveryCommit[] = [];
    for (const c of candidates.values()) {
      if (c.parents.length !== 1 || await trunkHasRevertOf(root, trunkRef, c)) continue;
      if (requiresImplementationChange(item.workType)) {
        const change = await readImplementationChange(root, c.sha, c.parents[0]!);
        if (change === null) return null;
        if (!change) continue;
      }
      // BI-46E344FE: oldest first, so a split delivery is reviewed in trunk order.
      let at = delivered.length;
      while (at > 0 && await isAncestor(root, c.sha, delivered[at - 1]!.sha)) at -= 1;
      delivered.splice(at, 0, { sha: c.sha, parentSha: c.parents[0]!, subject: c.subject });
    }
    return delivered;
  } catch {
    return null;
  }
}

/** Whether `ancestor` precedes `descendant` on the trunk; a git failure is thrown to the caller's `null`. */
async function isAncestor(root: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await execFileAsync("git", trustedGitArgs(root, ["merge-base", "--is-ancestor", ancestor, descendant]),
      { timeout: 5000, windowsHide: true });
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
}

export type MergedDeliveryCommitResult =
  | { kind: "found"; commit: MergedDeliveryCommit }
  | { kind: "ambiguous"; commits: MergedDeliveryCommit[] }
  | { kind: "not-found" }
  | { kind: "signal-unavailable"; reason: MergeSignalReadFailure };

type MergedDeliveryCommitDb = MergeSignalConfigDb & {
  backlogItemActivity: MergeDeliveryDb["backlogItemActivity"];
};

/**
 * The database half of `findMergedDeliveryCommits`: the item's latest reopen
 * bounds the search, and the first root whose trunk resolves answers.
 */
export async function resolveMergedDeliveryCommitFromDb(
  db: MergedDeliveryCommitDb,
  args: { itemRowId: string; itemId: string; workType: string | null; roomPullRequests: readonly number[] },
  options: { roots?: readonly string[] } = {},
): Promise<MergedDeliveryCommitResult> {
  try {
    const transitions = await db.backlogItemActivity.findMany({
      where: { backlogItemId: args.itemRowId, kind: "status_change" },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
      select: { kind: true, payload: true, recordedAt: true },
      take: 200,
    });
    const mirror = options.roots ? null : await readMergeSignalMirror(configuredMergeSignalRoots(), db);
    if (mirror?.kind === "signal-unavailable") return mirror;
    for (const root of options.roots ?? (mirror ? [mirror.root] : [])) {
      if (!(await trunkRefExists(root))) continue;
      const commits = await findMergedDeliveryCommits(root, { itemId: args.itemId, workType: args.workType }, {
        roomPullRequests: args.roomPullRequests,
        attestedPullRequests: deliveryAttemptPullRequests(transitions),
        after: latestReopenAt(transitions),
      });
      if (commits === null) return { kind: "signal-unavailable", reason: "mirror-unavailable" };
      if (commits.length === 1) return { kind: "found", commit: commits[0]! };
      return commits.length === 0 ? { kind: "not-found" } : { kind: "ambiguous", commits };
    }
    return { kind: "signal-unavailable", reason: "mirror-unavailable" };
  } catch {
    return { kind: "signal-unavailable", reason: "mirror-unavailable" };
  }
}
