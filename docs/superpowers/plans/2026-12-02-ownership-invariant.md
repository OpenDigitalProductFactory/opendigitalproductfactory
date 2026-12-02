# Ownership invariant: plan (revision 7)

- **Umbrella:** BI-EA599FA7 (large, `delivery-large@1.0.0`; scope common; epic EP-FF11F38A).
- **Design:** [2026-12-02-ownership-invariant-design.md](../specs/2026-12-02-ownership-invariant-design.md), revision 7. It holds OBJ-1 to OBJ-4, AC-1 to AC-10, the typed result, import safety, required reads, the hold, Workroom, backlog and envelope tables, the scope-release seam, the standards rows and the held children.
- **Room:** WC-D4BEEE3A, branch `doc/bi-ea599fa7-ownership-invariant`, base `e5d13a17d6f4`.
- **Decisions and reviews:**
  - WWMD DI-AD4320136ED0: extend the existing owners.
  - Codex reviews b9b3c32c (0b82040e), re-review of d0b02a0c, 043d9dc0 of b9aa4352, 043d9dc0 of 33d8ee2c, 043d9dc0 of 127c3190, and 043d9dc0 of 34f0121f (one finding): all REVISE, folded in through revision 7.
  - Coordinator direction after the fifth round: approve only C1 and C2a now; C2b becomes a held child owned by this lane.
  - Owner direction: duties bind to JSI role profiles (carried by C3a, held).
- **Status:** plan only. Nothing is implemented. A full independent re-review comes next.

> **For agentic workers:** execute this plan one independently reviewable backlog item at a time: one BI, one branch, one PR. Use `dpf-tdd` for red-green implementation, `dpf-local-merge-ci-before-push` plus the plan's completion gate before any success claim, and `dpf-pr-with-dco` for handoff.

## 1. Deliverables

### Covered by this approval

| Order | Key | BI | Deliverable | Canonical owner | Depends on |
|---|---|---|---|---|---|
| 1 | C2a | BI-47D8B003 | Pure, total classifier `classifyOwnership(observation, now)` returning the typed `OwnershipResult` (active findings, suppressed findings, diagnostics). Required-read precedence; child holds judged from a stored, decoded marking with the entry read before the outcome; a persisted reservation holder bound to the exact reservation plus attempt liveness under the watchdog's resolved policy (both observed); the expiry contract including the S5 exclusion; the scope-release seam over dependency-ordered observed helper results, including the command receipt. Liveness, work-shape definitions, scope-release applicability and scope-proof helper results are observed inputs, because their modules load `work-capsules.ts`, which reads the environment. Imports only `claim-on-start.ts` (gaining `isLiveBacklogClaim`) and `drive-child-rooms.ts` with its validators and `dpf-workroom` marking imports. No I/O, no writes. Tests AC-1 to AC-9. | New module beside `apps/web/lib/work-capsules/liveness.ts`; extraction in `lib/backlog/claim-on-start.ts` | none |
| 1 (parallel) | C1 | BI-05D6F657 | Standards rows marked proposed or candidate, with edition, section and source link in the `EaFrameworkMapping` notes. Tests AC-10. | `packages/db/src/seed-ea-archimate4.ts` | none |

### Held children (each needs its own approach review)

| Key | BI | Prerequisite (reopen event) | Owner of that event |
|---|---|---|---|
| C2b population sweep and measurement (findings 1, 5, 6, 7, 8 and the writer part of 4 of the 33d8ee2c review; installed WC-749A2CA8 acceptance) | BI-22B43623 | C2a approved; then a C2b approach review | This design lane (BI-EA599FA7) |
| C3a route delivery and JSI duties | BI-DB396024 | BI-6DB95601 accepted with served JSI readers; C2b; then a C3a review | BI-6DB95601's writer; the coordinator |
| C4 envelope settlement (expiry write-time predicate; one proof-owner helper shared by the C2b reader and `settleLocked`) | BI-0FAC6B70 | C3a approved, or the coordinator releases the expiry fix alone as a break-fix | The coordinator |
| C5 isolated restaurant acceptance | BI-7DA8E2EF | A booking-to-Workroom occurrence binding with company-scoped booking readback on DEV, being filed by the coordinator as its own item; then C3a | The coordinator, then that item's writer |
| Gap: persisted reservation holder (makes envelope row 3 reachable in production) | none yet | A backlog item for it | The coordinator, to file and assign |
| C3b guarded unattended reassign | BI-C3640535 | BI-A7601AED accepted; BI-6DB95601 served; C3a and C5 done | BI-A7601AED's writer; the coordinator |

## 2. Flows

- **FLOW-1, classify (C2a).** Given an observation and `now`:
  1. Check the carrier's required reads; any failure gives `unknown`.
  2. Apply the population test.
  3. Derive the hold, claim, attempt, expiry and obsolescence facts by the canonical rules, reading scope-proof steps in order.
  4. Pick the first matching precedence row.
  5. Compute event findings independently; return them as `findings`, or as `suppressedFindings` when custody is `unknown`; put stale edges, held-not-worked and the scope-proof result in `diagnostics`.
