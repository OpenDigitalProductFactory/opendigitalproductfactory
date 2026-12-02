---
status: active
---

# Ownership invariant: no open work without a live owner or a named reopen event

Status: canonical design for BI-EA599FA7 (large, scope common, epic EP-FF11F38A),
revision 2. This revision folds in:

- all seven findings of the independent Codex approach review b9b3c32c of
  0b82040e (verdict REVISE; it kept WWMD decision DI-AD4320136ED0, "extend
  existing owners");
- the owner's direction that the duty binds to JSI role profiles.

Order, owners and coverage are in
[the plan](../plans/2026-12-02-ownership-invariant.md).

## Problem

On 2026-12-02 four pieces of coordinated work sat still for hours. Each had a
prose status ("parked", "held", "open") and no live owner:

- BI-0E615B5F: triaged build, no writer.
- WC-172B4642: lease expired for 32 h.
- Two items waited on things nobody owned.

Later the same day two coworker approval envelopes (cmx6h1xcr3wew0epkco7w7eap,
cmx6beh6f38hn0epk8qzgjb3a) stayed waiting after their rooms' claims were
auto-released. They could not be withdrawn: the original coworker has no
governance profile row.

DPF has the parts (lease and grace, overseer rules, deferral fields, hold edges,
attention sources, envelope expiry). What it lacks is one rule saying that
every open subject is owned or validly held, and a duty that routes the next
step to whoever is qualified to take it.

## Objectives

**OBJ-1:** For each carrier's eligible population (Workrooms, backlog items,
coworker approval envelopes; defined below), one pure classifier gives every
subject exactly one verdict, by a fixed precedence. A valid pending hold is
always protected before any stale-lease judgement.

**OBJ-2:** Each violation in the examined population reaches its next bounded
step. The first slice routes to the principal holding the room's coordinator
role. The second slice performs a guarded takeover, and only after its own
safety proof. Examined population, overflow and the oldest unexamined subject
are reported, so that being outside a page never reads as recovery.

**OBJ-3:** Violation episodes are measured per company, carrier, subject and
cause, from first observation to canonical resolution. They are persisted
idempotently in each carrier's own journal.

**OBJ-4:** The ownership duty is configured through JSI role profiles and
authority bindings, not fixed in the overseer:

- coordinator roles detect, route and assign;
- worker roles hold and execute;
- the owner of a hold's event answers for that event.

**OBJ-5:** The behaviour works through normal paths in one isolated restaurant
company on a DEV install, with negative controls. It is common by construction,
but installed evidence is claimed only for that archetype.

## Design

### Eligible populations per carrier (review finding 1)

