# Local Dependency Health — SBOM, Reduction & Vulnerability Routine

_Status: active · Owner: platform / assurance · Added 2026-06-20_

The platform's dependency-health routine, generated from `pnpm-lock.yaml`. It
**makes up for what GitHub Dependabot does automatically** — because a DPF
install running on **local / self-hosted git has no Dependabot at all**. It runs
two axes, both GitHub-free and pure-Node (no `pnpm install` required):

1. **Reduction / efficiency** — whole-tree SBOM + version fan-out analysis.
2. **Security / vulnerability / lifecycle** — OSV vulnerability scan over the SBOM.

## The two axes (and where Dependabot fits)

| Axis | Mechanism (this repo) | GitHub-native equivalent |
| --- | --- | --- |
| **Reduction / efficiency** | `generate-platform-sbom.mjs` + `check-sbom-drift.mjs` | *none* — Dependabot bumps one package at a time and can't see cross-workspace version consistency |
| **Security / vulnerability / lifecycle** | `scan-dependencies.mjs` (OSV.dev) | **Dependabot** security alerts |
| Per-container SBOM at release | `publish-image.yml` (`sbom: true`) | — |

OSV.dev aggregates the **GitHub Advisory Database (GHSA)**, so the scanner
surfaces the *same advisories* Dependabot would — it just doesn't depend on
GitHub. On this GitHub-hosted repo the scanner runs alongside Dependabot
(belt-and-suspenders + a PR gate Dependabot doesn't provide, and a daily dogfood
of the engine). On a **customer's local/self-hosted install it is the only
vulnerability feed** — see "The customer-install gap" below.

## SBOM generation

`node scripts/sbom/generate-platform-sbom.mjs` (alias `pnpm sbom`) reads
`pnpm-lock.yaml` and writes to `sbom/`:

- `dpf-platform-sbom.cdx.json` — CycloneDX 1.7 (every resolved npm component +
  published container images). Same format/spec as the per-build generator in
  `apps/web/lib/assurance/cyclonedx-generator.ts`.
- `dpf-platform-sbom-analysis.json` / `.md` — the reduction analysis.

Generated outputs regenerate on every dependency change and are **not committed**
(see `.gitignore`); CI uploads them as artifacts. Only the two small anchors —
`sbom/baseline.json` (drift) and `sbom/vuln-baseline.json` (accepted advisories)
— are tracked.

On install or reseed, the same generator is also the sole source for the
Digital Product Factory Portal's current `BomDocument`. The seed derives a
deterministic document identity from the normalized lockfile, replaces that
document's occurrences transactionally, supersedes older platform documents,
and links components through the shared `CatalogIdentity` key. Operators read
that persisted graph at **Digital Product > Operate > Dependencies**; no
route-local platform component list owns a competing currency record.

## Axis 1 — reduction / efficiency

The analysis tiers duplicate package versions so signal separates from noise:

- **Tier 1 — first-party divergence.** *Our own* declarations resolve to >1
  version (`typescript` `^6.0.3` in most workspaces but `^5.9.3`/`^5.7.3` in a
  few). Fully controllable. **Hard-gated.**
- **Tier 2 — safe `pnpm dedupe` candidates.** Same major, minor/patch drift.
- **Tier 3 — transitive multi-major.** Pulled by deep transitives/peers
  (`commander`, `chalk`, `ansi-*`). Mostly accept.
- **Direct-but-transitive.** We declare it, our specifiers already agree (`zod`
  `^4`, `undici` `^8`, `@types/node` `^26`); extra versions are transitive.

`scripts/sbom/check-sbom-drift.mjs` (`pnpm check:sbom-drift`) **hard-fails a PR**
that introduces a *new* Tier-1 split (`SBOM Divergence Guard` job in `ci.yml`).
Accepted splits live in `sbom/baseline.json`; ratchet down as they're fixed
(`--update-baseline` to accept intentionally).

### Specifier drift (one specifier per package)

