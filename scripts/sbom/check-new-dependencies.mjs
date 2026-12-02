#!/usr/bin/env node
// scripts/sbom/check-new-dependencies.mjs
//
// The New Dependency Gate — kernel-selected #1 of the package-acquisition
// hardening program (principle_decide 2026-06-20: composite 9.39, margin 1.72,
// confidence high; top pulls "Least privilege / deny by default", "Build Gate
// Mandatory", "Never adopt an unvetted external tool"). The kernel also ranked a
// manual vetting *checklist* LAST — it scored negative on "Do the work; don't
// task the operator" — so this gate AUTOMATES the front door instead: nothing
// becomes a direct dependency without a deliberate, recorded acknowledgement.
//
// What it does: fails a PR that adds a DIRECT dependency (a package a workspace
// declares) not already acknowledged in sbom/dependency-allowlist.json. New
// transitive packages ride in via direct deps and are covered by the OSV scan
// (scan-dependencies.mjs) + reduction guard (check-sbom-drift.mjs); the
// *acquisition decision* lives at the direct-dep boundary, which is what this
// governs. Pure Node, network-free — safe as a required CI check.
//
// Vetting a new dependency before you acknowledge it: provenance (npm
// attestation), package age + download count, maintainer count, license,
// `pnpm scan:deps` (OSV), and whether an existing dependency already covers it.
// Record the outcome in the allowlist entry's `note`.
//
// Retired names: the allowlist's `retired` map lists packages a recorded
// decision removed (plan 2026-09-08 §7). The gate refuses one outright, and
// --update-allowlist never re-acknowledges it. Reversing a retirement is a
// deliberate edit: delete its `retired` entry, with the reason, in the PR.
//
// Usage:
//   node scripts/sbom/check-new-dependencies.mjs                  # gate (CI / pre-PR)
//   node scripts/sbom/check-new-dependencies.mjs --update-allowlist  # acknowledge current set

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { listAllDirectDependencies } from "./direct-dependencies.mjs";
import {
  DEPENDENCY_DISPOSITION_MATRIX_PATH,
  matrixDrift,
  renderDependencyDispositionMatrix,
  validateDependencyDispositions,
} from "./dependency-dispositions.mjs";

const snapshot = process.env.DPF_PR_VERIFY_SNAPSHOT;
const ROOT = snapshot ? resolve(snapshot) : resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const policyFailure = snapshot ? 3 : 1;
const ALLOWLIST_PATH = join(ROOT, "sbom", "dependency-allowlist.json");
const update = process.argv.includes("--update-allowlist");

function loadAllowlist() {
  try {
    return JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
  } catch {
    return null;
  }
}

const NOTE = "Acknowledged DIRECT dependencies and canonical keep/reduce/absorb dispositions. The New Dependency Gate (scripts/sbom/check-new-dependencies.mjs) fails a PR that adds an unlisted direct dependency, leaves a new external package without a complete disposition, or drifts the generated matrix. Add an entry ONLY after vetting provenance, package age and downloads, maintainers, license, `pnpm scan:deps` (OSV), overlap with existing dependencies, and the ongoing disposition. See docs/architecture/dependency-reduction-routine.md.";

/** Declared direct dependencies that a recorded decision retired. */
export function findRetiredInUse(declaredNames, retired = {}) {
  return [...declaredNames].filter((name) => Object.hasOwn(retired, name)).sort();
}

export { listAllDirectDependencies } from "./direct-dependencies.mjs";

/** Build the next allowlist without silently deciding the posture of a new package. */
export function createUpdatedAllowlist(current, priorAllowlist, today) {
  const prior = priorAllowlist?.dependencies ?? {};
  const retired = priorAllowlist?.retired ?? {};
  const dependencies = {};
  for (const name of [...current.keys()].sort()) {
    if (Object.hasOwn(retired, name)) continue;
    const info = current.get(name);
    dependencies[name] = prior[name] ?? {
      added: today,
      workspaces: [...info.workspaces].sort(),
      kinds: [...info.kinds].sort(),
      note: "Vetting pending — record provenance, maintenance, license, OSV result, overlap review, and a keep/reduce/absorb disposition.",
    };
  }
  return { note: priorAllowlist?.note ?? NOTE, dependencies, retired };
}