| Carrier | Included | Excluded, and who owns it instead | Read from (existing owner) | Episode journal |
|---|---|---|---|---|
| Workroom | Nonterminal rooms of any shape, Build Studio rooms included through their build liveness. Standing rooms are included; a planned standing wait counts as a hold whose event is the shape's next scheduled wake. | Terminal rooms (complete, abandoned, archived), reconciled by R1, R2 and R5 | A bounded cursor read keyed on (updatedAt, id) through the Workroom store. The drive's own 200-row selector is not the population and is not reused as one. | `WorkroomActivity`, kind `workroom-overseer` |
| Backlog item | `in-progress`; `open` with `triageOutcome=build`; `deferred` | `triaging` intake (owned by triage; counted, not judged); done and retired | Indexed reads on (status, updatedAt) and (status, deferReviewAt) through the backlog query owner | `BacklogItemActivity` (the item's own journal; never a dummy room) |
| Coworker approval envelope | `proposed` (awaiting a decision); approved but not yet run (owned by its execution attempt) | Terminal rows (executed, failed, declined, cancelled, expired) | Expiry and settlement are read through the Concierge sweep's envelope owners (envelope-expiry, obsolete-scope-envelope) | The envelope's own status transitions and settlement audit. A roomless envelope that has no journal row is counted and labelled unpersisted, never written into a room. |

Each sweep reports, per company and carrier: the number examined, overflow (not
examined this cycle), and the age of the oldest unexamined subject. One cycle
is promised only for the examined set. C2 measures throughput (subjects per
cycle at the current page size) before any install-wide bound is stated.
Company isolation: every read and every episode carries the organization id,
and nothing crosses organizations.

### Verdicts and precedence (review finding 2)

Custody (who holds the subject), working (whether it is actually advancing) and
eligibility to act (authority and JSI) are separate inputs. The classifier is a
pure normalized function with source-specific adapters, next to
`work-capsules/liveness.ts`, with `now` passed in. The first matching row wins:

| Order | Condition (from existing evidence) | Verdict | Next step owner |
|---|---|---|---|
| 1 | Subject terminal, or liveness says delivered, execution-terminal or build-terminal | `reconcile` (not an ownership verdict) | Existing R1, R2, R5 and closeout |
| 2 | Evidence missing or contradictory (for example two live holders, or an unreadable hold) | `unknown` | Reported; no action |
| 3 | A valid pending hold, by kind. A relation hold with complete metadata (the relation writer already rejects incomplete blocking metadata) and its kind's evidence still pending: `source` means the child room is nonterminal and has no completion receipt; `decision` means the decision record is open; `runtime` means the capacity `resetAt` is ahead. A deferral before its `deferReviewAt`. An envelope awaiting a decision before `expiresAt`. A liveness `durable-wait`, `stalled` with an open PR, or `paused` within grace. | `held` (protected) | The hold's event owner |
| 4 | Lease current, or liveness `live` or recent `no-signal` | `live` | The worker holding the lease |
| 5 | A deferral past `deferReviewAt` whose free-text trigger is not machine-proven | `review-due` | `deferOwnerPrincipalId` |
| 6 | A hold whose event is machine-proven satisfied (for example a child completion receipt) and has not been handled | `reopen-fired` | The canonical event handler (for `source`, the child-completion handler), never a generic edge delete or stage advance |
| 7 | A pending hold whose event owner is unavailable: a person resolver whose principal is inactive, or a system or decision resolver whose own subject is itself in violation. A person with no Workroom lease is not idle on that ground alone. | `hold-owner-idle` | The resolver's coordinator |
| 8 | Lease expired past `WORK_CAPSULE_PAUSE_GRACE_MS` with no protecting hold, and liveness `recovery-required` or `idle-stale` | `lease-past-grace` | The room's coordinator role |
| 9 | In the eligible population with no lease, no healthy build and no hold, including a stale `executorRef` with no lease | `ownerless` | The room's coordinator role (for a roomless backlog item, the item's accountable role) |

R4, the drive-hold tick budget, stays a separate, labelled check. It raises no
ownership escalation while the hold is a valid pending hold under row 3. The
`room.authoredHead` condition is dropped from R3's ownership use. That is the
likely WC-172B4642 miss; C3a confirms it with a failing test first.

### Episodes and idempotency (findings 1 and 3)

Episode key: organization, carrier, canonical subject id, verdict code, and
occurrence (the evidence instant: lease expiry, review date, fired event id or
expiry). Each episode records:

- first observed;
- evidence time;
- routed, with the pending route;
- canonically resolved.

An episode closes only on fresh evidence of the canonical resolution:

- a claim or lease by a qualified worker;
- the handled event;
- the settled envelope.

A recurrence opens a new episode. The single attention slot of R3 and R4 is
not used as history or as general idempotency.

### Duties bound to JSI role profiles (owner direction; OBJ-4)

No new store is added. Duties resolve at action time from existing substrate:

- Workroom participant roles (`WorkroomParticipantRole`: accountable,
  coordinator, contributor, specialist);
- TAK `AuthorityBinding` and its grants, as read by `coordinator-eligibility.ts`;
- JSI qualification records (`jsi-qualification.ts`: job `{id, version}`,
  activity scope, and a ceiling of `operationKeys` with an oversight mode).

| Duty | Bound role | Qualification it needs (existing substrate) |
|---|---|---|
| Detect (classify, read-only) | none; the platform drive runs it | No authority; read-only |
| Route a violation | The participant in the `coordinator` role (the Process Overseer) | `coordinatorEligibility`: `authorityBinding` eligible for the room's shape, and `jsi` eligible for the coordination job |
| Assign a receiver (C3b only) | The same coordinator role, acting through a named service actor | An authority binding grant covering the reassign and claim operations, and a JSI ceiling whose `operationKeys` include `reassign_workroom_executor` and `claim_backlog_item_for_work` |
| Hold and execute | The `contributor` or `specialist` worker role | A JSI qualification for the room's job and stage, active (not suspended or expired), with the stage's operations in its ceiling |
| Answer for a hold's event | The hold's `resolverRef` principal, or its system owner | The resolver's own role profile |
| Decide when nobody is eligible | The `accountable` participant (a person) | Engaged only per `escalation-is-a-gate-not-a-trust-tier` |

