---
status: active
---

# Ownership invariant: no open work without a live owner or a named reopen event

Status: canonical design for BI-EA599FA7 (large, scope common, epic EP-FF11F38A).
The ordered deliverables, owners and coverage are in the plan:
[2026-12-02-ownership-invariant.md](../plans/2026-12-02-ownership-invariant.md)
(commit ea4da5a7). WWMD decision DI-AD4320136ED0 chose "extend existing owners".

## Problem

On 2026-12-02 four pieces of coordinated work sat still for hours. Each was
marked "parked", "held" or "open" in prose, but none had a live owner:

- BI-0E615B5F was triaged build with no writer.
- WC-172B4642's lease had been expired for 32 hours.
- Two items waited on things nobody owned.

Later the same day two coworker approval envelopes (cmx6h1xcr3wew0epkco7w7eap,
cmx6beh6f38hn0epk8qzgjb3a) stayed waiting after their rooms' claims were
auto-released. They could not be withdrawn because the original coworker has no
governance profile row, so nobody owned closing them.

DPF already has the parts: lease and grace, overseer rules, deferral fields,
hold edges, attention sources and envelope expiry. But no one rule says that
every open subject is owned or properly held, and the overseer reports to a
person instead of assigning the next step. The owner wants this to be a DPF
capability every archetype company gets out of the box, built by combining the
standards DPF implements.

## Objectives

**OBJ-1:** At every sweep, every open Workroom, claimed or deferred backlog item
and waiting CoworkerActionEnvelope is in exactly one of three states:

- **live**: the lease is current, or expired but still inside
  `WORK_CAPSULE_PAUSE_GRACE_MS`; this includes the existing liveness verdicts;
- **held**: a typed hold with a code, a reopen event that can be checked, and an
  owner for that event;
- **violation**, with one of four codes: `ownerless`, `lease-past-grace`,
  `reopen-fired`, `hold-owner-idle`.

**OBJ-2:** Each violation is noticed within one overseer cycle. Its next bounded
step is assigned through the existing reassign and claim command path. When no
eligible executor exists, attention goes to the room's coordinator (its Process
Overseer). A person is engaged only per `escalation-is-a-gate-not-a-trust-tier`.

**OBJ-3:** Per coordinator and over time, the system measures:

- violations open, with their age;
- how long each violation lasted;
- the time from lease expiry to reassignment;
- reopen events that fired with no action.

**OBJ-4:** It works in an archetype company's installed Workrooms. The
acceptance company is the restaurant demo business on the DEV install.

## Design

### Typed holds already exist; the invariant reads them

- **Backlog item.** The four fields `deferReason`, `deferTrigger`,
  `deferReviewAt` and `deferOwnerPrincipalId` are already required by
  `backlog/deferral-contract.ts`. The reopen event is `deferReviewAt`.
- **Workroom.** A `WorkroomRelation` with `holdKind`, `resolverRef` and
  `wakeCondition`. The reopen event is the `wakeCondition`. An edge that has a
  `holdKind` but no resolver or wake condition is invalid.
- **Envelope.** The reopen event is `expiresAt`, and the approval-lifetime
  expiry owns it. When obsolete-scope settlement is inconclusive, the envelope
  is held by this expiry. It does not become ownerless.

### One classifier, one duty

The classifier is a pure function next to `work-capsules/liveness.ts`, the one
place liveness verdicts are combined. It takes `now` as an input. It returns
`live`, `held`, or a violation with its code.

The overseer duty (`workroom-overseer-duty.ts`, run each drive cycle) changes in
three ways:

- **R3 widened.** Today R3 requires an authored head, which is why a room past
  grace with no commits is skipped.
- **New rule R7** for `reopen-fired` and `hold-owner-idle`.
- **Route-and-assign.** Today the route action raises attention to the human
  owner. Instead it assigns an eligible executor (staffing, JSI and GAID through
  the existing reassignment) and falls back to the coordinator's attention.

Each action is keyed so that it is raised once. Open and close are written as
`WorkroomActivity` rows, and the measures are derived from those rows. No new
table, Prisma enum, MCP tool or service is added.

### Standards combination

DPF combines four standards plus its own escalation principle:

| Rule | Source | Recorded as |
|---|---|---|
| Every record has one current assignee, reassigned when stale | ITIL incident and service-request management | `EaFrameworkMapping` rows on `work_package` for `itil5` |
| One accountable party per activity | COBIT RACI | rows on `business_role` for `cobit` |
| Ownership follows the stage | IT4IT 3.0.1 value streams | the existing IT4IT stage binding on delivery rooms |
| Aging and WIP | Scrum/Kanban | unmapped candidate (no framework slug yet) |
| Responsibility assignment | PMBOK RAM | unmapped candidate (no framework slug yet) |
| A person only at a real gate | DPF principle `escalation-is-a-gate-not-a-trust-tier` | kernel principle |

A mapping row records influence, not conformance. Each company's WWWD may tune
grace and cadence through an existing organization policy source.

## Research: comparable implementations

- **ServiceNow and Jira Service Management.** Both use assignment rules, SLA
  timers and automatic reassignment or escalation when a record is unassigned or
  stale.
  - Adopt: every open record has one current assignee; staleness is
    timer-driven.
  - Reject: escalating to a human by default. DPF assigns an eligible coworker
    first and escalates only at a real gate.
- **GitHub actions/stale and Jira automation stale-issue rules.** These label
  and close items after a period with no activity.
  - Adopt: age-based detection and measures.
  - Reject: closing for inactivity. In DPF, paused work is not abandoned work,
    so a typed hold with a future reopen event is valid however old it is.
- **Kubernetes coordination Leases and controller reconciliation.** A lease
  proves liveness. A controller loop compares desired state with actual state
  and acts on the difference.
  - Adopt: the lease means liveness only. The overseer reconciles the
    invariant every cycle, so the outcome does not depend on anyone remembering.
  - Reject: one leader for the whole system. Each room keeps its own lease and
    its own coordinator.

## Acceptance

The receiving test is `apps/web/lib/queue/functions/workroom-overseer-run.pg.test.ts`,
extended with a restaurant demo-business case (`load-demo-business`,
`archetypeId: "restaurant"`). It seeds four violations:

1. a room past grace with no authored head;
2. a deferred item past `deferReviewAt`;
3. a hold whose `wakeCondition` is satisfied;
4. a waiting envelope whose claim was released and whose coworker has no profile.

One cycle must classify each violation correctly, assign it or raise it, and
write open and close rows. A second cycle must raise nothing new.

The installed proof is the same scenario on the Windows DEV install, with no
question to the owner.

## Out of scope

- Born-owned rooms: BI-80D690A0.
- Onboarding role binding: BI-D8801F17.
- Live-holder check on takeover: BI-EBFFFE89, a precondition for C3.
- Any new screen. Screens are built on demand later.
