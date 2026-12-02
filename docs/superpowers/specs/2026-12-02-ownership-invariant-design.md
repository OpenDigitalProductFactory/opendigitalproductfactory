---
status: active
---

# Ownership invariant: no open work without a live owner or a named reopen event

Status: canonical design for BI-EA599FA7 (large, scope common, epic EP-FF11F38A),
revision 3.

- Revision 2 folded in the seven findings of Codex approach review b9b3c32c and
  the owner's JSI direction.
- Revision 3 answers the full Codex re-review of d0b02a0c (REVISE). That review
  kept the reuse direction (WWMD DI-AD4320136ED0), the C3a/C3b split and the
  isolated restaurant receiver.

Order, owners and coverage are in
[the plan](../plans/2026-12-02-ownership-invariant.md).

## Problem

On 2026-12-02 four pieces of coordinated work had a prose status and no live
owner:

- BI-0E615B5F: triaged build, no writer.
- WC-172B4642: lease expired 32 h, no authored head.
- Two items waited on things nobody owned.

Two coworker approval envelopes (cmx6h1xcr3wew0epkco7w7eap,
cmx6beh6f38hn0epk8qzgjb3a) stayed waiting after their rooms' claims were
released. Their original coworker has no governance profile, so the existing
withdrawal fails closed.

The parts exist. What is missing is one rule that every open subject is owned
or validly held, checked fairly across the population, routed to an owner who
is actually qualified, and measured.

## Objectives

**OBJ-1:** One pure classifier gives each subject in a supported population a
custody verdict and, independently, any event findings, by the per-carrier
precedence below. A missing read is never a negative. Contradictory evidence
never leads to action.

**OBJ-2:** Each custody violation and each event finding in the examined set is
routed, once per episode, to the owner the routing table names. The first
release is route-only. Guarded automated takeover of rooms is a separate slice
behind its own proof. Examined, overflow, oldest-unexamined and
unsupported-population gaps are reported per company, so being outside a page
never reads as recovery.

**OBJ-3:** Violation episodes are measured from first observation to
canonical resolution and persisted idempotently by a single writer in each
carrier's own journal. The one explicit exception is roomless envelopes: there
is no suitable journal for them, so they are counted per cycle and labelled
unpersisted. History is bounded by each journal's retention.

**OBJ-4:** Who may route, assign, hold or execute is resolved per principal
from the versioned JSI activity policy, served qualification and the
actor-specific TAK/GPP/GAID grant intersection. It is never resolved from
shape-wide eligibility. When qualification is unserved or unknown, automated
assignment holds.

**OBJ-5:** The route-only behaviour works through normal paths in one
isolated restaurant company on a DEV install, on a named restaurant journey,
with negative and cross-company controls. It is recorded as a bounded release,
not as the whole invariant shipped.

## Design

### Company binding per carrier

No organization is inferred and no default or first organization is ever
used. A subject whose company is unresolved is observed and counted, never
routed or acted on, and never shown outside platform operators.

| Carrier | Authoritative linkage | Platform or common scope | Missing or conflicting linkage |
|---|---|---|---|
| Workroom | `Workroom.backlogItemId` resolves to `BacklogItem.organizationId`. If no item is bound, the organization of the archetype room definition it was created from. | The bound item has a null organization and `scopeKind` platform or common: the platform scope, owned by the platform coordinator, kept separate from every company | Neither link resolves, or the two links disagree: `unresolved-scope`, counted as a gap, no action |
| Backlog item | `BacklogItem.organizationId` | Null organization with `scopeKind` platform or common: the platform scope | Null organization with any other `scopeKind`: `unresolved-scope` |
| Envelope | `CoworkerActionEnvelope.authorityDecisionId` resolves to `AuthorizationDecisionLog.organizationId`. Otherwise the envelope's TaskRun resolves to its bound Workroom and then to the room's company. | Not applicable | Neither resolves, or they disagree: `unresolved-scope` |

Unsupported populations, each a bounded and counted gap in the first release:

- legacy rooms with neither linkage;
- envelopes with neither an authority decision nor a task;
- hold edges of a kind with no supported predicate (see the hold table).

The first release does not claim every room on day one.

### Population reads: cursor, fairness, due lane (C2b)

Each overseer cycle reads two sets per carrier.

**Rotation lane.** A keyset cursor on the immutable `id`, not on `updatedAt`.
The watermark is persisted in the overseer job's own previous run output, which
is existing job-engine state. Every subject is examined within
ceil(population ÷ page) cycles, and that bound is reported.

**Due lane.** A bounded indexed read of subjects whose evidence instant has
passed:

