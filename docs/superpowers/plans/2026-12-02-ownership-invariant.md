# Ownership invariant: plan (revision 4)

- **Umbrella:** BI-EA599FA7 (large, `delivery-large@1.0.0`; scope common; epic EP-FF11F38A).
- **Design:** [2026-12-02-ownership-invariant-design.md](../specs/2026-12-02-ownership-invariant-design.md), revision 4. It holds OBJ-1 to OBJ-5, AC-1 to AC-13, the storage decision, company binding, the cursor and single writer, the total precedence tables, episodes and the held children.
- **Room:** WC-D4BEEE3A, branch `doc/bi-ea599fa7-ownership-invariant`, base `e5d13a17d6f4`.
- **Decisions and reviews:**
  - WWMD DI-AD4320136ED0: extend the existing owners.
  - Codex approach review b9b3c32c on 0b82040e: REVISE. Folded in at revision 2.
  - Codex re-review of d0b02a0c: REVISE. Folded in at revision 3.
  - Codex re-review 043d9dc0 of b9aa4352: REVISE. Answered here; see the map in section 4.
  - Coordinator direction after three rounds: narrow this approval to the read-only detection core and hold the rest as children.
  - Owner direction: duties bind to JSI role profiles (carried into C3a, held).
- **Status:** plan only. Nothing is implemented. A full independent re-review comes next.

> **For agentic workers:** execute this plan one independently reviewable backlog item at a time: one BI, one branch, one PR. Use `dpf-tdd` for red-green implementation, `dpf-local-merge-ci-before-push` plus the plan's completion gate before any success claim, and `dpf-pr-with-dco` for handoff.

## 1. Deliverables

### Covered by this approval: the read-only detection core

| Order | Key | BI | Deliverable | Canonical owner | Depends on |
|---|---|---|---|---|---|
| 1 | C2a | BI-47D8B003 | Pure, total classifier: Workroom, backlog and envelope precedence tables; hold evidence join; event findings with suppression on unknown. No I/O; `now` and every read's success flag passed in. Tests AC-1 to AC-7. | New module beside `work-capsules/liveness.ts`, consuming its verdict | none |
| 1 (parallel) | C1 | BI-05D6F657 | Standards rows marked proposed or candidate, with edition, section and source link in the `EaFrameworkMapping` notes. Tests AC-12. | `packages/db/src/seed-ea-archimate4.ts` | none |
| 2 | C2b | BI-22B43623 | Company binding by the named joins and key normalization; the sweep inside the scheduled `workroom/drive` entry only; rotation and due lanes; cursor and open-episode index on the `workroom-ownership-sweep` `ScheduledJob` row with compare-and-set commit; episode open, refresh and close under an advisory lock in `WorkroomActivity` and `BacklogItemActivity`; per-company summary. Writes nothing else. Tests AC-8 to AC-11; installed AC-13 on Windows DEV. | `queue/functions/workroom-drive.ts` (scheduled entry), `queue/functions/workroom-overseer-run.ts`, `operate/scheduled-jobs/catalog.ts` | C2a |

### Held children (each needs its own approach review)

| Key | BI | Prerequisite (reopen event) | Owner of that event |
|---|---|---|---|
| C3a route delivery and JSI duties | BI-DB396024 | BI-6DB95601 accepted with served JSI readers; then a C3a review covering findings 3 and 9 | BI-6DB95601's writer; the coordinator |
| C4 envelope settlement | BI-0FAC6B70 | C3a approved, or the coordinator releases the expiry write-time predicate fix on its own as a break-fix | The coordinator |
| C5 isolated restaurant acceptance | BI-7DA8E2EF | A booking-to-Workroom occurrence binding and a company-scoped booking readback on DEV (finding 10); then C3a | The coordinator (no backlog item owns the binding yet) |
| C3b guarded unattended reassign | BI-C3640535 | BI-A7601AED accepted; BI-6DB95601 served; C3a and C5 done; finding 2 answered (compare-and-set token, old generation proven unable to write) | BI-A7601AED's writer; the coordinator |

## 2. Flows

- **FLOW-1, detect and measure (C2a, C2b).** In the scheduled drive cycle, per carrier:
  1. Read `runCursor` and the open-episode index.
  2. Rotation page after the watermark, plus the due lane oldest first.
  3. Bind each subject to its company by the named joins; count `unsupported` and `unresolved-scope`.
  4. Classify custody and event findings; suppress findings on `unknown`.
  5. Open, refresh or close the episode under its advisory lock.
  6. Re-read open-index subjects; close deleted ones in the summary.
  7. Compare-and-set the cursor and index; write the per-company summary.
