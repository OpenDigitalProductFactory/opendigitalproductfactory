// BI-D2DFD4B9: the squash commit is the only place the completion gate reads a
// PR's own prevention declaration (apps/web/lib/backlog/defect-prevention.ts
// accepts `Merged PR: #N` only when an exact `Prevents BI-x` line is in the
// immutable squash message). This repo squash-merges with the branch's commit
// messages, so the line must be in a commit message — not only in the PR body.
//
// The tool must carry an author's explicit declaration into that message. It
// must never decide on its own that a fix is also a prevention.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as declaration from "./prevention-declaration.mjs";

import {
  commitBody,
  declaresPrevention,
  planPreventionDeclaration,
  isRegressionGuardFile,
  hasSurvivingGuard,
} from "./prevention-declaration.mjs";

const TEST_FILE = [{ status: "A", mode: "100644", path: "scripts/lib/merge-delivery-signal.test.mjs" }];
const SOURCE_FILE = [{ status: "M", mode: "100644", path: "scripts/lib/merge-delivery-signal.mjs" }];

test("the line must be exact and alone, as the completion gate reads it", () => {
  assert.equal(declaresPrevention("fix\n\nPrevents BI-AB12CD34\n", "BI-AB12CD34"), true);
  assert.equal(declaresPrevention("fix\r\n  Prevents BI-AB12CD34  \r\n", "BI-AB12CD34"), true);
  // A mention, a trailing clause, another id's prefix or a Backlog citation is not a declaration.
  assert.equal(declaresPrevention("Backlog: BI-AB12CD34", "BI-AB12CD34"), false);
  assert.equal(declaresPrevention("this Prevents BI-AB12CD34 recurring", "BI-AB12CD34"), false);
  assert.equal(declaresPrevention("Prevents BI-AB12CD34-2", "BI-AB12CD34"), false);
  assert.equal(declaresPrevention("Prevents BI-AB12CD34", "BI-AB12CD3"), false);
});

test("a declared prevention is inserted verbatim into the commit message, once", () => {
  const plan = planPreventionDeclaration({
    message: "fix: isolate the mirror\n\nBacklog: BI-8FA70D85\n",
    prevents: ["BI-8FA70D85"],
    changes: [...SOURCE_FILE, ...TEST_FILE],
    priorBodies: [],
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.message, "fix: isolate the mirror\n\nBacklog: BI-8FA70D85\nPrevents BI-8FA70D85\n");
  assert.equal(declaresPrevention(plan.message, "BI-8FA70D85"), true);

  // Re-running over a message that already carries it adds nothing.
  const again = planPreventionDeclaration({ message: plan.message, prevents: ["BI-8FA70D85"],
    changes: TEST_FILE, priorBodies: [] });
  assert.equal(again.message, plan.message);
});

test("each declared defect gets its own exact line", () => {
  const plan = planPreventionDeclaration({
    message: "fix: two defects\n",
    prevents: ["BI-AAAA1111", "BI-BBBB2222"],
    changes: TEST_FILE,
    priorBodies: [],
  });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.message.split("\n").filter((l) => l.startsWith("Prevents ")),
    ["Prevents BI-AAAA1111", "Prevents BI-BBBB2222"]);
});

test("a prevention claim without a regression guard in the change is refused, not inserted", () => {
  const plan = planPreventionDeclaration({
    message: "fix: isolate the mirror\n",
    prevents: ["BI-8FA70D85"],
    changes: SOURCE_FILE,
    priorBodies: [],
  });
  assert.equal(plan.ok, false);
  assert.match(plan.message, /regression guard|test file/i);
  assert.equal(plan.message.includes("Prevents BI-8FA70D85\n"), false);
});

test("a break-fix declared without a prevention disposition is refused before gating", () => {
  const plan = planPreventionDeclaration({
    message: "fix: isolate the mirror\n",
    breakFix: ["BI-8FA70D85"],
    changes: [...SOURCE_FILE, ...TEST_FILE],
    priorBodies: [],
  });
  assert.equal(plan.ok, false);
  assert.match(plan.message, /BI-8FA70D85/);
  assert.match(plan.next, /--prevents BI-8FA70D85/);
  assert.match(plan.next, /--prevention-elsewhere BI-8FA70D85/);
});

