---
status: draft
---

# BI-709F018E implementation plan — AC-1 phase 1 rebase

**Status:** Author draft for independent review. No runtime change or gate result
is implied by publication of this plan.

**Outcome:** Carry the held sandbox profile onto current main without changing
the phase 1 behavior or undoing newer install, transaction, or test coverage.
Run the exact rebased candidate through the governed gate. Prove the seccomp
profile ships beside Compose on both release paths before claiming acceptance.

**Design:** [Sandbox containment and grader integrity](../specs/2026-10-21-agent-sandbox-containment-and-grader-integrity-design.md),
OBJ-1 / AC-1-P1, as phased by DI-C05E2F7326F1. Full AC-1 remains with
BI-7A5E8E04, and AC-2 remains with BI-685E77B6. Do not replay the held
`config/sandbox/egress-allowlist.txt`, `config/sandbox/tinyproxy.conf`, or
the egress allowlist/proxy assertions in
`scripts/installer/sandbox-containment-contract.test.mjs`. Preserve that
test's AC-1 assertions and leave BI-C2FC31F9's independent pin and review
gate unchanged if they are already in the base. This work does not enable
the proxy, narrow the network, or meet AC-2's test clause.

## Phase 1 — Admit the exact source and preserve the reference

This phase is preparation, not an independent release.

- Require independent canonical design, spec, architecture and plan decisions
  and the platform's implementation claim before replaying runtime source.
  No reviewer approves their own artifact.
- Land the docs-only carrier first through its governed review and merge.
  Start `-r2` from current `origin/main` only after it contains the exact
  approved spec blob. Require a zero spec diff against that blob on `-r2`.
  Do not replay `e3d54d95` onto the implementation branch.
- Keep the original remote branch at `d29353ea8f360510f62c4e1e9cc5d0da5178be6e`
  and the local design reference `refs/lane/bi-709f018e-held` at
  `e3d54d951bcae4cf7872e3b2e3c4cefc0363b385`. The two held runtime commits
  are `3640d31de4e7` and `d29353ea8f36` above
  `3f7b744a2459a46049cdabf278e3e73e69f1e196`. Those held heads do not
  establish current runtime acceptance.
- Refresh `origin/main` in the governed lane store only, with
  `GIT_NO_LAZY_FETCH=1`. Read exact base and tree, confirm the original
  refs, and claim a new `feat/sandbox-containment-profile-r2` branch without
  force. Recheck the exact-file claims before writing. In particular,
  coordinate the shared CI guard registry and any overlapping egress work.
- Run the current change-impact contract for the complete candidate range.
  Record its test and guard obligations before editing. If impact is
  unresolved, use exhaustive verification for the affected surfaces.

## Phase 2 — Replay and reconcile at each owner

This phase creates one rebased, signed candidate. It is not a separate
release from the acceptance in phase 3. The held runtime range was
previewed against `cadb4ded383ef28f0774acfa1c8a474f4553d9b3`.
The table records the three conflicts and intended resolutions.
None has been applied. Repeat the preview when the approved docs are
merged. The older fourth conflict was in the spec when the mixed
range included the draft spec commit. The docs-first order removes it.

| Conflict | Intended resolution |
| --- | --- |
| `Dockerfile` | Keep main's host-convergence and install asset copies. Add the held nested seccomp copy before `SHA256SUMS` is generated. Preserve existing stages and manifest handling. |
| `scripts/installer/install-release-assets.test.mjs` | Keep main's installer transaction, concurrency and recovery cases. Add the held nested-seccomp install assertion using the current fixture. Assert that the profile and Compose both land and that the verified receipt names the profile. |
| `scripts/lib/ci-policy-guards.mjs` | Keep main's sandbox toolchain conformance test and the held containment registration beside it. Do not replace either test or loosen execution. |

In the future implementation checkout, update `config/sandbox/README.md`
to describe AC-1 phase 1, remove references to staged AC-2 files or
checks, and distinguish the missing checked-in LSM profile as AC-1 phase 2.
Record `config/install-resource-budgets.json` sandbox notes: the executable
home and scratch tmpfs mounts total up to 4.5 GiB of RAM-backed storage,
plus Docker's shared-memory mount. The sandbox has no memory limit.
These are the future implementation edits, not files in this docs carrier.

Merge registry inputs at their owners, then regenerate the capability
service catalog and its `catalogHash` with
`node scripts/compile-capability-service-catalog.mjs`. Never hand-merge the
generated output. Preserve BI-8FA70D85's separate `dpf_merge_read` use
where it has landed, and assert that the sandbox does not mount that volume.
At `cadb4ded383e` the sandbox mounts only its workspace volume, and
the held merge preview adds only the engine volume. BI-8FA70D85's
`0a374866cb362dabf924461646ce944a34f974a6` also leaves the sandbox
without a `dpf_merge_read` mount. Repeat the check at the actual rebase.

