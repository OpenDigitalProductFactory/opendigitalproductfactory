---
status: active
---

# Ownership invariant: no open work without a live owner or a named reopen event

Status: canonical design for BI-EA599FA7 (large, scope common, epic EP-FF11F38A),
revision 7.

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
- Revision 7 answers the one finding left open on 34f0121f. A reservation is
  live only with a persisted holder bound to that exact reservation and a run
  that is alive under the watchdog's resolved policy. Main has no such holder,
  so reserved envelopes read `reservation-unproven` there. Scope-release
  applicability is now an observed input.
- Revision 6 answers the same reviewer's five narrow findings on 127c3190:
  - only a stored, decoded marking proves a child pass, and the marking entry
    is consulted before the outcome;
  - a live attempt needs positive, bound evidence, not a non-terminal TaskRun;
  - the classifier imports only named import-safe leaf modules, and everything
    else arrives as an observed input;
  - the scope-release proof reads are in dependency order, with the command
    receipt observed;
  - the output has typed fields for diagnostics and suppressed findings.

  Scope is unchanged: C1 and C2a.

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

**OBJ-2:** Hold, claim, attempt, expiry and obsolescence evidence follows the
canonical owners' own rules: the drive's stored marking and sub-shape outcome,
the atomic claim gate, bound attempt evidence, the envelope expiry contract,
and the scope-release proof steps in their own order. Where a canonical
function is not import-safe, its result arrives as an observed input. Evidence
is never re-derived from free text or proxies.

**OBJ-3:** The classifier does no I/O and no writes, reads no ambient time or
environment, and imports only named import-safe leaf modules. Its input is a
typed observation in which every fact carries its read status, plus an
injected `now`. Producing that observation is the held C2b reader's job.

**OBJ-4:** The standards that the behaviour derives from are recorded as
proposed or candidate mapping rows with edition, section and source link. None
is marked verified without a clause-level check, and no conformance is claimed.

## Design

### Shape of the classifier (C2a)

`classifyOwnership(observation, now)` is a new pure module beside
`work-capsules/liveness.ts`. It returns one typed result:

```ts
type OwnershipResult =
  | { kind: "out-of-population"; reason: string; diagnostics: Diagnostics }
  | {
      kind: "custody";
      verdict: "reconcile" | "unknown" | "held" | "live" | "lease-past-grace" | "ownerless";
      cause: string | null;          // e.g. "idle-stale", "read-failed:marking", "judgment-withheld"
      findings: Finding[];           // active; always empty when verdict is "unknown"
      suppressedFindings: Finding[]; // computed but never consumable; non-empty only when verdict is "unknown"
      diagnostics: Diagnostics;
    };

type Finding =
  | { kind: "reopen-fired"; outcome: "success" | "stopped"; edgeId: string; childCapsuleId: string }
  | { kind: "review-due"; reviewAt: string }
  | { kind: "hold-owner-unavailable"; holdRef: string }
  | { kind: "obsolescence-inconclusive"; step: ScopeProofStep };

type Diagnostics = {
  staleHoldEdges: Array<{ edgeId: string; childCapsuleId: string }>;
  heldNotWorked: boolean;              // Workroom row 7 (stalled, leased-idle)
  scopeProof: ScopeProofResult | null; // envelopes only
};
```

Findings are the only output a consumer may act on, and only when the verdict
is not `unknown`. Diagnostics are reported facts and never a route or a wake.
AC-2, AC-5 and AC-8 assert on these public fields.

`unknown` causes are `read-failed:<fact>`, `recovery-required`, `two-holders`,
`unsupported-hold`, `hold-owner-viability-unknown`, `judgment-withheld`,
`reservation-unproven` and `contradiction:<facts>`.

**Observation.** Every fact is an `Observed<T>`: `{ read: "ok", value }` or
`{ read: "failed", reason }`. A fact not required for a subject may be absent.
The classifier never fetches.

**Import safety (finding 3 of the 127c3190 review).** `work-capsules.ts`
reads `process.env.WORK_CAPSULE_IDLE_MS` when it is loaded
(`work-capsules.ts:318–319`). `liveness.ts`, `scope-release-targets.ts` and,
through it, `obsolete-scope-envelope-proof.ts` all import it. None of them is
imported by C2a. Their results arrive as observed inputs computed by the reader
calling the canonical function:

- the Workroom liveness verdict, from `liveness.ts`;
- the declared work-shape definition, from `work-shapes`;
- each scope-proof helper result (see Envelopes).