test("a break-fix that sends its prevention elsewhere is not labelled as prevention", () => {
  const plan = planPreventionDeclaration({
    message: "fix: isolate the mirror\n",
    breakFix: ["BI-8FA70D85"],
    preventionElsewhere: ["BI-8FA70D85"],
    changes: [...SOURCE_FILE, ...TEST_FILE],
    priorBodies: [],
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.message, "fix: isolate the mirror\n");
});

test("a break-fix declared with --prevents satisfies its own disposition", () => {
  const plan = planPreventionDeclaration({
    message: "fix: isolate the mirror\n",
    breakFix: ["BI-8FA70D85"],
    prevents: ["BI-8FA70D85"],
    changes: TEST_FILE,
    priorBodies: [],
  });
  assert.equal(plan.ok, true);
  assert.equal(declaresPrevention(plan.message, "BI-8FA70D85"), true);
});

test("a fix PR that only cites a Backlog item is never labelled as prevention", () => {
  const plan = planPreventionDeclaration({
    message: "fix: isolate the mirror\n\nBacklog: BI-8FA70D85\n",
    changes: [...SOURCE_FILE, ...TEST_FILE],
    priorBodies: [],
  });
  assert.equal(plan.ok, true);
  assert.equal(declaresPrevention(plan.message, "BI-8FA70D85"), false);
  // The cited item is surfaced so the author can declare, without being forced to.
  assert.deepEqual(plan.undeclaredCitations, ["BI-8FA70D85"]);
});

test("already-committed work is verified, never rewritten", () => {
  const prior = ["Backlog: BI-8FA70D85\n"];
  const missing = planPreventionDeclaration({ message: null, prevents: ["BI-8FA70D85"],
    changes: TEST_FILE, priorBodies: prior });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /already committed/i);
  assert.match(missing.next, /new commit|amend/i);

  const present = planPreventionDeclaration({ message: null, prevents: ["BI-8FA70D85"],
    changes: TEST_FILE, priorBodies: [...prior, "Prevents BI-8FA70D85\n"] });
  assert.equal(present.ok, true);
  assert.equal(present.message, null);
});

test("malformed item ids are refused, never normalised into a declaration", () => {
  for (const bad of ["bi-8fa70d85", "BI-", "BI-8FA70D85 ", "8FA70D85", "BI-X\nPrevents BI-Y"]) {
    const plan = planPreventionDeclaration({ message: "fix\n", prevents: [bad],
      changes: TEST_FILE, priorBodies: [] });
    assert.equal(plan.ok, false, JSON.stringify(bad));
  }
});

test("only test files count as a regression guard", () => {
  for (const file of ["a.test.ts", "a/b.test.mjs", "a/b.spec.tsx", "scripts/x_test.py", "apps/web/lib/x.pg.test.ts"]) {
    assert.equal(isRegressionGuardFile(file), true, file);
  }
  for (const file of ["scripts/lib/test-helper.mjs", "docs/testing/pre-pr-gate.md", "apps/web/lib/contest.ts", "a.test.md"]) {
    assert.equal(isRegressionGuardFile(file), false, file);
  }
});

// Finding 1 (Codex review of 6e6e39ec): the server reads the landed Git BODY.
// In a squash, each branch commit's subject becomes a "* " bullet, so only a
// body line survives as an exact line.
test("a declaration is written after a real subject/body separator, never as the subject", () => {
  const plan = planPreventionDeclaration({ message: "Prevents BI-8FA70D85", prevents: ["BI-8FA70D85"],
    changes: TEST_FILE, priorBodies: [] });
  assert.equal(plan.ok, true);
  assert.equal(plan.message, "Prevents BI-8FA70D85\n\nPrevents BI-8FA70D85\n");
  assert.equal(declaresPrevention(commitBody(plan.message).body, "BI-8FA70D85"), true);

  // A subject paragraph with no blank line is all subject; the line still goes after a separator.
  const wrapped = planPreventionDeclaration({ message: "fix: a\nBacklog: BI-8FA70D85\n", prevents: ["BI-8FA70D85"],
    changes: TEST_FILE, priorBodies: [] });
  assert.equal(wrapped.message, "fix: a\nBacklog: BI-8FA70D85\n\nPrevents BI-8FA70D85\n");
});

