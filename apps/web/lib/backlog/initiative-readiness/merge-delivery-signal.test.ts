/**
 * BI-043946C5 — the merge-delivery signal driven against REAL git repositories.
 *
 * Every existing test of this path injects `resolveMergeDelivery`, so the shipped
 * probe was never executed by the suite. It had been returning a silent,
 * unconditional negative on the live install for as long as its candidate roots
 * contained no checkout, and the suite stayed green throughout, because the only
 * thing it ever exercised was the stub.
 *
 * So these tests create actual repositories with `git`. The defect lived in the
 * boundary between this module and git, and a mock of that boundary is exactly
 * what hid it.
 */
import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createRealGitFixture, REAL_GIT_SETUP_HOOK_MS, type RealGitFixture } from "@/lib/testing/real-git-fixture";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { mergeSignalRoots, refreshMergeSignalTrunk, resolveMergeDeliveryFromDb, resolveMergeSignalFromRefs } from "./merge-delivery-signal";
import { refreshTrunkRef } from "@/lib/work-capsules/git-scanner";

const execFileAsync = promisify(execFile);

type Fixture = RealGitFixture & { mergedSha: string; unmergedSha: string };

async function git(root: string, ...args: string[]) {
  return execFileAsync("git", ["-C", root, ...args], { windowsHide: true, timeout: 15_000, killSignal: "SIGKILL" });
}

/** A repository with one commit on the trunk and one commit that never landed. */
async function makeRepo(): Promise<Fixture> {
  const fixture = await createRealGitFixture("dpf-merge-signal-", async ({ root, git }) => {
    await git("init", "--initial-branch=main");
    await git("config", "user.email", "test@example.invalid");
    await git("config", "user.name", "Test");
    await git("config", "commit.gpgsign", "false");

    await writeFile(path.join(root, "a.txt"), "one\n");
    await git("add", ".");
    // The trunk subject carries the shape the merge queue writes, so the
    // pull-request branch of the probe has something real to match.
    await git("commit", "-m", "feat: land the thing (#4242)");
    const mergedSha = (await git("rev-parse", "HEAD")).stdout.trim();
    // origin/main is the ref the probe reads.
    await git("update-ref", "refs/remotes/origin/main", mergedSha);

    await git("checkout", "-q", "-b", "side");
    await writeFile(path.join(root, "b.txt"), "two\n");
    await git("add", ".");
    await git("commit", "-m", "wip: never merged");
    const unmergedSha = (await git("rev-parse", "HEAD")).stdout.trim();

    return { mergedSha, unmergedSha };
  });
  return { ...fixture, ...fixture.value };
}