- `leaseExpiresAt` past the grace (index on `leaseExpiresAt`);
- `deferReviewAt` due (index on `(status, deferReviewAt)`);
- envelope `expiresAt` due (index on `expiresAt`).

Time-critical subjects are therefore not left behind the rotation.

The cursor and its fairness test belong to C2b's owner, the overseer job.

**Leaving the population.** Each cycle re-reads by id the subjects of open
episodes, bounded by a cap and with any overflow reported. A subject that is
terminal, retired or deleted closes its episode with the resolution
`left-population` and its evidence. A room deletion cascades its trail, so its
episode history ends with the room. That is stated as a limit, not hidden.

### Episodes: occurrence, single writer, retention

Episode key: organization, carrier, canonical subject id, cause, and
occurrence. The occurrence is the evidence instant:

- lease expiry;
- review date;
- fired event id;
- envelope expiry;
- for `ownerless`, the instant of the subject's last custody change (claim
  release, executor change or status change). When that instant cannot be
  read, the first observation is used, and a new `ownerless` episode can open
  only after the previous one has closed.

Each episode records first observed, evidence time, routed (with its pending
route) and resolved.

Only the overseer job writes episodes. One run at a time is enforced by the
existing job concurrency slot. Each open or close runs under a transaction
advisory lock on the episode key (the pattern `withArchetypeProjectionTransaction`
uses): check, then insert. A replay therefore adds nothing.

An episode closes only on fresh evidence of the canonical resolution:

- a qualified claim or lease;
- the handled event;
- a settled envelope;
- `left-population`.

A recurrence opens a new episode.

Journals and retention:

- rooms: `WorkroomActivity`, 180 days, cascades with the room;
- backlog items: `BacklogItemActivity`, 365 days;
- roomless envelopes: counted per cycle and unpersisted (OBJ-3).

C2 performs **no domain mutation, observability writes only**.

### Custody verdict and event findings (C2a)

**Event findings** are checked on every subject, whatever the lease or custody
says. A valid lease never hides an unhandled event.

- `reopen-fired`: the hold's event is machine-proven satisfied and its
  canonical handler has not consumed it.
- `review-due`: a deferral is past `deferReviewAt`. The free-text trigger is
  not machine-proven.
- `hold-owner-unavailable`: the hold's event owner is proven unavailable.

**Hold kinds and their machine predicates.** Unsupported means `unknown`,
never pending and never fired.

| Hold kind | Pending when | Satisfied when | Event owner, and viability |
|---|---|---|---|
| `source` (child room) | No native child success, stop or receipt exists for the exact child, stage, cycle and iteration named on the edge | That receipt exists and the parent's child-completion handler has not consumed it | The child-completion handler (`drive-child-rooms`, `workroom-drive-children`). Viable while the child room is not in violation. |
| `decision` | The decision interaction has no recorded outcome | An outcome is recorded | The decision's owner principal. Viable while that principal is active. |
| `runtime` (capacity) | The provider `resetAt` plus the canonical grace is ahead | It has passed | The room's executor, or the drive |
| `person` | Always, while unresolved | The resolver records the outcome | The `resolverRef` principal. Viable while the principal is active and still appointed. A person without a Workroom lease is viable. |
| `system` | Only where a named predicate exists for that system | As defined by that predicate | Otherwise `unknown` |
| Standing scheduled wait | The shape's next scheduled wake is ahead | The wake passed and the room was not woken | The drive |
| Deferral (backlog) | `deferReviewAt` is ahead | Not applicable; a passed date produces `review-due` | `deferOwnerPrincipalId`. Viable while that principal is active. |
| Legacy edge with incomplete metadata | Not a hold | Not applicable | Counted. The relation writer already rejects new incomplete edges. |

**Custody precedence, Workroom.** The first matching row wins.

| Order | Facts (existing liveness verdicts) | Custody verdict |
|---|---|---|
| 1 | `delivered`, `execution-terminal`, `build-terminal`, or a terminal status | `reconcile` (R1, R2, R5, closeout) |
| 2 | `recovery-required`, two live holders, or an unreadable lease or hold | `unknown`: no action; reported to the existing recovery projection |
| 3 | A pending hold whose event owner is resolved and viable | `held` |
| 4 | `live`; `paused` (provider reset plus grace, the canonical rule); `durable-wait`; `stalled` with an open PR; `lease-expired` still within `WORK_CAPSULE_PAUSE_GRACE_MS` | `live` custody. Progress is reported separately: heartbeat-only and `no-signal` count as custody but not as progress. |
| 5 | `lease-expired` past the grace, with no row 3 or row 4 fact, whether or not there is an authored head | `lease-past-grace`. This is the WC-172B4642 regression. |
| 6 | `idle-stale`, or a stale `executorRef` with no lease and no healthy build | `ownerless` |
| 7 | A pending hold whose event owner is not viable | `ownerless`, together with the `hold-owner-unavailable` finding |