test("a subject-only line is not a declaration, and a blank subject is refused", () => {
  assert.equal(commitBody("Prevents BI-AB12CD34\n").body, "");
  const verified = planPreventionDeclaration({ message: null, prevents: ["BI-AB12CD34"],
    changes: TEST_FILE, priorBodies: [""] });
  assert.equal(verified.ok, false);
  for (const blank of ["", "\n", "  \n\n  \n", "\n\nPrevents BI-AB12CD34\n"]) {
    const plan = planPreventionDeclaration({ message: blank, prevents: ["BI-AB12CD34"],
      changes: TEST_FILE, priorBodies: [] });
    assert.equal(plan.ok, blank === "\n\nPrevents BI-AB12CD34\n", JSON.stringify(blank));
  }
  // The server-visible shape of a squash: the subject becomes a bullet, body lines stay exact.
  const squashed = "* Prevents BI-AB12CD34\n\nPrevents BI-AB12CD34";
  assert.equal(declaresPrevention("* Prevents BI-AB12CD34", "BI-AB12CD34"), false);
  assert.equal(declaresPrevention(squashed, "BI-AB12CD34"), true);
});

test("commitBody follows Git: the first paragraph is the subject", () => {
  assert.deepEqual(commitBody("s\n\nb1\nb2\n"), { subject: "s", body: "b1\nb2\n" });
  assert.deepEqual(commitBody("s1\ns2\n\nb\n"), { subject: "s1\ns2", body: "b\n" });
  assert.deepEqual(commitBody("s\r\n\r\nb\r\n"), { subject: "s", body: "b\r\n" });
  assert.deepEqual(commitBody("only subject"), { subject: "only subject", body: "" });
});

// Finding 3: presence of a test path is not enough; a deletion is not a guard.
test("a deleted or renamed-away test is not a surviving regression guard", () => {
  assert.equal(hasSurvivingGuard([{ status: "D", mode: "000000", path: "a.test.mjs" }, { status: "M", mode: "100644", path: "a.mjs" }]), false);
  assert.equal(hasSurvivingGuard([{ status: "A", mode: "100644", path: "a.test.mjs" }]), true);
  assert.equal(hasSurvivingGuard([{ status: "M", mode: "100755", path: "a.spec.ts" }]), true);
  assert.equal(hasSurvivingGuard([{ status: "T", mode: "100644", path: "a.test.mjs" }]), false);
  const plan = planPreventionDeclaration({ message: "fix\n", prevents: ["BI-8FA70D85"],
    changes: [{ status: "D", mode: "000000", path: "scripts/lib/x.test.mjs" }, ...SOURCE_FILE], priorBodies: [] });
  assert.equal(plan.ok, false);
  assert.match(plan.message, /sanity check|added or modified/i);
});

// Hygiene (Codex re-review): a dangling symlink named *.test.mjs is not a test.
test("only a regular file counts as a surviving guard, not a symlink or submodule", () => {
  assert.equal(hasSurvivingGuard([{ status: "A", mode: "120000", path: "a.test.mjs" }]), false);
  assert.equal(hasSurvivingGuard([{ status: "A", mode: "160000", path: "a.test.mjs" }]), false);
  assert.equal(hasSurvivingGuard([{ status: "A", path: "a.test.mjs" }]), false, "an unknown mode is not assumed regular");
});

// P2-3: the server reader splits git output on U+001E/U+001F (merge-delivery-signal.ts
// readTrunkCommits), so a body containing either is truncated before a later exact
// line. A declaration on such a message cannot be relied on; refuse rather than verify it.
test("a declared path refuses transport-unsafe separator characters in the message or any commit body", () => {
  for (const unsafe of ["\x1e", "\x1f", "\0"]) {
    const message = planPreventionDeclaration({ message: `fix: x\n\nnoise${unsafe}\nBacklog: BI-AB12CD34\n`,
      prevents: ["BI-AB12CD34"], changes: TEST_FILE, priorBodies: [] });
    assert.equal(message.ok, false, JSON.stringify(unsafe));
    assert.match(message.message, /separator|U\+001E|U\+001F/i);
    const body = planPreventionDeclaration({ message: null, prevents: ["BI-AB12CD34"],
      changes: TEST_FILE, priorBodies: [`noise${unsafe}\nPrevents BI-AB12CD34\n`] });
    assert.equal(body.ok, false, JSON.stringify(unsafe));
  }
  // Ordinary landings are untouched: with nothing declared the characters are not examined.
  const ordinary = planPreventionDeclaration({ message: "feat: x\n\nnoise\x1e\n", changes: null, priorBodies: ["a\x1fb"] });
  assert.equal(ordinary.ok, true);
});

