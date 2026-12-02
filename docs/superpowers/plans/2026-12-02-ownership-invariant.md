# Ownership invariant: plan (revision 2)

- **Umbrella:** BI-EA599FA7 (large, `delivery-large@1.0.0` per the coordinator's decision; scope common; epic EP-FF11F38A).
- **Design:** [2026-12-02-ownership-invariant-design.md](../specs/2026-12-02-ownership-invariant-design.md), revision 2. The design holds the objectives, the precedence matrix, the populations, the JSI duty binding and the acceptance statements.
- **Room:** WC-D4BEEE3A, branch `doc/bi-ea599fa7-ownership-invariant`, base `e5d13a17d6f4`.
- **Decisions and reviews:**
  - WWMD DI-AD4320136ED0: extend the existing owners. Recorded as followed.
  - Codex approach review b9b3c32c: REVISE on 0b82040e, seven findings. All are folded in here and in the design; see the finding map in section 4.
  - Owner direction: the duty binds to JSI role profiles.
- **Status:** plan only. Nothing is implemented. A full independent re-review comes next.

> **For agentic workers:** execute this plan one independently reviewable backlog item at a time: one BI, one branch, one PR. Use `dpf-tdd` for red-green implementation, `dpf-local-merge-ci-before-push` plus the plan's completion gate before any success claim, and `dpf-pr-with-dco` for handoff.

## 1. Deliverables in order, with canonical owners

| Order | Key | BI | Deliverable | Canonical owner | Depends on |
|---|---|---|---|---|---|
| 1 | C2 | BI-47D8B003 | Pure classifier with source adapters and the precedence matrix. Per-carrier population reads with examined, overflow and oldest-unexamined reporting. Episode keys and idempotent open/close in each carrier's own journal. Read-only. | `work-capsules/liveness.ts` (classifier); adapters read through the Workroom store, the backlog query owner and the envelope owners; episodes go to `WorkroomActivity` or `BacklogItemActivity` | none |
| 1 (parallel) | C1 | BI-05D6F657 | Standards rows marked proposed: edition and section, applicability, semantic loss. Final operational claims are made only after C2's scope is agreed. | `packages/db/src/seed-ea-archimate4.ts` (`EaFrameworkMapping`, using its notes, mappingType and semanticDisparity) | none |
| 2 | C3a | BI-DB396024 | Route-only. Pending holds are protected first. R3 drops `authoredHead` from its ownership use. R7 handles review-due, reopen-fired and hold-owner-idle. The route goes to the coordinator-role principal, resolved by participant role, authority binding and JSI eligibility, or else to the accountable participant. No lease, claim or stage mutation. | `work-management/workroom-overseer-duty.ts`, `queue/functions/workroom-overseer-run.ts`, `work-management/coordinator-eligibility.ts` (read) | C2 |
| 2 (parallel) | C4 | BI-0FAC6B70 | Envelope states: awaiting a decision, unproven stale, proved obsolete, expired. The missing-profile case is routed to coworker governance. Null and due deadlines are handled. Lapse is rechecked in the write. Race proofs. Detection and settlement bounds are reported separately. | `coworker/envelope-expiry.ts`, `coworker/obsolete-scope-envelope.ts`, `decision/concierge-sweep-runner.ts`, `attention/sources/orphaned-approval.ts` | C2's input contract |
| 3 | C3b | BI-C3640535 | Guarded automated takeover: a named service actor, a separately bound JSI-qualified receiver, a recheck under the lock, fencing, and readback of the receiver's claim. Default no mutation until the refusal and race tests pass. | `work-capsules/workroom-lease.ts`, `work-capsules/governed-work-claim.ts` | C2, C3a, BI-EBFFFE89 (external prerequisite), plus staffing from BI-D8801F17 or a shown installed binding |
| 4 | C5 | BI-7DA8E2EF | Isolated DEV restaurant company acceptance through normal paths, with negative controls and a cross-company negative. Any part of C3b not yet proven is labelled outside the bounded contract. | Acceptance owner on the Windows DEV install; the pg harness stays a separate regression | C2, C3a, C4 (and C3b if takeover is in the claim) |

C2 may split into a classifier slice and an observation slice (pagination plus episode evidence) if one slice cannot stay reviewable. If it does, a child BI is filed and coverage is re-recorded.

## 2. Flows

- **FLOW-1, detect and route (C2, then C3a).**
  1. Read each carrier's eligible population page by cursor.
  2. Classify by the precedence matrix.
  3. Open or refresh the episode.
  4. For a violation, resolve the coordinator-role principal through role, binding and JSI.
  5. Write one route and one attention item.
  6. Report examined, overflow and oldest unexamined.
  7. Close an episode only on fresh evidence of the canonical resolution.
- **FLOW-2, guarded takeover (C3b).** On a C3a-routed `lease-past-grace` or `ownerless` room whose coordinator-role principal is eligible to assign:
  1. Select a qualified receiver.
  2. Take the canonical lock and recheck lease version, executor, session generation, hold, grants and source.
  3. Fence the prior writer.
  4. Write the lease to the receiver.
  5. Exclude the row from the drive snapshot in the same cycle.
  6. Prove the assignment by the receipt plus the receiver's claim, start and readback.
  7. On any mismatch, refuse and keep the route.
- **FLOW-3, envelope (C4).**
  1. Classify the envelope state.
  2. Verify the current lapse in the write, then settle through `envelope-expiry`, or prove obsolescence through obsolete-scope settlement.
  3. Route missing-profile or ambiguous evidence to coworker governance with a bounded follow-up.
  4. Never approve, deny or replay.

## 3. Requirement, contract and verification references

- REQ-1: design objectives OBJ-1 to OBJ-5 and acceptance AC-1 to AC-9.
- CON-1: the classifier verdict union {reconcile, unknown, held, live, review-due, reopen-fired, hold-owner-idle, lease-past-grace, ownerless}, pure, with `now` passed in, and per-carrier adapters.
- CON-2: the overseer route contract (one route per episode, target resolved by role, binding and JSI; no mutation).
- CON-3: the guarded takeover contract (service actor, receiver, locked recheck, fencing, readback).
- FLOW-1, FLOW-2, FLOW-3: section 2.
- VER-1: classifier and population unit tests per precedence row (AC-1, AC-2, AC-3).
- VER-2: refusal and race tests for C3b, envelope race tests for C4, and episode idempotency tests (AC-5, AC-6, AC-7, AC-8).
- VER-3: installed proof in the isolated DEV restaurant company (AC-4, AC-9).

## 4. Review finding map (Codex b9b3c32c)

1. Populations, bounded reads, overflow and episodes: design "Eligible populations per carrier" and "Episodes and idempotency"; C2.
2. Precedence matrix, with pending holds protected first: design "Verdicts and precedence"; C2 and C3a.
3. Route-only first; takeover as its own slice behind BI-EBFFFE89: design "Routing first, guarded takeover second"; C3a and C3b.
4. Envelopes through the existing expiry and withdrawal owners; R6 never approves: design "Envelopes"; C4.
5. Standards rows with edition and section, marked proposed; WWWD knob removed: design "Standards combination"; C1.
6. A real isolated restaurant company, not the pg harness: design "Acceptance company and scenario"; C5.
7. Reorder with C2 first and C3 split: section 1.

## 5. Risks and rollback

- **A valid wait is falsely flagged.** Mitigation: the precedence matrix puts the hold first; AC-1 includes the stale-author-lease case with a pending `source` hold.
- **Unsafe takeover.** Mitigation: C3b is separate, defaults to no mutation, and depends on BI-EBFFFE89 plus the locked recheck and fencing.
- **Capacity.** Mitigation: per-cycle pages and overflow reporting; no install-wide one-cycle claim until C2 measures throughput.
- **Noise at scale** (owner direction, 2026-11-20). Mitigation: one route per episode, summarized per coordinator.
- **Rollback:** each child is one PR. C2 is read-only. C3a writes only routes and attention. C3b sits behind its own proof. No schema migration.

## 6. Backlog coverage

To be recorded with `record_plan_backlog_coverage` once spec approval has created the scope baseline. The receipt id is reported in the hand-off, not edited into this immutable blob.