**Custody precedence, backlog item** (populations: `in-progress`, `open` with
`triageOutcome=build`, `deferred`).

| Order | Facts | Custody verdict |
|---|---|---|
| 1 | Done or retired | `reconcile` |
| 2 | A conflicting claim (claimant and bound room disagree) | `unknown` |
| 3 | `deferred` with complete deferral fields, the review date ahead and a viable owner | `held` |
| 4 | A canonical claimant: `claimedById` or `claimedByAgentId` with an active `claimStatus` from the governed claim, and the claimant principal active. Or a bound Workroom whose custody is `live` or `held`. | `live`. A claimed item needs no Workroom lease. |
| 5 | `in-progress`, or `open`+build, with neither of the above | `ownerless` (cause `unclaimed` or `stale-claim`) |

**Custody precedence, envelope.**

| Order | Facts | Custody verdict |
|---|---|---|
| 1 | Executed, failed, declined, cancelled or expired | `reconcile` |
| 2 | Approved with an execution reservation (`resolvedAt` plus a task link) | `live`, owned by the execution attempt, whose TaskRun liveness then applies |
| 3 | `proposed` with `expiresAt` null or ahead | `held`, awaiting a valid decision by the delegating user. A null deadline is a positive state, not a defect. |
| 4 | `proposed`, `expiresAt` passed, not yet settled | `held`, lapsed and due for expiry, owned by the Concierge expiry. It becomes a violation only when the expiry run itself is overdue against its measured cadence. |
| 5 | Obsolete-scope settlement inconclusive (for example a missing governance profile) | `unproven-stale`, a violation routed to coworker governance |

R4, the drive-hold tick budget, stays a separate, labelled check and raises no
ownership escalation while a row-3 hold is valid.

### Routing table, C3a (route-only)

| Finding or verdict | Routed to | Projected by (existing source, extended) |
|---|---|---|
| Workroom `lease-past-grace` or `ownerless` | The coordinator-role principal resolved per OBJ-4; else the accountable participant | The `workroom-overseer` attention source |
| `reopen-fired` | The canonical event handler (for `source`, the child-completion handler; for a standing wait, the drive), as a wake, never a generic edge delete or stage advance | The drive wake path |
| `review-due` | `deferOwnerPrincipalId` | The backlog deferral attention, read from `BacklogItemActivity` |
| `hold-owner-unavailable` | The coordinator role of the hold's room | The `workroom-overseer` source |
| Backlog `ownerless` (roomless) | The item's accountable role, with the governed claim (`claim_backlog_item_for_work`) as the step. Only a human or coworker claims; no automated backlog claim in this revision. | The `workroom-overseer` source, extended to read route records from `BacklogItemActivity`. The room-local slot is not assumed. |
| Envelope `unproven-stale` | Coworker governance, with a bounded follow-up | `orphaned-approval`, extended with an active-delegate, missing-profile branch. Today it filters on absence. |
| `unknown` or `unresolved-scope` | Not routed. Counted for platform operators only. | Cycle summary |

Routing an unfilled-role gap to an authorized accountable owner informs that
owner. It is not approval of any operation.

### Duties bound to JSI and grants (OBJ-4)

No new store is added. The authoritative JSI qualification carrier and its
readers are owned by **BI-6DB95601**. The current read seam is a fixture and
not production persistence or issuance (docs/architecture/job-specific-intelligence.md).
Until BI-6DB95601 serves qualifications, every JSI answer below is `unserved`.

| Duty | Versioned activity policy | Assignment and qualification source | Grant intersection (exact principal, company, operation, target, oversight) | When absent, unknown or unserved |
|---|---|---|---|---|
| Detect | None. A fixed system observer. | None | Authorized reads only. No power to act. | Not applicable |
| Route (attention) | The room's coordination job `{id, version}` and its `activityKey`, as consumed by `resolveS5JsiEligibility` | The appointment is the `WorkroomParticipant` with role coordinator. Qualification is the JSI record for that principal and job from BI-6DB95601's reader. | A current admitted `AuthorityBinding` for that exact principal, with subjects and a grant key covering attention or route on that room's company, plus a GAID identity. Not shape-wide eligibility. | Route to the accountable participant, informational only, and record `qualified-target-unavailable` |
| Assign (C3b) | The same coordination job, with an operation covering reassignment | Coordinator appointment plus a served positive JSI record whose ceiling includes the reassign operation and whose oversight mode permits unattended effect | The exact binding and grant for the reassign operation on that room, plus a GPP permit for the effect | Hold. No automated assignment. Stays routed. |
| Hold and execute | The room's job and stage activity | The receiver's served positive JSI record for job, stage and company, plus a participant appointment as contributor or specialist | The receiver's own binding and permit for the stage's operations | Hold. Not a receiver. |
| Answer a hold event | The resolver's own role policy | The `resolverRef` principal, or the system owner, by hold kind | That owner's existing grants | Per the hold table: `unknown` |

