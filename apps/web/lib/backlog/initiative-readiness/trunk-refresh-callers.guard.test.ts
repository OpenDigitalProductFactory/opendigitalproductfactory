// Guard (BI-E5E154B5, prevents BI-8FA70D85): only the merge-read mirror refresh
// may call refreshTrunkRef from the backlog completion and work-capsule code.
//
// BI-8FA70D85: merge-delivery refresh chose its fetch destination from the
// general source-root list, so it fetched into the shared source clone and
// could report merged work as "not merged". PR #7320 isolated it onto a
// dedicated, ref-free mirror bound to the configured upstream
// (refreshMergeSignalTrunk) and pinned that behaviour in
// merge-delivery-signal.test.ts. Nothing pinned the OTHER route back to the
// same fault: a new caller handing some root to refreshTrunkRef. This does.
//
// Scope is deliberate. It scans apps/web/lib/backlog and apps/web/lib/work-capsules,
// the completion-evidence and capsule code BI-8FA70D85 fixed. The code-graph
// reconcile job also refreshes trunk into PROJECT_ROOT, by decision
// DI-B26D16D64C62 (BI-DC2758DE). That sits outside the scanned directories: this
// guard neither covers nor blesses it, and no allowlist entry is made for it.
//
// A reference in a comment counts, deliberately: reword it rather than widen
// the allowlist. Widening the allowlist is a reviewed change to this file.
//
// What this does NOT measure (stated so the guard is not read as more than it is):
//   - The ARGUMENT of the one allowed call. It pins where the call sits (inside the
//     declaration of refreshMergeSignalTrunk, found by brace matching), not that the
//     root passed is the mirror root. merge-delivery-signal.test.ts owns that behaviour.
//   - A caller reaching the helper through a rename re-exported from OUTSIDE the two
//     scanned directories and called here under the new name. The identifier is the
//     only thing matched, so the directory limit above is the limit of this guard.
//   - A computed or split-string call. Not a realistic route for this ratchet.
// Scanned file types: ts, tsx, mts, cts, js, jsx, mjs, cjs (not .d.ts, tests or specs).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

// apps/web/lib/backlog/initiative-readiness → repo root is five levels up.
const REPO_ROOT = resolve(__dirname, "..", "..", "..", "..", "..");
const SCAN_ROOTS = ["apps/web/lib/backlog", "apps/web/lib/work-capsules"] as const;

const MIRROR_REFRESH = "apps/web/lib/backlog/initiative-readiness/merge-delivery-signal.ts";
const DEFINITION = "apps/web/lib/work-capsules/git-scanner.ts";

/** Exact reference counts allowed per file. Every other file must have none. */
const ALLOWED: Readonly<Record<string, { references: number; calls: number; why: string }>> = {
  // The import plus the single call site, inside refreshMergeSignalTrunk.
  [MIRROR_REFRESH]: { references: 2, calls: 1, why: "the isolated merge-read mirror refresh" },
  // The definition only: a wrapper or re-export here would be a second route.
  [DEFINITION]: { references: 1, calls: 1, why: "the helper's own definition" },
};