function main() {
  const current = listAllDirectDependencies(ROOT); // Map<name,{workspaces:Set,kinds:Set}>
  const today = new Date().toISOString().slice(0, 10);

  if (snapshot && update) throw new Error("snapshot is read-only");
  if (update) {
    const priorAllowlist = loadAllowlist();
    const next = createUpdatedAllowlist(current, priorAllowlist, today);
    writeFileSync(ALLOWLIST_PATH, JSON.stringify(next, null, 2) + "\n");
    process.stdout.write(`Allowlist updated: ${ALLOWLIST_PATH} (${Object.keys(next.dependencies).length} direct deps acknowledged). New external entries remain incomplete until their disposition, rationale, and evidence are recorded.\n`);
    return;
  }

  const allow = loadAllowlist();
  if (!allow) {
    process.stderr.write(`::error::No dependency allowlist at ${ALLOWLIST_PATH}. Seed it with: node scripts/sbom/check-new-dependencies.mjs --update-allowlist\n`);
    process.exit(1);
  }
  const retiredInUse = findRetiredInUse(current.keys(), allow.retired);
  if (retiredInUse.length) {
    process.stderr.write(
      [
        `::error::Retired dependenc${retiredInUse.length === 1 ? "y" : "ies"} declared again: ${retiredInUse.join(", ")}`,
        ...retiredInUse.map((n) => `    - ${n}: ${allow.retired[n].reason}`),
        "",
        "  A recorded decision removed this package. Use what replaced it. To reverse the",
        "  decision, delete its `retired` entry in sbom/dependency-allowlist.json in the same PR",
        "  and say why in the PR description.",
        "",
      ].join("\n"),
    );
    process.exit(policyFailure);
  }

  const acknowledged = new Set(Object.keys(allow.dependencies || {}));
  const newNames = [...current.keys()].filter((n) => !acknowledged.has(n)).sort();
  const removed = [...acknowledged].filter((n) => !current.has(n)).sort();

  if (removed.length) {
    process.stdout.write(`Note: ${removed.length} acknowledged dep(s) no longer declared (prune from allowlist when convenient): ${removed.slice(0, 20).join(", ")}\n`);
  }

  if (newNames.length) {
    process.stderr.write(
      [
        `::error::${newNames.length} new direct dependenc${newNames.length === 1 ? "y" : "ies"} not acknowledged in sbom/dependency-allowlist.json:`,
        ...newNames.map((n) => {
          const info = current.get(n);
          return `    - ${n}  (${[...info.kinds].join("/")} in ${[...info.workspaces].join(", ")})`;
        }),
        "",
        "  Acquiring a new package adds supply-chain surface. Before acknowledging, vet it:",
        "    provenance · package age + downloads · maintainers · license · `pnpm scan:deps` (OSV) · is it already covered?",
        "  Then record the decision:",
        "    node scripts/sbom/check-new-dependencies.mjs --update-allowlist   (edit the entry's `note` with what you found)",
        "",
      ].join("\n"),
    );
    process.exit(policyFailure);
  }

  const dispositionIssues = validateDependencyDispositions(current, allow);
  if (dispositionIssues.length) {
    process.stderr.write(
      [
        `::error::${dispositionIssues.length} direct external dependency disposition issue${dispositionIssues.length === 1 ? "" : "s"} in sbom/dependency-allowlist.json:`,
        ...dispositionIssues.map(({ name, code, message }) => `    - ${name}: ${code} — ${message}`),
        "",
        "  Record one keep/reduce/absorb disposition, rationale, and evidence reference for each package.",
        "  Reduce and absorb decisions must point at their concrete delivery route.",
        "",
      ].join("\n"),
    );
    process.exit(policyFailure);
  }

  const expectedMatrix = renderDependencyDispositionMatrix(current, allow);
  let actualMatrix = "";
  try {
    actualMatrix = readFileSync(snapshot ? join(ROOT, "sbom", "dependency-disposition-matrix.md") : DEPENDENCY_DISPOSITION_MATRIX_PATH, "utf8");
  } catch {
    // A missing generated matrix is drift.
  }
  const drift = matrixDrift(expectedMatrix, actualMatrix);
  if (drift) {
    process.stderr.write(`::error::${drift}\n`);
    process.exit(policyFailure);
  }

  process.stdout.write(`OK — no new direct dependencies (${acknowledged.size} acknowledged); external dispositions and matrix are current.\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
