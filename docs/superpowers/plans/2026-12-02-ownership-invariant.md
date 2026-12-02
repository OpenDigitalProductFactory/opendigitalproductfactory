# Ownership invariant: plan (revision 3)

- **Umbrella:** BI-EA599FA7 (large, `delivery-large@1.0.0`; scope common; epic EP-FF11F38A).
- **Design:** [2026-12-02-ownership-invariant-design.md](../specs/2026-12-02-ownership-invariant-design.md), revision 3. It holds OBJ-1 to OBJ-5, AC-1 to AC-14, company binding, population reads, episodes, the precedence tables, the routing table, the JSI duty table, C3b and C4.
- **Room:** WC-D4BEEE3A, branch `doc/bi-ea599fa7-ownership-invariant`, base `e5d13a17d6f4`.
- **Decisions and reviews:**
  - WWMD DI-AD4320136ED0: extend the existing owners.
  - Codex approach review b9b3c32c on 0b82040e: REVISE. Folded in at revision 2.
  - Codex full re-review of d0b02a0c: REVISE. Folded in here; see the map in section 4.
  - Owner direction: duties bind to JSI role profiles.
- **Status:** plan only. Nothing is implemented. A full independent re-review comes next.

> **For agentic workers:** execute this plan one independently reviewable backlog item at a time: one BI, one branch, one PR. Use `dpf-tdd` for red-green implementation, `dpf-local-merge-ci-before-push` plus the plan's completion gate before any success claim, and `dpf-pr-with-dco` for handoff.

## 1. Deliverables in order, with canonical owners