- **FLOW-2 and FLOW-3** (takeover and envelope settlement) belong to the held children C3b and C4 and are not part of this approval.

## 3. Requirement, contract and verification references

- REQ-1: design OBJ-1 to OBJ-5 and AC-1 to AC-13.
- CON-1: the classifier contract. Custody {reconcile, unknown, held, live, lease-past-grace, ownerless}; findings {reopen-fired, review-due, hold-owner-unavailable, obsolescence-inconclusive}, suppressed on unknown; binding outcomes {unsupported, unresolved-scope}. Pure and total.
- CON-2: the sweep contract. One writer (scheduled entry), compare-and-set cursor commit, idempotent episodes, no domain mutation.
- CON-3: the storage decision. No schema migration; existing `ScheduledJob` columns and activity journals only.
- FLOW-1: section 2.
- VER-1: unit tests for C2a (AC-1 to AC-7) and C1 (AC-12).
- VER-2: pg-backed tests for C2b (AC-8 to AC-11), including the concurrent-run, crash-replay, retention-refresh and deletion cases.
- VER-3: installed read-only run on Windows DEV against the live fixture WC-749A2CA8 (AC-13).

## 4. Re-review finding map (Codex 043d9dc0)

1. Company binding: design "Company binding per carrier" (no organization column on Workroom; projection is not a binding; `TaskRun.id` vs `TaskRun.taskRunId`; one-to-many rooms; backlog key normalization; ambiguity refused; no backlog link is unsupported). C2b, AC-8.
2. C3b: held, with the lease compare-and-set token and old-generation proof as named review items; prerequisite BI-A7601AED (not the retired BI-EBFFFE89); C5 made a dependency.
3. Routing delivery: held in C3a with the company-access, governance-versus-override and shared-delegate test requirements recorded.
4. Hold predicates: design "Hold edges: exact evidence join" and the total Workroom table (stopped versus consumed; leased-idle and no-signal placed; AC-2 resolved by rows 3 and 4; suppression on unknown). C2a, AC-2 to AC-5.
5. Backlog precedence: 12 h freshness from `claim-on-start.ts`; invalid and owner-unavailable deferrals; rooms all non-viable. C2a, AC-6.
6. Envelopes: reserved versus unreserved approved rows; `obsolescence-inconclusive` as an event finding; the write-time deadline predicate and race test recorded as C4's first commit. C2a, AC-7; C4 held.
7. Cursor: one writer (scheduled entry only, run-now never), compare-and-set commit and crash recovery, oldest-first due lane, population and wrap assumptions, overflow reporting. C2b, AC-9.
8. Episodes: deletion via the open-episode index; retention refresh; room-linked envelope journal; route target outside the key; route writes belong to C3a alone. C2b, AC-10.
9. JSI duties: held in C3a; BI-6DB95601 recorded as awaiting acceptance, not evidence.
10. C5: held with the occurrence binding and company-scoped readback as prerequisites.
11. Storage: design "Storage decision". CON-3.

## 5. Risks and rollback

- **A valid wait is falsely flagged.** Mitigation: unsupported holds and unread inputs are unknown; the Workroom table is total and tested; AC-4, AC-5.
- **The exact prompting case is missed.** Mitigation: AC-1 regression; AC-13 live fixture.
- **Cross-company exposure.** Mitigation: named joins only, ambiguity refused, unresolved subjects visible to platform operators only; AC-8.
- **The measurement disturbs what it measures.** Mitigation: episode rows are not work signals; AC-11.
- **Detection without action leaves violations standing.** Accepted for this slice: the episodes and summary make them visible and measured; acting is the held children's job.
- **Rollback:** C2a is pure. C1 is seed rows. C2b writes episode rows and one `ScheduledJob` row only and the sweep honours that row's existing `enabled` flag, so it can be switched off without a deploy. No schema migration.

## 6. Backlog coverage

To be recorded with `record_plan_backlog_coverage` once spec approval has created the scope baseline. Deliverables covered now: C2a BI-47D8B003, C1 BI-05D6F657, C2b BI-22B43623. Held children, recorded as deferred with their prerequisites: C3a BI-DB396024, C4 BI-0FAC6B70, C5 BI-7DA8E2EF, C3b BI-C3640535.