C2a imports only these leaf modules, all checked on main 29d47191 to have no
environment, file or clock access at import:

- `lib/backlog/claim-on-start.ts`, which has no imports. It gains
  `isLiveBacklogClaim(snapshot, now)`, the exact complement of
  `buildAtomicClaimWhere`'s reclaim branches.
- `lib/work-management/drive-child-rooms.ts` (`subShapeOutcome`, and the
  stage-pass helpers used by `subShapeTokenState`). Its imports are
  `@dpf/validators/workroom-policy/drive-deadlines`,
  `@dpf/validators/workroom/marking` (a re-export of
  `@opendigitalproductfactory/dpf-workroom/marking`), and a type-only
  `work-shapes` import, which is erased.

`readStoredDriveMarking` is always called with the injected `now`, never its
default. The purity test (AC-9) loads C2a in a fresh module registry with the
environment, clock, file system and network stubbed to throw, then runs every
branch. A reused module that fails it is dropped, and its result becomes an
observed input instead.

### Required reads

Row 0 of every carrier's table is "a required read failed or is missing →
`unknown`, cause `read-failed:<fact>`". It precedes terminal and every other
row. Reads are required in dependency order: a fact needed only after an
earlier step has decided the result is not required.

| Carrier | Required reads |
|---|---|
| Workroom | The room row (status, lease holder and expiry, executor, workspace state, timestamps); the liveness verdict (observed); every hold edge on the room. For child-completion edges: the declared work-shape definition (observed), the marking read, and each child's observation and its own C2a result. For person edges: the `Principal` named by `resolverRef`. |
| Backlog item | The item row (status, triage outcome, claim fields, deferral fields, `id`, `itemId`); the claimant's status when a claimant is named; the deferral owner's status when the item is deferred; the bound rooms under both key forms, each with its own C2a result |
| Envelope | The envelope row; the delegating user's active status; when reserved, the reservation holder and that run's attempt liveness; `scopeReleaseApplicable`; for an applicable scope-release proposal, the proof facts in the order given under Envelopes |

### Hold edges bound to the active pass

A `WorkroomRelation` hold has `holdKind`, `resolverRef` and a free-text
`wakeCondition`. Two kinds have a machine predicate. Anything else is
`unsupported-hold`, which gives `unknown`.

**Child-completion holds.** The drive writes `depends-on` / `source` /
`wakeCondition='child-completion'` / `resolverRef=<child capsuleId>`
(`workroom-drive-children.ts`). The child's key proves only where the child
came from. Whether the parent still waits on it is decided by the parent's
**stored** marking, under the same rule the drive itself uses.

1. **Marking.** Call `readStoredDriveMarking(workspaceState, definition, null,
   now)`. Only `ok` with `source = "stored"` is evidence of a child pass, the
   same test `workroom-drive-children.ts:124–126` applies.
   - `source = "derived"`: the marking is absent and was derived. The edge
     cannot be matched to a pass, so the result is `unknown`, cause
     `read-failed:marking-not-stored`.
   - `source = "new-run"` cannot occur with `cycleKey = null`. If it does, the
     result is `unknown`.
   - `marking_unreadable`, or a definition read that failed, gives `unknown`.
2. **Match.** Among stages that hold a token and declare a sub-shape, find the
   stage whose current pass key (`<cycleKey>#<stageKey>#<iteration>`) has a
   marking entry whose `capsuleId` is the edge's child. The child must also be
   the `toWorkroomId` room, and its `capsuleId` must equal `resolverRef`.
3. **Entry first, then outcome.** Read the matched entry's `state` before the
   child's outcome. `subShapeTokenState` checks `completing` before
   `abandoned`, so it can report `completing` for an abandoned entry whose child
   later succeeded (`drive-child-rooms.ts:120–124`). C2a therefore does not
   take its result as the consumption test.

