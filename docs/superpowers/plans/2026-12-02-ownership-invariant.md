# Ownership invariant: no open work without a live owner or a named reopen event

- **Umbrella:** BI-EA599FA7 (epic EP-FF11F38A, CEDC). Scope: common, so every archetype company gets it out of the box.
- **Design room:** WC-D4BEEE3A, branch `doc/bi-ea599fa7-ownership-invariant`, base `e5d13a17d6f4`.
- **WWMD decision:** DI-AD4320136ED0. Of three options, "extend existing owners" won (composite 12.31, margin 6.17, confidence high). The outcome is recorded as followed.
- **Status:** design note and plan. No implementation in this slice. An independent approach review (Codex or Grok) comes next.

> **For agentic workers:** execute this plan one independently reviewable backlog item at a time: one BI, one branch, one PR. Use `dpf-tdd` for red-green implementation, `dpf-local-merge-ci-before-push` plus the plan's completion gate before any success claim, and `dpf-pr-with-dco` for handoff.

## 1. What the invariant says

**OBJ-1:** Every open subject a coordinator or Workroom is responsible for is, at every sweep, in exactly one of three states:

| State | Meaning | Machine check |
|---|---|---|
| **live** | A current owner is actually working it | Workroom lease not expired, or expired but still inside the resume grace. Live also covers an open PR, a durable wait or a live linked build (the existing liveness verdicts). |
| **held** | A typed hold: a code, a reopen event that can be checked, and an owner for that event | BacklogItem `deferReason`, `deferTrigger`, `deferReviewAt` and `deferOwnerPrincipalId`, all present and the review date still ahead. WorkroomRelation with `holdKind`, `resolverRef` and `wakeCondition`, the condition not yet true. CoworkerActionEnvelope `expiresAt` still ahead. |
| **violation** | Neither of the above | One of the four codes below. |

Violation codes are values of one string union in the classifier, not a new Prisma enum:

- `ownerless`: open and claimed or triaged-build, with no lease, no executor and no hold. Example: BI-0E615B5F, triaged build with no writer.
- `lease-past-grace`: the lease expired more than `WORK_CAPSULE_PAUSE_GRACE_MS` (24 h) ago and the room is not delivered. Example: WC-172B4642, expired for 32 h.
- `reopen-fired`: the hold's event has passed (`deferReviewAt <= now`, or the `wakeCondition` is satisfied) and nobody has acted on it.
- `hold-owner-idle`: the hold names an owner whose own lease or session is gone, or whose principal is inactive. Example: Lane R, waiting on a bridge slice nobody owned.

"Parked" with no reopen event is already invalid when written for backlog items, because `deferral-contract.ts` requires a trigger, a review date and an owner. A WorkroomRelation hold edge with `holdKind` set but no `resolverRef` or `wakeCondition` counts as `ownerless` (C2) and is refused when written (C3).

**OBJ-2:** A violation is noticed within one overseer cycle (15 minutes) and gets a next bounded step: an assignment through the existing command path, or attention routed to the room's coordinator. A person is engaged only per `escalation-is-a-gate`: the action would be damaging, or nothing recorded can steer it.

**OBJ-3:** The measures below show how many violations exist, how old they are, and how long each lasted, per coordinator, over time.

**OBJ-4:** The behaviour works in an archetype company's installed Workrooms (the restaurant demo company), not only in platform development work.

## 2. Substrate verification (sweep of `origin/main` e5d13a17, 2026-12-02)

