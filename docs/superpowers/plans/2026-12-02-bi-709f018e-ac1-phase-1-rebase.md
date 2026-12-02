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
BI-7A5E8E04, and AC-2 remains with BI-685E77B6. The held source contains
unwired AC-2 inputs. This work does not enable the proxy or narrow the network.

## Phase 1 — Admit the exact source and preserve the reference

This phase is preparation, not an independent release.

- Require independent canonical design, spec, architecture and plan decisions
  and the platform's implementation claim before replaying runtime source.
  No reviewer approves their own artifact.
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
release from the acceptance in phase 3. A preview on
`a8999cfa72f5827ceeb068bc4c382e5a17aa33c5` found these conflicts.
The table records intended resolutions. None has been applied.

| Conflict | Intended resolution |
| --- | --- |
| `Dockerfile` | Keep main's host-convergence and install asset copies. Add the held nested seccomp copy before `SHA256SUMS` is generated. Preserve existing stages and manifest handling. |
| `scripts/installer/install-release-assets.test.mjs` | Keep main's installer transaction, concurrency and recovery cases. Add the held nested-seccomp install assertion using the current fixture. Assert that the profile and Compose both land and that the verified receipt names the profile. |
| `scripts/lib/ci-policy-guards.mjs` | Keep main's sandbox toolchain conformance test and the held containment registration beside it. Do not replace either test or loosen execution. |
| `docs/superpowers/specs/2026-10-21-agent-sandbox-containment-and-grader-integrity-design.md` | Keep the current upstream document and its unrelated approvals and history. Where needed, apply the exact independently reviewed phasing delta. If main already contains it, don't replay the older spec commit. |

Read the replayed range against both its new base and the held range.
Preserve the caps, seccomp profile, no-new-privileges, read-only root,
bounded tmpfs, workspace volume, and separate provisioned-engine prefix.
Keep engine provisioning compatible with read-only `/usr/local` and do not
change path priority. These are invariants to verify, not author permission to
choose different behavior. Stop and report any conflict that changes behavior
or any required change outside the authorized scope. Sign off any authored
conflict resolutions, then read back the new base, parent, head and tree.

## Phase 3 — Verify, review, and deliver once

- Run the sandbox containment, entrypoint, nested release asset and engine
  provisioning tests, including the latest upstream transaction cases.
  Run the affected web package typecheck. Check the Dockerfile build context
  and `scripts/check-fixture-copied-script-imports.mjs` on that tree.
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
- Before release, verify fresh-install delivery and canonical
  `request_self_upgrade` in a governed receiving environment. Check the
  manifest, verify the loaded service settings, exercise startup and engine
  provisioning, and verify writes to the read-only root and tmpfs overflow are
  refused. Do not infer per-build isolation or full AC-1 from these tests.

## Exposure and rollback

A missing or misplaced profile can prevent the managed sandbox from starting.
A writable-mount regression can break boot or provisioning. Keep the sandbox
image, compose file and seccomp asset together as a single release unit.
Before release, roll back by retaining the original branch and discarding the
candidate through its normal owner. On a governed receiving installation, use
the existing release rollback to restore the previously verified compose,
image, manifest and asset set together. Do not remove the profile by hand to
make Compose start. Verify revision, service health and one build after
rollback. No production action is part of this plan draft or its publication.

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