const REFERENCE = /\brefreshTrunkRef\b/g;
const CALL = /\brefreshTrunkRef\s*\(/g;
const count = (pattern: RegExp, text: string) => (text.match(pattern) ?? []).length;

/** Same-length copy with comments and string/template literals blanked, so braces inside them do not count. */
function maskNonCode(text: string): string {
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (out[i] !== "\n") out[i] = " ";
  };
  let i = 0;
  while (i < text.length) {
    const two = text.slice(i, i + 2);
    if (two === "//") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      blank(i, stop);
      i = stop;
    } else if (two === "/*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (text[i] === '"' || text[i] === "'" || text[i] === "`") {
      const quote = text[i];
      let j = i + 1;
      while (j < text.length && text[j] !== quote) j += text[j] === "\\" ? 2 : 1;
      blank(i + 1, Math.min(j, text.length));
      i = j + 1;
    } else {
      i += 1;
    }
  }
  return out.join("");
}

/**
 * The span of one function declaration: from its signature to the closing brace of its body.
 * The parameter list is matched first (a default-parameter call lives there), then the first
 * top-level brace after it opens the body. Null when the signature or a balanced body is not
 * found, which the caller reports as a violation: unreadable is never treated as fine.
 */
export function declarationSpan(text: string, signature: string): { start: number; end: number } | null {
  const start = text.indexOf(signature);
  if (start < 0) return null;
  const code = maskNonCode(text);
  let i = start + signature.length;
  let parens = 1;
  while (i < code.length && parens > 0) {
    if (code[i] === "(") parens += 1;
    else if (code[i] === ")") parens -= 1;
    i += 1;
  }
  if (parens !== 0) return null;
  const open = code.indexOf("{", i);
  if (open < 0) return null;
  let braces = 1;
  let j = open + 1;
  while (j < code.length && braces > 0) {
    if (code[j] === "{") braces += 1;
    else if (code[j] === "}") braces -= 1;
    j += 1;
  }
  return braces === 0 ? { start, end: j } : null;
}

/** Violations for a set of repo-relative path → source. Pure, so fixtures can turn it red. */
export function findTrunkRefreshViolations(sources: ReadonlyMap<string, string>): string[] {
  const violations: string[] = [];
  for (const [path, text] of sources) {
    const references = count(REFERENCE, text);
    if (references === 0) continue;
    const allowed = ALLOWED[path];
    if (!allowed) {
      violations.push(`${path} references refreshTrunkRef (${references}x). Only ${Object.keys(ALLOWED).join(" and ")} may; `
        + "fetching trunk into a configured root from the completion path is the BI-8FA70D85 fault.");
      continue;
    }
    const calls = count(CALL, text);
    if (references !== allowed.references || calls !== allowed.calls) {
      violations.push(`${path} (${allowed.why}) must have ${allowed.references} reference(s) and ${allowed.calls} call(s) `
        + `to refreshTrunkRef; found ${references} and ${calls}.`);
    }
    if (path === MIRROR_REFRESH) {
      const span = declarationSpan(text, "export async function refreshMergeSignalTrunk(");
      const at = text.search(CALL);
      if (!span || at < span.start || at >= span.end) {
        violations.push(`${path}: the one refreshTrunkRef call must stay inside the declaration of refreshMergeSignalTrunk (its parameters or body), the mirror-bound refresh.`);
      }
    }
  }
  for (const path of Object.keys(ALLOWED)) {
    if (!sources.has(path) || count(REFERENCE, sources.get(path) ?? "") === 0) {
      violations.push(`${path} no longer references refreshTrunkRef: the allowlist is stale. Update it in a reviewed change to this guard.`);
    }
  }
  return violations;
}

function readSources(): Map<string, string> {
  const sources = new Map<string, string>();
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && !entry.name.startsWith(".")) walk(path);
      } else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) {
        sources.set(relative(REPO_ROOT, path).split(sep).join("/"), readFileSync(path, "utf8"));
      }
    }
  };
  for (const root of SCAN_ROOTS) walk(join(REPO_ROOT, root));
  return sources;
}

const MIRROR_SOURCE = [
  'import { refreshTrunkRef } from "@/lib/work-capsules/git-scanner";',
  "export async function refreshMergeSignalTrunk() {",
  "  return refreshTrunkRef(mirror.root, { anonymousHttps: true });",
  "}",
  "export function other() {}",
  "",
].join("\n");
const DEFINITION_SOURCE = "export async function refreshTrunkRef(repoRoot: string) { return repoRoot; }\n";
const compliant = () => new Map([[MIRROR_REFRESH, MIRROR_SOURCE], [DEFINITION, DEFINITION_SOURCE]]);

describe("only the merge-read mirror refresh may call refreshTrunkRef from the completion path", () => {
  it("holds for the real tree", () => {
    const sources = readSources();
    expect(sources.size).toBeGreaterThan(50);
    expect(sources.has(MIRROR_REFRESH)).toBe(true);
    expect(sources.has(DEFINITION)).toBe(true);
    expect(findTrunkRefreshViolations(sources)).toEqual([]);
  });

  it("accepts the compliant shape", () => {
    expect(findTrunkRefreshViolations(compliant())).toEqual([]);
  });

  it("goes red for a new caller handing a root to the helper", () => {
    const sources = compliant();
    sources.set("apps/web/lib/backlog/acceptance-sweep/new-sweep.ts",
      'import { refreshTrunkRef } from "@/lib/work-capsules/git-scanner";\nawait refreshTrunkRef(process.cwd());\n');
    const violations = findTrunkRefreshViolations(sources);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("apps/web/lib/backlog/acceptance-sweep/new-sweep.ts");
  });

  it("goes red for an aliased import, a namespace call and a dynamic import", () => {
    for (const code of [
      'import { refreshTrunkRef as refresh } from "@/lib/work-capsules/git-scanner";\nrefresh(root);\n',
      'import * as scanner from "@/lib/work-capsules/git-scanner";\nscanner.refreshTrunkRef(root);\n',
      'const { refreshTrunkRef } = await import("@/lib/work-capsules/git-scanner");\nreturn refreshTrunkRef(root);\n',
    ]) {
      const sources = compliant();
      sources.set("apps/web/lib/work-capsules/new-reader.ts", code);
      expect(findTrunkRefreshViolations(sources), code).toHaveLength(1);
    }
  });

  it("goes red for a second call or a call moved out of the mirror refresh", () => {
    const second = compliant();
    second.set(MIRROR_REFRESH, `${MIRROR_SOURCE}export function leak(root: string) { return refreshTrunkRef(root); }\n`);
    expect(findTrunkRefreshViolations(second).join("\n")).toContain("must have 2 reference(s) and 1 call(s)");

    const moved = compliant();
    moved.set(MIRROR_REFRESH, [
      'import { refreshTrunkRef } from "@/lib/work-capsules/git-scanner";',
      "export function early(root: string) { return refreshTrunkRef(root); }",
      "export async function refreshMergeSignalTrunk() { return 1; }",
      "",
    ].join("\n"));
    expect(findTrunkRefreshViolations(moved).join("\n")).toContain("must stay inside the declaration of refreshMergeSignalTrunk");
  });

  it("goes red for the only call in a non-exported helper between the function and the next export (Grok FAIL d57146f6)", () => {
    const sources = compliant();
    sources.set(MIRROR_REFRESH, [
      'import { refreshTrunkRef } from "@/lib/work-capsules/git-scanner";',
      "export async function refreshMergeSignalTrunk(roots: readonly string[] = [], refresh = noop) {",
      "  return refresh(roots[0]);",
      "}",
      "",
      "const FRESHNESS = 1;",
      "function helperBeforeNextExport(root: string) { return refreshTrunkRef(root); }",
      "",
      "export type Later = string;",
      "",
    ].join("\n"));
    const violations = findTrunkRefreshViolations(sources);
    expect(violations.join("\n")).toContain("must stay inside the declaration of refreshMergeSignalTrunk");
  });

  it("accepts the default-parameter call, braces in strings and comments, and a later export", () => {
    const sources = compliant();
    sources.set(MIRROR_REFRESH, [
      'import { refreshTrunkRef } from "@/lib/work-capsules/git-scanner";',
      "/** a } stray brace in a comment { */",
      "export async function refreshMergeSignalTrunk(",
      "  roots: readonly string[] = [],",
      "  refresh = (root: string) => refreshTrunkRef(root, { timeoutMs: 15_000 }),",
      "): Promise<string> {",
      '  const note = "}";',
      "  return refresh(roots[0]) && note;",
      "}",
      "",
      "export type Later = string;",
      "",
    ].join("\n"));
    expect(findTrunkRefreshViolations(sources)).toEqual([]);
  });

  it("brace matching reads the declaration whole and refuses what it cannot read", () => {
    const text = "export async function f(a = (x) => { return 1; }) {\n  if (a) { return 2; }\n}\nconst after = 1;\n";
    const span = declarationSpan(text, "export async function f(");
    expect(text.slice(span?.start, span?.end)).not.toContain("const after");
    expect(text.slice(span?.start, span?.end).endsWith("  if (a) { return 2; }\n}")).toBe(true);
    expect(declarationSpan(text, "export async function missing(")).toBeNull();
    expect(declarationSpan("export async function f(a) {\n  if (a) {\n", "export async function f(")).toBeNull();
  });

  it("goes red for a wrapper or re-export added beside the definition", () => {
    const sources = compliant();
    sources.set(DEFINITION, `${DEFINITION_SOURCE}export const refreshAny = (root: string) => refreshTrunkRef(root);\n`);
    expect(findTrunkRefreshViolations(sources).join("\n")).toContain(DEFINITION);
  });

  it("goes red when the allowlist goes stale", () => {
    const sources = compliant();
    sources.set(MIRROR_REFRESH, "export async function refreshMergeSignalTrunk() {}\n");
    expect(findTrunkRefreshViolations(sources).join("\n")).toContain("allowlist is stale");
  });

  it("scans non-test source in its two roots only, and the queue job stays outside it", () => {
    const paths = [...readSources().keys()];
    expect(paths.some((path) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path))).toBe(false);
    expect(paths.every((path) => SCAN_ROOTS.some((root) => path.startsWith(`${root}/`)))).toBe(true);
    expect(paths).not.toContain("apps/web/lib/queue/functions/code-graph-reconcile.ts");
  });
});