| Matched entry `state` | Child outcome (`subShapeOutcome`) | Meaning | Result |
|---|---|---|---|
| `completed` | any | Consumed. This includes `recordChildCompletion` on an already complete child, which clears the edges without a new receipt row. | Not pending, no finding |
| `abandoned` | any, including success | Consumed: the runner wrote `abandoned` once its effect committed | Not pending, no finding |
| absent (live entry) | `success` (child `complete`, success stop, or `do_not_wake`/`cycle_complete`) | Succeeded, not yet recorded by the drive | Not pending; `reopen-fired`, outcome `success` |
| absent | `stopped` (child `abandoned` or `archived`, or a non-success stop) | Stopped, not yet handled | Not pending; `reopen-fired`, outcome `stopped` |
| absent | `running` | The parent waits on this exact pass | **Pending.** The event owner is the drive's child handler. Its viability follows the child's own C2a verdict, below. |
| No current pass names this child | — | Stale edge: an earlier iteration, cycle or run | Protects nothing; reported in `diagnostics.staleHoldEdges` |

**Viability of a pending child hold:**

| Child's own C2a verdict | Result |
|---|---|
| `live` or `held` | Viable |
| `lease-past-grace` or `ownerless` | Affirmatively not viable |
| `unknown` | Viability unknown. It is never read as disproven. |
| `reconcile` | Cannot occur for a `running` outcome; if observed, `contradiction:child-terminal-running` |

**Person holds.** `holdKind=person`, with `resolverRef` naming exactly one
`Principal`. The hold is pending while the edge exists. Its owner is that
principal: viable while the principal's status is active, affirmatively not
viable when it is inactive, and unknown when the read fails (which is already
row 0). There is no machine-visible unconsumed state, so a person hold never
produces `reopen-fired`.

Everything else gives `unsupported-hold`: `decision`, `runtime` and `system`
edges, any other `wakeCondition`, a `resolverRef` that does not resolve
exactly, and a `resolverRef` that disagrees with `toWorkroomId`. A capacity
wait is read from the liveness verdict `paused`, not from a `runtime` edge.

### Workroom precedence (total)

The liveness verdict is an observed input computed by `liveness.ts`. By that
module's own definition, `lease-expired` is always past
`WORK_CAPSULE_PAUSE_GRACE_MS`, and a lapse within the grace reads `paused`.
`no-signal` withholds judgment ("recent enough to withhold judgment",
liveness.ts:443–449), so it is not evidence of absence. `idle-stale` is the
affirmative absence: no signal past the idle floor.

| Order | Facts | Result |
|---|---|---|
| 0 | A required read failed or is missing (including a marking that is not stored) | `unknown`, `read-failed:<fact>` |
| 1 | Liveness `terminal`, `delivered`, `execution-terminal` or `build-terminal` | `reconcile` |
| 2 | Liveness `recovery-required`; two live holders; any `unsupported-hold`; a contradiction | `unknown` |
| 3 | At least one pending hold whose owner is viable | `held` |
| 4 | Pending holds exist, none has a viable owner, and at least one owner's viability is unknown | `unknown`, `hold-owner-viability-unknown` |
| 5 | Pending holds exist and every owner is affirmatively not viable | `ownerless`, with `hold-owner-unavailable` |
| 6 | Liveness `live`, `durable-wait` or `paused` | `live` |
| 7 | Liveness `stalled` (open red PR waiting on a person) or `leased-idle` (valid lease, heartbeat only) | `live`, with `diagnostics.heldNotWorked = true` |
| 8 | Liveness `no-signal` | `unknown`, `judgment-withheld` |
| 9 | Liveness `lease-expired` | `lease-past-grace`, whether or not there is an authored head (the WC-172B4642 regression) |
| 10 | Liveness `idle-stale` | `ownerless`, cause `idle-stale` |

`reopen-fired` findings and `staleHoldEdges` come from the hold table,
independent of the row chosen. Rows 3–5 sit above the lease rows, so a pending
hold with a stale author lease is `held`. A test enumerates the
`WorkCapsuleLiveness` union and fails if any value has no row.

### Backlog precedence (the claim boundary)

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

### Envelopes

**Population and expiry contract** (`envelope-expiry.ts`). Lapsable statuses
are `proposed` and `approved`, excluding the decided S5 rehearsal (`approved`
with `manifestActionId = S5_REHEARSAL_APPROVAL_ACTION`, i.e.
`s5-single-synthetic-rehearsal`), and only while `resolvedAt` is null. An
approved envelope is reserved for execution by setting `resolvedAt` while the
status stays `approved`.

**Reservation holder (rev 5 finding 2, re-raised on 34f0121f).** A live
TaskRun does not prove that a particular reservation is held by a live attempt:

- The reserve compare-and-set writes only `resolvedAt`
  (`coworker-tool-authority-gate.ts:254–261`).