| Order | Key | BI | Deliverable | Canonical owner | Depends on |
|---|---|---|---|---|---|
| 1 | C2a | BI-47D8B003 | Pure classifier: custody verdict plus independent event findings, per-carrier precedence and hold predicates. No I/O. Tests AC-1 to AC-5. | `work-capsules/liveness.ts` (alongside it) | none |
| 1 (parallel) | C1 | BI-05D6F657 | Standards rows marked proposed or candidate, with edition, section and source link in the `EaFrameworkMapping` notes. A row is marked verified only after a clause-level check. | `packages/db/src/seed-ea-archimate4.ts` | none |
| 2 | C2b | BI-22B43623 | Company binding per carrier; the rotation cursor (keyset on id, watermark in the overseer job's prior run output) plus the indexed due lane; episode journal with one writer and an advisory lock per episode key; left-population reconciliation; gap reporting. No domain mutation, observability writes only. Tests AC-6, AC-7, AC-8. | `queue/functions/workroom-overseer-run.ts`; journals `WorkroomActivity` and `BacklogItemActivity` | C2a |
| 3 | C3a | BI-DB396024 | Route-only, per the routing table. Extends the `workroom-overseer` attention source to read route records for roomless items from `BacklogItemActivity`. Per-principal route-target resolution (OBJ-4), with `qualified-target-unavailable` when no target qualifies. Tests AC-9, AC-10. | `work-management/workroom-overseer-duty.ts`, `attention/sources/workroom-overseer.ts`, the JSI resolver (`jsi-qualification.ts`) and the binding readers | C2b |
| 3 (parallel) | C4 | BI-0FAC6B70 | Envelope custody states; expiry compare-and-set kept separate from obsolescence proof; `orphaned-approval` gains an active-delegate, missing-profile governance branch; the cadence is measured. Tests AC-13. | `coworker/envelope-expiry.ts`, `coworker/obsolete-scope-envelope.ts`, `decision/concierge-sweep-runner.ts`, `attention/sources/orphaned-approval.ts` | C2a, C2b |
| 4 | C5 | BI-7DA8E2EF | Bounded route-only acceptance: an isolated DEV restaurant company, the reservation-exception journey, an installed binding shown first. Tests AC-14. Not recorded as the whole invariant. | Acceptance on the Windows DEV install; the pg harness stays a separate regression | C2b, C3a, C4 |
| 5 | C3b | BI-C3640535 | Guarded unattended reassign of rooms only: a named service principal with its own binding and GPP permit, compare-and-set under the lock, fencing that covers the receiver's start, holds on ambiguous prior effects, a bounded `assignment-pending` state, readback proof. Never the legacy `reassignWorkCapsuleExecutor`. Tests AC-12. | `work-capsules/workroom-lease.ts`, `work-capsules/governed-work-claim.ts` | C3a; BI-EBFFFE89; BI-6DB95601 (served JSI). Staffing from BI-D8801F17 or a shown installed binding. |
| later | C5-joined | BI-7DA8E2EF (reopened scope) | Joined installed claim with real assignment, and AC-11 once JSI is served | as C5 | C3b, BI-6DB95601 |

## 2. Flows

- **FLOW-1, detect and route (C2a, C2b, C3a).** Per carrier:
  1. Rotation page plus due lane.
  2. Bind each subject to its company; set aside unresolved subjects.
  3. Classify custody and event findings.
  4. Open or refresh the episode under its lock.
  5. Route once per the routing table, with the target resolved per principal.
  6. Re-read open-episode subjects to close `left-population` episodes.
  7. Report examined, overflow, oldest unexamined and gaps.
- **FLOW-2, guarded takeover (C3b, rooms).** On a routed `lease-past-grace` or `ownerless` room:
  1. The service principal checks its own binding and permit.
  2. Select a receiver with served positive JSI.
  3. Lock; compare-and-set lease version, executor, session generation, holder, hold, source and grants.
  4. Fence.
  5. Write.
  6. Exclude the room from this cycle's dispatch.
  7. Prove by receipt plus the receiver's claim, start and readback. A lost or refused start goes to `assignment-pending`, then back to routed.
- **FLOW-3, envelope (C4).** Classify. Expiry runs as the Concierge's due-and-unreserved compare-and-set. Obsolescence runs through its bound proof. Unproven-stale goes to coworker governance. Nothing is ever approved, denied or replayed.

## 3. Requirement, contract and verification references

- REQ-1: design OBJ-1 to OBJ-5 and AC-1 to AC-14.
- CON-1: the classifier contract. Custody verdicts {reconcile, unknown, held, live, lease-past-grace, ownerless, unproven-stale}; event findings {reopen-fired, review-due, hold-owner-unavailable}; `unresolved-scope`. Pure, with `now` passed in.
- CON-2: the route contract. One route per episode; targets per the routing table; per-principal resolution; no mutation.
- CON-3: the unattended reassign contract (C3b).
- FLOW-1, FLOW-2, FLOW-3: section 2.
- VER-1: unit tests for C2a and C2b (AC-1 to AC-8).
- VER-2: route, envelope and takeover refusal and race tests (AC-9, AC-10, AC-12, AC-13).
- VER-3: installed route-only proof in the DEV restaurant company (AC-14); AC-11 later, once BI-6DB95601 serves.

## 4. Re-review finding map (Codex, d0b02a0c)

1. Populations and recurrence: design "Company binding per carrier", "Population reads" and "Episodes"; OBJ-3 and AC-6 state the roomless-envelope exception; C2b.
2. Precedence: design "Custody verdict and event findings" (plain `lease-expired` past grace is caught; `recovery-required` is unknown; owner viability; events checked independently; per-carrier positive cases) and the routing table; C2a and C3a.
3. C3b: design "Guarded takeover" (unattended reassign mode, effect-boundary proof and recovery, holds on ambiguous effects, rooms only, backlog stays human or coworker); C3b.
4. C4: design "Envelopes" (positive states, expiry compare-and-set separate from obsolescence, cadence as a schedule, the governance branch); C4.
5. Standards: unchanged direction; clause-level verification before a row is marked verified; C1.
6. C5: the reservation-exception journey and candidate shape named; installed binding first; bounded route-only release; C5.
7. Order: C2 split into C2a and C2b; the route-only release is not recorded as the whole invariant.
- JSI: design "Duties bound to JSI and grants" (per-duty policy, source, grant intersection and disposition; BI-6DB95601 owns the carrier; AC-10 contract now, AC-11 installed later).

## 5. Risks and rollback

- **A valid wait is falsely flagged.** Mitigation: holds need a viable owner and a supported predicate; unknown never acts; AC-2.
- **The exact prompting case is missed.** Mitigation: AC-1 regression.
- **Cross-company exposure.** Mitigation: no inferred organization; AC-8 and AC-14 negatives.
- **Unsafe takeover.** Mitigation: C3b comes last, behind BI-EBFFFE89 and served JSI, with compare-and-set, fencing and readback.
- **Noise at scale.** Mitigation: one route per episode, summarized per coordinator.
- **Rollback:** each child is one PR. C2a is pure. C2b writes observability rows only. C3a writes routes and attention only. C3b is gated. No schema migration.

## 6. Backlog coverage

To be recorded with `record_plan_backlog_coverage` once spec approval has created the scope baseline. Deliverables: C1 BI-05D6F657, C2a BI-47D8B003, C2b BI-22B43623, C3a BI-DB396024, C4 BI-0FAC6B70, C5 BI-7DA8E2EF, C3b BI-C3640535.