- Sweep, route, settle and takeover flows belong to the held children.

## 3. Requirement, contract and verification references

- REQ-1: design OBJ-1 to OBJ-4 and AC-1 to AC-10.
- CON-1: the classifier contract. `OwnershipResult` {out-of-population, custody}; custody {reconcile, unknown, held, live, lease-past-grace, ownerless}; `findings` {reopen-fired, review-due, hold-owner-unavailable, obsolescence-inconclusive}, empty on unknown; `suppressedFindings`; `diagnostics` {staleHoldEdges, heldNotWorked, scopeProof}; `Observed<T>` inputs and injected `now`. Pure and total.
- CON-2: the shared rules and import boundary. `isLiveBacklogClaim` is the exact complement of `buildAtomicClaimWhere`'s reclaim branches. A child pass counts only from a `stored` marking, entry before outcome. A reservation is live only with a persisted holder matching the envelope id, its exact `resolvedAt` and its `taskRunId`, and that run loop-alive and not stalled under the resolved phase or default watchdog policy; main has no holder record, so it reads `reservation-unproven`. Scope-proof steps follow `settleObsoleteScopeReleaseEnvelopes` and `settleLocked` in order. C2a imports only the named leaf modules.
- FLOW-1: section 2.
- VER-1: unit tests for C2a (AC-1 to AC-8), including the exhaustive liveness enumeration, the 12 h boundary instant, derived and unreadable markings, unknown child viability, an abandoned entry with a succeeded child, stale iterations, completion without a receipt, a fresh heartbeat from the same TaskRun with no matching holder, an earlier `reservedAt`, a holder for another envelope, stalled and upgrade-paused attempts, a missing threshold seed, a rejected parse with no downstream facts, an existing command receipt, and each later inconclusive step.
- VER-2: the purity test (AC-9): fresh module registry, ambient access stubbed to throw, every branch executed.
- VER-3: seed tests for C1 (AC-10).

## 4. Re-review finding maps

### Codex 043d9dc0 on 34f0121f (answered in revision 7)

- Reservation proof: design "Envelopes", the reservation holder and attempt liveness, rows 3–4; the persisted holder is a named gap under held children. AC-7.
- Nit: applicability is the observed `scopeReleaseApplicable`; C2a never imports `SCOPE_RELEASE_ALIASES`.

### Codex 043d9dc0 on 127c3190 (answered in revision 6)

1. Stored marking, unknown child viability, entry before outcome: design "Hold edges bound to the active pass" and Workroom rows 0, 4 and 5. AC-2.
2. Live attempt: design "Envelopes", attempt evidence and rows 3–4. AC-7.
3. Import safety: design "Import safety"; liveness, work-shape definitions and scope-proof helper results become observed inputs. AC-9.
4. Proof reads in dependency order, with the receipt observed: design "Envelopes", the step table, and `obsolete-at-snapshot`. AC-8.
5. Typed outputs: design "Shape of the classifier", `OwnershipResult`. AC-2, AC-5, AC-8.

### Codex 043d9dc0 on 33d8ee2c (answered in revision 5)

1. Envelope identities in room journals and single-company resolution: C2b (held), carried verbatim in the design's held-children table.
2. Active pass: design "Hold edges bound to the active pass" (`readStoredDriveMarking` with `null`, `subShapeTokenState`, marking entry as the consumption proof, stale edges). AC-2.
3. Required reads, withheld judgment and the claim boundary: design "Required reads", Workroom rows 0 and 7, and backlog `isLiveBacklogClaim` pinned to the atomic gate. The advisory predicate's disagreement at the cutoff is reported, not changed. AC-4, AC-6.
4. Classifier part: design "Envelopes" (S5 decision-only out of population; reservation without a live TaskRun is unknown; the read-only scope-release seam with not-applicable, read-failed, inconclusive, obsolete and current). AC-7, AC-8. Writer part: C2b and C4 (held).
5. to 8. Cursor, fence, catalog parity and AC-13: C2b (held), carried in the design.

## 5. Risks and rollback

- **A valid wait is misread.** Mitigation: required reads first; unsupported holds and withheld judgment are unknown; the tables are total and tested.
- **Two copies of a rule drift.** Mitigation: the claim and proof-owner rules are extracted at their owners and shared; the hold rule calls the drive's own function.
- **The core measures nothing on its own.** Accepted: C2a is a contract and a library until C2b consumes it, and C2b is owned by this lane.
- **Rollback:** C2a is a pure module plus two pure extractions with unchanged callers. C1 is seed rows. No schema migration and no runtime effect.

## 6. Backlog coverage

To be recorded with `record_plan_backlog_coverage` once spec approval has created the scope baseline. Deliverables covered now: C2a BI-47D8B003 and C1 BI-05D6F657. Held children, recorded as deferred with their prerequisites: C2b BI-22B43623, C3a BI-DB396024, C4 BI-0FAC6B70, C5 BI-7DA8E2EF, C3b BI-C3640535.