Read the replayed range against both its new base and the held range.
Preserve the caps, seccomp profile, no-new-privileges, read-only root,
bounded tmpfs, workspace volume, and separate provisioned-engine prefix.
Container-level tmpfs limits are only part of AC-3. This work does not
deliver per-build scratch limits, AC-4 routing, or AC-5 credential custody.
Keep engine provisioning compatible with read-only `/usr/local` and do not
change path priority. These are invariants to verify, not author permission to
choose different behavior. Stop and report any conflict that changes behavior
or any required change outside the authorized scope. Sign off any authored
conflict resolutions, then read back the new base, parent, head and tree.

## Phase 3 — Verify, review, and deliver once

- Run the sandbox containment, entrypoint, nested release asset and engine
  provisioning tests, including the latest upstream transaction cases.
  Run the affected web package typecheck. Check the Dockerfile build context
  and `scripts/check-fixture-copied-script-imports.mjs` on that tree. Assert
  that the home-seed snapshot in `Dockerfile.sandbox` follows the final
  image writes to `/root` and `/home/node`. A later write would be hidden
  by the tmpfs mount at boot.
- Recheck the first-run stale guard failures on current main: Repo Guard Loop,
  Application Boundary, FK Index Coverage, UX Primitive Adoption and Build
  Studio Surface. Evidence from the old preflight is not a pass on the replay.
- Run governed pregate once on the exact rebased head before any push.
  Save first-run outputs, test counts, base, candidate, merged-tree identity and
  gate receipt. On a failure, report whether it is in this slice, the base, or
  the environment. Do not work around a refused gate or silently retry.
- Require independent cross-family review of the rebased source before
  publication or landing. Keep the original branch untouched and use only the
  new topic branch. This design branch does not authorize a PR or production
  operation.
- Before release, run the spec's phase 1 receiving checks on the managed
  sandbox after both a fresh install and a canonical `request_self_upgrade`
  from the prior release. For each path, check asset delivery and loaded
  settings, verify root writes and overflow of each tmpfs are refused, and run
  a build. After upgrade, verify provisioned engines survive and a baked
  engine takes precedence over a stale volume copy. Do not infer per-build
  isolation or full AC-1 from these tests.
- Start Compose from outside the install directory with
  `--project-directory` set to that directory. Verify the seccomp asset
  resolves there and confirm the running container's `HostConfig.SecurityOpt`.
  Record the lowest passing Compose version across the supported receivers.
  The installer currently requires Compose v2 or newer, which alone is not
  evidence that this profile works on every v2 release.
- Exercise restart and recreation separately. Check that login, session
  state and pnpm cache stored only in the homes are wiped. Prove the pinned
  pnpm starts offline using the shipped node-home seed. If it needs a
  download, have the sandbox image owner seed the pinned cache and repeat
  the proof before release. Use fixtures, not test credentials.
- Record Docker Desktop and WSL 2 memory allocations and the observed
  sandbox/container limits while running the receiving fixture. Record
  build headroom and verify the service-level tmpfs ceilings do not imply
  per-build memory isolation.
- The Build Studio sandbox image owner refreshes the vendored seccomp
  profile from a pinned upstream version and owns its boot smoke test.
  Check the supported toolchain under the profile, including behavior
  when a newer syscall gets `EPERM` where software expects `ENOSYS`.
- In a disposable receiving installation, make the sandbox profile missing
  or invalid. Verify `docker compose up portal` still brings up a healthy
  portal and the sandbox cannot start. Exercise the rollback below.

## Exposure and rollback

A missing, invalid or misplaced profile can stop the managed sandbox.
A writable-mount regression can break boot or provisioning. Keep the sandbox
image, Compose file and seccomp asset together as a single release unit.

`scripts/promote.sh` step 7b refreshes the sandbox after portal promotion
and the release identity commit. If sandbox refresh fails, the new Compose
file and profile stay installed. Promotion reports a degraded outcome, not
an automatic sandbox rollback. The portal can stay healthy while Build Studio
is down.

Before release, retain the held reference and discard any failed candidate
through its normal owner. In the receiving environment, prove the operator
can re-promote the prior verified tag through the governed path. Verify the
restored release identity, Compose and assets, portal and sandbox health, and
one completed build. Do not remove the profile by hand to make the sandbox
start. No production action is part of the plan draft or its publication.

## Backlog coverage

- Parent and one independently shippable deliverable: BI-709F018E,
  `ac1-phase-1-rebase-and-verify`. Phases 1–3 are ordered steps of the same
  delivery, with no separately publishable runtime change.
- Requirement: OBJ-1, AC-1-P1. Contract: sandbox containment design, AC-1
  phase 1 and the verified release asset manifest. Flow: Compose sandbox boot,
  engine provisioning, fresh install and self-upgrade. Verification:
  containment, entrypoint, nested release asset and engine provisioning
  tests, plus governed pregate and receiving-install readback.
- BI-7A5E8E04 owns full AC-1 after this work. BI-685E77B6 owns egress and
  preview compatibility. This plan neither absorbs nor closes either item.
- The immutable plan-coverage receipt is pending independent spec approval
  and its objective baseline. A draft cannot mint that baseline or a review.