If no coordinator-role principal is eligible, the route goes to the accountable
participant. The existing `coordinator_jsi_ineligible` and
`coordinator_authority_binding_ineligible` deviations stay visible through
workroom-stall (BI-2A5F1E77). This must stay consistent with the agent-standards
update in progress (SOAP, JSI, TAK, GAID), which is not awaited.

### Routing first, guarded takeover second (review finding 3, critical)

**C3a, route-only.** For each violation the overseer writes one routing record
(an episode route) and one attention item to the coordinator-role principal. It
changes no lease, no claim and no stage. A roomless backlog item is routed to
its accountable role, together with the governed claim
(`claim_backlog_item_for_work`) as the step to take.
`get_next_recommended_work` is advisory and is never used as a writer.

**C3b, guarded automated takeover (BI-C3640535).** It depends on BI-EBFFFE89,
which is necessary but not sufficient. It requires:

- a named service actor that holds an authority binding;
- a receiver selected separately, qualified by JSI for the room's job, stage
  and company;
- under the canonical lease lock, a recheck of the lease version, executor,
  session generation, hold state, grants and source;
- scope, permit and attempt fencing, so the prior writer cannot continue;
- proof by a receipt plus the receiver's actual claim, start and readback, not
  by the lease write alone.

The overseer runs on the drive's already loaded snapshot, so changed or
assigned rows are excluded from dispatch in the same cycle, or reloaded and
fenced. Human, provider-managed and uncertain sessions stay on their existing
paths. Until the refusal and race tests pass, the default is no mutation. Those
tests cover:

- same-holder renewal;
- replacement;
- parallel sweep and drive;
- a live or unknown session;
- changed grants, source or hold;
- no eligible receiver.

### Envelopes (review finding 4)

R6 stays scope settlement only. Neither R6 nor the coordinator approves,
denies or replays an envelope. The states are distinct and each is read back:

- awaiting a valid decision;
- unproven stale;
- proved obsolete (cancelled through obsolete-scope settlement);
- expired (through `envelope-expiry`, the Concierge sweep every four hours).

A missing original governance profile is one fail-closed reason for
"unproven stale". It is routed as typed evidence to coworker governance with a
bounded follow-up, and the delegate is not reported as absent. For an envelope
with a null `expiresAt`, there is no deadline: the envelope stays held only by
its delegating user's decision, and is reported to coworker governance if
unproven stale. Before any settlement, the current lapse is verified in the
write itself. A race with execution reservation, cancellation or expiry
proves no effect.

Detection is per overseer cycle. Settlement follows the Concierge cadence, and
both bounds are reported separately. A person deciding on another's behalf is
the existing reasoned override (BI-7BCC87BB). It is not transferred authority
and not an automated path.

### Standards combination (review finding 5): proposed, not conformance

| Rule | Source, edition and section to verify | Local applicability | Semantic loss | Status |
|---|---|---|---|---|
| Stale records are reassigned | ITIL, the edition behind DPF's `itil5` slug, checked against PeopleCert's current publication; incident and service-request management practices, assignment | DPF adapts "one current assignee" to every open record and to AI coworkers | ITIL has no AI-actor model; DPF's adaptation goes further than the source | proposed |
| One accountable party | COBIT 2019, organizational-structure component, RACI charts per management objective | The accountable participant, distinct from the executor lease | Accountability is not custody | proposed |
| Stage-scoped ownership | IT4IT 3.0.1 value streams as crosswalked in `ea/it4it-crosswalk.ts` (not the 2.x R2D, D2C and S2P streams), with stage participation refs from `workroom-stage-it4it.ts` | Delivery shapes only | No organization or role assignment in the refs | proposed |
| Team accountabilities | Scrum Guide 2020: Developers, Product Owner, Scrum Master | Informs role separation only | No per-item assignee in the source | candidate (no framework slug) |
| WIP and item age | Kanban Guide: WIP control, work item age | Feeds the age measures | Source is flow-level | candidate (no framework slug) |
| Responsibility assignment matrix | PMI RAM; no PMBOK edition or section bound | none yet | unbound | candidate |

