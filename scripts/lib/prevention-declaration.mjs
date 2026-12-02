// scripts/lib/prevention-declaration.mjs — carry an author's explicit
// break-fix prevention declaration into the squash commit (BI-D2DFD4B9).
//
// WHY. The completion gate (apps/web/lib/backlog/defect-prevention.ts) accepts
// a defect's `Merged PR: #N` prevention only when the immutable squash commit
// carries an exact `Prevents BI-x` line, read from the landed Git BODY. This
// repo squash-merges with the branch's commit messages: each branch commit's
// subject becomes a "* " bullet, and only its body lines survive as exact lines.
// So the declaration must be in a commit BODY, after a real subject/body
// separator; the PR description never reaches the squash. A squash cannot be
// amended afterwards (PR #7320 / BI-8FA70D85).
//
// WHAT IT WILL NOT DO. It never decides that a fix is also a prevention: the
// line is written only for an id the author named with --prevents, never from a
// `Backlog:` citation. It never rewrites a commit that already exists; it
// verifies it and says what to add.
//
// WHAT IT DOES NOT PROVE. A surviving added or modified test file in the change
// is a SANITY CHECK, not proof of a regression guard: an unrelated, skipped or
// empty test passes it. The author and the reviewer tie a meaningful test to
// each defect. `--prevention-elsewhere` is an author disposition only; this
// does not verify the linked record. The server verifies the claim and that
// implementation was delivered, not the test's meaning.

const ITEM_ID = /^BI-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const GUARD_FILE = /(?:\.(?:test|spec)\.(?:[cm]?[jt]sx?)|_test\.py)$/;

const refuse = (message, next) => ({ ok: false, step: "prevention", message, next });

/**
 * Split a commit message the way Git does for %s / %b: the first paragraph is
 * the subject, and everything after the first blank line is the body. A message
 * with no blank line has no body.
 */
export function commitBody(message) {
  const text = String(message ?? "").replace(/^(?:[ \t]*\r?\n)+/, "");
  const split = /^([\s\S]*?)\r?\n[ \t]*\r?\n([\s\S]*)$/.exec(text);
  return split ? { subject: split[1].trim(), body: split[2] } : { subject: text.trim(), body: "" };
}

/** The same exact-line reading the completion gate applies to the squash body. */
export function declaresPrevention(text, itemId) {
  return String(text ?? "").split(/\r?\n/).some((line) => line.trim() === `Prevents ${itemId}`);
}

/** A test-looking path. */
export function isRegressionGuardFile(path) {
  return GUARD_FILE.test(String(path).split("\\").join("/"));
}

/**
 * A test file that exists in the candidate: added or modified. A deletion, a
 * type change or an untouched file cannot be this change's guard. Sanity check only.
 * @param {{ status: string, path: string }[]} changes  `git diff --name-status` entries
 */
export function hasSurvivingGuard(changes) {
  return changes.some(({ status, path, mode }) => (status === "A" || status === "M")
    && (mode === "100644" || mode === "100755") && isRegressionGuardFile(path));
}

/** Characters the server-side Git reader uses as record/field separators, plus NUL. */
const TRANSPORT_UNSAFE = /[\x00\x1e\x1f]/;

/** Whether text carries a character the server's landed-commit reader uses as a separator. */
export const hasTransportUnsafe = (text) => text != null && TRANSPORT_UNSAFE.test(String(text));

function citedBacklogItems(texts) {
  const cited = [];
  for (const text of texts) {
    for (const line of String(text ?? "").split(/\r?\n/)) {
      const match = /^Backlog: (\S+)$/.exec(line.trim());
      if (match && ITEM_ID.test(match[1]) && !cited.includes(match[1])) cited.push(match[1]);
    }
  }
  return cited;
}

/**
 * Flag and disposition validation, on its own: it needs no message, no Git and no
 * working tree, so the landing tool runs it first, before any gate, whatever the
 * state of the branch. Returns a refusal or null.
 * @param {{ prevents?: string[], breakFix?: string[], preventionElsewhere?: string[] }} flags
 */
export function validateDeclarationFlags({ prevents = [], breakFix = [], preventionElsewhere = [] }) {
  for (const id of [...prevents, ...breakFix, ...preventionElsewhere]) {
    if (!ITEM_ID.test(id)) {
      return refuse(`${JSON.stringify(id)} is not a backlog item id (BI-...); nothing was written.`,
        "pass the exact id, for example --prevents BI-AB12CD34");
    }
  }
  const both = prevents.find((id) => preventionElsewhere.includes(id));
  if (both) {
    return refuse(`${both} is declared both as delivered here and as delivered elsewhere.`,
      `keep one of --prevents ${both} or --prevention-elsewhere ${both}`);
  }
  for (const id of breakFix) {
    if (!prevents.includes(id) && !preventionElsewhere.includes(id)) {
      return refuse(`${id} is declared as a break-fix this PR closes, but its prevention is not dispositioned.`
        + " This will not guess whether the fix also prevents recurrence.",
      `if this PR's own regression test is the prevention: --prevents ${id}; `
        + `if a separate hardening item, merged PR or recorded exception carries it: --prevention-elsewhere ${id} `
        + "(an author disposition only; the linked record is not verified here)");
    }
  }
  return null;
}

