import { execFileSync, type ExecFileOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readGitDiffDigest } from "../../../../scripts/lib/semantic-review-gate.mjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseReviewArtifactSource, readCommitTree, readReviewArtifactFromSource } from "./review-artifact-source";

const wire = vi.hoisted(() => ({
  remote: "https://github.com/OpenDigitalProductFactory/opendigitalproductfactory.git",
  fixture: null as string | null,
  calls: [] as { isFetch: boolean; lazyFetch?: string; protocols?: string; namespace?: string }[],
}));
vi.mock("node:child_process", async (load) => {
  const real = await load<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const run = promisify(real.execFile);
  return {
    ...real,
    execFile: Object.assign(real.execFile.bind(null), {
      [promisify.custom]: (file: string, args: string[], options: ExecFileOptions) => {
        if (!wire.fixture || file !== "git") return run(file, args, options);
        const { GIT_NO_LAZY_FETCH, GIT_ALLOW_PROTOCOL, GIT_NAMESPACE } = options.env ?? process.env;
        const isFetch = args.includes(wire.remote);
        wire.calls.push({ isFetch, lazyFetch: GIT_NO_LAZY_FETCH, protocols: GIT_ALLOW_PROTOCOL, namespace: GIT_NAMESPACE });
        // Observe the real runner's boundary before substituting the local transport.
        return isFetch ? run(file, args.map(arg => arg === wire.remote ? wire.fixture! : arg),
          { ...options, env: { ...(options.env ?? process.env), GIT_ALLOW_PROTOCOL: "file" } }) : run(file, args, options);
      },
    }),
  };
});

let repo: string;
let authorRepo: string;
let base: string;
let head: string;
let baseTree: string;
let headTree: string;
let expected: Buffer;
const inheritedGitConfig = new Map<string, string>();
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
const out = (...args: string[]) => git(...args).toString().trim();

