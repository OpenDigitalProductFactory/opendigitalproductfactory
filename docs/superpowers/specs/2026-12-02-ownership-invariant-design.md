---
status: active
---

# Ownership invariant: no open work without a live owner or a named reopen event

Status: canonical design for BI-EA599FA7 (large, scope common, epic EP-FF11F38A),
revision 4.

- Revision 2 folded in Codex approach review b9b3c32c and the owner's JSI
  direction.
- Revision 3 answered the Codex re-review of d0b02a0c.
- Revision 4 answers Codex re-review 043d9dc0 of b9aa4352 (REVISE, 11 findings)
  and, on the coordinator's direction to break a three-round loop, **narrows
  what this approval covers to the read-only detection core**: the standards
  rows (C1), the pure classifier (C2a) and the population, binding and episode
  measurement (C2b). Findings 1, 4, 5, 6, 7, 8 and 11 are answered in full
  below. Routing delivery and JSI duties (C3a; findings 3 and 9), envelope
  settlement changes (C4), the restaurant acceptance (C5; finding 10) and guarded
  takeover (C3b; finding 2) are **held children**, each with a named
  prerequisite, an owner and its own later approach review. See
  [Held children](#held-children).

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
withdrawal fails closed. WC-749A2CA8 on Windows DEV sits at its `answer` stage
with an expired lease (live fixture, see AC-13).

The parts exist. What is missing first is one honest measurement: which open
subjects are owned or validly held, which are not, for how long, per company,
with every gap in coverage named. Acting on the answer comes after, in the held
children.

## Objectives

**OBJ-1:** One pure, total classifier gives each subject in a supported
population exactly one custody verdict and, independently, any event findings.
Every input value maps to a verdict; a missing or failed read gives `unknown`,
never a negative; contradictory evidence gives `unknown`.

**OBJ-2:** Each subject is bound to exactly one company by named exact joins, or
counted as `unresolved-scope` or `unsupported`. No organization is inferred or
defaulted. Each sweep examines the population fairly through one writer and
reports examined, overflow, oldest-unexamined, unsupported and unresolved counts
per company.

**OBJ-3:** Violation episodes are measured from first observation to canonical
resolution, written idempotently by one writer in each carrier's own journal,
survive journal retention while open, and close correctly when the subject
leaves the population or is deleted. Roomless envelopes are counted per cycle
and labelled unpersisted.

**OBJ-4:** The standards that the behaviour is derived from are recorded as
proposed or candidate mapping rows with edition, section and source link. None
is marked verified without a clause-level check, and no conformance is claimed.

**OBJ-5:** The detection core performs no domain mutation. Its only writes are
episode rows in the existing journals and its cursor in the existing scheduled
job record. Nothing is routed, assigned, woken, settled or closed by it.

## Design

### Storage decision (finding 11)

No schema migration in the detection core. Every write goes to an existing
column or journal:

| What | Where (existing) | Why there |
|---|---|---|
| Rotation watermark per carrier, due-lane overflow carry | `ScheduledJob.runCursor` of the catalog row `workroom-ownership-sweep` (registered in `SCHEDULED_JOB_CATALOG`, category core, locked) | The column is documented as the "bounded queue scan checkpoint". It is engine-independent: the drive runs on Inngest by default (`DPF_JOBS_ENGINE`), where `JobRun.output` does not exist. |
| Open-episode index (bounded) | `ScheduledJob.metadata` of the same row | "Per-job durable scratch state owned by the runner". Lets a deleted subject's episode close (below). |
| Cycle summary | `ScheduledJob.lastRunSummary`, `lastRunAt`, `lastStatus` | The operator-visible result column. |
| Room and room-linked envelope episodes | `WorkroomActivity`, kinds `ownership-episode-open`, `ownership-episode-refresh`, `ownership-episode-close` | Existing room journal; `kind` is free text with no closed-set constraint. |
| Backlog episodes | `BacklogItemActivity`, same kinds | Existing item journal; same. |

A `WorkroomActivity` insert advances `Workroom.activitySequence` under the
room's row lock (trigger, migration 20261014012000). It does not change
`updatedAt`, `lastSyncedAt` or build activity, which are the only work signals
`freshestWorkSignal` reads, so an episode row can never make a room look live.
A test pins that the episode kinds are excluded from any reader that treats
activity as progress.

Held children may later need storage (the C3b compare-and-set token, see
finding 2). That is their decision, not this one.

### Company binding per carrier (finding 1)

`Workroom` has no organization column. The archetype projection
(`projectArchetypeRoomDefinitions`) writes `EaElement` definitions, not
occurrence links, so it is **not** a binding and rev 3's fallback is removed.
`TaskRun.workrooms` is one-to-many. `Workroom.taskRunId` references `TaskRun.id`
(cuid) while `CoworkerActionEnvelope.taskRunId` references `TaskRun.taskRunId`
(semantic key). `Workroom.backlogItemId` holds mixed key shapes (`BI-*` semantic
`itemId` or cuid `id`; schema comment BI-640B011D, and WC-D4BEEE3A itself stores
`BI-EA599FA7`).

**Backlog key normalization.** A room's `backlogItemId` value `v` resolves by
one read: `BacklogItem WHERE id = v OR itemId = v`. Exactly one row binds. Zero
rows: `unsupported` (dangling link). More than one row cannot occur for well
formed keys (cuid and `BI-` shapes are disjoint) and is `unresolved-scope` if
it does.

| Carrier | Exact join | Company | Platform scope | Refused |
|---|---|---|---|---|
| Backlog item | the row itself | `organizationId` | `organizationId` null and `scopeKind` in {platform, common}: the platform scope, separate from every company | `organizationId` null with any other `scopeKind`: `unresolved-scope` |
| Workroom | `backlogItemId` → normalized `BacklogItem` | that item's company or platform scope, as above | as above | No `backlogItemId`: `unsupported` (no proven occurrence binding). Dangling: `unsupported`. Item unresolved: `unresolved-scope`. |
| Envelope | (a) `authorityDecisionId` → `AuthorizationDecisionLog.decisionId` → `organizationId`; (b) `taskRunId` → `TaskRun.taskRunId` → `TaskRun.id` → every `Workroom WHERE taskRunId = TaskRun.id` → each room's company per the row above | (a) and (b) agree, or only one of them resolves | not applicable | (b) yields rooms of more than one company, or (a) and (b) disagree: `unresolved-scope`. Neither resolves: `unsupported`. |

An envelope's **journal room** is the single room from (b) when (b) yields
exactly one room. With zero or several rooms it is roomless for journalling,
whatever its company.

A subject that is `unsupported` or `unresolved-scope` is classified (so the
count is honest) but never journalled to a company, and only platform
operators see it, in the cycle summary.

### Population, cursor and the single writer (finding 7)

**One writer.** The sweep runs only inside the scheduled drive entry
`workroom/drive` (`concurrency [{ limit: 1 }]`). The run-now entry
`workroom/drive-run-now` has its own lane and **never runs the sweep**; a test
pins that. As defence in depth, the sweep commits its cursor with a
compare-and-set on `ScheduledJob.runCursor` (`WHERE jobId = … AND runCursor =
<value read at start>`); a lost compare-and-set ends the cycle without
committing, and its episode writes were already idempotent (below).

**Populations.**

- Workrooms with status not in {complete, abandoned, archived} and
  `archivedAt` null.
- Backlog items with status `in-progress`, `open` with `triageOutcome=build`,
  or `deferred`.
- Envelopes with status `proposed`, or `approved` with `resolvedAt` null or set
  (both are open until executed, failed, declined, cancelled or expired).

**Rotation lane.** Per carrier, a keyset page on the immutable `id` after the
watermark, ascending, `page` rows, wrapping to the start when exhausted. `id`
is a cuid and only roughly time-ordered, so a row inserted behind the watermark
is reached on the next wrap. Reported bound: every subject present for the whole
interval is examined within `ceil(N / page) + 1` cycles.

**Due lane.** Per carrier, a bounded indexed read of subjects whose evidence
instant has passed, **ordered by that instant ascending**, capped:

- rooms: `leaseExpiresAt < now − WORK_CAPSULE_PAUSE_GRACE_MS` (index
  `leaseExpiresAt`);
- backlog: `deferReviewAt <= now` (index on `(status, deferReviewAt)`), and
  active claims with `claimedAt < now − STALE_BACKLOG_CLAIM_MS`;
- envelopes: `expiresAt <= now` (index `expiresAt`).

Oldest-first with a cap cannot starve: anything not taken this cycle is older
than everything that arrives later. The overflow count and the oldest untaken
instant are reported.

**Commit and recovery.** The cursor advances only when the cycle finishes. A
crash, timeout or lost compare-and-set leaves the previous watermark, so the
next cycle repeats the page; episode writes are idempotent, so the repeat adds
nothing. A missing or unparseable `runCursor` restarts at the beginning and is
reported.

**Report per company** (in `lastRunSummary`): examined, verdict counts, open
episodes, rotation position and bound, due overflow and oldest untaken instant,
`unsupported` and `unresolved-scope` counts.

### Custody verdict and event findings (C2a)

Custody verdicts: `reconcile`, `unknown`, `held`, `live`, `lease-past-grace`,
`ownerless`. Event findings, checked on every subject independently of custody:
`reopen-fired`, `review-due`, `hold-owner-unavailable`,
`obsolescence-inconclusive`.

When custody is `unknown`, findings are still reported for measurement, but
they are marked `suppressed` and nothing consumes them as a route or a wake
(finding 4). A valid lease never hides an event; an unknown never triggers one.

#### Hold edges: exact evidence join (finding 4)

A hold is a `WorkroomRelation` row with `holdKind`, `resolverRef` and a
free-text `wakeCondition` (validated non-empty, at most 120 characters, by
`room-relations.ts`). Only the combinations below have a machine predicate.
Every other combination is `unsupported-hold`, which makes the room's custody
`unknown`.

| Edge (exact) | Join | Pending | Stopped, unconsumed | Completed, unconsumed | Consumed | Event owner and viability |
|---|---|---|---|---|---|---|
| `relation=depends-on`, `holdKind=source`, `wakeCondition='child-completion'`, `resolverRef` = the `toWorkroomId` room's `capsuleId` | child = `Workroom` by `toWorkroomId`; its `idempotencyKey` must parse as `sub-shape:<parent>:<cycle>:<stage>:<iteration>` with `<parent>` = this room | edge present, child not terminal | edge present, child `abandoned` → `reopen-fired` (outcome stopped) | edge present, child `complete` → `reopen-fired` (outcome completed) | edge absent and a parent `child-completion` activity names the child (`recordChildCompletion` writes it and deletes the edges in one transaction; `abandonChild` deletes them too) | The drive's child handler (`workroom-drive-children.ts`). Viable while the child room is not itself `lease-past-grace`, `ownerless` or `unknown`. |
| `holdKind=person`, `resolverRef` resolving exactly to one `Principal` | `Principal` by id | edge present and principal active | not machine-visible | not machine-visible | edge absent | That principal. Viable while active. A person needs no Workroom lease. |
| any other `holdKind` (`decision`, `runtime`, `system`), any other `wakeCondition`, a `resolverRef` that does not resolve exactly, a key that does not parse, or a mismatch between `resolverRef` and the joined child | — | — | — | — | — | `unsupported-hold` → `unknown`, counted by kind |

A capacity wait is not read from a `runtime` edge; it is already in the
liveness verdict `paused` (provider `resetAt` plus `WORK_CAPSULE_PAUSE_GRACE_MS`).
A standing work shape's next scheduled wake is held only when the drive
supplies the room's computed next wake as a classifier input; without it the
standing room is `unknown` with gap `standing-wake-unread`, never `ownerless`.

#### Custody precedence, Workroom (total; findings 4 and the AC-2 resolution)

Input: the canonical liveness verdict from `work-capsules/liveness.ts`, the hold
edges above, the lease holder count, and every read's success flag. By that
classifier's own definition `lease-expired` is always past
`WORK_CAPSULE_PAUSE_GRACE_MS` (24 h), and a lease elapsed within the grace reads
`paused`. Rev 3's "lease-expired within grace" row was wrong and is removed.

The first matching row wins.

| Order | Facts | Custody |
|---|---|---|
| 1 | Liveness `terminal`, `delivered`, `execution-terminal` or `build-terminal` | `reconcile` |
| 2 | Liveness `recovery-required`; two live holders; any failed read; any `unsupported-hold`; standing room without its wake input | `unknown` |
| 3 | At least one pending supported hold whose event owner is viable | `held` |
| 4 | At least one pending supported hold, and no hold's event owner is viable | `ownerless`, with `hold-owner-unavailable` |
| 5 | Liveness `live`, `durable-wait`, `paused`, `stalled` (open red PR waiting on a person), or `leased-idle` (valid lease, heartbeat only) | `live`. `leased-idle` and `stalled` are reported as **held, not worked**, a progress count, not a custody violation: the lease or PR still names a holder. |
| 6 | Liveness `lease-expired` | `lease-past-grace` (whether or not there is an authored head: the WC-172B4642 regression) |
| 7 | Liveness `idle-stale` | `ownerless`, cause `idle-stale` |
| 8 | Liveness `no-signal` (no lease, no build or sync signal) | `ownerless`, cause `never-held`. It is young by definition; the episode measures how long it stays that way. |

A hold whose edge is consumed or whose child is terminal is not pending; the
`reopen-fired` finding is raised from the hold table, independent of the row
chosen. Rows 3 and 4 come before the lease rows, so a valid hold with a stale
author lease is `held` (row 3), and the same hold with a non-viable owner is
`ownerless` plus `hold-owner-unavailable` (row 4). That is AC-2.

A test enumerates the `WorkCapsuleLiveness` union and fails if a value has no
row, so a new liveness verdict cannot fall through silently.

#### Custody precedence, backlog item (finding 5)

Claim freshness reuses `STALE_BACKLOG_CLAIM_MS` (12 h, `claim-on-start.ts`):
an `active` claim older than that is reclaimable inline and is reaped to
`released` by `reapStaleBacklogClaims`. The classifier uses the same rule, so it
never calls live what the claim path calls reclaimable.

Bound rooms: `Workroom WHERE backlogItemId IN (item.id, item.itemId)`, non-terminal.

| Order | Facts | Custody | Finding |
|---|---|---|---|
| 1 | Status done or retired | `reconcile` | |
| 2 | Any failed read; a bound room `unknown`; claimant and a bound room's lease holder are different live principals | `unknown` | |
| 3 | `deferred` with `deferReason`, `deferTrigger`, `deferReviewAt` and `deferOwnerPrincipalId` all present, and the owner principal active | `held` | `review-due` when `deferReviewAt <= now` |
| 4 | `deferred` with any of those fields missing | `ownerless`, cause `invalid-hold` | |
| 5 | `deferred`, complete, owner principal inactive | `ownerless` | `hold-owner-unavailable` |
| 6 | `claimStatus=active`, `claimedById` or `claimedByAgentId` set, `claimedAt` within 12 h, claimant principal active | `live` (no room lease needed) | |
| 7 | A bound room whose custody is `live` or `held` | `live` | |
| 8 | `claimStatus=active` but `claimedAt` older than 12 h, and no row 7 room | `ownerless`, cause `stale-claim` | |
| 9 | Bound rooms exist and all are `lease-past-grace`, `ownerless` or `reconcile` | `ownerless`, cause `room-nonviable` | |
| 10 | `in-progress`, or `open` with build triage, none of the above | `ownerless`, cause `unclaimed` | |

#### Custody precedence, envelope (finding 6)

An approved envelope is reserved for execution by setting `resolvedAt` while
the status stays `approved` (`envelope-actions.ts`, `human-approved-execution.ts`).

| Order | Facts | Custody | Finding |
|---|---|---|---|
| 1 | Executed, failed, declined, cancelled or expired | `reconcile` | |
| 2 | Any failed read; `approved` + reserved with a linked `TaskRun` in a terminal status | `unknown` | |
| 3 | `approved` + reserved (`resolvedAt` set) | `live`, owned by the execution attempt | |
| 4 | `approved`, unreserved, `expiresAt` ahead | `held`, awaiting execution | |
| 5 | `approved`, unreserved, `expiresAt` null | `ownerless`, cause `approved-unreserved-no-deadline` | |
| 6 | `proposed` or `approved` unreserved, `expiresAt` passed | `held`, lapsed, owned by the Concierge expiry sweep | |
| 7 | `proposed`, `expiresAt` null or ahead, delegating user active | `held`, awaiting the delegating user's decision. A null deadline is positive. | |
| 8 | `proposed`, delegating user inactive | `ownerless` | `hold-owner-unavailable` |

`obsolescence-inconclusive` is an **event finding**, not a custody row, so it
can no longer be shadowed by rows 4–8: it is raised whenever the bound
obsolete-scope proof (`obsolete-scope-envelope.ts`) for the envelope's scope
returns no conclusion, for example `currentProofOwners` null because the
coworker has no `AgentGovernanceProfile`. The two live examples are expected to
read row 7 plus `obsolescence-inconclusive`.

Lapsed rows (row 6) are measured, not violations, while the expiry sweep's
observed cadence holds; the sweep's due backlog and age are reported. The
expiry write's missing deadline predicate is a pre-existing defect recorded
for C4 (see Held children).

### Episodes (finding 8)

**Key:** organization (or platform scope), carrier, canonical subject id
(`Workroom.id`, `BacklogItem.id`, `CoworkerActionEnvelope.id`), cause, and
occurrence. The occurrence is the evidence instant: lease expiry, review date,
claim time, fired child's terminal time, envelope expiry; for causes without an
instant, the first observation, and a new episode of that key can open only
after the previous one closed. **The route target is not part of the key**, so a
later change of target (for example a revoked qualification once C3a exists)
updates the open episode instead of opening a duplicate.

**Writer:** only the sweep (above). Each open or close runs in a transaction
holding `pg_advisory_xact_lock` on a hash of the key, then checks the journal
and inserts; a replay or an overlapping run adds nothing. Route records are not
written by the detection core; when C3a lands, it is the single route writer, in
the same sweep and lane.

**Journals:** rooms and room-linked envelopes (exactly one journal room, above)
→ that room's `WorkroomActivity`; backlog items → `BacklogItemActivity`;
roomless envelopes → counted per cycle in the summary, labelled unpersisted.

**Retention while open.** `WorkroomActivity` keeps 180 days and
`BacklogItemActivity` 365 days (their `@dpf` retention annotations). While an
episode is open, the sweep writes an `ownership-episode-refresh` row carrying
the original `firstObservedAt` whenever the newest marker is older than half
the journal's retention (90 or 182 days). The retention sweep therefore never
removes the last marker of an open episode while the sweep runs, and duration
survives. If the sweep itself stops for longer than half the retention, that is
reported by the sweep's own staleness, not hidden.

**Close.** An episode closes on fresh evidence of the canonical resolution:
custody no longer a violation for that cause (qualified claim, lease, valid
hold, settled envelope), the finding consumed, or the subject leaving the
population.

**Deletion.** Both journals cascade with their subject, so nothing can be
appended for a deleted subject. The open-episode index in
`ScheduledJob.metadata` (bounded; overflow reported) lists each open episode's
key and `firstObservedAt`. Each cycle re-reads those subjects by id. A subject
that is gone closes as `left-population (deleted)` **in the cycle summary**, with
its measured duration; a subject that is terminal or out of population closes
with a normal `ownership-episode-close` row. If the index was lost (missing
`metadata`), deleted subjects from that gap are counted as `close-unobserved`.

### Standards: proposed mapping rows (C1)

| Rule | Source, edition and section to verify | Applicability | Semantic loss | Status |
|---|---|---|---|---|
| Stale records are reassigned | ITIL, the edition behind DPF's `itil5` slug, to be verified at clause level against PeopleCert's publication; incident and service-request management, assignment | DPF adapts this to every open record and to AI coworkers | No AI-actor model in the source | proposed |
| One accountable party | COBIT 2019, organizational-structure component, RACI per management objective | The accountable participant, distinct from the executor lease | Accountability is not custody | proposed |
| Stage-scoped ownership | IT4IT 3.0.1 value streams as crosswalked in `ea/it4it-crosswalk.ts`, with participation refs from `workroom-stage-it4it.ts` | Delivery shapes only | No organization or role assignment in the refs | proposed |
| Team accountabilities | Scrum Guide 2020 | Role separation | No per-item assignee | candidate |
| WIP and item age | Kanban Guide | Age measures | Flow-level only | candidate |
| Responsibility assignment matrix | PMI RAM, no PMBOK edition bound | none | unbound | candidate |

Rows go into `EaFrameworkMapping` (seed `seed-ea-archimate4.ts`), with edition,
section and source link in the existing `notes`. A row is marked verified only
after the exact clause has been checked. The grace and the drive cron stay WWMD
safety constants.

## Held children

Each is outside this approval. Each gets its own approach review once its
prerequisite exists. The coordinator owns assigning each prerequisite's writer.

| Child | What it will do | Review findings it carries | Prerequisite (reopen event) | Owner of that event |
|---|---|---|---|---|
| C3a BI-DB396024: route delivery and JSI duties | Route each episode once to a qualified, company-authorized target | 3: detection is not delivery. `workroom-overseer` loads a global batch and `orphaned-approval` aggregates by delegate with a "Decide on their behalf" link, so projection and readback must check current company and subject access, the governance finding must stay separate from the override action, and one delegate shared by two companies must be tested. 9: the resolver needs installation, scope, profile fingerprint, operation and a verified assessment; unserved qualification and missing recipients are explicit gaps. | BI-6DB95601 accepted with served JSI readers (today: awaiting acceptance, a fixture seam), then a C3a approach review naming the authoritative inputs for the coordinator, the acting principal and roomless targets | BI-6DB95601's assigned writer; the coordinator for the C3a review |
| C4 BI-0FAC6B70: envelope settlement | Settle lapsed and obsolete envelopes; governance branch for missing profiles | 6 (write side): `expireLapsedEnvelopes` rechecks status and `resolvedAt` at write time but **not `expiresAt`**, so a deadline extended between read and write is overridden. Its first commit is a failing race regression, then the write-time predicate `expiresAt <= now AND expiresAt IS NOT NULL`. This is a pre-existing defect and could be split out as a break-fix now. | C3a approved (its routing path); the coordinator may instead release the expiry-predicate fix alone | The coordinator |
| C5 BI-7DA8E2EF: isolated restaurant acceptance | Route-only journey proof on an isolated Windows DEV restaurant company | 10: BI-3DA1DFDC proves booking attention, not a staffed Workroom journey, and its loader takes the first `StorefrontConfig` | A booking-to-Workroom occurrence binding with a backlog or other exact company link, and a company-scoped booking readback, both existing on DEV; then C3a | The coordinator (no backlog item owns this binding yet) |
| C3b BI-C3640535: guarded unattended reassign | Take over `lease-past-grace` or `ownerless` rooms safely | 2: `workroom-lease.ts` has no lease version, so the compare-and-set token must be named (and its storage decided); fencing a receiver's start does not stop an already running writer, so the runtime command and effect owner must prove the old generation can no longer write before the receiver is admitted; late writes and lost start acknowledgements are tested | BI-A7601AED accepted (it replaces the retired BI-EBFFFE89; today awaiting acceptance), BI-6DB95601 served, C3a and C5 done | BI-A7601AED's assigned writer; the coordinator |

The design work already done for these children in revisions 2 and 3 (routing
table, JSI duty table, takeover sequence, reservation-exception journey) is
kept in the Git history at b9aa4352 as input to their reviews, not as approved
design.

## Acceptance

| AC | Objectives | Statement |
|---|---|---|
| AC-1 | OBJ-1 | A Workroom whose liveness is lease-expired, with no pending supported hold and one or no holder, classifies as lease-past-grace whether or not it has an authored head (the WC-172B4642 regression). |
| AC-2 | OBJ-1 | A child-completion source hold whose child is not terminal keeps the parent held even when the author lease is stale; the same hold with a non-viable event owner gives ownerless with hold-owner-unavailable; a live edge to an abandoned or complete child gives reopen-fired with outcome stopped or completed; a consumed edge gives no finding. |
| AC-3 | OBJ-1 | A reopen-fired or review-due finding is reported while the subject also has a valid live lease, and every finding on a subject whose custody is unknown is marked suppressed. |
| AC-4 | OBJ-1 | recovery-required, two live holders, a failed read, an unsupported hold kind or wake condition, an unresolvable resolverRef, or a standing room without its wake input gives unknown, and no missing input is ever read as a negative. |
| AC-5 | OBJ-1 | The Workroom table is total: a test enumerates every WorkCapsuleLiveness value and fails if one has no row; leased-idle and stalled are live custody reported as held not worked; no-signal is ownerless never-held. |
| AC-6 | OBJ-1 | Backlog precedence: an active claim within 12 hours is live with no room lease; an active claim older than 12 hours with no live room is ownerless stale-claim; an incomplete deferral is ownerless invalid-hold; a complete deferral past its review date is held with review-due; an item whose bound rooms are all non-viable is ownerless room-nonviable; bound rooms are found under both key forms. |
| AC-7 | OBJ-1 | Envelope precedence: approved and reserved is live; reserved with a terminal TaskRun is unknown; approved unreserved with a null deadline is ownerless; proposed with a null deadline is held; a passed deadline is held lapsed; an inactive delegating user gives ownerless with hold-owner-unavailable; an inconclusive obsolescence proof is reported as obsolescence-inconclusive alongside a held custody. |
| AC-8 | OBJ-2 | Company binding uses only the named joins: a room binds through its normalized backlog key; an envelope binds through its decision log and through TaskRun.taskRunId to TaskRun.id to its rooms; a room without a backlog link is unsupported; rooms of two companies on one TaskRun, or a decision that disagrees with the rooms, give unresolved-scope; no inferred or default organization is ever used. |
| AC-9 | OBJ-2 | Only the scheduled drive entry runs the sweep and the run-now entry never does; the cursor advances only on a finished cycle with a compare-and-set; a crashed or lost cycle repeats its page with no duplicate episode; the rotation reaches every subject within its reported bound; the due lane takes the oldest due subject outside the rotation page first and reports overflow and the oldest untaken instant. |
| AC-10 | OBJ-3 | Episodes are keyed by organization, carrier, subject, cause and occurrence and not by route target; a replay or overlapping run adds nothing; recurrence opens a new episode; an open episode is refreshed before its journal's retention can remove it and keeps its first-observed time; a deleted subject closes as left-population in the cycle summary with its duration; a room-linked envelope journals to its one room and a roomless envelope is counted unpersisted. |
| AC-11 | OBJ-2, OBJ-5 | The cycle summary reports per company the examined count, verdict counts, open episodes, rotation bound, due overflow, unsupported and unresolved-scope counts, and the sweep writes nothing except episode rows and its ScheduledJob row; episode rows never change a room's updatedAt, lastSyncedAt or build activity. |
| AC-12 | OBJ-4 | Each standards row is stored as proposed or candidate with edition, section and source link in its notes, and none is marked verified without a recorded clause-level check. |
| AC-13 | OBJ-1, OBJ-5 | Installed on Windows DEV, a read-only sweep classifies the live fixture WC-749A2CA8 from its actual facts: lease-past-grace if its lease ended more than 24 hours earlier with no protecting fact (AC-1), held if a supported hold protects it (AC-2), unknown if any read fails (AC-4), and records its episode without changing the room. |

## Live fixture: WC-749A2CA8 (Windows DEV)

Reported by the coordinator: stuck at its `answer` stage with an expired lease.
This design owns it as a typed observation hold, `HOLD_OBSERVATION_FIXTURE`.

- Reopen event: the C2 detection core runs on Windows DEV.
- Owner of that event: the C2b writer, who installs and runs the read-only sweep
  there.
- Serves AC-13, and through it AC-1 (expected), AC-2 or AC-4 depending on its
  facts at run time.
- Nobody in this lane advances, repairs or releases the room. Its verdict is
  recorded first, then it goes to whoever owns room recovery on DEV.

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

- Everything in Held children.
- Born-owned rooms: BI-80D690A0.
- Onboarding role binding: BI-D8801F17.
- The authoritative JSI carrier: BI-6DB95601.
- New screens.
- Any WWWD-tunable cadence.