- The run's `{ envelopeId, reservedAt }` lives only in memory (`ApprovalRun`,
  `approval-reservation.ts`). Execution can be refused or throw after the
  reserve, and finalize or release can fail and is only logged
  (`approval-reservation.ts:59–74, 84–104`).
- A propose-boundary request never resumes its TaskRun
  (`coworker-tool-authority-gate.ts:655–659`).

So a stale reservation beside a fresh heartbeat from the same TaskRun proves
nothing.

The observation therefore carries
`reservationHolder: Observed<{ envelopeId; reservedAt; taskRunId } | null>`, a
**persisted, positive association** between this exact reservation and one
execution attempt. It must match on all three:

- `envelopeId` = the envelope's `id`;
- `reservedAt` = the envelope's current `resolvedAt`, exactly (the same instant
  `releaseCoworkerAuthorityReservation` compares on, so a released and
  re-reserved approval does not match the earlier holder);
- `taskRunId` = the envelope's `taskRunId`.

Main has no such record today:

- `ToolExecution.envelopeId` is written after the tool runs;
- `GppPermit.envelopeId` binds the admitted call, not the held reservation, and
  is not settled on refusal;
- `ApprovalRun` is not persisted.

The C2b reader therefore supplies `null` on main, and every reserved envelope
reads `reservation-unproven`. That is the honest answer. Making row 3 reachable
in production needs a persisted reservation holder; that is recorded as a
named gap under Held children. Fixtures supply the association to exercise
row 3.

The holder's attempt must also be alive, observed as
`attemptLiveness: Observed<{ taskRunId; status; phaseScope; stalled }>`:

- `status` is in the canonical loop-alive set (`working`, or the legacy
  `active`).
- `stalled` is the watchdog's own judgment under its **resolved** policy. The
  threshold row is the one for `phase.<FeatureBuild.phase>` when the run has a
  build phase, else `default`, from `BuildStudioStallThreshold`, applied by
  `decideStall` with its heartbeat and total-phase timeouts, as
  `taskrun-watchdog.ts:375–383, 407–425` does. It is not a generic timeout. The
  reader computes it because that module is not import-safe. A missing
  threshold seed is `read-failed`.

| Order | Facts | Result |
|---|---|---|
| 0 | A required read failed or is missing | `unknown` |
| 1 | Executed, failed, declined, cancelled or expired | `reconcile` |
| 2 | `approved` S5 rehearsal (decision-only) | out of population: the decision is the outcome, and expiry excludes it by contract |
| 3 | `approved` and reserved; `reservationHolder` matches the envelope `id`, the exact `resolvedAt` and its `taskRunId`; and `attemptLiveness` for that run has a loop-alive status and `stalled` false | `live`, owned by that attempt |
| 4 | `approved` and reserved, otherwise: no holder record (always the case on main), a holder for another envelope, an earlier `reservedAt` or another run; or the run is terminal, not loop-alive, or `stalled` under the resolved policy | `unknown`, `reservation-unproven` |
| 5 | `approved`, unreserved, `expiresAt` ahead | `held`, awaiting execution |
| 6 | `approved`, unreserved, `expiresAt` null | `ownerless`, cause `approved-unreserved-no-deadline` |
| 7 | `proposed`, or `approved` and unreserved (not S5), with `expiresAt <= now` | `held`, lapsed, due to the Concierge expiry sweep |
| 8 | `proposed`, `expiresAt` null or ahead, delegating user active | `held`, awaiting the delegating user. A null deadline is a positive state. |
| 9 | `proposed`, `expiresAt` null or ahead, delegating user not active | `ownerless`, with `hold-owner-unavailable` |

**Scope-release obsolescence: a read-only seam with dependency-ordered reads
(finding 4 of the 127c3190 review).** The existing
`settleObsoleteScopeReleaseEnvelopes` is a writer that locks rows and cancels.
C2a never calls it and does not depend on C4. It composes a verdict over helper
results that the reader computes by calling the canonical helpers without
locks or writes. The helpers are not import-safe (see Import safety), so their
results arrive as observed inputs.

The steps follow `settleObsoleteScopeReleaseEnvelopes` and `settleLocked` in
order. Each step's facts are required only if every earlier step passed. A
failed read at the current step gives `read-failed` at that step; a step that
fails its check gives `inconclusive` at that step, and nothing after it is read.