| Need | Existing owner (reused) | Gap found |
|---|---|---|
| Liveness verdict | `apps/web/lib/work-capsules/liveness.ts` (WS9, BI-CBAAEA94): one pure place that combines lease, PR, build and sync | Has no notion of hold or of an ownerless backlog item |
| Lease and grace | `LEASE_TTL_MS` 30 min and `WORK_CAPSULE_PAUSE_GRACE_MS` 24 h (`apps/web/lib/work-capsules.ts:300,307`) | None |
| Per-room duty | `apps/web/lib/work-management/workroom-overseer-duty.ts` rules R1–R6, run each drive cycle by `queue/functions/workroom-overseer-run.ts` | R3 requires `room.authoredHead`, so a room past grace with no authored commit is never routed (likely WC-172B4642; to be confirmed by C3's failing test). R3 and R4 raise attention to `assigneePrincipalRef`, the human owner, and never assign an executor. |
| Backlog typed hold | `BacklogItem.deferReason/deferTrigger/deferReviewAt/deferOwnerPrincipalId` and `backlog/deferral-contract.ts` (DI-03B7564E648A), plus `query_backlog(deferralReviewDueBefore)` | Nothing acts on a passed `deferReviewAt` |
| Room typed hold | `WorkroomRelation.holdKind/resolverRef/wakeCondition`, with `WorkroomHoldKind` {person, system, decision, runtime, source} | Read by `workroom-drive-children.ts`, but a fired `wakeCondition` with no action is not reported |
| Attention | `attention/sources/workroom-stall.ts` (BI-2A5F1E77: pause and escalate both counted), `workroom-overseer.ts`, `orphaned-approval.ts` (BI-61DE8177), `escalation.ts` | Already the right channel. Gaps: assignment, and some violation kinds have no source. |
| Envelope lifetime | `CoworkerActionEnvelope.expiresAt` (15 min outward, 7 days otherwise, BI-0012E6CA), `coworker/obsolete-scope-envelope.ts` settlement | `currentProofOwners` returns null when the coworker has no `AgentGovernanceProfile`, so the envelope stays waiting with no owner (live: cmx6h1xcr3wew0epkco7w7eap / WC-EA6BCFE1, cmx6beh6f38hn0epk8qzgjb3a / WC-D02FF9EA) |
| Standards mapping | `EaFrameworkMapping` rows (seed `packages/db/src/seed-ea-archimate4.ts`), slugs including `itil5` and `cobit`. IT4IT reference `it4it-3.0.1` is bound to delivery rooms (`work-management/room-structure.ts`). Element types `work_package` and `business_role` exist. | No mapping row covers work ownership or assignment. Scrum/Kanban and PMBOK have no framework slug. |
| Retired related item | BI-A17E0F3B (custody by checkpoint) was retired as a duplicate. Its checkpoint and holder revival now exist (`executorCheckpoint`, seen on WC-172B4642). | Not reopened |

**Verdict:** the substrate exists and is extended. No new table, Prisma enum, MCP tool or service. New values go into existing string unions (`OverseerRule`, the classifier's verdict union). Adjacent items stay separate and are not duplicated: BI-80D690A0 (a room is born owned, the write-time half), BI-D8801F17 (onboarding binds every archetype role, which supplies who can be assigned), BI-EBFFFE89 (lease takeover must check a live holder, a safety precondition for C3).

## 3. How the standards combine (C1 records it; nothing here claims conformance)

| Rule of the invariant | Candidate source practice | Where it is recorded |
|---|---|---|
| Every open record has one current assignee | ITIL incident and service-request management: assignment and reassignment of stale records | `EaFrameworkMapping` work_package × itil5 |
| Exactly one accountable party per activity | COBIT RACI: a single "A" | business_role × cobit |
| Ownership follows the value-stream stage | IT4IT 3.0.1 value streams R2D, D2C and S2P, with functional-component accountability | Reuse the existing IT4IT stage binding on delivery rooms |
| Aging and WIP limits surface stalled work | Scrum/Kanban aging, WIP ownership | **Unmapped candidate.** No slug exists. Adding one is C1's decision, recorded with a source version. |
| Responsibility assignment in plans | PMBOK RAM | **Unmapped candidate**, as above |
| A person only at a real gate | DPF principle `escalation-is-a-gate-not-a-trust-tier` | Kernel principle; this one is DPF's own |

WWMD (DI-AD4320136ED0) chose the combination: liveness from the lease, assignment from ITIL, a single accountable party from COBIT, and stage ownership from IT4IT, all applied by one overseer duty. Each company's WWWD may tune the grace and the cycle through an existing organization policy source. A mapping row records an influence, not fulfilment.

## 4. Deliverables in order, with canonical owners

| Key | BI | Deliverable | Canonical owner | Depends on |
|---|---|---|---|---|
| C1 | BI-05D6F657 | Standards derivation rows (section 3) | EA mapping seed, `packages/db/src/seed-ea-archimate4.ts` | none |
| C2 | BI-47D8B003 | Pure ownership classifier and violation report, with persisted open/close for the measures | `work-capsules/liveness.ts` (classifier); `workroom-overseer-run.ts` (cycle summary and `WorkroomActivity` rows of kind `workroom-overseer`) | none |
| C3 | BI-DB396024 | The overseer assigns: R3 widened to rooms with no authored head; a new rule R7 for `reopen-fired` and `hold-owner-idle`; the route action calls the existing reassign/claim command path for an eligible executor, otherwise attention to the coordinator | `work-management/workroom-overseer-duty.ts`, `queue/functions/workroom-overseer-run.ts` | C2 (and BI-EBFFFE89 for safe takeover) |
| C4 | BI-0FAC6B70 | Stale waiting envelopes: an inconclusive settlement becomes a typed hold (event `expiresAt`, owner the approval-lifetime expiry); listed by orphaned-approval with the recorded admin decide-on-behalf (BI-7BCC87BB); the missing governance profile is raised to coworker governance | `coworker/obsolete-scope-envelope.ts`, `attention/sources/orphaned-approval.ts` | C2 |
| C5 | BI-7DA8E2EF | Archetype acceptance in the restaurant demo company | receiving test plus installed proof (section 6) | C2, C3, C4 |

### How the sweep assigns the next bounded step (C3)

FLOW-1: on each drive cycle, for each overseen subject:

1. Classify (C2).
2. If live or held, do nothing.
3. On a violation, choose the step:
   - `lease-past-grace` with a checkpoint: call `reassign_workroom_executor` to an executor eligible by the room's staffing, JSI and GAID. That is the existing qualification path; no role-specific rules.
   - `ownerless` backlog item triaged build: offer the claim through the existing staffing dispatch (`get_next_recommended_work` and the drive's dispatch).
   - `reopen-fired`: clear the hold and re-enter the room's current stage, or route the item back to triage.
   - `hold-owner-idle`: route to the hold owner's coordinator.
4. If no eligible executor exists, raise one attention item to the room's coordinator (its Process Overseer). The same key is never raised twice, as R3 and R4 already guarantee.
5. Record the action, so the next cycle sees an owner and the violation closes.

The coordinator is the room's Process Overseer, which BI-80D690A0 already writes at birth. A human enters only when the step itself is damaging or no recorded authority can steer it.

## 5. Measures (C2 produces them; OBJ-3)

From the overseer's `WorkroomActivity` open/close rows, with no new table:

- violations open now, by code, per coordinator, each with its age;
- violation duration (open to close), p50 and max per code per day;
- time from lease expiry to reassignment;
- reopen events fired with no action taken within one cycle;
- for the CEDC epic, the same figures summed across all coordinators.

The existing `OverseerCycleSummary` gains violation counts. `QueueMetricSnapshot.heldP50Ms` is left as it is. The measures are shown first as cycle-summary data. Any screen for them is built on demand later; none is promised here.

## 6. Acceptance company and receiving test (C5, OBJ-4)

- **Acceptance company:** the restaurant demo business (`apps/web/lib/demo/load-demo-business.ts`, `archetypeId: "restaurant"`), loaded on the Windows DEV install. That install is open for agent setup under the owner's 2026-12-01 direction.
- **Receiving test (VER-1):** extend `apps/web/lib/queue/functions/workroom-overseer-run.pg.test.ts` with a restaurant demo-business case seeding four violations:
  1. a room past grace with no authored head;
  2. a deferred item past `deferReviewAt`;
  3. a WorkroomRelation hold whose `wakeCondition` is satisfied;
  4. a waiting envelope whose room claim was released and whose coworker has no governance profile.

  One cycle must classify each correctly, assign it or raise it to the coordinator, and write open/close rows. A second cycle must raise nothing new.
- **Installed proof (VER-2):** the same four seeded on DEV. Expected readback: every violation closed or routed within one cycle, the cycle summary carries the counts, and no owner question is created.
- **Red-first:** C3 and C4 each start with a failing test that reproduces the live case: WC-172B4642's shape for R3, and the profile-less envelope for C4.

## 7. Requirement and contract references

- REQ-1: OBJ-1 to OBJ-4 above; BI-EA599FA7's outcome.
- CON-1: classifier verdict union {live, held, violation(ownerless | lease-past-grace | reopen-fired | hold-owner-idle)}, pure, with `now` injected.
- CON-2: the overseer action contract (`OverseerAction`), extended with R7 and an `assign` route through the existing command path.
- FLOW-1: section 4, "How the sweep assigns the next bounded step".
- VER-1, VER-2: section 6.

## 8. Risks and rollback

- **Takeover of a room a session still holds.** Mitigation: the reassignment goes through BI-EBFFFE89's live-holder check, and an expired lease that is still inside the grace counts as live.
- **Churn from repeated reassignment.** One action per violation key, the same idempotent keying as R3 and R4.
- **Noise at scale** (owner direction, 2026-11-20). Violations are summarized per coordinator, not raised one by one.
- **Rollback:** each child is one PR. The classifier is read-only until C3 runs. The R7 and assignment rules can be reverted without data migration, because all state is in existing `workspaceState` and activity rows.

## 9. Backlog coverage

Recorded through `record_plan_backlog_coverage` after this commit. The receipt id is reported in the hand-off message, not edited into this immutable blob.