/**
 * @param {object} input
 * @param {string|null} input.message  planned commit message, or null when nothing will be committed
 * @param {string[]} [input.prevents]  ids whose prevention this PR delivers (author-declared)
 * @param {string[]} [input.breakFix]  ids of break-fix items this PR closes (author-declared)
 * @param {string[]} [input.preventionElsewhere]  break-fix ids whose prevention is delivered elsewhere
 * @param {{ status: string, path: string, mode: string }[]|null} input.changes  this PR's changes against its base
 *   (null: the early preflight, which reads no Git, so the guard check is left to the publication boundary)
 * @param {string[]} input.priorBodies  BODIES (%b) of the commits already on the branch
 * @param {string[]} [input.subjects]  SUBJECTS (%s) of the commits already on the branch
 * @param {string|null} [input.title]  the PR title, when one is supplied (it becomes the squash subject)
 * @returns {{ ok: true, message: string|null, undeclaredCitations: string[] }
 *   | { ok: false, step: "prevention", message: string, next: string }}
 */
export function planPreventionDeclaration({ message, prevents = [], breakFix = [], preventionElsewhere = [],
  changes, priorBodies, subjects = [], title = null }) {
  const flags = validateDeclarationFlags({ prevents, breakFix, preventionElsewhere });
  if (flags) return flags;
  if (prevents.length > 0 && changes !== null && !hasSurvivingGuard(changes)) {
    return refuse(`--prevents names ${prevents.join(", ")} but this change has no added or modified regular test file `
      + "(a deleted test does not count), so there is no regression guard in it to declare. "
      + "A test file is a sanity check, not proof the test guards the defect.",
    "add or update the regression test in this change, or use --prevention-elsewhere for a prevention delivered by other work");
  }

  const body = message === null ? "" : commitBody(message).body;
  const known = [body, ...priorBodies];
  // The server reads the landed squash through NUL/U+001E/U+001F framing, and the squash carries
  // every commit subject as a "* " bullet, the PR title as its subject and the body below them.
  // So the rule covers the whole planned message, every committed subject and the title, not the
  // body alone. The exact-line reading below stays body-only.
  const carried = [message, title, ...subjects, ...priorBodies];
  if (prevents.length + breakFix.length + preventionElsewhere.length > 0
      && carried.some(hasTransportUnsafe)) {
    return refuse("the commit message, a commit subject or body, or the PR title in this PR contains a NUL, U+001E or U+001F character. "
      + "The landed squash is read through those as record separators, so a declaration could be forged or lost.",
    "remove the control character from the message, commit subject or PR title, then re-run pnpm land");
  }
  const missing = prevents.filter((id) => !known.some((text) => declaresPrevention(text, id)));
  let planned = message;
  if (missing.length > 0) {
    if (message === null) {
      return refuse(`Prevention for ${missing.join(", ")} is not in the body of any commit in this PR, and the work is already committed.`
        + " An existing commit is verified here, not rewritten. A line in the subject does not count: the landed squash keeps only body lines.",
      `add a new commit (or amend the unpublished one) whose BODY, after the subject and a blank line, has ${missing.map((id) => `"Prevents ${id}"`).join(", ")} `
        + "on its own line, then re-run pnpm land");
    }
    const lead = message.replace(/^(?:[ \t]*\r?\n)+/, "");
    if (!lead.trim()) {
      return refuse("the commit message has no subject, so there is nowhere valid to put a declaration.",
        "write a subject line, a blank line, then the body");
    }
    const lines = missing.map((id) => `Prevents ${id}`).join("\n");
    planned = commitBody(lead).body.trim() === ""
      ? `${commitBody(lead).subject}\n\n${lines}\n`
      : `${lead.replace(/\s+$/, "")}\n${lines}\n`;
  }

  const dispositioned = new Set([...prevents, ...preventionElsewhere, ...breakFix]);
  const undeclaredCitations = citedBacklogItems(known)
    .filter((id) => !dispositioned.has(id) && !known.some((text) => declaresPrevention(text, id)));
  return { ok: true, message: planned, undeclaredCitations };
}
