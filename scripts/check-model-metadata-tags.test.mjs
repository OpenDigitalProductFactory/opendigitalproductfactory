// Self-tests for the model metadata guard and its CLI rewrite.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { evaluate, REPO_ROOT } from "./check-model-metadata-tags.mjs";

const parsedFixture = ({ tagged = [], untagged = [], issues = [] } = {}) => ({
  entries: tagged.map((model) => ({ model, table: model, file: "f.prisma", line: 1, metadata: {} })),
  untagged: untagged.map((model) => ({ model, table: model, file: "f.prisma", line: 1 })),
  issues,
});

test("a persistent model with no tag and not in the baseline is a hard failure", () => {
  const r = evaluate(parsedFixture({ tagged: ["A"], untagged: ["Brand"] }), new Set());
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /Brand: persistent model carries no \/\/\/ @dpf tag/);
  assert.deepEqual(r.newGaps, ["Brand"]);
});

test("a baselined untagged model passes, and a baselined model that gained a tag is reported as ratchetable", () => {
  const r = evaluate(parsedFixture({ tagged: ["Old"], untagged: ["Legacy"] }), new Set(["Legacy", "Old"]));
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.nowTagged, ["Old"]);
});

test("a parser issue (bad vocabulary, stray tag) is always a hard failure even for baselined models", () => {
  const r = evaluate(
    parsedFixture({ untagged: ["Legacy"], issues: [{ file: "f.prisma", line: 3, model: "Legacy", message: 'lifecycle "forever" is not one of ...' }] }),
    new Set(["Legacy"]),
  );
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /lifecycle "forever"/);
});

test("a baselined model that no longer exists is reported so the baseline can only shrink honestly", () => {
  const r = evaluate(parsedFixture({ tagged: ["A"] }), new Set(["Gone"]));
  assert.deepEqual(r.vanished, ["Gone"]);
});

test("--update shrinks the baseline and preserves its current owner and expiry", (t) => {
  const fixture = mkdtempSync(join(realpathSync(tmpdir()), "dpf-model-metadata-"));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  for (const rel of [
    "scripts/check-model-metadata-tags.mjs",
    "scripts/lib/baseline-budget.mjs",
    "packages/db/src/model-metadata.ts",
  ]) {
    const dest = join(fixture, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(REPO_ROOT, rel), dest);
  }
  symlinkSync(join(REPO_ROOT, "node_modules"), join(fixture, "node_modules"), "junction");
  const schemaDir = join(fixture, "packages/db/prisma/schema");
  mkdirSync(schemaDir, { recursive: true });
  writeFileSync(join(schemaDir, "fixture.prisma"),
    "model Legacy {\n  id String @id\n}\n" +
    "/// @dpf lifecycle=operational retention=domain\nmodel NowTagged {\n  id String @id\n}\n");
  const baseline = join(fixture, "scripts/model-metadata-baseline.txt");
  writeFileSync(baseline, "# owner: fixture-architecture\n# expiry: 2027-04-14\nLegacy\nNowTagged\n");

  execFileSync(process.execPath, [join(fixture, "scripts/check-model-metadata-tags.mjs"), "--update"]);
  const rewritten = readFileSync(baseline, "utf8");
  assert.match(rewritten, /^# owner: fixture-architecture\n# expiry: 2027-04-14\n/);
  assert.deepEqual(rewritten.split("\n").filter((line) => line && !line.startsWith("#")), ["Legacy"]);
});