// P2-2: the early preflight has no candidate data, so it must not judge the guard.
test("a null change list skips the guard check; flags and dispositions are still judged", () => {
  const ok = planPreventionDeclaration({ message: "fix: x\n", prevents: ["BI-AB12CD34"], changes: null, priorBodies: [] });
  assert.equal(ok.ok, true);
  assert.match(ok.message, /^Prevents BI-AB12CD34$/m);
  const refused = planPreventionDeclaration({ message: "fix: x\n", breakFix: ["BI-AB12CD34"], changes: null, priorBodies: [] });
  assert.equal(refused.ok, false);
});

// ── Codex FAIL c8c27d6b: the framing rule covers the whole message, every subject and the title ──
const UNSAFE = ["\x00", "\x1e", "\x1f"];
const declared = (extra) => ({ prevents: ["BI-8FA70D85"], changes: [...SOURCE_FILE, ...TEST_FILE], priorBodies: [], ...extra });

test("a separator in the planned SUBJECT refuses a declaration, not only one in the body", () => {
  for (const unsafe of UNSAFE) {
    const plan = planPreventionDeclaration(declared({ message: `fix: isolate${unsafe} the mirror\n\nBacklog: BI-8FA70D85\n` }));
    assert.equal(plan.ok, false, JSON.stringify(unsafe));
    assert.equal(plan.step, "prevention");
  }
});

test("a separator in any committed subject or the PR title refuses a declaration", () => {
  for (const unsafe of UNSAFE) {
    const subject = planPreventionDeclaration(declared({ message: null, priorBodies: ["Prevents BI-8FA70D85\n"], subjects: [`fix: a${unsafe}b`] }));
    assert.equal(subject.ok, false, `subject ${JSON.stringify(unsafe)}`);
    const title = planPreventionDeclaration(declared({ message: null, priorBodies: ["Prevents BI-8FA70D85\n"], subjects: ["fix: a"], title: `fix: t${unsafe}` }));
    assert.equal(title.ok, false, `title ${JSON.stringify(unsafe)}`);
  }
  const clean = planPreventionDeclaration(declared({ message: null, priorBodies: ["Prevents BI-8FA70D85\n"], subjects: ["fix: a"], title: "fix: t" }));
  assert.equal(clean.ok, true);
});

test("with nothing declared no text is examined for separators", () => {
  const plan = planPreventionDeclaration({ message: "fix\x1e: x\n", changes: null, priorBodies: [] , title: "t\x1f", subjects: ["s\x00"] });
  assert.equal(plan.ok, true);
});

test("the exact-line reading stays body-only: a Prevents line in a subject or title never satisfies it", () => {
  const plan = planPreventionDeclaration(declared({ message: null, priorBodies: [""], subjects: ["Prevents BI-8FA70D85"], title: "Prevents BI-8FA70D85" }));
  assert.equal(plan.ok, false);
});

// ── Codex FAIL c8c27d6b P2: flag and disposition validation is its own step ──
test("flag validation names a break-fix with no disposition without any message or Git", () => {
  const refusal = declaration.validateDeclarationFlags({ prevents: [], breakFix: ["BI-8FA70D85"], preventionElsewhere: [] });
  assert.equal(refusal?.step, "prevention");
  assert.match(refusal.message, /BI-8FA70D85/);
  assert.equal(declaration.validateDeclarationFlags({ prevents: ["BI-8FA70D85"], breakFix: ["BI-8FA70D85"], preventionElsewhere: [] }), null);
  assert.equal(declaration.validateDeclarationFlags({ prevents: [], breakFix: [], preventionElsewhere: [] }), null);
  assert.equal(declaration.validateDeclarationFlags({ prevents: ["nope"], breakFix: [], preventionElsewhere: [] })?.step, "prevention");
  assert.equal(declaration.validateDeclarationFlags({ prevents: ["BI-1"], breakFix: [], preventionElsewhere: ["BI-1"] })?.step, "prevention");
});