The legacy `resolveCoordinatorEligibility` path loads bindings by shape and has
no per-principal JSI input. It is never used as a grant or as proof of
qualification. A fixture verdict is never promoted into a grant.

### Guarded takeover, C3b (rooms only)

C3b depends on BI-EBFFFE89 (necessary, not sufficient), on BI-6DB95601
serving qualifications, and on C3a.

The command mode is new: an **unattended reassign** inside the existing
governed owners (`workroom-lease.ts` and the governed claim). A named service
principal executes it, using its own binding and a GPP permit. It never goes
through the legacy `reassignWorkCapsuleExecutor`, which supports live
replacement and writes the actor as holder. It never impersonates the receiver.

**Before commit**, under the canonical lease lock, compare-and-set on:

- lease version, `executorRef` and session generation;
- holder principal;
- hold state and source version;
- the receiver's served JSI and grants.

Any mismatch refuses, and the room stays routed.

Fencing: the permit and source version also bind the receiver's start, so the
prior writer cannot continue. A revoked or ambiguous prior effect (an uncertain
start or an unknown attempt) means the room holds and no takeover happens.

**After commit**, the assignment is proven by the receipt plus the receiver's
actual claim, start and readback. A lost or refused start leaves a bounded,
owned `assignment-pending` state in the room's workspace state, with idempotent
readback. It returns to routed after a bounded wait. There is never a second
writer and never an abandoned fresh lease.

Rows changed in a cycle are excluded from that cycle's drive dispatch.

Backlog claims stay human or coworker-owned in this revision.

### Envelopes, C4

R6 stays scope settlement only. Neither R6 nor the coordinator approves, denies
or replays an envelope. Owner-only decisions stay outside the admin path
(`envelope-actions`).

Two settlement paths stay distinct:

- **Expiry** is the Concierge's due-and-unreserved compare-and-set
  (`envelope-expiry`), which rechecks the lapse in the write.
- **Obsolescence cancellation** uses its own bound proof
  (`obsolete-scope-envelope`) and needs no lapse.

For an unknown or raced result, the claim is only that this attempt had no
effect. A reservation by another writer is reported, not assumed away.

The Concierge four-hour cadence is a schedule, not a bound. Its due backlog and
cap are measured and reported before any settlement bound is stated.

### Standards: proposed mapping work

| Rule | Source, edition and section to verify | Applicability | Semantic loss | Status |
|---|---|---|---|---|
| Stale records are reassigned | ITIL, the edition behind DPF's `itil5` slug, to be verified at clause level against PeopleCert's publication; incident and service-request management, assignment | DPF adapts this to every open record and to AI coworkers | No AI-actor model in the source | proposed |
| One accountable party | COBIT 2019, organizational-structure component, RACI per management objective | The accountable participant, distinct from the executor lease | Accountability is not custody | proposed |
| Stage-scoped ownership | IT4IT 3.0.1 value streams as crosswalked in `ea/it4it-crosswalk.ts`, with participation refs from `workroom-stage-it4it.ts` | Delivery shapes only | No organization or role assignment in the refs | proposed |
| Team accountabilities | Scrum Guide 2020 | Role separation | No per-item assignee | candidate |
| WIP and item age | Kanban Guide | Age measures | Flow-level only | candidate |
| Responsibility assignment matrix | PMI RAM, no PMBOK edition bound | none | unbound | candidate |

Rows go into `EaFrameworkMapping`, with edition, section and source link in its
existing `notes`. A row is marked verified only after the exact clause has been
checked. The grace and the drive cron stay WWMD safety constants.

## Acceptance

