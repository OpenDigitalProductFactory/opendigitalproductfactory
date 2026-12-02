---
status: active
---

# Ownership invariant: no open work without a live owner or a named reopen event

Status: canonical design for BI-EA599FA7 (large, scope common, epic EP-FF11F38A),
revision 5.

- Revisions 2–4 answered Codex reviews b9b3c32c, the re-review of d0b02a0c, and
  043d9dc0 of b9aa4352.
- Revision 5 answers Codex re-review 043d9dc0 of 33d8ee2c (REVISE) and, on the
  coordinator's direction, **narrows this approval to what can be implemented
  now: the standards rows (C1) and the pure, read-only classifier (C2a)**. It has
  no I/O, no writes, no journal, no cursor, no episodes and no scheduled job.
  Findings 2, 3 and the classifier part of 4 are answered in full here.
- The population sweep, company binding, episodes, cursor and catalog job (C2b)
  become a **held child owned by this lane**, with its own approach review later.
  It carries findings 1, 5, 6, 7, 8 and the writer part of 4. Revision 4's C2b
  design is kept at 33d8ee2c as that review's input, not as approved design. See
  [Held children](#held-children).

Order, owners and coverage are in
[the plan](../plans/2026-12-02-ownership-invariant.md).

## Problem

On 2026-12-02 four pieces of coordinated work had a prose status and no live
owner (BI-0E615B5F with no writer; WC-172B4642 with a lease expired 32 h and no
authored head; two items waiting on things nobody owned). Two coworker approval
envelopes (cmx6h1xcr3wew0epkco7w7eap, cmx6beh6f38hn0epk8qzgjb3a) stayed waiting
after their rooms' claims were released, because their coworker has no
governance profile and the obsolete-scope withdrawal fails closed. WC-749A2CA8
on Windows DEV sits at its `answer` stage with an expired lease.

Every later step (measuring, routing, settling, taking over) needs the same
first answer: for one subject, given what was read about it, is it owned,
validly held, in violation, or unknowable? That answer must come from the
canonical owners' own rules, not a second copy of them. C2a is that answer, as a
pure function that the held children consume.

## Objectives

**OBJ-1:** One pure, total classifier gives each Workroom, backlog item and
coworker action envelope exactly one result: out of population, or one custody
verdict plus any event findings. Required reads take precedence over every
other fact: a missing or failed required read gives `unknown`. Withheld
judgment is never read as absence, and contradictory evidence gives `unknown`.

**OBJ-2:** Hold, claim, expiry and obsolescence evidence is decided by the
canonical owners' own pure predicates: the drive's sub-shape token state over
the parent's stored marking, the atomic claim gate, the envelope expiry
contract, and the scope-release proof. It is never re-derived from free text
or proxies.

**OBJ-3:** The classifier does no I/O and no writes. Its input is a typed
observation in which every fact carries its read status. Producing that
observation is the held C2b reader's job.

**OBJ-4:** The standards that the behaviour derives from are recorded as
proposed or candidate mapping rows with edition, section and source link. None
is marked verified without a clause-level check, and no conformance is claimed.

## Design

### Shape of the classifier (C2a)

`classifyOwnership(observation, now)`, a new pure module beside
`work-capsules/liveness.ts`, returns:

- `{ kind: "out-of-population", reason }`, or
- `{ kind: "custody", verdict, cause?, findings[] }`.

| Field | Values |
|---|---|
| Custody verdicts | `reconcile`, `unknown`, `held`, `live`, `lease-past-grace`, `ownerless` |
| Event findings | `reopen-fired` (with outcome `success` or `stopped`), `review-due`, `hold-owner-unavailable`, `obsolescence-inconclusive` |
| `unknown` causes | `read-failed:<fact>`, `recovery-required`, `two-holders`, `unsupported-hold`, `judgment-withheld`, `reservation-unproven`, `contradiction:<facts>` |

When custody is `unknown`, findings are still computed for measurement and are
marked `suppressed`; no consumer may treat a suppressed finding as a route or a
wake.

**Observation.** Every fact the classifier uses is an `Observed<T>`:
`{ read: "ok", value }` or `{ read: "failed", reason }`. A fact that is not
required for a given subject may be absent. The classifier never fetches. The
held C2b reader fills the observation; tests fill it directly.

**Reuse, not copies.** The classifier calls these existing pure functions:

- `liveness.ts` for the Workroom liveness verdict (its input is part of the
  observation);
- `subShapeTokenState` and `subShapeOutcome` in `drive-child-rooms.ts`;
- `parseUnusedScopeProposal`, `scopeProposalCreatorMatches` and
  `authenticScopeIssuance` in `obsolete-scope-envelope-proof.ts`, and
  `classifyOriginalScopeReleaseTargets` in `scope-release-targets.ts`.

C2a adds two pure extractions at their canonical owners, so the classifier and
the existing writers share one decision:

- `isLiveBacklogClaim(snapshot, now)` in `claim-on-start.ts`, defined as the
  exact complement of `buildAtomicClaimWhere`'s reclaim branches;
- `scopeReleaseProofOwnersFrom(facts)` in `obsolete-scope-envelope-proof.ts`,
  the non-I/O half of `currentProofOwners`. Adopting it inside `settleLocked`
  is C4's change, not C2a's.

A purity test (AC-9) fails if the module or anything it imports touches the
database, the clock, the environment or the network. A reused module that
cannot pass it is not imported; its result is passed in as an observed fact
instead.

### Required reads (finding 3)

Row 0 of every carrier's table is "a required read failed or is missing →
`unknown`, cause `read-failed:<fact>`". It precedes terminal and every other
row.

| Carrier | Required reads |
|---|---|
| Workroom | The room row (status, lease holder, lease expiry, executor, workspace state, timestamps); the liveness input (PR observation, follow-through, TaskRun status, durable wait, feature build phase, capacity wait, authored head and trunk reachability); every hold edge on the room (`WorkroomRelation` from this room with `holdKind` set). For each child-completion edge: the parent's declared work-shape definition, the result of `readStoredDriveMarking(workspaceState, definition, null)`, and the child observation. For each person edge: the `Principal` named by `resolverRef`. |
| Backlog item | The item row (status, triage outcome, claim fields, deferral fields, `id`, `itemId`); the claimant principal's status when a claimant is named; the deferral owner's status when the item is deferred; the bound rooms under both key forms, each with its own C2a result |
| Envelope | The envelope row; the delegating user's active status; the linked TaskRun's status when `taskRunId` is set; for an applicable scope-release proposal, the proof facts listed under Envelopes |

### Hold edges bound to the active pass (finding 2)

A `WorkroomRelation` hold has `holdKind`, `resolverRef` and a free-text
`wakeCondition`. Two kinds have a machine predicate. Anything else is
`unsupported-hold` and gives `unknown`.

**Child-completion holds.** The drive writes `depends-on` / `source` /
`wakeCondition='child-completion'` / `resolverRef=<child capsuleId>`
(`workroom-drive-children.ts`). The child's key proves only where it came from.
Whether the parent is still waiting on it is decided by the parent's current
marking, exactly as the drive decides it.

1. Read the marking with `readStoredDriveMarking(workspaceState, definition,
   null)`. `null` means the run rule is not applied, as in the runner's receipt
   path. `marking_unreadable` or a missing definition gives `unknown`.
2. For each stage that holds a token and declares a sub-shape, compute
   `subShapeTokenState(definition, marking, stageKey, children)`, with the
   child observation (`capsuleId`, `status`, `action`, `reason`) as
   `children`.
3. Match the edge to the stage whose current pass's `childCapsuleId` is the
   edge's `toWorkroomId` room, with that room's `capsuleId` equal to
   `resolverRef`.

| Token state for the matched pass | Marking entry `state` | Meaning | Classifier result |
|---|---|---|---|
| `running` | absent | The parent is waiting on this exact pass | Pending hold. Event owner: the drive's child handler. Viable while the child's own C2a custody is `live` or `held`. |
| `completing` (child `complete`, or success stop, or `do_not_wake`/`cycle_complete`) | absent | The child succeeded; the drive has not yet recorded it | Not pending. `reopen-fired`, outcome `success`. |
| `stopped` (child `abandoned` or `archived`, or a non-success stop) | absent | The child stopped; the drive has not yet handled it | Not pending. `reopen-fired`, outcome `stopped`. |
| `stopped` | `abandoned` | Consumed: the runner wrote `abandoned` once its effect committed | Not pending, no finding |
| `completed` | `completed` | Consumed. This includes `recordChildCompletion` on an already complete child, which clears the edges without a new `child-completion` row; the marking entry, not the receipt row, is the consumption proof. | Not pending, no finding |
| `creating` | none | No child for this pass yet | Not a hold on this edge |
| No stage's current pass names this child | any | **Stale edge**: an earlier iteration, cycle or run | Protects nothing; counted as a `stale-hold-edge`. Not `unknown`, because the marking is authoritative and readable. |

**Person holds.** `holdKind=person` with `resolverRef` naming exactly one
`Principal`. The hold is pending while the edge exists. Its event owner is that
principal, viable while its status is active. A person needs no Workroom lease.
Satisfaction is the edge's removal, so there is no machine-visible
unconsumed state and no `reopen-fired`.

Everything else gives `unsupported-hold` → `unknown`: `decision`, `runtime` and
`system` edges, any other `wakeCondition`, a `resolverRef` that does not
resolve exactly, and an edge whose `resolverRef` and `toWorkroomId` disagree. A
capacity wait is read from the liveness verdict `paused`, not from a `runtime`
edge.

### Workroom precedence (finding 3; total)

By `liveness.ts`'s own definition, `lease-expired` is always past
`WORK_CAPSULE_PAUSE_GRACE_MS`, and a lapse within the grace reads `paused`.
`no-signal` withholds judgment ("recent enough to withhold judgment",
liveness.ts:443–449), so it is not evidence of absence. `idle-stale` is the
affirmative absence: no signal past the idle floor.

| Order | Facts | Result |
|---|---|---|
| 0 | A required read failed or is missing | `unknown`, `read-failed:<fact>` |
| 1 | Liveness `terminal`, `delivered`, `execution-terminal` or `build-terminal` | `reconcile` |
| 2 | Liveness `recovery-required`; two live holders; any `unsupported-hold` | `unknown` |
| 3 | At least one pending hold whose event owner is viable | `held` |
| 4 | At least one pending hold, and no pending hold's event owner is viable | `ownerless`, with `hold-owner-unavailable` |
| 5 | Liveness `live`, `durable-wait` or `paused` | `live` |
| 6 | Liveness `stalled` (open red PR waiting on a person) or `leased-idle` (valid lease, heartbeat only) | `live`, flagged `held-not-worked`. The lease or PR names a holder; the missing progress is reported, not treated as a custody violation. |
| 7 | Liveness `no-signal` | `unknown`, `judgment-withheld` |
| 8 | Liveness `lease-expired` | `lease-past-grace`, whether or not there is an authored head (the WC-172B4642 regression) |
| 9 | Liveness `idle-stale` | `ownerless`, cause `idle-stale` |

`reopen-fired` and `stale-hold-edge` come from the hold table, independent of
the row chosen. Rows 3 and 4 sit above the lease rows, so a pending hold with a
stale author lease is `held`, and the same hold with a non-viable owner is
`ownerless` with `hold-owner-unavailable`. A test enumerates the
`WorkCapsuleLiveness` union and fails if any value has no row.

### Backlog precedence (finding 3: the claim boundary)

The canonical claim rule is the atomic write gate, `buildAtomicClaimWhere`. An
item is reclaimable when `claimStatus` is null or not `active`, or `claimedAt`
is null, or `claimedAt < now − STALE_BACKLOG_CLAIM_MS` (12 h, strict).
`isLiveBacklogClaim` is its exact complement: `claimStatus='active'`,
`claimedAt` not null, and `claimedAt >= now − 12 h`. At exactly the cutoff the
claim is therefore **live**.

The advisory `isActivelyClaimedByOther` (claim-on-start.ts:40–48) treats
`age >= 12 h` as stale, so it disagrees at that one instant. The classifier
follows the gate. The disagreement is a pre-existing inconsistency, reported to
the coordinator and not changed here.

Bound rooms are supplied under both key forms (`Workroom.backlogItemId` equal to
the item's `id` or its `itemId`). A supplied room whose key matches neither
gives `unknown`, `contradiction:bound-room-key`.

| Order | Facts | Result |
|---|---|---|
| 0 | A required read failed or is missing | `unknown` |
| 1 | Status `done` or retired | `reconcile` |
| 2 | Status outside {`in-progress`; `open` with `triageOutcome=build`; `deferred`} | out of population |
| 3 | A bound room is `unknown` | `unknown` |
| 4 | `deferred` with `deferReason`, `deferTrigger`, `deferReviewAt` and `deferOwnerPrincipalId` all present, and the owner active | `held`, plus `review-due` when `deferReviewAt <= now` |
| 5 | `deferred` with any of those fields missing | `ownerless`, cause `invalid-hold` |
| 6 | `deferred`, fields complete, owner not active | `ownerless`, with `hold-owner-unavailable` |
| 7 | `isLiveBacklogClaim`, a claimant named (`claimedById` or `claimedByAgentId`) and active | `live`; no room lease needed |
| 8 | `isLiveBacklogClaim` with no claimant named | `ownerless`, cause `claim-without-claimant`. The gate refuses every non-forced claimer, and nobody holds it. |
| 9 | `isLiveBacklogClaim` with the claimant not active | `ownerless`, with `hold-owner-unavailable` |
| 10 | A bound room whose custody is `live` or `held` | `live` |
| 11 | `claimStatus='active'` that `isLiveBacklogClaim` rejects (stale or null `claimedAt`) | `ownerless`, cause `stale-claim` |
| 12 | Bound rooms exist, and every one is `lease-past-grace`, `ownerless` or `reconcile` | `ownerless`, cause `room-nonviable` |
| 13 | Otherwise | `ownerless`, cause `unclaimed` |

### Envelopes (finding 4, classifier part)

**Population and expiry contract** (`envelope-expiry.ts`). Lapsable statuses
are `proposed` and `approved`, excluding the decided S5 rehearsal (`approved`
with `manifestActionId = S5_REHEARSAL_APPROVAL_ACTION`, i.e.
`s5-single-synthetic-rehearsal`), and only while `resolvedAt` is null. An
approved envelope is reserved for execution by setting `resolvedAt` while the
status stays `approved`. A reservation alone does not prove a live attempt.

| Order | Facts | Result |
|---|---|---|
| 0 | A required read failed or is missing | `unknown` |
| 1 | Executed, failed, declined, cancelled or expired | `reconcile` |
| 2 | `approved` S5 rehearsal (decision-only) | out of population: the decision is the outcome, and expiry excludes it by contract |
| 3 | `approved`, `resolvedAt` set, `taskRunId` set, TaskRun not terminal | `live`, owned by that attempt |
| 4 | `approved`, `resolvedAt` set, with no `taskRunId` or a terminal TaskRun | `unknown`, `reservation-unproven` |
| 5 | `approved`, unreserved, `expiresAt` ahead | `held`, awaiting execution |
| 6 | `approved`, unreserved, `expiresAt` null | `ownerless`, cause `approved-unreserved-no-deadline` |
| 7 | `proposed` or `approved` unreserved (not S5), `expiresAt <= now` | `held`, lapsed, due to the Concierge expiry sweep |
| 8 | `proposed`, `expiresAt` null or ahead, delegating user active | `held`, awaiting the delegating user. A null deadline is a positive state. |
| 9 | `proposed`, `expiresAt` null or ahead, delegating user not active | `ownerless`, with `hold-owner-unavailable` |

**Scope-release obsolescence: a read-only observation seam.** The existing
`settleObsoleteScopeReleaseEnvelopes` is a writer: it locks rows `FOR SHARE` or
`FOR UPDATE` and cancels. C2a does not call it. It owns a pure verdict over
facts that the held C2b reader collects without locks or writes.

1. **Applicability**, pure, on the envelope row: `manifestActionId` in
   `SCOPE_RELEASE_ALIASES`, status `proposed`, `resolvedAt` null, `taskRunId`
   null. These are the settle sweep's own selection predicates. Otherwise the
   verdict is `not-applicable` and no proof read is required.
2. **Facts**, each an `Observed<T>`:
   - the parked calls (up to `SCOPE_PARKED_PROOF_LIMIT + 1`);
   - the target room by `capsuleId`;
   - the proof-owner facts: the delegating user's context and `manage_backlog`
     capability; the coworker `Agent` with its status, archived flag,
     sensitivity and governance profile `hitlPolicy`; and the two
     `PrincipalAlias` rows with their principals;
   - the creator `AuthorizationDecisionLog` row;
   - the `scope-claimed` issuance activities per target.
3. **Verdict**, pure, in the same order as `settleLocked`:
   - `read-failed`: any applicable fact failed. The envelope's custody is
     `unknown`.
   - `inconclusive`: `parseUnusedScopeProposal` returns null; or the room is
     missing or its `id` is not `expectedRoomId`; or
     `scopeReleaseProofOwnersFrom` returns null (for example no
     `AgentGovernanceProfile`, which is the two live examples); or a claim's
     `recordedByPrincipalId` is not an owner; or
     `scopeProposalCreatorMatches` is false; or `authenticScopeIssuance` is
     null; or `classifyOriginalScopeReleaseTargets` returns neither
     `obsolete` nor `current`.
   - `obsolete`, or `current`, from `classifyOriginalScopeReleaseTargets`.

Only `inconclusive` raises the event finding `obsolescence-inconclusive`. It is
a finding, not a custody row, so it cannot be shadowed by rows 5–9. `obsolete`
is reported as a fact for the C4 settler and is not a custody violation by
itself. The two live examples are expected to read row 8 plus
`obsolescence-inconclusive`.

The expiry writer's missing write-time `expiresAt` predicate stays a C4 fix
(see Held children).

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

## Acceptance

| AC | Objectives | Statement |
|---|---|---|
| AC-1 | OBJ-1 | A Workroom whose liveness is lease-expired, with every required read ok, no pending hold and one holder or none, classifies as lease-past-grace whether or not it has an authored head (the WC-172B4642 regression). |
| AC-2 | OBJ-1, OBJ-2 | A child-completion hold whose matched current pass is running keeps the parent held even when the author lease is stale, and gives ownerless with hold-owner-unavailable when the child is not live or held; completing gives reopen-fired success; a stopped or archived child with no abandoned entry gives reopen-fired stopped; a completed or abandoned marking entry, including completion of an already complete child with no new receipt, gives no finding; an edge to an earlier iteration's child protects nothing and counts as stale-hold-edge; an unreadable marking gives unknown. |
| AC-3 | OBJ-1 | A reopen-fired or review-due finding is reported while the subject also holds a valid lease, and every finding on a subject whose custody is unknown is marked suppressed. |
| AC-4 | OBJ-1 | A failed or missing required read gives unknown before every other row, including terminal; recovery-required, two live holders, an unsupported hold kind or wake condition, or an unresolvable resolverRef gives unknown; no-signal gives unknown judgment-withheld while idle-stale gives ownerless. |
| AC-5 | OBJ-1 | A test enumerates every WorkCapsuleLiveness value and fails if one has no row; stalled and leased-idle are live and flagged held-not-worked. |
| AC-6 | OBJ-1, OBJ-2 | Backlog claims follow buildAtomicClaimWhere: claimedAt exactly twelve hours ago is live, one millisecond older is ownerless stale-claim, a null claimedAt is never live, and an active fresh claim with no claimant is ownerless claim-without-claimant; incomplete deferrals, inactive deferral owners, due reviews, rooms that are all non-viable, and bound rooms under both key forms each give their table row. |
| AC-7 | OBJ-1, OBJ-2 | Envelopes: an approved S5 rehearsal is out of population; a reservation with a non-terminal TaskRun is live; a reservation with no TaskRun or a terminal one is unknown reservation-unproven; approved unreserved gives held when its deadline is ahead and ownerless when the deadline is null; a passed deadline gives held lapsed; a proposed envelope with a null deadline is held; an inactive delegating user gives ownerless with hold-owner-unavailable. |
| AC-8 | OBJ-2 | The scope-release seam returns not-applicable outside the settle sweep's selection predicates, read-failed (custody unknown) when an applicable fact failed, inconclusive for each settleLocked inconclusive condition including a missing governance profile, and obsolete or current from classifyOriginalScopeReleaseTargets; only inconclusive raises obsolescence-inconclusive. |
| AC-9 | OBJ-3 | The classifier module and its imports perform no database, clock, environment or network access, and the same observation and now always give the same result. |
| AC-10 | OBJ-4 | Each standards row is stored as proposed or candidate with edition, section and source link in its notes, and none is marked verified without a recorded clause-level check. |

## Held children

Each is outside this approval and gets its own approach review once its
prerequisite exists.

| Child | What it will do | Carries | Prerequisite (reopen event) | Owner of that event |
|---|---|---|---|---|
| C2b BI-22B43623: population sweep and measurement | Read observations, bind each subject to its company, sweep fairly, write episodes, report per company | Finding 1: no envelope identities or governance findings copied into a room journal without envelope-level read admission (or keep them non-identifying or operator-only); resolve a single company only when the other path is proven absent; never write on unresolved scope; a readable-room/unreadable-envelope control. Finding 5: an (instant, id) frontier with wrap and carry; permanent-oldest and backdated tests; rotation-bound assumptions; no active-claim age index, so a bounded read or an explicit gap. Finding 6: one atomic or recoverable fence over journal, index and cursor that works when the cursor value repeats; no close on unknown; loss of an envelope's journal room; index overflow or loss without exact unseen counts. Finding 7: catalog parity (`queue/functions/index.test.ts`) via the child-heartbeat model or equivalent; a named kill-switch holder; bounded summary readback (`lastRunSummary` is cut at 400 characters); episode kinds excluded from bounded evidence selectors before `LIMIT` (`workroom-execution-evidence.ts`). Finding 8: AC-13 rework (below). Finding 4, writer part: the lock-free reader for the seam's facts. | C2a approved; then a C2b approach review | This design lane (BI-EA599FA7) |
| C3a BI-DB396024: route delivery and JSI duties | Route each violation once to a qualified, company-authorized target | Findings 3 and 9 of the b9aa4352 review | BI-6DB95601 accepted with served JSI readers; C2b; then a C3a review | BI-6DB95601's writer; the coordinator |
| C4 BI-0FAC6B70: envelope settlement | Settle lapsed and obsolete envelopes | The write-time `expiresAt <= now` predicate for `expireLapsedEnvelopes` (first commit: a failing race regression); adopting `scopeReleaseProofOwnersFrom` in `settleLocked` | C3a approved, or the coordinator releases the expiry fix alone as a break-fix | The coordinator |
| C5 BI-7DA8E2EF: isolated restaurant acceptance | Route-only journey proof on DEV | Finding 10 of the b9aa4352 review | A booking-to-Workroom occurrence binding with company-scoped booking readback on DEV; then C3a | The coordinator |
| C3b BI-C3640535: guarded unattended reassign | Safe takeover of rooms | Finding 2 of the b9aa4352 review (the compare-and-set token, and proof that the old generation can no longer write) | BI-A7601AED accepted; BI-6DB95601 served; C3a and C5 done | BI-A7601AED's writer; the coordinator |

**C2b's installed acceptance (former AC-13), outside this approval.** On Windows
DEV, first pin WC-749A2CA8's exact company binding. Its `backlogItemId` must
resolve under the normalized join to one company. If it does not, the fallback
is any DEV room whose binding is proven and whose liveness is `lease-expired`.
The sweep then records an episode only on a proven violation. The acceptance
diff of the room may differ only in the sweep's permitted writes (its episode
rows and the `activitySequence` increment their insert causes). Any other
change in the window must be attributable to a named incumbent writer's
activity, or the acceptance fails.

## Live fixture: WC-749A2CA8 (Windows DEV)

This lane owns it as a typed observation hold, `HOLD_OBSERVATION_FIXTURE`.

- Reopen event: the C2b sweep runs on Windows DEV.
- Owner of that event: this design lane, as C2b's owner.
- It serves C2b's installed acceptance, which is outside this approval. Within
  this approval, C2a's AC-1, AC-2 and AC-4 cover the verdicts it can produce,
  using fixtures built from its shape, not from the live room.
- Nobody in this lane advances, repairs or releases the room.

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