describe("merge-delivery signal against real repositories (BI-043946C5)", () => {
  let repo: Fixture;
  let notARepo: string;

  beforeAll(async () => {
    repo = await makeRepo();
    notARepo = await mkdtemp(path.join(tmpdir(), "dpf-no-repo-"));
    await writeFile(path.join(notARepo, ".env"), "PORT=3000\n");
  }, REAL_GIT_SETUP_HOOK_MS);

  afterAll(async () => {
    await Promise.all([repo?.dispose(), notARepo ? rm(notARepo, { recursive: true, force: true }) : undefined]);
  });

  it("reports signal-unavailable when the only root is a directory but not a repository", async () => {
    // The live-install shape exactly: the probe's first root is the INSTALLED
    // runtime directory, so it exists, is readable, and is not a checkout.
    // Before the fix this answered false, indistinguishable from "never merged".
    await expect(resolveMergeSignalFromRefs({
      heads: [repo.mergedSha],
      pullRequests: [4242],
      roots: [notARepo],
    })).resolves.toBe("signal-unavailable");
  });

  it("reports signal-unavailable when there are no candidate roots at all", async () => {
    await expect(resolveMergeSignalFromRefs({
      heads: [repo.mergedSha],
      pullRequests: [],
      roots: [],
    })).resolves.toBe("signal-unavailable");
  });

  it("reports merged when a Workroom head is an ancestor of the trunk", async () => {
    await expect(resolveMergeSignalFromRefs({
      heads: [repo.mergedSha],
      pullRequests: [],
      roots: [repo.root],
    })).resolves.toBe("merged");
  });

  it("reports merged from a linked pull request when no room recorded a head", async () => {
    await expect(resolveMergeSignalFromRefs({
      heads: [],
      pullRequests: [4242],
      roots: [repo.root],
    })).resolves.toBe("merged");
  });

  it("does not treat a reachable design-only Workroom head or linked PR as implementation delivery", async () => {
    const docs = await createRealGitFixture("dpf-doc-delivery-", async ({ root, git }) => {
      await git("init", "--initial-branch=main");
      await git("config", "user.email", "test@example.invalid");
      await git("config", "user.name", "Test");
      await git("config", "commit.gpgsign", "false");
      await git("commit", "--allow-empty", "-m", "base");
      await mkdir(path.join(root, "docs/architecture"), { recursive: true });
      await writeFile(path.join(root, "docs/architecture/design.md"), "Design only\n");
      await git("add", ".");
      await git("commit", "-m", "feat: design BI-AAAA1111 (#4243)");
      const sha = (await git("rev-parse", "HEAD")).stdout.trim();
      await git("update-ref", "refs/remotes/origin/main", sha);
      return sha;
    });
    try {
      const item = { itemId: "BI-AAAA1111", workType: "feature" };
      for (const refs of [{ heads: [docs.value], pullRequests: [] }, { heads: [], pullRequests: [4243] },
        { heads: [], pullRequests: [], attestedPullRequests: [4243] }, { heads: [], pullRequests: [] }]) {
        await expect(resolveMergeSignalFromRefs({ ...refs, roots: [docs.root], item })).resolves.toBe("not-merged");
      }
      await expect(resolveMergeSignalFromRefs({ heads: [], pullRequests: [4243], roots: [docs.root],
        item: { ...item, workType: "doc" } })).resolves.toBe("merged");
    } finally {
      await docs.dispose();
    }
  });

  it("skips an unreadable root and still answers from a later readable one", async () => {
    await expect(resolveMergeSignalFromRefs({
      heads: [repo.mergedSha],
      pullRequests: [],
      roots: [notARepo, repo.root],
    })).resolves.toBe("merged");
  });

  it("reports not-merged when git answers definitively that the head never landed", async () => {
    await expect(resolveMergeSignalFromRefs({
      heads: [repo.unmergedSha],
      pullRequests: [],
      roots: [repo.root],
    })).resolves.toBe("not-merged");
  });

  it("reports signal-unavailable when the repository cannot resolve the head at all", async () => {
    // A sha this clone has never fetched is indeterminate, not a negative: git
    // cannot say whether it is an ancestor of a commit it does not have.
    await expect(resolveMergeSignalFromRefs({
      heads: ["0123456789012345678901234567890123456789"],
      pullRequests: [],
      roots: [repo.root],
    })).resolves.toBe("signal-unavailable");
  });

  it("reports not-merged when the item has no branch identity to look for", async () => {
    // No room head and no linked PR is a fact about the ITEM, not a broken probe.
    await expect(resolveMergeSignalFromRefs({
      heads: [],
      pullRequests: [],
      roots: [repo.root],
    })).resolves.toBe("not-merged");
  });

  // BI-DC2758DE: on the live install the portal runs as root and the workspace
  // clone belongs to uid 1000, so git refused every command there ("dubious
  // ownership") and the signal could not answer for any item. Git's own test
  // hook makes the fixture look foreign-owned. An empty global config keeps a
  // host-wide `safe.directory = *` from hiding the refusal, so this runs on every
  // host. (An earlier probe ran in os.tmpdir(), which is not a repository, so it
  // could never see the refusal and the case was skipped everywhere.)
  it("answers for a repository owned by another user", async () => {
    const isolated = await mkdtemp(path.join(tmpdir(), "dpf-git-global-"));
    const globalConfig = path.join(isolated, "gitconfig");
    await writeFile(globalConfig, "");
    const saved = {
      owner: process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER,
      global: process.env.GIT_CONFIG_GLOBAL,
      nosystem: process.env.GIT_CONFIG_NOSYSTEM,
    };
    process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = "1";
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    try {
      // The refusal is real here: plain git declines this repository.
      let refusal = "";
      try {
        execFileSync("git", ["-C", repo.root, "rev-parse", "--git-dir"], { stdio: "pipe", windowsHide: true });
      } catch (error) {
        refusal = String((error as { stderr?: unknown }).stderr ?? "");
      }
      expect(refusal).toMatch(/dubious ownership/);

      await expect(resolveMergeSignalFromRefs({
        heads: [repo.mergedSha],
        pullRequests: [],
        roots: [repo.root],
      })).resolves.toBe("merged");
      await expect(resolveMergeSignalFromRefs({
        heads: [],
        pullRequests: [4242],
        roots: [repo.root],
      })).resolves.toBe("merged");
    } finally {
      for (const [key, value] of [
        ["GIT_TEST_ASSUME_DIFFERENT_OWNER", saved.owner],
        ["GIT_CONFIG_GLOBAL", saved.global],
        ["GIT_CONFIG_NOSYSTEM", saved.nosystem],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(isolated, { recursive: true, force: true });
    }
  });

  // BI-DC2758DE: the clone the signal reads is fetched only when a build starts,
  // so a merge after that fetch read as "not-merged" with full confidence.
  it("sees a merge that landed after the clone's last fetch once the trunk is refreshed", async () => {
    const upstream = await mkdtemp(path.join(tmpdir(), "dpf-merge-upstream-"));
    const clone = await mkdtemp(path.join(tmpdir(), "dpf-merge-clone-"));
    try {
      await git(upstream, "init", "--initial-branch=main");
      await git(upstream, "config", "user.email", "test@example.invalid");
      await git(upstream, "config", "user.name", "Test");
      await git(upstream, "config", "commit.gpgsign", "false");
      await writeFile(path.join(upstream, "a.txt"), "one\n");
      await git(upstream, "add", ".");
      await git(upstream, "commit", "-m", "chore: base (#1)");
      await execFileAsync("git", ["clone", "--quiet", upstream, clone], { windowsHide: true, timeout: 15_000, killSignal: "SIGKILL" });

      await writeFile(path.join(upstream, "b.txt"), "two\n");
      await git(upstream, "add", ".");
      await git(upstream, "commit", "-m", "fix: the measured reserve (#5708)");

      const ask = () => resolveMergeSignalFromRefs({ heads: [], pullRequests: [5708], roots: [clone] });
      await expect(ask()).resolves.toBe("not-merged");

      await expect(refreshTrunkRef(clone)).resolves.toEqual({ status: "refreshed" });
      await expect(ask()).resolves.toBe("merged");
      // Only the trunk ref moved: the clone's own branch and tree are untouched.
      expect((await git(clone, "log", "-1", "--format=%s", "HEAD")).stdout.trim()).toBe("chore: base (#1)");
    } finally {
      await rm(upstream, { recursive: true, force: true }).catch(() => {});
      await rm(clone, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("reports a failed refresh without throwing and leaves the trunk as it was", async () => {
    const before = (await git(repo.root, "rev-parse", "origin/main")).stdout.trim();
    const result = await refreshTrunkRef(repo.root, { timeoutMs: 10_000 });
    expect(result.status).toBe("failed");
    expect((await git(repo.root, "rev-parse", "origin/main")).stdout.trim()).toBe(before);
  });

  it("does not fetch into the configured shared source checkout when the mirror is absent", async () => {
    vi.stubEnv("DPF_REPO_ROOT", repo.root);
    vi.stubEnv("DPF_MERGE_SIGNAL_ROOT", undefined);
    const fetch = vi.fn(async (_root: string) => ({ status: "refreshed" } as const));
    try {
      const result = await refreshMergeSignalTrunk(undefined, fetch);
      expect(fetch).not.toHaveBeenCalled();
      expect(result).toEqual({ kind: "signal-unavailable", reason: "mirror-not-configured" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses a shared checkout and its .git directory even if configured as the mirror", async () => {
    const fetch = vi.fn(async (_root: string) => ({ status: "refreshed" } as const));
    try {
      for (const root of [notARepo, repo.root, path.join(repo.root, ".git")]) {
        vi.stubEnv("DPF_MERGE_SIGNAL_ROOT", root);
        await expect(mergeSignalRoots()).resolves.toEqual([]);
        await expect(refreshMergeSignalTrunk(undefined, fetch)).resolves.toEqual({
          kind: "signal-unavailable", reason: "mirror-unavailable",
        });
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refreshes a new bare mirror for a non-default managed repository", async () => {
    const mirror = await mkdtemp(path.join(tmpdir(), "dpf-merge-managed-empty-"));
    const upstreamRemoteUrl = "https://github.com/fixture/managed.git";
    const db = { platformDevConfig: { findUnique: async () => ({ upstreamRemoteUrl }) } };
    try {
      vi.stubEnv("DPF_MERGE_SIGNAL_ROOT", mirror);
      await git(mirror, "init", "--bare");
      await expect(mergeSignalRoots(db)).resolves.toEqual([]);
      await expect(git(mirror, "config", "--get", "remote.origin.url")).rejects.toMatchObject({ code: 1 });
      const fetch = vi.fn(async (root: string) => {
        expect((await git(root, "remote", "get-url", "origin")).stdout.trim()).toBe(upstreamRemoteUrl);
        await git(root, "fetch", repo.root, "refs/heads/main:refs/remotes/origin/main");
        return { status: "refreshed" } as const;
      });
      await expect(refreshMergeSignalTrunk(undefined, fetch, db)).resolves.toEqual({ kind: "refreshed", root: mirror });
      expect(fetch).toHaveBeenCalledOnce();
      await expect(mergeSignalRoots(db)).resolves.toEqual([mirror]);
    } finally {
      vi.unstubAllEnvs();
      await rm(mirror, { recursive: true, force: true });
    }
  });

  it.each([
    ["embedded credentials", "https://user:fixture@github.com/fixture/managed.git"],
    ["SSH", "ssh://git@github.com/fixture/managed.git"],
    ["SCP-style SSH", "git@github.com:fixture/managed.git"],
    ["unencrypted HTTP", "http://github.com/fixture/managed.git"],
    ["query string", "https://github.com/fixture/managed.git?field=fixture"],
  ])("refuses %s before binding or fetching", async (_kind, upstreamRemoteUrl) => {
    const mirror = await mkdtemp(path.join(tmpdir(), "dpf-merge-remote-rejected-"));
    const db = { platformDevConfig: { findUnique: async () => ({ upstreamRemoteUrl }) } };
    const fetch = vi.fn(async () => ({ status: "refreshed" } as const));
    try {
      await git(mirror, "init", "--bare");
      await expect(refreshMergeSignalTrunk([mirror], fetch, db)).resolves.toEqual({
        kind: "signal-unavailable", reason: "mirror-remote-unsupported",
      });
      expect(fetch).not.toHaveBeenCalled();
      await expect(git(mirror, "config", "--get", "remote.origin.url")).rejects.toMatchObject({ code: 1 });
    } finally {
      await rm(mirror, { recursive: true, force: true });
    }
  });

  it("will not add an origin to a mirror with any existing ref", async () => {
    const mirror = await mkdtemp(path.join(tmpdir(), "dpf-merge-populated-unbound-"));
    const db = { platformDevConfig: { findUnique: async () => ({ upstreamRemoteUrl: "https://github.com/fixture/managed.git" }) } };
    const fetch = vi.fn(async () => ({ status: "refreshed" } as const));
    try {
      await git(mirror, "init", "--bare");
      await git(mirror, "fetch", repo.root, "refs/heads/main:refs/tags/existing");
      await expect(refreshMergeSignalTrunk([mirror], fetch, db)).resolves.toEqual({
        kind: "signal-unavailable", reason: "mirror-unavailable",
      });
      expect(fetch).not.toHaveBeenCalled();
      await expect(git(mirror, "config", "--get", "remote.origin.url")).rejects.toMatchObject({ code: 1 });
      expect((await git(mirror, "rev-parse", "refs/tags/existing")).stdout.trim()).toBe(repo.mergedSha);
    } finally {
      await rm(mirror, { recursive: true, force: true });
    }
  });

  it("does not trust a trunk PR-number match from a different managed repository", async () => {
    const mirror = await mkdtemp(path.join(tmpdir(), "dpf-merge-repository-mismatch-"));
    let upstreamRemoteUrl: string | null = "https://github.com/fixture/managed.git";
    const db = {
      platformDevConfig: { findUnique: vi.fn(async () => ({ upstreamRemoteUrl })) },
      workroom: { findMany: vi.fn(async () => [{ headSha: null, pullRequestNumber: 4242 }]) },
      backlogItemActivity: { findMany: async () => [] },
    };
    try {
      vi.stubEnv("DPF_MERGE_SIGNAL_ROOT", mirror);
      await git(mirror, "init", "--bare");
      await git(mirror, "fetch", repo.root, "refs/heads/main:refs/remotes/origin/main");
      await git(mirror, "remote", "add", "origin", "https://github.com/OpenDigitalProductFactory/opendigitalproductfactory");
      const item = { itemRowId: "row", itemId: "BI-1", workType: "doc" };
      await expect(resolveMergeDeliveryFromDb(db, item)).resolves.toBe("signal-unavailable");
      db.workroom.findMany.mockResolvedValueOnce([{ headSha: null, pullRequestNumber: 4243 }]);
      await expect(resolveMergeDeliveryFromDb(db, item)).resolves.toBe("signal-unavailable");
      const fetch = vi.fn(async (_root: string) => ({ status: "refreshed" } as const));
      await expect(refreshMergeSignalTrunk(undefined, fetch, db)).resolves.toEqual({
        kind: "signal-unavailable", reason: "mirror-repository-mismatch",
      });
      expect(fetch).not.toHaveBeenCalled();

      // The default URL and the mirror differ only in the optional .git suffix.
      upstreamRemoteUrl = null;
      await expect(resolveMergeDeliveryFromDb(db, item)).resolves.toBe("merged");
      // A rewrite must not change which origin is trusted for existing refs.
      await git(mirror, "config", "url.https://github.com/fixture/managed.insteadOf",
        "https://github.com/OpenDigitalProductFactory/opendigitalproductfactory");
      await expect(refreshMergeSignalTrunk(undefined, fetch, db)).resolves.toEqual({
        kind: "signal-unavailable", reason: "mirror-repository-mismatch",
      });
      expect(fetch).not.toHaveBeenCalled();
      await expect(resolveMergeDeliveryFromDb(db, item)).resolves.toBe("signal-unavailable");
    } finally {
      vi.unstubAllEnvs();
      await rm(mirror, { recursive: true, force: true });
    }
  });

  it("bootstraps and reads only the dedicated bare mirror", async () => {
    const mirror = await mkdtemp(path.join(tmpdir(), "dpf-merge-read-"));
    const db = {
      platformDevConfig: { findUnique: async () => ({ upstreamRemoteUrl: "https://github.com/fixture/managed.git" }) },
      workroom: { findMany: async () => [{ headSha: repo.mergedSha, pullRequestNumber: 4242 }] },
      backlogItemActivity: { findMany: async () => [] },
    };
    const item = { itemRowId: "row", itemId: "BI-1", workType: "doc" };
    try {
      vi.stubEnv("DPF_REPO_ROOT", repo.root);
      vi.stubEnv("DPF_MERGE_SIGNAL_ROOT", mirror);
      await git(mirror, "init", "--bare");
      await git(mirror, "remote", "add", "origin", "https://github.com/fixture/managed.git");
      const fixtureFetch = async (root: string) => {
        await git(root, "fetch", repo.root, "refs/heads/main:refs/remotes/origin/main");
        return { status: "refreshed" } as const;
      };
      vi.stubEnv("GIT_DIR", path.join(repo.root, ".git"));
      await expect(refreshMergeSignalTrunk(undefined, undefined, db)).resolves.toEqual({ kind: "signal-unavailable", reason: "mirror-unavailable" });
      vi.stubEnv("GIT_DIR", undefined);
      // The checkout already has delivery evidence; the product reader must
      // not use it in place of an unprimed mirror.
      await expect(resolveMergeDeliveryFromDb(db, item)).resolves.toBe("signal-unavailable");
      await expect(refreshMergeSignalTrunk(undefined, fixtureFetch, db)).resolves.toEqual({ kind: "refreshed", root: mirror });
      await expect(resolveMergeDeliveryFromDb(db, item)).resolves.toBe("merged");

      const failedFetch = async () => ({ status: "failed", error: "fixture remote unreachable" } as const);
      await expect(refreshMergeSignalTrunk(undefined, failedFetch, db)).resolves.toEqual({
        kind: "signal-unavailable", reason: "refresh-failed",
      });
      await expect(resolveMergeDeliveryFromDb(db, item)).resolves.toBe("merged");
    } finally {
      vi.unstubAllEnvs();
      await rm(mirror, { recursive: true, force: true });
    }
  });

});

describe("a negative is only trusted against a current trunk (BI-043946C5)", () => {
  let repo: Fixture;

  beforeAll(async () => { repo = await makeRepo(); }, REAL_GIT_SETUP_HOOK_MS);
  afterAll(async () => { await repo?.dispose(); });

  const ELEVEN_DAYS_AGO = new Date(Date.now() + 11 * 24 * 60 * 60 * 1000);

  it("downgrades a negative to signal-unavailable when the trunk ref is stale", async () => {
    // The Build Studio workspace is fetched at start_build, not on the completion
    // path; it was measured ten days behind on a live install. A trunk that old
    // reports merged work as unmerged with total confidence — the same silent
    // wrong answer this whole change exists to remove, one layer along.
    await expect(resolveMergeSignalFromRefs({
      heads: [repo.unmergedSha],
      pullRequests: [],
      roots: [repo.root],
      now: ELEVEN_DAYS_AGO,
    })).resolves.toBe("signal-unavailable");
  });

  it("keeps a negative when the trunk ref is current", async () => {
    await expect(resolveMergeSignalFromRefs({
      heads: [repo.unmergedSha],
      pullRequests: [],
      roots: [repo.root],
    })).resolves.toBe("not-merged");
  });

  it("still reports merged from a stale trunk, because reachability is monotone", async () => {
    // Staleness can only ever make the trunk MISS a merge, never invent one, so a
    // positive needs no freshness check and must not be withheld by one.
    await expect(resolveMergeSignalFromRefs({
      heads: [repo.mergedSha],
      pullRequests: [],
      roots: [repo.root],
      now: ELEVEN_DAYS_AGO,
    })).resolves.toBe("merged");
  });

  it("treats an unreadable trunk date as unavailable rather than as a negative", async () => {
    await expect(resolveMergeSignalFromRefs({
      heads: [repo.unmergedSha],
      pullRequests: [],
      roots: [repo.root],
      readTrunkCommittedAt: async () => null,
    })).resolves.toBe("signal-unavailable");
  });
});

describe("repositoryReadRoots", () => {
  it("preserves checkout order for non-signal source reads", async () => {
    const { repositoryReadRoots } = await import("./merge-delivery-signal");
    const saved = {
      repo: process.env.DPF_REPO_ROOT,
      source: process.env.DPF_HOST_SOURCE_ROOT,
      project: process.env.PROJECT_ROOT,
    };
    try {
      process.env.DPF_REPO_ROOT = "/configured-a";
      process.env.DPF_HOST_SOURCE_ROOT = "/configured-b";
      process.env.PROJECT_ROOT = "/sandbox-workspace";
      const roots = repositoryReadRoots();
      expect(roots[0]).toBe("/configured-a");
      expect(roots[1]).toBe("/configured-b");
      expect(roots[2]).toBe("/sandbox-workspace");
      expect(roots.indexOf("/sandbox-workspace")).toBeLessThan(roots.indexOf("/host-dpf"));
      expect(roots).toContain("/host-dpf");
    } finally {
      for (const [key, value] of [
        ["DPF_REPO_ROOT", saved.repo],
        ["DPF_HOST_SOURCE_ROOT", saved.source],
        ["PROJECT_ROOT", saved.project],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

});