| AC | Objectives | Statement |
|---|---|---|
| AC-1 | OBJ-1 | A Workroom whose lease expired more than the grace ago, with no authored head, no open PR, no durable wait, no capacity reset ahead and no valid hold, classifies as lease-past-grace (the WC-172B4642 regression). |
| AC-2 | OBJ-1 | A valid pending source hold whose child receipt is absent for its exact iteration stays held even when the author lease is stale, and becomes ownerless with hold-owner-unavailable when its event owner is not viable. |
| AC-3 | OBJ-1 | An unhandled satisfied event or a due deferral is found while the subject also has a valid live lease. |
| AC-4 | OBJ-1 | recovery-required, two live holders or an unreadable hold yields unknown with no route, and an unread input is never treated as a negative. |
| AC-5 | OBJ-1 | Positive custody cases hold: a claimed backlog item with an active claimant and no Workroom lease is live, a proposed envelope with null expiresAt is held, and an approved envelope with an execution reservation is live under its attempt. |
| AC-6 | OBJ-3 | Episodes are keyed by organization, carrier, subject, cause and occurrence; a replay adds nothing; unresolved routed episodes stay open; a subject that leaves the population closes as left-population; recurrence opens a new episode; roomless envelopes are counted per cycle and labelled unpersisted. |
| AC-7 | OBJ-2 | Each sweep reports examined, overflow, oldest unexamined and unsupported-population gaps per company, the rotation reaches every subject within its reported bound, and the due lane picks up a due subject outside the current rotation page. |
| AC-8 | OBJ-2 | A subject with missing or conflicting company linkage is counted as unresolved-scope and is never routed, and no inferred or default organization is used. |
| AC-9 | OBJ-2, OBJ-4 | C3a routes each finding once to the owner its routing table names, writes no lease, claim or stage, and records qualified-target-unavailable when no principal holds a current binding and served positive JSI. |
| AC-10 | OBJ-4 | Contract now: with JSI unserved or unknown the route target and the C3b decision come from the per-principal resolver, never shape-wide eligibility, and no automated assignment occurs. |
| AC-11 | OBJ-4 | Installed later, after BI-6DB95601 serves: revoking a coordinator's served qualification through the existing issuer changes the route target on the next cycle with no code change. |
| AC-12 | OBJ-2 | C3b refuses on any compare-and-set mismatch, holds on a revoked or ambiguous prior effect, fences the prior writer, and proves assignment only by receipt plus the receiver's claim, start and readback. |
| AC-13 | OBJ-2 | Envelope expiry settles only due and unreserved rows, obsolescence cancellation uses its bound proof without a lapse, and a missing-profile envelope with an active delegate is routed to coworker governance and never approved, denied or replayed. |
| AC-14 | OBJ-5 | On an isolated Windows DEV restaurant company, the deployed scheduler routes the reservation-exception journey cases through normal paths, the valid parked control stays held, the live writer is untouched, no-eligible goes to the accountable participant, and a second company with the same role and shape names is never touched. |

## Acceptance company and journey (C5)

The company is an isolated restaurant company on the Windows DEV install (or a
disposable DEV install), created through normal onboarding.

The journey is **reservation exceptions**: a pending, needs-reschedule or
overlap-quarantined `StorefrontBooking`, already projected by the
`reservation-exception` attention source (BI-3DA1DFDC). The restaurant's
front-of-house coworker prepares it in a Workroom, and the owner confirms it.

The candidate shape is the restaurant archetype's projected room definition for
that stage (`projectArchetypeRoomDefinitions`). A projected definition is not
evidence. C5's first step must show an installed binding from that definition
to a staffed, driven room occurrence before any coverage claim.

C5 is recorded as a **bounded route-only release**. Safe assignment and its
readback stay open in C3b. A joined claim later needs:

- an actual authorized receiver claim and start;
- a distinct no-eligible route;
- episode closure on a canonical event;
- no duplicate effect on replay;
- cross-company denial for indistinguishable names.

The opt-in pg harness stays a separate regression.

## Research: comparable implementations

- **ServiceNow and Jira Service Management.** Assignment rules, SLA timers,
  reassignment.
  - Adopt: one current assignee and timer-driven staleness.
  - Reject: a person by default.
- **GitHub actions/stale and Jira automation stale-issue rules.**
  - Adopt: age detection.
  - Reject: closing for inactivity. In DPF, paused work is not abandoned work.
- **Kubernetes coordination Leases and controller reconciliation.**
  - Adopt: the lease means liveness only, and reconciliation runs against
    desired state.
  - Reject: a global leader.

## Out of scope

- Born-owned rooms: BI-80D690A0.
- Onboarding role binding: BI-D8801F17. C3b and C5 consume it or show the
  installed binding.
- The authoritative JSI carrier: BI-6DB95601.
- New screens.
- Any WWWD-tunable cadence.