Tier 1 fires only once our declarations *resolve* apart. Before that they drift in
text: `net-snmp` was `^3.26.3` in `packages/db` and `^3.14.0` in `services/edge-node`,
both resolving to 3.26.3 until the next lockfile refresh would have split them.
Every registry package that two or more platform workspaces declare therefore has
its range written once, in the default [pnpm catalog](https://pnpm.io/catalogs)
(`catalog:` in `pnpm-workspace.yaml`), and each `package.json` declares it as
`"catalog:"` (plan 2026-09-08 S11). The same guard fails a PR in which two
workspaces declare one registry package any other way: different ranges, the same
range typed twice, or one workspace opting out of the catalog. `workspace:`,
`link:` and `file:` specifiers are exempt. A dependency that only one workspace
declares keeps its range in that `package.json`.

A deliberate difference goes in `sbom/baseline.json` `acceptedSpecifierDrift` as
name → reason; today that is only the exact `typescript` pin in
`packages/repo-guard-runtime`, which the guard AST runtime verifies against the
lockfile. An entry that no longer drifts fails as stale, so the map only shrinks.

**Adding a shared dependency.** When a second workspace starts using a package
another workspace already declares (or a new package lands in two at once):

1. Add `name: <range>` under `catalog:` in `pnpm-workspace.yaml`, keeping the
   highest floor any workspace had.
2. Set the specifier to `"catalog:"` in every `package.json` that declares it.
3. Regenerate with `pnpm install --lockfile-only`, then confirm
   `pnpm install --lockfile-only --frozen-lockfile` passes and
   `node scripts/sbom/check-sbom-drift.mjs` is green.

A version bump is then one line in `pnpm-workspace.yaml`. Dependabot updates
catalog entries in place. A brand-new package still goes through the New
Dependency Gate (Axis 3) first.

The root npm entry in `.github/dependabot.yml` owns the platform's coupled
dependency exclusions and groups compatible minor and patch updates. The
marketing-media probe and mobile workspace have separate entries; policies on
those entries do not govern the platform. Floating UI stays on the versions
checked by the Diagram Dependency Pin Guard. Move that family only with a
review of its pins. Mailparser and ImapFlow also pin shared MIME dependencies
exactly, so update them together when a parser bump would retain both versions.
Check the resulting graph against the existing SBOM budgets before publication.

Inngest, MapLibre GL and Recharts receive individual version-update PRs
(BI-9333E625, #7306). Inngest 4.27's resolution splits the OpenTelemetry
generation, MapLibre GL 6.19 adds Zustand 5 alongside 4, and Recharts 3.11
is the largest contributor to the web typecheck program's budget overage.
Qualify each against the unchanged budgets before adoption. This is a
grouping rule, not an ignore rule or a change to security updates.

When a routine group first goes red, the supply-chain triage owner flags it
within an hour of the failed check. Read the first failing gate before
requesting a rebase. If the graph or TypeScript program is over budget, split
the failing packages and record why. Regenerate the SBOM baseline and
dependency-disposition matrix for the remaining batch, then re-run the guards.

Inngest 4.26 allows auto-instrumentation `>=0.75 <1` while retaining SDK 2 and
exporters below 0.300. Its parent-scoped pin to auto-instrumentation 0.81.2
keeps those supported ranges on one telemetry generation. Narrow child pins
resolve its declared SDK-2 peer and retain the existing module-lexer generation
within the import hook's supported range. API 1.9.1 stays until the SDK peers
support API 1.10. Remove these compatibility pins when
Inngest migrates its telemetry dependencies together; do not flatten SDK 2 and
SDK 3 with a global override or raise the budget to hide the split.
Vitest's telemetry peer also stays on 1.9.1 within its declared `^1.9.0` range,
so test instrumentation shares the runtime API. Track removal with BI-5262A49E.

The catalog is safe for the service images because every image that installs from
this workspace copies `pnpm-workspace.yaml` beside the lockfile before
`pnpm install --frozen-lockfile` (root `Dockerfile`, `services/adp`,
`services/edge-node`, `services/integration-test-harness`). Their
`pnpm deploy --legacy` trees keep the `catalog:` and `workspace:` specifiers in the
copied `package.json` as written, which is harmless: the runtime stage only runs
`node`, never a package manager, and the deployed `node_modules` holds the locked
versions. `apps/mobile` resolves in its own single-workspace lockfile root, so it
has no second workspace to drift against and no catalog.

Two things keep those images on the lockfile. `scripts/check-docker-patch-context.mjs`
fails any Dockerfile whose `pnpm install` lacks `--frozen-lockfile` or turns it
off. `services/edge-node` used `--no-frozen-lockfile` until 2026-09-30, so a stale
lockfile was quietly re-resolved from the registry at build time. The second is
the `.npmrc`: the image builds do not copy the root `.npmrc`, and they must not.
Its `node-linker=hoisted` makes `pnpm deploy --legacy` skip the lockfile and
resolve every range afresh, even after a frozen install and even with
`--frozen-lockfile` on the deploy. Replayed on the edge-node build stage, that
shipped net-snmp 3.29.1 against a locked 3.26.3; on the adp build stage it
shipped tdigest 0.1.3 against a locked 0.1.2. All three service images
(`services/adp`, `services/edge-node`, `services/integration-test-harness`)
therefore run `scripts/sbom/assert-deploy-matches-lockfile.mjs` after their
deploy, which fails the build when the deploy tree holds any version outside
the lockfile's production closure for that importer.

### Shape budgets (the surface only shrinks)

The same guard also **hard-fails a PR that pushes the dependency shape above its
budget**. `sbom/baseline.json` carries `budgets` for four totals: resolved
components, duplicated names, excess instances and multi-major names. Before
the budgets, the totals were informational only. Between 2026-09-08 and
2026-09-25 they regrew by 34 components and 19 duplicated names while every
other gate was green.

- **Lowering is automatic.** `--update-baseline` moves each budget down to the
  current total and never up. Run it in any PR that removes or dedupes packages.
- **Raising is a recorded decision.** `--raise-budget "<reason>"` moves the
  budgets to the current totals and writes the reason into `lastBudgetRaise`,
  so reviewers see it in the diff. Name what the growth retires, or why nothing
  can ([absorb, don't adopt](../founder-kernel/wiki/principles/absorb-dont-adopt.md)).
- **Try `pnpm dedupe` first.** A routine Dependabot bump often leaves a
  same-major duplicate behind, and dedupe clears it without new packages.

### Lockfile roots

The platform resolves in more than one lockfile. `apps/mobile` has its own
workspace and lockfile (plan 2026-09-08 M6), so the Expo, React Native and Jest
toolchain never enters the portal's tree, SBOM or image.
`scripts/sbom/lockfile-roots.mjs` is the single list of lockfile roots, and
every supply-chain gate iterates it:

- the OSV scan (`scan-dependencies.mjs`) queries each distinct `name@version` across all roots;
- the release-age gate checks every root's new entries, and requires each root's
  `minimumReleaseAge` to be at least the platform floor;
- the New Dependency Gate reads every root's direct dependencies, mapped to repo paths;
- the shape budgets keep a separate section per root in `sbom/baseline.json` (`roots.<id>`);
- the Override Provenance Guard and the build-script policy guard read every root's `pnpm-workspace.yaml`.

Root overrides do not reach a separate workspace. When a root security floor
targets a package in another root's tree, repeat it there with its advisory
comment. Measure it, don't assume it: resolved without the floors, the mobile
tree picked up `brace-expansion@2.1.7`, `decode-uri-component@0.2.2` and `uuid@7`.

To add a lockfile root, register it in `lockfile-roots.mjs`, give its workspace
file the release-age floor and the floors its tree needs, add a Dependabot entry
for its directory, and run `check-sbom-drift.mjs --update-baseline` to create its
budgets.

### Pruning overrides

An override that no longer changes resolution is dead weight in the control
surface. The per-floor prune screen is empirical: drop one entry, resolve with
`pnpm install --lockfile-only` against a fresh store, and compare the resolved
`name@version` set with the committed lockfile. If the set is identical, the
floor is redundant, because every consumer's range already selects a version at
or above it. Confirm the candidates by removing them *together*, then regenerate
with `pnpm regen:lockfile`.

Do not compare lockfile bytes. Re-resolution rewrites registry deprecation text
and peer suffixes even when no version moves.

The Jest 30 unification block passes the one-at-a-time screen but fails the
joint one: without it, jest-expo and the React Native toolchain bring Jest 29
back. It leaves with the mobile workspace split (plan 2026-09-08 M6).
`pnpm audit:stale-overrides` remains the advisory-side cross-check.

### Typecheck program budget (checked lines only grow with the diff)

The web production program (`apps/web/tsconfig.json`) is typechecked on every
push, so every line it checks costs time on every push. The ratchet
`scripts/sbom/check-typecheck-baseline.mjs` fails a PR that grows the program
by lines its diff does not explain (plan 2026-09-08 M11 step 4). Its anchor is
`sbom/typecheck-baseline.json`.

It reads the program from the compile CI already runs. `scripts/run-tsc.mjs`,
given `DPF_TSC_PROGRAM_REPORT=<file>`, adds `--listFiles --extendedDiagnostics`
to the same tsc run and writes the file list and diagnostics to `<file>`. The
report records which compiler produced it (`compilerVersion`). TypeScript 7, the
default checker since BI-2B8D67A9, ships its `lib.*.d.ts` in the platform
package `@typescript/typescript-<platform>-<arch>/lib`, and the ratchet counts
those as library lines exactly like TypeScript 6's `typescript/lib`. The
Typecheck job sets it, then runs the ratchet on the report. That costs no
second compile. The job uploads the resulting analysis as the
`typecheck-program-analysis` artifact.

Every checked line falls into one bucket:

| Bucket | What | Gate |
| --- | --- | --- |
| project | `apps/web` source the tsconfig includes | reported: a diff explains every line |
| generated | Prisma client (`packages/db/generated`), `.next/types` | reported: the schema or route diff explains it |
| outside | first-party source from other directories (`packages/db/src`, `scripts/lib`, ...) | lines reported; a **new** directory fails until accepted |
| excluded | `apps/web` files the production tsconfig excludes (tests, e2e, `scripts/`, vitest config) that an import pulls back in | hard budget, no tolerance |
| dependency | TypeScript's `lib.*.d.ts` plus everything under `node_modules` | hard budget, 1% tolerance |

Budgets hold only the lines no diff explains. Comparing total lines against a
committed number would go stale after the first ordinary PR. Every later PR
would then fail on growth it did not cause, or every PR would have to rewrite
the baseline.

The rules match the shape budgets above:

- **Lowering is automatic.** `--update-baseline` lowers budgets and shrinks
  the accepted source set. It never raises them.
- **Raising is a recorded decision.** `--raise-budget "<reason>"` moves
  budgets and the accepted set to the current program and writes the reason
  into `lastBudgetRaise`. No local compile is needed: pass the CI artifact with
  `--analysis <typecheck-program-analysis.json>`.
- **The 1% dependency tolerance** lets a patch bump of a typed dependency pass
  with a warning. The tolerated growth accumulates, so the PR that crosses 1%
  must record a reason.
- **Check time is recorded, never gated.** Wall-clock depends on the machine and
  its load. Files, lines, identifiers, symbols and types are recorded under
  `measured.tsc` for reference.
- **Excluded patterns only tighten.** The baseline keeps the tsconfig
  `exclude` list it was measured with. Dropping `**/*.test.ts` from the tsconfig
  does not re-admit the tests: they still count as excluded lines.

To measure locally, run
`flock /tmp/dpf-heavy.lock node scripts/sbom/check-typecheck-baseline.mjs --measure`.
It runs a full web typecheck, about 150 s at 5.5 GB peak on the sandbox. Add
`--update-baseline` to lock in a reduction. `--measure` passes
`--incremental false`, so it compiles cold even when the worktree holds a
`tsconfig.tsbuildinfo`.

#### Warm start in CI

Both apps/web programs are `incremental`, and tsc writes their build info
next to the tsconfig: `apps/web/tsconfig.tsbuildinfo` and
`apps/web/tsconfig.test.tsbuildinfo`. The Typecheck and Typecheck (web tests)
jobs restore both through `.github/actions/web-tsbuildinfo-cache` before they
compile. The key is the TypeScript version, a hash of the lockfile and the
three tsconfigs, then the commit SHA. The restore key drops the SHA, so a run
gets the newest `main` entry with the same inputs. Only the push-to-main job
`typecheck-cache` saves (spec 2026-09-30 web-runtime-import-cycle §6 PR-1);
PR and merge_group runs never write. That job is separate because a push whose
merge-group evidence is reused skips Typecheck entirely. A miss restores
nothing, and the compile runs cold as before.

The ratchet is unaffected. `--listFiles` prints every program file on a warm
run too, so the report's file list and totals match a cold run's. Only
`Check time` changes, and it is absent when nothing needed checking. It was
informational before and stays so.

Build info from another commit is safe. tsc versions each file by a hash of
its text. It re-checks a changed file and every file that imports a changed
declaration signature. It discards build info from another TypeScript
version or other compiler options. This was checked on 2026-10-01 against
`origin/main` `fbee99d6c`, with build info from `origin/main~15` (180 files
changed, 25 added). Three errors were injected:

- a type error in a file the range changed;
- a changed exported return type in a changed file, which broke 13 importers,
  10 of them unchanged in the range;
- a deleted module that the range left unchanged, imported by 4 files, 3 of
  them unchanged.

Cold, warm from `main~15` and warm from `main` reported the same 24 errors
and the same file list.

Wall time in the sandbox, including `next typegen`:

| Production program | Wall time |
| --- | --- |
| Cold | 240 s |
| Warm, no change | 31 s |
| Warm, comment in `components/ui/Button.tsx` | 46 s |
| Warm, new export in `lib/shared/coerce.ts` | 133 s |
| Warm from 15 commits back (165 program files changed, the `@dpf/i18n` catalog among them) | 248 s (no gain) |

The test program takes 365 s cold and 41 s warm with no change. A change to a
file nearly everything imports, such as the i18n catalog, the Prisma client or
`.next/types`, re-checks most of the program. Expect a near-cold time then.

Known gap: a production file that starts importing an existing file from an
accepted directory adds lines that no diff line wrote. The file is still
first-party source that the program needs, so the ratchet reports it and
does not gate it.

## Axis 2 — vulnerability & lifecycle (the local Dependabot-equivalent)

`scripts/sbom/scan-dependencies.mjs` (`pnpm scan:deps`) checks every resolved
component against OSV.dev and writes `sbom/dependency-scan.{json,md}`.

- **Source / sovereignty.** Only `{ecosystem, name, version}` per package (public
  OSS identifiers) leaves the box — the same exposure Dependabot has reading your
  manifest. For air-gapped installs the DB source is swappable via `OSV_BASE_URL`
  (OSV publishes the full DB at `gs://osv-vulnerabilities` for local mirroring).
- **Gate.** `--fail-on <low|moderate|high|critical>` (CI uses `high`). The report
  always lists every severity (like Dependabot alerts); the gate blocks only at
  or above the threshold. `--require-online` makes an unreachable DB a hard error
  (used on scheduled runs so a silent skip can't hide that the scan didn't run).
- **Accepted advisories.** `sbom/vuln-baseline.json` — the local mirror of
  Dependabot/CodeQL dismiss-with-reason. Each entry needs a real `reason`; an
  `expires` date makes the finding **re-surface** after that date, forcing
  periodic re-review.
- **Current state.** The accepted set lives in `sbom/vuln-baseline.json` (read it
  rather than trusting a count here). The security `overrides` in
  `pnpm-workspace.yaml` floor the rest.

### The remediation ladder (when a floor won't work)

The default fix for a transitive CVE is an override floor. Two cases break that,
and both have cost a session before:

1. **No patched version exists.** If the advisory's vulnerable range covers
   *every published release* (Dependabot reports `first_patched_version: null`),
   there is nothing to floor to. Climb the ladder instead: **floor → bump the
   parent that pulls it → remove the parent → accept in `vuln-baseline.json`**.
   Check whether a newer major of the *parent* dropped the dependency outright —
   e.g. `extract-zip` (GHSA-jmr9-qjv8-65gv) has no fix and is unmaintained, but
   `@puppeteer/browsers` 3.0.0 replaced it with `modern-tar`, so bumping
   `puppeteer` to ^25 removed the vulnerable package from the tree entirely.
   Only accept in the baseline once the ladder is genuinely exhausted.
2. **The package is only an auto-installed peer.** pnpm `overrides` do **not**
   govern auto-installed peer dependencies. Editing the override and regenerating
   silently changes nothing (`regen-lockfile.mjs` reports the package unchanged).
   Declare the package explicitly in the owning `package.json` so the floor binds
   — which then also trips the New Dependency Gate (Axis 3), so vet and
   acknowledge it in the same PR.

**A closed alert does not stay fixed.** Advisories get revised: the patched range
can move *after* a floor lands, and because the original alert is already closed
no new one fires. `nanoid` GHSA-2v37-7h3g-55p8 was floored to 3.3.17, then
re-scoped upstream to require 3.3.18 — the stale floor was caught by `pnpm
scan:deps`, not by the Dependabot feed. Treat the OSV scan, not the alert list,
as the authority on what is still vulnerable.

### Owning a fix: `pnpm patch` when upstream is dead

When a dependency is **archived with no patched release**, the ladder's last rung
before "accept and live with it" is to **own the fix**. `pnpm patch <pkg>@<ver>`
writes a reviewable diff to `patches/` and records it under
`patchedDependencies:` in `pnpm-workspace.yaml`.

Use it when *all* of these hold — otherwise prefer bumping or replacing:

- upstream is archived/unresponsive **and** no fixed version exists anywhere;
- the fix is small and self-contained (a bounds/termination guard, not a redesign);
- you don't own the call site, so you can't just swap the package;
- a **regression test** can prove the defect and prove the patch (test first — it
  must fail against the stock package).

Worked example: `image-size` (archived 2026-06-03 on GitHub *and* on its Codeberg
revival; `metro` closed its own Dependabot issue as *not planned*). The ICNS
parser's entry-walk loop never advances on a zero-length entry.
`patches/image-size@1.2.1.patch` added the guard, with an ICNS regression test in
the workspace guard profile. **Retired 2026-09-06 (BI-640B5249):** the routine
`pnpm dedupe` collapsed the duplicate `metro@0.84.4` tree onto `0.84.5`, which no
longer depends on `image-size` at all, so the package left the tree and the
patch, its pin, its regression guard and both baseline rows went with it. That
is the ladder's "remove the parent" rung arriving on its own — the exact-version
pin is what made pnpm refuse the dedupe until someone looked.

**Two things to know before reaching for this:**

1. **It does not clear the alert.** A patch doesn't change the version string, so
   OSV/Dependabot still match `image-size@1.2.1`. The finding stays in
   `sbom/vuln-baseline.json` — but the `reason` now says *patched*, not *tolerated*.
   The risk is gone even though the row remains.
2. **The patch is pinned to an exact version.** When the parent bumps the package,
   the patch stops applying and pnpm fails loudly. That is the desired behaviour —
   it forces a re-review rather than silently dropping your fix.

**Never adopt an unvetted "community fork" to escape this.** The remediation shape
is an override, which silently redirects *every* resolution of that name in the
tree while bypassing the New Dependency Gate — maximum blast radius, minimum
review. A fork that is days old, has no download history, has no provenance
attestation, and is promoted by its own author via templated issues on major
repos is a supply-chain approach vector, not a fix.

## Axis 3 — acquisition control (the New Dependency Gate)

The cheapest moment to stop a bad package is when it *enters* the project.
`scripts/sbom/check-new-dependencies.mjs` (`pnpm check:new-deps`, CI job **New
Dependency Gate**) fails a PR that adds a **direct** dependency not acknowledged
in `sbom/dependency-allowlist.json`. Acquiring a package is therefore a
deliberate, recorded decision — not a silent lockfile change.

- **Why direct-only**: you *acquire* a direct dependency on purpose; transitives
  ride in through it and are covered by Axis 1 (drift) + Axis 2 (OSV). The
  vetting decision belongs at the direct-dep boundary.
- **Acknowledging** (`--update-allowlist`) records each package with its
  workspaces + a `note`, but deliberately leaves a new external package
  incomplete until its `keep`, `reduce` or `absorb` disposition, rationale and
  evidence are supplied. Vet before acknowledging: npm provenance attestation,
  package age + downloads, maintainer count, license, `pnpm scan:deps` (OSV), and
  whether an existing dependency already covers it. **The allowlist entry is the
  vetting record.**
- **Retired names** live in the allowlist's `retired` map: packages a recorded
  decision removed, each with a date and the reason (for example Stoplight
  Prism, replaced by the harness's own OpenAPI runtime). The gate refuses a
  retired name even when someone re-acknowledges it, and `--update-allowlist`
  never adds one back. Reversing a retirement means deleting its `retired`
  entry in the same PR and saying why.
- Pure Node, network-free → safe as a required PR check.

### Disposition ledger and generated matrix

`sbom/dependency-allowlist.json` is also the single source of architectural
posture for every current direct external registry package. Do not maintain a
second hand-written inventory:

- `keep` means the Tier-0 rent posture remains the deliberate decision;
- `reduce` means narrow, consolidate or remove the package through the cited
  route;
- `absorb` means replace it with cited first-party substrate.

Every disposition carries a rationale and evidence. A `reduce` or `absorb`
entry must name the live backlog item, decision, plan or delivery record that
owns the change; a heuristic candidate report is not a route. First-party
`workspace:`, `file:` and `link:` dependencies are outside this external
supply-chain set.

`pnpm dependency:matrix` deterministically projects the ledger plus current
workspace, dependency-kind and resolved-version observations into
`sbom/dependency-disposition-matrix.md`. `pnpm check:dependency-dispositions`
checks completeness and byte-for-byte currency. The existing `pnpm
check:new-deps` gate runs the same validation, so a package cannot be acquired
without a decision and the checked-in matrix cannot drift. Review the ledger
when a dependency is added, removed, moves between workspaces, or gains an
approved consolidation route.

The security baseline is already delivered, not work for this matrix to repeat:
BI-6B317EFA / PR #5163 cleared Dependabot alert #157 (`mysql2`), #159
(`@faker-js/faker`) and #164–#167 (`fast-uri`); the later main-branch dependency
scan passed. Those transitive fixes remain owned by the vulnerability and
override controls above.

### Why this shape (WWMD)

The acquisition-hardening program was decided through the founder kernel
(`principle_decide`, 2026-06-20), not by gut. Four complementary layers were
scored; the composite ranking set the build order:

1. **New Dependency Gate** — composite 9.39, high confidence (top pulls: *least
   privilege / deny by default*, *build gate mandatory*, *never adopt an unvetted
   external tool*). **Shipped** (`check-new-dependencies.mjs`).
2. **Provenance + postinstall-script audit** — 7.66. **Shipped**
   (`scripts/sbom/audit-provenance.mjs`, `pnpm audit:provenance`, report-only step
   in `dependency-scan.yml`). Reports who runs install scripts and who ships SLSA
   provenance. First run: 43/116 audited packages publish provenance, and **all 6
   `allowBuilds`-allowlisted packages report `hasInstallScript=false`** at current
   versions → the install-script allowlist is over-permissive and a candidate to
   trim (verify node-gyp/binding builds first — `prisma` fetches engines).
3. **Incident-response runbook** — 5.56. **Shipped**
   ([docs/runbooks/dependency-compromise.md](../runbooks/dependency-compromise.md)):
   triage → SBOM exposure → override/pin → rotate secrets → rebuild → verify.
4. **Manual vetting checklist** — 4.30, ranked **last**: it scored *negative* on
   "do the work; don't task the operator," so its content is folded INTO the
   gate's allowlist record rather than shipped as human homework.

## Doctrine: rent vs own, and validate the rent

Governing principle (founder, 2026-06-20): **use what's out there — but harden the
validation around it.** Reimplementing solved problems is waste and risk; the
default is to rent (keep external + the controls above). Own a dependency only
when it clears a narrow bar. Optimization order: **eliminate → dedupe →
replace-with-native → own → keep** (internalize only at step 4, for a vetted
minority).

`scripts/sbom/runtime-surface.mjs` (`pnpm surface`) and
`scripts/sbom/internalization-candidates.mjs` (`pnpm candidates`) read the
codescape for this. The candidacy ranker scores each direct dep on size,
transitive self-containment, age/stability and runtime reach, and auto-excludes
security-sensitive / framework / native / type-only packages. First run: **4 of
106** direct deps cleared the "own" bar (`nanoid`, `dotenv`, `picomatch`,
`@fullcalendar/react`) — and even those are marginal — confirming renting is
correct for ~all of the tree. Owning trades supply-chain risk for **lost SBOM/OSV
visibility + full patching ownership**, so the per-candidate "own it?" decision
goes through WWMD (`principle_decide`: `operational_independence` +
`vendor_lock_in` vs `long_term_maintainability` + `blast_radius`). A standing
review-list win: `gray-matter` (carrier of our one `js-yaml` finding) is a
replace candidate that would shed that vuln entirely.

Candidate output is advisory measurement only. The allowlist disposition is the
governed package decision, and it stays `keep` until a concrete approved route
justifies `reduce` or `absorb`.

## Build-time tools are tools, not workspace dependencies

A tool the workspace only *runs* (never imports) does not belong in
`pnpm-lock.yaml`: it inflates the SBOM, the override block and the shipped
image for a binary nothing in the product executes. The Mermaid diagram
renderer was the worked example (BI-DBDB8C6D, plan 2026-09-08 M2):
`@mermaid-js/mermaid-cli` + `puppeteer` carried 129 resolved components, eight
exact override pins, a second `commander`/`pino`/`elkjs` major and ~200 MB of
the portal image, for one script. `scripts/lib/mermaid-renderer.mjs` now
resolves a renderer in order — `MMDC=...`, a locally installed mermaid-cli, or
the digest-pinned `minlag/mermaid-cli` tool image through Docker — and the
"last policy-vetted diagram stack" rule the overrides used to carry lives in
that image digest. Move the tag and digest together, re-render every committed
SVG, and review the diff; `scripts/check-diagram-dependency-pins.mjs` refuses
the npm packages coming back. `--check` modes stay pure Node everywhere, so no
gate needs Docker; only rendering does.

## Hardening the rent: upgrade validation

Renting safely means validating versions as they *change*, not just at acquisition:
- **Release-age cooldown** (`.github/dependabot.yml` `cooldown`): auto-bumps wait
  5 days (patch 3 / minor 7 / major 14) so a hijacked release is caught and
  unpublished before we adopt it.
- **Release-age floor** (`pnpm-workspace.yaml` `minimumReleaseAge: 1440`): the
  universal backstop under that cooldown. The cooldown is stricter but binds only
  Dependabot-authored bumps; the floor additionally binds `pnpm add`, lockfile
  regeneration, and agent-driven installs, on every host. Grant an exception with
  `minimumReleaseAgeExclude` (keep it empty by default, and comment any entry).

  **It gates resolution, not installation.** Verified against pnpm 10.33: a
  `--frozen-lockfile` install reports *"Lockfile is up to date, resolution step is
  skipped"* and never consults the floor; if the lockfile and manifest disagree
  pnpm raises `ERR_PNPM_OUTDATED_LOCKFILE`, still never a release-age error. So CI,
  Docker builds, and worktree bootstrap are unaffected, and an already-reviewed
  lockfile is never re-litigated — but nothing downstream re-checks lockfile
  *contents* either.
- **Lockfile release-age gate** (`scripts/sbom/check-lockfile-release-age.mjs`,
  run by `dependency-scan.yml`): closes exactly that hole. A lockfile authored
  where the floor did not apply could otherwise carry a minutes-old package into
  main and every later frozen install would faithfully reproduce it. The gate
  diffs the committed lockfile against the base ref, checks each **newly added**
  entry's real publish time against the floor, and fails the PR on a violation. It
  reads the floor from `pnpm-workspace.yaml`, so policy has one definition; if that
  policy is missing the gate exits non-zero rather than passing vacuously.

  Before this, the floor existed only as unversioned host-local pnpm config — it
  bound one machine, protected nothing else, and produced sandbox-only breakage
  that a contributor could not reproduce (BI-B175621A).
- **Upgrade-validation gate** (BI-6D1CADFD): at PR time, validate each *changed*
  version — release-age, a newly-introduced install script (classic compromise
  signature), provenance continuity, and OSV-clean target.
- The daily OSV re-scan keeps watching everything already resolved.

## Dual-package-hazard guard (singleton safety)

Most duplicate package versions are harmless — pure utilities where multiple
copies are just bytes that never disagree at runtime. The exception is
**singleton / `instanceof` / global-state** libraries (`react`, `react-dom`,
`zod`, `redux`, `immer`, `graphql`, emotion, `@tanstack/react-query`, …): two
copies in one runtime cause `instanceof` failures and state desync — the
duplication that actually "causes disparities over time." `scripts/sbom/check-singleton-safety.mjs`
(`pnpm check:singletons`, CI job **Singleton Safety Guard**) fails when such a
library goes **multi-major in the production-runtime closure** (where it bites —
not build/dev tooling, not apps/mobile's separate react-native renderer),
ignoring the ~200 harmless utility dups. Reviewed exceptions (currently `immer`
10/11 and `react-is` 16/19 — both assessed contained) live in
`sbom/singleton-baseline.json`. This is *why* a blanket "eliminate all
duplication" refactor is the wrong tool: only this small class causes real
disparities, and it's guarded; the rest is the irreducible nature of a
transitive dependency tree.

## Schedules

- **Reduction guard** — every PR / push / merge_group (`ci.yml` → `SBOM Divergence Guard`).
- **New Dependency Gate** — every PR / push / merge_group (`ci.yml` → `New Dependency Gate`).
- **Singleton safety guard** — every PR / push / merge_group (`ci.yml` → `Singleton Safety Guard`).
- **Platform SBOM** — weekly Mon 07:17 UTC + lockfile change + dispatch (`sbom-platform.yml`).
- **Vulnerability scan** — daily 06:41 UTC + dep-change PRs + dispatch (`dependency-scan.yml`).

## Judgment layer

The mechanical layer surfaces and gates; it does not *decide* which reductions to
pursue or which advisories to accept. That judgment is the mandate of the **SBOM
Management Agent** (`AGT-131`, `prompts/specialist/sbom-management-agent.prompt.md`),
which should run as a monthly native `ScheduledAgentTask` (the
`dpf-cognitive-load-migration-scan` precedent), not client cron.

## The customer-install gap (the part still to build)

On **this** GitHub repo the routine runs in GitHub Actions. A customer install on
local/self-hosted git **has no GitHub Actions** — so to genuinely replace
Dependabot there, the same engines must run inside the **platform runtime**: a
scheduled job (inngest / `ScheduledAgentTask`) that regenerates the SBOM, runs the
OSV scan, and files findings into the assurance ledger / backlog. The pure-Node
scripts here are written to be that reusable engine (importable, no install). The
assurance-ledger design already anticipates this — scanners are *adapters* that
read the BOM (`adapterKey`, e.g. `osv-scanner`) and emit `AssuranceFinding`s.

## In-platform Assurance Gate: auto-file + reconcile (BI-91D1524F)

The scripts above are the GitHub-side routine. Inside the platform runtime the
**Build Studio Assurance Gate** runs the same OSV/pnpm-audit idea per build
(`apps/web/lib/assurance/*`). Its findings used to convert to backlog items only
via a **manual per-finding button**, so they accumulated as an invisible parallel
queue, and it did not honor `sbom/vuln-baseline.json` — so an accepted advisory
(js-yaml) was re-filed, and a build whose tree lagged main's overrides filed 24
already-fixed "Remediate" items.

The gate now **auto-files genuine findings** through the shared `ingestBacklogItem`
front door (EP-INTAKE-UNIFY) after a **reconcile** step, and the findings panel is
read-only evidence (linked BI / disposition, no manual button):

- **Reconcile before filing** (`finding-reconcile.ts` + `advisory-context.ts`):
  suppress findings that are accepted+unexpired in `sbom/vuln-baseline.json`,
  already linked, or whose vulnerable version main no longer resolves
  (`pnpm-lock.yaml`). **Fails closed** — if the canonical context can't be loaded
  it does not auto-create work.
- **Severity policy** (founder kernel `principle_decide`, 2026-06-22, severity-
  tiered): high/critical → build BI, moderate → deferred BI, low/info → evidence.

Plan: `docs/superpowers/plans/2026-06-22-assurance-gate-auto-file-fold-plan.md`.
The script-side baseline (`vuln-baseline.json`) is the shared accept ledger both
the OSV script and the in-platform gate honor.

## Backlog

Under `EP-ASSURANCE-LEDGER`.

Reduction / efficiency:
- **BI-AEDDBCA1** — monthly SBOM-reduction judgment as a `ScheduledAgentTask` (AGT-131).
- **BI-6C620C7A** — collapse the TypeScript first-party split (align to `^6`).
- **BI-568B5848** — `pnpm dedupe` pass (Tier 2).

Security / acquisition (program decided via `principle_decide` 2026-06-20):
- **New Dependency Gate** (layer #1) — *shipped* (`check-new-dependencies.mjs` + `ci.yml` job + `sbom/dependency-allowlist.json`).
- **BI-78219FDE** (layer #2) — provenance + postinstall audit *tool shipped*
  (`audit-provenance.mjs`); BI tracks the follow-ons: trim the over-permissive
  `allowBuilds` allowlist and feed the signals into the gate.
- **BI-A8D081C9** (layer #3) — incident-response runbook *shipped*
  ([docs/runbooks/dependency-compromise.md](../runbooks/dependency-compromise.md)).
- **Release-age cooldown** — *shipped* (`.github/dependabot.yml` `cooldown`).
- **BI-B175621A** — release-age floor made versioned + enforced — *shipped*
  (`pnpm-workspace.yaml` `minimumReleaseAge`, plus the lockfile gate in
  `scripts/sbom/check-lockfile-release-age.mjs`). Supersedes phase 2 of
  [the 2026-07-11 recovery plan](../superpowers/plans/2026-07-11-lockfile-release-age-recovery.md).
- **BI-6D1CADFD** — upgrade-validation gate (release-age / new-install-script /
  provenance-continuity / OSV on changed versions at PR time).
- **BI-96DFDC7D** — run the SBOM + OSV engines inside the platform runtime as an
  assurance adapter so local/self-hosted installs get automatic scanning without
  GitHub (the customer-install gap above).