Rows are written to `EaFrameworkMapping` using its existing `notes`,
`mappingType` and `semanticDisparity` fields. Edition and section go in the
notes, because the model has no edition field. No new authority layer is added.

The grace (`WORK_CAPSULE_PAUSE_GRACE_MS`) and the drive cron remain WWMD code
constants and a safety minimum. A per-company review cadence is out of scope
until an existing organization policy source is shown to carry it.

## Acceptance

| AC | Objectives | Statement |
|---|---|---|
| AC-1 | OBJ-1 | For every precedence row, a classifier test gives the expected verdict, including a valid pending `source` hold on a room with a stale author lease, which stays held. |
| AC-2 | OBJ-1 | Unknown or contradictory evidence yields `unknown` with no action, and a terminal subject yields `reconcile`. |
| AC-3 | OBJ-2 | Each sweep reports examined, overflow and the oldest unexamined age per company and carrier, and an unexamined subject is never reported as resolved. |
| AC-4 | OBJ-2, OBJ-4 | C3a routes each violation once to the coordinator-role principal resolved from participant role, authority binding and JSI eligibility, or else to the accountable participant, and changes no lease, claim or stage. |
| AC-5 | OBJ-2 | C3b mutates only after BI-EBFFFE89 lands and its refusal and race tests pass, with a named service actor, a separately bound qualified receiver, a recheck under the lock, fencing and readback of the receiver's claim. |
| AC-6 | OBJ-3 | Episodes are keyed by organization, carrier, subject, cause and occurrence; a second cycle adds no duplicate effect; unresolved routed episodes stay open; recurrence opens a new episode. |
| AC-7 | OBJ-2 | A waiting envelope whose original coworker lacks a governance profile is routed to coworker governance as unproven stale, and is never approved, denied or replayed by R6 or the coordinator. |
| AC-8 | OBJ-4 | Changing a coordinator's JSI qualification to suspended changes the route target with no code change. |
| AC-9 | OBJ-5 | On an isolated Windows DEV restaurant company, the deployed scheduler, through normal paths, classifies and routes: a roomless due item, a roomless build item, a room past grace, a satisfied hold and a stale envelope. The checks hold: the valid parked control stays held; the live writer is untouched; no-eligible goes to the accountable participant; nothing crosses to a second company. |

## Acceptance company and scenario (review finding 6)

The acceptance company is an isolated restaurant company on the Windows DEV
install (or a disposable DEV install), created through normal company
onboarding with its room definitions and scoped staffing. It is not
`load-demo-business` on the first deployment organization.

C5's first step names the scenario's canonical room, shape key and organization
from the installed registry, and pins the deployed build identity. The proof is
read back through the user-visible routed or assigned state and the command and
settlement receipts. The opt-in two-table pg harness stays a separate
regression. C5 claims installed evidence only for this archetype. Anything
still outside the first bounded contract (for example C3b, if not yet proven)
is labelled as such.

## Research: comparable implementations

- **ServiceNow and Jira Service Management.** Assignment rules, SLA timers and
  reassignment or escalation of unassigned or stale records.
  - Adopt: a single current assignee and timer-driven staleness.
  - Reject: a person by default.
- **GitHub actions/stale and Jira automation stale-issue rules.**
  - Adopt: age detection.
  - Reject: closing for inactivity. In DPF, paused work is not abandoned work,
    so a valid hold is protected however old it is.
- **Kubernetes coordination Leases and controller reconciliation.**
  - Adopt: the lease means liveness only, and a loop reconciles desired state
    against actual state.
  - Reject: a single global leader. Each room keeps its own lease and
    coordinator role.

## Out of scope

- Born-owned rooms: BI-80D690A0.
- Onboarding role binding: BI-D8801F17. C3b and C5 receive staffing from it,
  or show the existing installed binding.
- New screens. Screens are built on demand.
- Any WWWD-tunable cadence.