beforeAll(() => {
  // The real gate and portal readers inherit this worker's environment.
  // Pregate's process overrides must not mask the fixture repos' local widths.
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && /^GIT_CONFIG_(?:COUNT$|PARAMETERS$|KEY_|VALUE_)/.test(name)) {
      inheritedGitConfig.set(name, value);
      delete process.env[name];
    }
  }

  repo = mkdtempSync(join(tmpdir(), "review-artifact-source-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "Fixture");
  writeFileSync(join(repo, "file.ts"), "export const value = 1;\n");
  git("add", "-A"); git("commit", "-q", "-m", "base");
  base = out("rev-parse", "HEAD");
  writeFileSync(join(repo, "file.ts"), "export const value = 2;\n");
  writeFileSync(join(repo, "image.bin"), Buffer.from([0, 1, 2, 255, 254, 0, 10]));
  git("add", "-A"); git("commit", "-q", "-m", "head");
  head = out("rev-parse", "HEAD");
  baseTree = out("rev-parse", `${base}^{tree}`);
  headTree = out("rev-parse", `${head}^{tree}`);
  git("config", "core.abbrev", "12");
  git("config", "uploadpack.allowFilter", "true");
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  git("update-ref", "refs/pull/42/head", head);
  git("update-ref", "refs/pull/43/head", out("commit-tree", headTree, "-p", head, "-m", "updated PR tip"));
  expected = git("diff", "--binary", "--full-index", "--no-color", "--no-ext-diff", "--no-textconv", base, head);
  authorRepo = mkdtempSync(join(tmpdir(), "review-artifact-author-"));
  execFileSync("git", ["clone", "-q", "--local", repo, authorRepo]);
  execFileSync("git", ["-C", authorRepo, "config", "core.abbrev", "9"]);
});
afterAll(() => {
  try {
    rmSync(authorRepo, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  } finally {
    for (const [name, value] of inheritedGitConfig) process.env[name] = value;
  }
});

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const request = (overrides: Record<string, unknown> = {}) => ({
  source: { baseSha: base, headSha: head }, baseTreeHash: baseTree, headTreeHash: headTree,
  diffDigest: digest(expected), roots: [repo], ...overrides,
});
const repositoryFullName = "OpenDigitalProductFactory/opendigitalproductfactory";

function fixtureRunner(failFetch = false) {
  const fetchRoots: string[] = [];
  const scratchRoots: string[] = [];
  return { fetchRoots, scratchRoots,
    git: async (root: string, args: string[], maxBuffer: number, isolated = false) => {
      if (args[0] === "init" && basename(root).startsWith("dpf-review-pr-")) scratchRoots.push(root);
      if (args.includes(wire.remote)) {
        fetchRoots.push(root);
        if (failFetch) throw new Error("fixture transport failed");
      }
      return execFileSync("git", ["-C", root, ...args.map(arg => arg === wire.remote ? pathToFileURL(repo).href : arg)],
        { maxBuffer, stdio: ["ignore", "pipe", "pipe"],
          env: isolated ? { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "file" } : process.env });
    },
  };
}

function expectDisposed(scratchRoots: string[]) {
  expect(scratchRoots).toHaveLength(1);
  expect(scratchRoots.map(root => existsSync(root))).toEqual([false]);
}

describe("readReviewArtifactFromSource (BI-FC2AF393)", () => {
  it("accepts the gate's digest from another clone with a different core.abbrev (BI-228253DB)", async () => {
    const authorWidth = execFileSync("git", ["-C", authorRepo, "config", "--get", "core.abbrev"], { encoding: "utf8" }).trim();
    const portalWidth = out("config", "--get", "core.abbrev");
    expect([authorWidth, portalWidth]).toEqual(["9", "12"]);

    const legacyAuthorBytes = execFileSync("git", ["-C", authorRepo, "diff", "--binary", base, head]);
    expect(digest(legacyAuthorBytes)).not.toBe(digest(git("diff", "--binary", base, head)));

    const diffDigest = readGitDiffDigest(base, undefined, authorRepo);
    const result = await readReviewArtifactFromSource(request({ diffDigest }));
    expect(result).toMatchObject({ ok: true, data: { root: repo } });
    expect(diffDigest).toBe(digest(expected));
  });

  it("reads the exact full-index diff a client would paste, binary patches included", async () => {
    const result = await readReviewArtifactFromSource(request());
    expect(result).toMatchObject({ ok: true, data: { root: repo } });
    if (!result.ok) throw new Error("expected a read");
    expect(result.data.artifact).toBe(expected.toString("utf8"));
    expect(result.data.artifact).toContain("GIT binary patch");
    expect(digest(Buffer.from(result.data.artifact, "utf8"))).toBe(digest(expected));
  });

  it("skips a root that lacks the commits and uses the next one", async () => {
    const empty = mkdtempSync(join(tmpdir(), "review-artifact-empty-"));
    try {
      execFileSync("git", ["-C", empty, "init", "-q"]);
      expect(await readReviewArtifactFromSource(request({ roots: [empty, repo] }))).toMatchObject({ ok: true, data: { root: repo } });
    } finally { rmSync(empty, { recursive: true, force: true }); }
  });

  it("refuses when no root has both commits", async () => {
    expect(await readReviewArtifactFromSource(request({ source: { baseSha: base, headSha: "e".repeat(40) } })))
      .toMatchObject({ ok: false, code: "review-source-commit-unavailable" });
  });

  it("hydrates an exact published PR head missing from a stale checkout without changing that checkout", async () => {
    const stale = mkdtempSync(join(tmpdir(), "review-source-stale-"));
    const { git: fixtureGit, fetchRoots, scratchRoots } = fixtureRunner();
    try {
      const published = git("ls-remote", repo, "refs/pull/42/head").toString().trim();
      expect(published).toBe(`${head}\trefs/pull/42/head`);
      await fixtureGit(stale, ["init", "-q", "--bare"], 4096);
      await fixtureGit(stale, ["fetch", "-q", "--depth=1", pathToFileURL(repo).href, base], 4096);
      const probe = () => fixtureGit(stale, ["rev-parse", "--verify", "--quiet", `${head}^{tree}`], 4096);
      await expect(probe()).rejects.toThrow();

      const result = await readReviewArtifactFromSource(request({ roots: [stale], git: fixtureGit,
        publishedPullRequest: { repositoryFullName, number: 42 } }));
      expect(result.ok, result.ok ? undefined : result.code).toBe(true);
      expect(result).toMatchObject({ ok: true, data: { artifact: expected.toString("utf8") } });
      expect(fetchRoots).toHaveLength(2);
      expect(fetchRoots[0]).not.toBe(stale);
      expect(fetchRoots[1]).toBe(join(fetchRoots[0]!, "blobs"));
      await expect(probe()).rejects.toThrow();
      expectDisposed(scratchRoots);
    } finally {
      rmSync(stale, { recursive: true, force: true });
    }
  });

  it.each([
    { name: "a moved PR ref even when the expected head is still reachable", number: 43, fetches: 1, code: "review-source-commit-unavailable" },
    { name: "a tree mismatch", number: 42, fetches: 1, code: "review-source-tree-mismatch", headTreeHash: "d".repeat(40) },
    { name: "a different repository", number: 42, fetches: 0, code: "review-source-commit-unavailable", repository: "example/private" },
  ])("refuses $name before fetching any blobs", async ({ number, fetches, code, headTreeHash, repository }) => {
    const { git: fixtureGit, fetchRoots, scratchRoots } = fixtureRunner();
    const result = await readReviewArtifactFromSource(request({ roots: [], git: fixtureGit,
      ...(headTreeHash ? { headTreeHash } : {}),
      publishedPullRequest: { repositoryFullName: repository ?? repositoryFullName, number } }));
    expect(result).toMatchObject({ ok: false, code });
    expect(fetchRoots).toHaveLength(fetches);
    if (fetches) expectDisposed(scratchRoots);
    else expect(scratchRoots).toHaveLength(0);
  });

  it.each([0, -1, 42.5, Number.MAX_SAFE_INTEGER + 1])("rejects PR number %s without running Git", async (number) => {
    const run = vi.fn(async () => Buffer.alloc(0));
    const result = await readReviewArtifactFromSource(request({ roots: [], git: run,
      publishedPullRequest: { repositoryFullName, number } }));
    expect(result).toMatchObject({ ok: false, code: "review-source-commit-unavailable" });
    expect(run).not.toHaveBeenCalled();
  });

  it("disposes the scratch store after a fetch error", async () => {
    const { git: fixtureGit, fetchRoots, scratchRoots } = fixtureRunner(true);
    const refusal = await readReviewArtifactFromSource(request({ roots: [], git: fixtureGit,
      publishedPullRequest: { repositoryFullName, number: 42 } }));
    expect(refusal).toMatchObject({ ok: false, code: "review-source-commit-unavailable" });
    expect(fetchRoots).toHaveLength(1);
    expectDisposed(scratchRoots);
  });

  it("passes isolation through to the real Git runner for both fetches", async () => {
    vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
    vi.stubEnv("GIT_NAMESPACE", "ambient-must-not-reach-review");
    wire.fixture = pathToFileURL(repo).href;
    wire.calls.length = 0;
    try {
      const result = await readReviewArtifactFromSource(request({ roots: [],
        publishedPullRequest: { repositoryFullName, number: 42 } }));
      expect(result).toMatchObject({ ok: true, data: { artifact: expected.toString("utf8") } });
      expect(wire.calls.filter(call => call.isFetch)).toHaveLength(2);
      for (const call of wire.calls) {
        expect(call).toMatchObject({ lazyFetch: "1", protocols: "https", namespace: undefined });
      }
    } finally {
      wire.fixture = null;
      vi.unstubAllEnvs();
    }
  });

  it.each(["baseTreeHash", "headTreeHash"])("refuses a %s that does not match the commit", async (key) => {
    expect(await readReviewArtifactFromSource(request({ [key]: "d".repeat(40) })))
      .toMatchObject({ ok: false, code: "review-source-tree-mismatch" });
  });

  it("refuses a digest mismatch and reports the server digest without starting a review", async () => {
    expect(await readReviewArtifactFromSource(request({ diffDigest: "0".repeat(64) })))
      .toMatchObject({ ok: false, code: "review-artifact-digest-mismatch", serverDigest: digest(expected) });
  });

  it("refuses a diff over the packet budget and points to the large-artifact item", async () => {
    const result = await readReviewArtifactFromSource(request({ maxBytes: 16 }));
    expect(result).toMatchObject({ ok: false, code: "review-artifact-too-large" });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.message).toContain("BI-8FFEA2AA");
  });
});