| Step (`ScopeProofStep`) | Observed fact | Passes when | Otherwise |
|---|---|---|---|
| `applicability` | `scopeReleaseApplicable: Observed<boolean>`, computed inside the observation boundary by the reader from the canonical `SCOPE_RELEASE_ALIASES` and the sweep's selection (status `proposed`, `resolvedAt` null, `taskRunId` null). C2a does not import the aliases from the proof module, which is not import-safe. | True | `not-applicable`. No proof fact is required. |
| `parse` | Result of `parseUnusedScopeProposal(row, parkedCalls)` | Non-null | `inconclusive`. A rejected parse never needs the downstream facts, and their absence is not `read-failed`. |
| `receipt` | When the parsed request has a `commandId`: whether a command receipt already exists for it (`withLockedCommandAbsence` reports `recorded`) | No receipt exists, or there is no `commandId` | `inconclusive`. An existing receipt is inconclusive, as at `obsolete-scope-envelope.ts:121–127`. |
| `room` | The target room by `capsuleId` | Exists and its `id` is `expectedRoomId` | `inconclusive` |
| `owners` | Result of the `currentProofOwners` checks (user context and `manage_backlog`, coworker `Agent` status, archived flag, sensitivity and governance `hitlPolicy`, both `PrincipalAlias` rows and their principals) | Non-null, and every claim's `recordedByPrincipalId` is an owner | `inconclusive`. A missing `AgentGovernanceProfile` lands here, as in the two live examples. |
| `creator` | Result of `scopeProposalCreatorMatches` against the creator `AuthorizationDecisionLog` row | True | `inconclusive` |
| `issuance` | Result of `authenticScopeIssuance` for each target | Non-null for every target | `inconclusive` |
| `target-snapshot` | Result of `classifyOriginalScopeReleaseTargets` | `obsolete` or `current` | `inconclusive` |

`ScopeProofResult` is `{ verdict: "not-applicable" | "read-failed" |
"inconclusive" | "obsolete-at-snapshot" | "current"; step: ScopeProofStep }`,
reported in `diagnostics.scopeProof`.

- `obsolete-at-snapshot` is a snapshot fact for a later settler. It is not
  authority to cancel: the settler re-proves it under its own locks, and it is
  not a custody violation by itself.
- `read-failed` gives the envelope custody `unknown`, `read-failed:<step>`.
- Only `inconclusive` raises the finding `obsolescence-inconclusive` (carrying
  `step`). It is a finding, not a custody row, so rows 5–9 cannot shadow it.

The two live examples are expected to read row 8, plus
`obsolescence-inconclusive` at step `owners`.

The expiry writer's missing write-time `expiresAt` predicate, and adopting a
shared proof-owner helper inside `settleLocked`, stay C4 changes (see Held
children).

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
| AC-2 | OBJ-1, OBJ-2 | Child-completion holds are judged from a stored, decoded marking only, with the matched entry read before the child outcome: a running current pass keeps the parent held even when the author lease is stale; a child whose own verdict is lease-past-grace or ownerless gives ownerless with hold-owner-unavailable, and a child whose verdict is unknown gives unknown hold-owner-viability-unknown; a live entry with a succeeded or stopped child gives reopen-fired success or stopped; a completed entry, or an abandoned entry even with a succeeded child, gives no finding, including completion of an already complete child with no new receipt; a derived (absent) or unreadable marking gives unknown; an edge to an earlier iteration's child protects nothing and appears in diagnostics.staleHoldEdges. |
| AC-3 | OBJ-1 | A reopen-fired or review-due finding is reported while the subject also holds a valid lease, and every finding on a subject whose custody is unknown is marked suppressed. |
| AC-4 | OBJ-1 | A failed or missing required read gives unknown before every other row, including terminal; recovery-required, two live holders, an unsupported hold kind or wake condition, or an unresolvable resolverRef gives unknown; no-signal gives unknown judgment-withheld while idle-stale gives ownerless. |
| AC-5 | OBJ-1 | A test enumerates every WorkCapsuleLiveness value and fails if one has no row; stalled and leased-idle are live with diagnostics.heldNotWorked true. |
| AC-6 | OBJ-1, OBJ-2 | Backlog claims follow buildAtomicClaimWhere: claimedAt exactly twelve hours ago is live, one millisecond older is ownerless stale-claim, a null claimedAt is never live, and an active fresh claim with no claimant is ownerless claim-without-claimant; incomplete deferrals, inactive deferral owners, due reviews, rooms that are all non-viable, and bound rooms under both key forms each give their table row. |
| AC-7 | OBJ-1, OBJ-2 | Envelopes: an approved S5 rehearsal is out of population; a reservation is live only when a persisted holder matches the envelope id, its exact resolvedAt and its taskRunId and that run is loop-alive and not stalled under the resolved phase or default watchdog policy; the same TaskRun with a fresh heartbeat but no matching holder (unbound, earlier reservedAt, or another envelope) is unknown reservation-unproven, as are a stalled, quiescing, upgrade-paused or terminal run and a missing threshold seed; approved unreserved gives held when its deadline is ahead and ownerless when the deadline is null; a passed deadline gives held lapsed; a proposed envelope with a null deadline is held; an inactive delegating user gives ownerless with hold-owner-unavailable. |
| AC-8 | OBJ-2 | The scope-release seam reports diagnostics.scopeProof with its verdict and step, reading facts in dependency order: not-applicable outside the settle sweep's selection predicates with no proof fact required; a rejected parse gives inconclusive at parse with no downstream facts supplied, never read-failed; an existing command receipt gives inconclusive at receipt; a failed read at the current step gives read-failed and custody unknown; each later check gives inconclusive at its step, including a missing governance profile at owners; the target snapshot gives obsolete-at-snapshot or current; only inconclusive raises obsolescence-inconclusive. |
| AC-9 | OBJ-3 | Loaded in a fresh module registry with environment, clock, file system, network and database access stubbed to throw, the classifier imports and executes every branch without touching any of them, takes time only from the injected now, and gives the same result for the same observation and now. |
| AC-10 | OBJ-4 | Each standards row is stored as proposed or candidate with edition, section and source link in its notes, and none is marked verified without a recorded clause-level check. |

