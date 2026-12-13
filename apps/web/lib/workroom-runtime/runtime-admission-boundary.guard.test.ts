import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { extractStaticImports } from "@/lib/verify/bundle-boundary";

it.each(["runtime-commit.server.ts", "supervisor.ts"])("%s is independent of PR review and repair policy", file => {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const domain = /(?:^|\/)(?:build|change-review)\//;
  expect(extractStaticImports(source).filter(specifier => domain.test(specifier))).toEqual([]);
  expect(source).not.toMatch(/(?:from\s*|import\(\s*)["'][^"']*\/(?:build|change-review)\//);
  expect(source).not.toMatch(/\b(?:externalEvidenceRecord|taskRun)\s*\.\s*findFirst\b/);
});