describe("parseReviewArtifactSource", () => {
  it("accepts two distinct full commit ids and nothing else", () => {
    expect(parseReviewArtifactSource({ baseSha: "a".repeat(40), headSha: "b".repeat(40) }))
      .toEqual({ baseSha: "a".repeat(40), headSha: "b".repeat(40) });
    for (const value of [null, "x", [], { baseSha: "a".repeat(40) }, { baseSha: "a".repeat(40), headSha: "a".repeat(40) },
      { baseSha: "abc", headSha: "b".repeat(40) }, { baseSha: "a".repeat(40), headSha: "b".repeat(40), extra: 1 }]) {
      expect(parseReviewArtifactSource(value)).toBeNull();
    }
  });
});

// BI-7430A9CC: the evidence resolver compares a reused local-CI record's tree
// with the tree of the Workroom head, read from this install's own checkout.
describe("readCommitTree", () => {
  it("reads the same tree for a head rebuilt with identical content", async () => {
    const rebuilt = out("commit-tree", headTree, "-p", base, "-m", "head, re-signed");
    expect(rebuilt).not.toBe(head);
    expect(await readCommitTree(rebuilt, { roots: [repo] })).toBe(headTree);
  });
  it("returns null when no checkout holds the commit", async () => {
    expect(await readCommitTree("f".repeat(40), { roots: [repo] })).toBeNull();
  });
  it("refuses anything that is not a full commit id", async () => {
    expect(await readCommitTree("HEAD", { roots: [repo] })).toBeNull();
  });
});