## Held children

Each is outside this approval and gets its own approach review once its
prerequisite exists.

| Child | What it will do | Carries | Prerequisite (reopen event) | Owner of that event |
|---|---|---|---|---|
| C2b BI-22B43623: population sweep and measurement | Read observations, bind each subject to its company, sweep fairly, write episodes, report per company | Finding 1: no envelope identities or governance findings copied into a room journal without envelope-level read admission (or keep them non-identifying or operator-only); resolve a single company only when the other path is proven absent; never write on unresolved scope; a readable-room/unreadable-envelope control. Finding 5: an (instant, id) frontier with wrap and carry; permanent-oldest and backdated tests; rotation-bound assumptions; no active-claim age index, so a bounded read or an explicit gap. Finding 6: one atomic or recoverable fence over journal, index and cursor that works when the cursor value repeats; no close on unknown; loss of an envelope's journal room; index overflow or loss without exact unseen counts. Finding 7: catalog parity (`queue/functions/index.test.ts`) via the child-heartbeat model or equivalent; a named kill-switch holder; bounded summary readback (`lastRunSummary` is cut at 400 characters); episode kinds excluded from bounded evidence selectors before `LIMIT` (`workroom-execution-evidence.ts`). Finding 8: AC-13 rework (below). Finding 4, writer part: the lock-free reader for the seam's facts. | C2a approved; then a C2b approach review | This design lane (BI-EA599FA7) |
| C3a BI-DB396024: route delivery and JSI duties | Route each violation once to a qualified, company-authorized target | Findings 3 and 9 of the b9aa4352 review | BI-6DB95601 accepted with served JSI readers; C2b; then a C3a review | BI-6DB95601's writer; the coordinator |
| C4 BI-0FAC6B70: envelope settlement | Settle lapsed and obsolete envelopes | The write-time `expiresAt <= now` predicate for `expireLapsedEnvelopes` (first commit: a failing race regression); sharing one proof-owner helper between the C2b reader and `settleLocked` | C3a approved, or the coordinator releases the expiry fix alone as a break-fix | The coordinator |
| C5 BI-7DA8E2EF: isolated restaurant acceptance | Route-only journey proof on DEV | Finding 10 of the b9aa4352 review | A booking-to-Workroom occurrence binding with company-scoped booking readback on DEV (being filed by the coordinator as its own item); then C3a | The coordinator, then that item's writer |
| Gap: persisted reservation holder | Persist `{ envelopeId, reservedAt, taskRunId }` when an approval is reserved, and clear it on settle or release, so envelope row 3 can be reached in production | Rev 5 finding 2 (reservation proof). Until it exists, every reserved envelope reads `reservation-unproven`. | A backlog item for it (none exists yet) | The coordinator, to file and assign |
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
