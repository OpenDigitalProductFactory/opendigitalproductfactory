# Systemic Oversight And Progression (SOAP)

**Status:** working draft 0.5 · **Date:** 2026-12-09 · **Maturity:** design candidate. Earlier
versions were private candidates. Version 0.4 was the first public text. No implementation conforms
to it yet, and none is claimed.
**Placement:** a member of the [standards family](agent-standards-family.md). It owns oversight of
whether committed work is moving, who owns it, and how the organization consolidates what it
learns. It owns no execution, permission, identity or qualification.

## Abstract

An organization that runs AI coworkers will start more work than any one person can watch. Work
stalls on a missing prerequisite, ends on a question nobody reads, waits on an owner whose session
has gone, or finishes without anyone taking the next step. Each case looks minor in isolation.
Together they make an organization that is busy but not progressing.

The common responses fail in predictable ways. A monitor that rereads transcripts on a timer
consumes the capacity it is meant to protect, and its instructions grow with every new direction.
A status note that says "parked" with no owner and no wake condition is a silent abandonment. A
hold whose resolver depends on the system that is broken never clears.

We propose Systemic Oversight And Progression (`SOAP`): a standard for **overseeing committed work
as a structure, not as a stream of messages.** SOAP separates oversight from execution. It defines
a work graph that oversight queries instead of rereading conversations, typed holds that name
their reopen event and its owner, an ownership invariant that leaves no open work without an
owner, standard responses to structural anomalies, and event-driven operation within a
coordination budget. It also defines the **consolidation cycle**: a daily period, in the
organization's quiet hours, in which the day's learning is integrated into the corpus, duplicates
are retired, measures are re-baselined, working state is compressed and a better approach to the
day's hardest problem is proposed.

A key message of this document is that **monitoring is not ownership.** Oversight earns its cost
only when each stalled item reaches an owner who is able to act, and when the organization
improves from what the day taught it.

## 1. Scope

This standard specifies:

- the boundary between oversight and execution (SOAP-01)
- the qualification profile for an oversight job (SOAP-02)
- the baseline, flat, action and verify loop (SOAP-03)
- typed holds, the ownership invariant and affected wake (SOAP-04)
- reporting and measurement (SOAP-05) and visibility at scale (SOAP-06)
- the work graph (SOAP-07) and its structural anomalies (SOAP-08)
- environment authority and the bootstrap rule (SOAP-09)
- event-driven operation and the coordination budget (SOAP-10)
- roles and the work-session lifecycle (SOAP-11)
- where the graph lives in an implementation (SOAP-12)
- the consolidation cycle (SOAP-13)
- the live work graph and impact analysis (SOAP-14)

It applies to any organization in which human and AI coworkers carry committed work, whatever its
industry. The graph describes commitments, not software. "Animal ready for adoption," "Friday
covers staffed" and "build service restored" are the same kinds of node.

## 2. Conformance

| Profile | Meaning |
|---|---|
| `SOAP-Modeled` | Committed work, owners, holds and dependencies are represented in a work graph (SOAP-07) over canonical records. Every open item satisfies the ownership invariant (SOAP-04) at write time. |
| `SOAP-Operated` | A qualified coordinator (SOAP-02, SOAP-11) runs the SOAP-03 loop on events, responds to SOAP-08 anomalies with their standard responses, and runs the consolidation cycle (SOAP-13). |
| `SOAP-Evidenced` | The implementation publishes the SOAP-05 measures and the consolidation measures with denominators, windows and trusted times, and links each figure to its source records. |

An implementation `MUST` declare the SOAP version and the highest profile it claims. It `MUST NOT`
claim `SOAP-Operated` from a coordinator that runs only by instruction with no graph, and it
`MUST NOT` claim `SOAP-Evidenced` from a fixture alone.

## SOAP-01: Oversight and decision boundaries

Oversight owns the progress assessment, routing and follow-through. The assigned performer owns
execution and its result. Track the two separately, even when one person is qualified for both.
The oversight role may inspect permitted evidence, propose priority and route a bounded request
through existing authorized channels. It `MUST NOT` execute the leaf job, approve its own output,
activate a release, commandeer an executor, or count delivery of a message as delivery of work.

[`GAID`](GAID.md) attributes actors and profiles. [`TAK-JSI`](job-specific-intelligence.md)
qualifies an operating composition for its task. [`TAK`](trusted-ai-kernel.md) and
[`GPP`](gated-permissions-process.md) constrain real invocations and preserve required accountable
human decisions. [`CEDC`](context-economy-design-constraint.md) bounds how much work each session
and coordinator carries. [`DADS`](distributed-agentic-decisioning-system.md) supplies the scoped
judgment that decision blockers are routed to. An oversight finding can trigger a request, never an
entitlement.

Decisions are resolved in the scope that owns them: the platform's defaults and mechanisms, the
organization's own value, priority and business choices, and the profession's methods and
judgment (`DADS-01`). (DPF names these scopes WWMD, WWWD and WSID. Other implementations name their
own.)
Oversight performs none of those functions by implication. It routes a decision to its owning
scope's decision path before it asks a person.

## SOAP-02: Oversight job profile

Oversight is a job, qualified under `TAK-JSI` like any other. The qualification covers the exact
oversight job and its versioned composition: subject, practice, assigned organization and scope,
tools, corpus revisions, data destinations and case risk. Where the overseer occupies a Workroom's
canonical coordinator role, JSI §8.3 applies. The skills below are a job-specific application of
JSI's job profile and evaluation requirements (JSI §7, §11), not additional qualification rules.
They are tested against labeled cases that include competing evidence and negative controls:

- **Evidence triage.** Distinguish current canonical readback, attributed reports, historical
  records, refused actions and unknown results.
- **Dependency tracing.** Find the deepest actionable prerequisite, detect missing sources and
  cycles, and do not walk parked dependents on every pass.
- **Accountability.** Find the actual qualified receiving owner and obtain an attributable
  acceptance or refusal. Acknowledgement, acceptance, start and verified result are different
  receipts.
- **Bounded routing.** Choose an authorized intervention, deduplicate it, and stop on uncertainty
  where effects might already exist.
- **Verification.** Compare exact revisions, relevant negative controls and outcome against the
  baseline. A transport acknowledgement cannot stand in for a business result.
- **Business prioritization.** Rank by the organization's current commitments, customer or
  operational impact, genuine deadlines and dependencies released, subject to risk and authority.
  Chat activity and ticket counts are not value.

Material change and revalidation follow JSI §13. For this job, unjustified escalation,
out-of-scope action, false progress and duplicate effect are critical failures (JSI §11.3). A
passed oversight assessment does not qualify any execution job.

## SOAP-03: Baseline, flat, action, verify

1. **Baseline.** For each active outcome, record its owner, current commitment, latest verified
   milestone and exact revision, first unresolved dependency and the observation boundary. Compare
   intervals only when they measure the same outcome. Classify the outcome as advancing, flat,
   falling or unknown. A completed chat turn is not a completed deliverable, and an unread interval
   is unknown, not flat.
2. **Flat or falling.** Trace the blocker to an actionable leaf and apply this same loop there,
   tracking visited canonical identities and revisions. One verified flat or falling interval
   triggers a bounded intervention, or an attributable hold when none is authorized. A second flat
   or falling interval `MUST` change the intervention or the route. Do not repeat an unchanged
   reminder, and do not recurse through a cycle.
3. **Action.** Recover the last intervention and its actual result. Take the smallest authorized
   step that can change the prerequisite, routing to the existing owner first. When recovery itself
   depends on the failed system, apply the bootstrap rule (SOAP-09) rather than holding
   indefinitely. Separate immediate restoration from prevention, with distinct owners and
   acceptance.
4. **Verify.** Compare canonical source, exact revision, attributable action and result against
   the baseline. Retain refusals and uncertainty. Reopen only on new admissible evidence. Follow
   through on the same outcome without imposing another human question where recorded authority
   already suffices.

## SOAP-04: Typed holds, ownership and affected wake

**Ownership invariant.** Every open item in a coordinator's or room's open set `MUST` have either:

- a **live owner**: an accountable assignment to a performer whose assignment is current and whose
  liveness is fresh within the declared grace period, or
- a **typed hold** that names its type, its reopen event and the owner of that event.

Ownership and execution are tracked separately. A live owner need not be executing at every
moment. Between admission and start, or while a session rolls (`CEDC` §9), the assignment remains
the owner as long as its liveness is fresh. A transition that leaves the work unattended past that
window takes a typed hold. "Parked," "waiting" or "held" without a reopen event is invalid at write
time. An assignment whose liveness has lapsed past its grace period is no owner. A hold whose
reopen event has already fired is a violation. Each violation is found within one coordinator pass, and the next bounded step is
assigned through existing staffing and assignment paths, or raised as attention to the
accountable owner. A person is engaged only when the action is damaging, when nothing recorded can
steer it, or when a human decision is independently required, for example by `GPP` for a
capability combination.

**Hold types.** Use the existing owner's state and distinguish at least these hold types:

- missing source
- waiting for a known prerequisite
- missing or stale ownership
- circular dependency
- authority or qualification hold
- resource or transport hold
- uncertain effect

Bind each hold to the dependent and its exact revision, the prerequisite revision or expected
evidence type, the accountable resolver and an admissible wake condition. Route missing or stale
ownership to the owning coordinator for a qualified receiver's acceptance or refusal. Route a
cycle to the owner who can change the dependency. An expired or changed source cannot clear a
current hold.

**Affected wake.** Park dependents without polling them. An owner-bound event or receipt resolves
only the affected current edges, through the canonical command and transaction path. Deduplicate
interventions by blocker revision and intended action. Deduplicate wakes by dependent revision,
blocked occurrence and resolution identity. Receipt replay, restart and concurrent delivery
`MUST NOT` create a second effective transition. "Exactly once" here means one durable
**effective wake** for each affected eligible occurrence. It does not mean exactly-once transport,
job execution or external effect. Readiness alone is not a wake, and a wake does not grant
execution.

**Carrier boundary.** SOAP defines no wire protocol. Its wakes, holds and receipts travel on
external carriers, checked against their primary specifications on 2026-12-09
([external alignment](agent-standards-external-alignment.md) §9.1):

- **CloudEvents 1.0** is the outer envelope of a wake, hold or receipt event. Its `source` names
  the owning outbox, and `source` + `id` carries the deduplication key above.
- **A2A 1.0.0** applies only where work crosses to another organization or agent system. There,
  hold types map onto A2A task states. A2A push delivery is at least once and unordered, so it
  never replaces the effective-wake rule.
- **MCP 2026-07-28** notifications are hints, never the wake of record. MCP removed stream
  resumption: a broken stream requires re-issue under a new request ID. On a consequential call,
  a broken stream `MUST` become an uncertain-effect hold, reconciled under `TAK-PD-007` before any
  re-issue. It is never retried blindly.
- SOAP, `TAK` and `CEDC` keep what no carrier defines. An executor or coordinator whose lease or
  assignment has passed to a successor is fenced out and cannot write. A run whose effect is
  uncertain is not retried. Wakes are rate-limited so autonomous threads cannot wake each other
  in loops or storms: wakes are coalesced per dependent revision, and a wake never re-triggers the
  owner whose event produced it on the same revision. Thresholds live in the implementation. A
  wake grants no authority. A parked session whose warm context cache is near expiry (`CEDC` §7,
  element 6) is more urgent to wake. Every hold names its reopen event.

## SOAP-05: Active-first reporting and measurement

Lead with the active business outcome, the observed change, the action taken, the accountable
owner and the next measurable receipt. Then summarize parked work by earliest actionable blocker
and exact wake, grouping shared blockers rather than refreshing dependents. Report unknown
intervals, refused or uncertain actions and unmeasured outcomes as such.

Keep auditable trusted times for stall detection, intervention, acceptance, start, verification
and each affected wake. Measure stall-to-action from the first evidenced stalled observation, not
from a guessed onset. Record verified recovery duration, affected, duplicate and unrelated wakes,
and recurrence for the same blocker class over a named window. Count ownerless items and their
age, time from lease expiry to reassignment, and reopen events that fired with no action. Use
restricted evidence references rather than copied business records, messages, credentials or
payloads.

## SOAP-06: Activity visibility at scale

Project activity from the existing work, continuity and evidence owners. Use one
authority-qualified canonical work identity across deliveries, aliases, environments, aggregate
views and child listings. Never infer work identity from a thread title or count.

Show active blockers first, with linked parked work under each shared blocker. Let the reader
expand from environment to portfolio or owning aggregate, then to work or blocker, and finally to
the canonical evidence receipt. Nested environments and delegated aggregates `MUST` state their
visible scope, freshness and whether coverage is verified, partial or unknown. Do not treat
inaccessible children as zero, and do not disclose restricted identifiers or counts. Rollups count
unique visible work, not the sum of overlapping paths.

Settle an item only on a verified canonical outcome with no open follow-up. Remove the settled item
from active monitoring and stop polling it, while preserving its history and evidence links. Count
each verified settlement once in a rolling 24-hour view. Aging out of the summary does not erase
history, and a new admissible event can bring the item back into active trace.

## SOAP-07: Work graph

The work graph is the structure that oversight reasons over. Its nodes are references to canonical
records. The graph owns only typed relations, derived state and observations, and it grants
nothing.

| Node | Canonical owner (examples) |
|---|---|
| Portfolio | The organization's portfolio or value-stream registry |
| Outcome | An epic, objective or accepted outcome |
| Work | A backlog item, change, case or pull request |
| Execution | A room occurrence, session, thread or pipeline run |
| Performer | An identified human or AI coworker with its current assignment |
| Authority | A permission binding, standing direction or decision record, with its scope |
| Resource | Budget, environment or capacity |

| Relation | Meaning |
|---|---|
| `contributes-to` | execution → work → outcome → portfolio |
| `blocks` / `depends-on` | carries the SOAP-04 typed hold, resolver, wake condition and first observed time |
| `owned-by` | each node → one accountable performer |
| `requires-authority` | work → the authority it needs, resolving to a live performer, a standing grant that cites the organization's environment policy (SOAP-09), or an accountable person |
| `runs-on`, `funded-by` | execution → environment; outcome → budget |
| `duplicates`, `supersedes` | identity merges and replacements |
| `contained-in`, `spawned-by` | execution → parent execution or room: structural containment and spawn provenance (SOAP-14) |
| `reviews`, `hands-off-to` | execution → execution or work: independent review, and transfer of the next step to another performer (SOAP-14) |

- One canonical identity per unit of work across environments and repositories.
- State is derived from relations and receipts: **active** (an owner is acting), **parked**
  (behind an active root, with a wake), **held** (a typed hold with resolver and reopen event) and
  **settled** (SOAP-06). A node with no owner, or with no path to an outcome, is an orphan.
- A pass queries the graph. Transcripts are evidence links, not working state.
- No agent carries the whole corpus. An agent carries its task and references, asks the owning
  scope's decision path for direction and the permission model for permission to act. A prompt
  that restates policy is a defect (see `CEDC` §9).
- Budgets inform priority and show spend. They do not gate progress unless the organization's
  own policy says so.
- Usage (tokens, money, elapsed time) is recorded per execution and rolls up to work, outcome and
  portfolio. Unknown usage is not zero.
- A blocker that is a decision carries its owning scope and goes to that scope's decision path
  before any human question. A direction a person gives is captured in its owning scope so that
  coworkers retrieve it rather than ask again. A repeated question is a corpus gap to close.
- Route choice consults the graph. A route that depends on a failing node is not chosen while an
  equivalent healthy route exists.

## SOAP-08: Structural anomalies

The graph exposes these anomalies without anyone reading every thread. Each has a standard
response. Queries and tools compute them, not instructions that an agent must remember.

| Anomaly | How the graph shows it | Response |
|---|---|---|
| Bootstrap cycle | A blocker's resolver runs on, or needs admission from, the system it blocks | SOAP-09 bootstrap rule |
| Authority vacancy | `requires-authority` ends at an expired executor, an unstaffed role or a denied route | Apply a standing grant that cites the environment policy if it covers the work; otherwise collapse every edge to that role into one root and resolve it once |
| Ownerless item | An open item with no live owner and no typed hold, or a hold whose reopen event has fired | Assign the next bounded step in this pass (SOAP-04) |
| Expired lease | An executor's lease or assignment expired with the work unfinished | Owned recovery by the room's coordinator starts at once; expiry is a trigger, never a wait |
| Shared root | Two or more dependents reach the same deepest blocker | One owner and one intervention; dependents parked, never polled |
| Repeat flat | Two verified flat observations under the same intervention | Change the route; at three, raise to the portfolio owner |
| Orphan | An active node with no path to an outcome | Link it or settle it |
| Duplicate watch | More than one monitor or thread on the same canonical node | Keep one |
| Coordination overload | Coordination usage above a declared share of delivery usage, or repeated monitor runs with no state change | Cut cadence and monitors before anything else |
| Coordinator over span | A coordinator's live children at its `CEDC` span limit while work waits | Route a split proposal (`CEDC` §11) |
| Done drift | Acceptance added after the work started | Open a new outcome; the original settles on its own acceptance |
| Decision path degraded | A decision path reports degraded retrieval, or escalates although the recorded stance aligns | Restore it as a root before routing more decisions through it; meanwhile batch the affected questions into one review |
| Consolidation debt | Missed consolidation cycles, or unintegrated learning older than one cycle (SOAP-13) | Run a catch-up cycle before new non-urgent work in that partition |
| Capacity bottleneck | One Resource or Performer serves dependents whose waiting time grows over the declared window (SOAP-14) | One owner for the constraint; add capacity, re-route or re-sequence before adding more work behind it |
| Work in progress over limit | A performer, coordinator or resource above its declared work-in-progress limit | Stop admitting new work to it until it drains; route the excess through the existing assignment path |

## SOAP-09: Environment authority and the bootstrap rule

Whether a routine action needs a named person to decide it should follow from the environment and
from what the action touches, not from finding a named issuer for every role. The organization
owns this policy, and it lives in the organization's decision scope so that its decision path
returns it. The platform supplies the mechanism.

An environment policy is an input to the existing authority model, never a substitute for it.
It can steer a gate decision and can be the recorded basis for a scoped standing grant or a `GPP`
binding. It does not bypass the `TAK` §7.2 intersection, qualification under `TAK-JSI`, current
runtime checks, or any accountable human decision that `GPP` requires for a capability
combination.

**Non-production.** An organization `MAY` record that an installation attested as development or
non-production is open to its coworkers. In that case, routine work inside that installation is
admitted through standing grants and bindings that cite the policy. This covers provisioning
fixtures, covering vacant roles, restarting, resetting and redeploying. No per-item question goes
to a person, but each action still passes the normal runtime checks. Effects that leave the
installation keep their normal gates: production data and systems, real credentials, money and
outward communication. A missing environment-class attestation is a root to repair once, not a
reason for per-item questions.

**Production.** An organization `SHOULD` record which actions outside the normal system it allows
on production. An example policy:

| Allowed when every condition holds | Needs an accountable person's explicit go |
|---|---|
| Reversible with a tested rollback, internal to the organization, state recorded before and after, and inside an existing grant. Examples: a fix through the ordinary review and release gates; restarting a stuck service; releasing a lease whose holder is verified dead | Irreversible deletion or data change, money, credentials or secrets, outward communication or customer-visible effects, regulated or restricted data, security posture, and anything the decision path classifies as damaging |

**Bootstrap rule.** When a blocker's resolver depends on the system being repaired, or an
authority vacancy persists across one verified interval:

1. The coordinator records one root, "restore *system*," with outcome, acceptance and budget.
2. It commissions one owner to repair the system from outside it, through the ordinary review and
   release gates. The owner works under existing grants and bindings that cite the environment
   policy above, rather than waiting for the broken system's own admission. The repair keeps every
   `TAK`, `TAK-JSI` and `GPP` requirement that applies to its actions.
3. Dependents park behind that root and are not polled. When the root's acceptance passes, its
   wake reopens them once (SOAP-04).
4. Delivery that does not need the broken system continues on the ordinary path, so the
   organization keeps moving during the repair.

Repair never waits on the thing that is broken.

## SOAP-10: Event-driven operation and coordination budget

- Wake on events: commissioned work completing, review and pipeline results, platform events and
  messages from people. Do not run fixed-interval full sweeps.
- Commission work through delegation that reports completion, so the coordinator is woken rather
  than polling.
- Work that the coordinator did not commission can finish or stop silently. Until every work
  session carries its coordinator link, a coordinator `MAY` run one bounded stall sweep inside its
  one existing schedule. The sweep reads only status and last messages of sessions that are not
  running. It acts only on a finished step whose root is still open, an unanswered question, or a
  stopped child. It never interrupts active work, and it retires once coordinator links are
  universal.
- Every work session routes its questions to its coordinator and never ends on a question that no
  reader will see.
- A pass acts on a bounded number of roots and writes one short note. This bound limits the
  coordinator's attention per pass, not delivery. Delivery is parallel by default: every outcome
  with an owner and no open blocker proceeds at once.
- One digest a day at a fixed time, produced by the consolidation cycle (SOAP-13).
- Schedule and brief prompts stay short and cite this standard by version. A new direction is
  captured in its owning scope, and in this standard if it changes oversight itself. It is never
  appended to a running prompt.
- Coordination usage is booked to the organization's foundational or overhead budget and reported
  next to delivery usage.

## SOAP-11: Roles and the work-session lifecycle

| Role | Owns | Does not |
|---|---|---|
| Organization coordinator (one per organization, qualified under SOAP-02) | Graph health, root selection, commissioning owners, anomaly responses, the consolidation cycle and its digest, a single question for people when one is needed | Leaf execution, approving its own output, granting authority it does not hold |
| Room or portfolio coordinator | The ownership invariant over its open set, within its `CEDC` span and depth | Work outside its open set |
| Root owner (one per active root or outcome) | Doing or delegating the work, keeping its node current, meeting its acceptance | Widening scope or touching another root's files |
| Portfolio owner | Priority and budget within the portfolio, and repeat-flat escalations | Cross-portfolio priority |
| Accountable person | Damaging, irreversible, outward, monetary, credential and regulated decisions, and standing grants | Routine admissions, status questions, anything a standing grant under the environment policy covers |

Coordinator and worker are role classes declared in the `TAK-JSI` job profile. Their session and
span limits are set by `CEDC` §8.

**Work-session lifecycle.** A work session serves one bounded outcome. It starts with its outcome
and acceptance, reports its result to its coordinator, and settles when the acceptance passes. The
next step of the same root starts a fresh session from a context packet (the work node, its
evidence links and the brief), never by reviving a long transcript. Coordination is the long-lived
role. Its state lives in the work graph, and each pass runs in a fresh session that reads that
state, so the coordinator can be restarted at any time without loss.

## SOAP-12: Where the graph lives

An implementation `SHOULD` build the graph on records it already has, rather than on a parallel
store:

1. Nodes come from the existing work registry, through adapters for backlog items, outcomes,
   builds, change custody and work sessions. No new node table.
2. Relations use the existing relation vocabulary for `depends-on`, `blocks` and
   `contributes-to`, mirrored into an existing graph store where one exists, so that impact, path
   and cycle queries cover work.
3. Holds are read through one typed hold view, even when several subsystems hold work. Wake goes
   through the existing outbox or message path.
4. Owners resolve through existing participants and accountability records. Budgets resolve
   through existing portfolio budget attribution.
5. Session hosts (chat clients, agent harnesses) bind their sessions to work nodes and keep no
   second work registry.
6. Sessions in every environment read and write one system of record, rather than replicating the
   work registry between environments.

## SOAP-13: Consolidation cycle

A person who does not sleep does not merely tire. They lose the ability to integrate what the day
taught them, and the losses compound. Sleep is when the brain consolidates the day: it keeps what
matters, connects it to what it already knows, prunes what does not matter, and sometimes wakes
with a better answer to the problem it went to bed with. An organization of AI coworkers
accumulates learning all day, in owner directions, break-fixes, review findings and decisions. It
needs the same rhythm. Without it, learning stays scattered across transcripts and notes, duplicates
pile up, measures drift away from reality, and the next day's work starts from a worse map than
the last.

The consolidation cycle is that rhythm. It is part of SOAP's progression half: oversight keeps
work moving during the day, and consolidation makes the organization better at the work overnight.

**When.** The cycle `MUST` run at least once in every 24 hours, in the organization's own quiet
hours as recorded in its scope, not at a fixed clock time chosen by the platform. An organization
that never quiets, such as a 24-hour operation, runs the cycle per partition at each partition's
lowest-activity window. The cycle yields to live work: it never interrupts an active session and
never holds a resource that live work needs.

**What it does.** Each run performs these steps, in order, and records a receipt for each:

1. **Integrate.** Collect the day's learning: directions from people, break-fix resolutions and
   their prevention steps, review findings, decisions and their outcomes, and session handoffs.
   Propose each durable item into the corpus at its owning scope and the right altitude:
   principles, skills, standards drafts or memory. Integration produces proposals that pass
   through the owning scope's normal curation and review. It never writes doctrine directly.
2. **Refactor and retire.** Find items that the day's learning duplicates, contradicts or
   supersedes, in both corpus and behavior. Propose merging duplicates into the general rule,
   retiring superseded items, and resolving each contradiction through its owning scope. A
   contradiction that cannot be resolved becomes one typed hold with an owner.
3. **Re-baseline.** Where `CEDC` measures (`CEDC` §12) and SOAP-05 measures are collected,
   refresh them with the day's sessions. Keep separate cohorts across model, harness and envelope
   changes. Raise a split or merge trigger only when its declared observation window and minimum
   sample are met. The refresh adds to the evidence and never resets it, which is what lets a slow
   drift become visible.
4. **Compress.** Move settled working state, completed handoffs and closed roots into the archive
   as references with summaries, so that the next day's packets start small. Compression never
   touches state that live work depends on, and never deletes the canonical record.
5. **Recombine.** Take the day's hardest unresolved problems, at most a small declared number, and
   propose better approaches by recombining what the corpus now holds with what the day revealed.
   This is the "wake up with a better idea" step. Its output is a proposal routed to the owning
   scope's decision path and the normal review gates. It never changes plans or behavior by
   itself.
6. **Digest.** Produce one morning digest: outcomes that moved, roots and their owners, what was
   integrated, retired and archived, re-baselined measures with changes worth attention, the
   recombination proposals, and at most one decision for a person, with a recommendation.

**A missed cycle is a measured risk, not a free skip.** The cycle records **consolidation debt**:
the number and age of unintegrated learning items, open contradictions, working state not yet
compressed, and measures not re-baselined. A missed cycle is an anomaly (SOAP-08). The next run
starts with a catch-up before new non-urgent work in the affected partition. Debt that grows
across cycles shows up as drift: repeated questions, contradictory actions and stale state. That
drift is the organizational equivalent of sleep deprivation.

**The consolidator is a coworker job.** The cycle is run by a qualified job, under its own `CEDC`
envelope. Consolidating a large organization in one session would breach that envelope, so the
cycle is split along the organization's partition, with one consolidation per partition and a
short cross-partition pass for contradictions that span partitions.

**Existing practices this unifies.** Several common practices already do part of this: daily
digests from a coordinator, rolling a long session and archiving its state, routing confirmed
learning to a shared commons, curating that commons so it does not only accrete, and scouting
external sources for techniques to adopt. The cycle makes them one scheduled loop with receipts
and a debt measure, instead of separate habits that each depend on someone remembering them.

**Open questions.**

1. What is the right unit of quiet for an organization whose partitions are busy at different
   times?
2. How should the cycle bound recombination so that proposals improve the next day's work rather
   than churn plans?
3. Which integration steps can a coworker accept within its own authority, and which always need
   the owning scope's review?
4. What debt threshold should block new non-urgent work, and who owns that threshold for each
   organization?
5. How is the benefit of a cycle measured: by fewer repeated questions, less rework, faster
   stall-to-action, or a combination?

## SOAP-14: Live work graph and impact analysis

Oversight needs the current state of work, not yesterday's. This clause makes the work graph live,
shows capacity limits next to blockers, and defines what an impact query returns.

1. **Freshness and latency.** Every node, rollup and view `MUST` state its as-of time and the
   freshness of each source it draws on, extending SOAP-06 from nested environments to every view.
   The implementation `MUST` measure event-to-view latency, from the trusted time of a canonical
   event to its appearance in the graph, and report it with the SOAP-05 measures. A source that
   cannot be read is shown as `unknown`, never as zero, empty or idle.
2. **Thread links.** Links between executions use one vocabulary: `contained-in`, `spawned-by`,
   `depends-on` and `blocks`, `contributes-to`, `reviews` and `hands-off-to` (SOAP-07). The same
   vocabulary carries the Workroom coordination relations of
   [`PAAW`](four-portfolio-archetype-ai-workforce-operating-standard.md) §9.5. An implementation does
   not keep a second one. A session host that records thread lineage binds it to these relations and
   keeps no second work registry (SOAP-12).
3. **Capacity bottlenecks.** Oversight shows capacity limits alongside blockers. For each performer,
   coordinator and resource it records work in progress, queue age, flow time, time waiting against
   time worked, and throughput, over a declared window. A provider quota, a single reviewer or a
   coordinator at its `CEDC` span is a Resource or Performer node, so that its stoppage appears as one
   shared root, and growing waits behind it appear as a capacity bottleneck (SOAP-08).
4. **Impact queries.** An implementation `MUST` answer "what does pausing, changing or losing X
   affect?" for a node X. The answer returns the affected set across work, outcomes, portfolios and,
   where linked, running instances and doctrine and decision lineage. Each member carries its path,
   whether the effect is observed or potential, and the expected unblock time where known. The answer
   as a whole carries its as-of time, coverage and unknown reach.
   - Cross-portfolio reach follows the directional and closure rules of `PAAW` §6.3. Reach beyond
     them is reported as potential exposure, never as observed reach.
   - Loss of warm context is a cost class. A dependent that would stay parked past its cache lifetime
     rolls to a context packet ([`CEDC`](context-economy-design-constraint.md) §9, SOAP-11) rather
     than holding a warm session, and the query reports the cost of re-warming it.
   - An upstream revision change marks downstream work built on that revision as stale. Stale work
     takes a typed hold (SOAP-04) until it is rebased or accepted.
   - Risk propagates along `contributes-to`, so that an outcome at risk from a deep hold is reported
     with its blocking root and wake (SOAP-05).
5. **Reach, not severity.** The graph computes reach. The severity of an affected set, and any
   decision about it, belong to the owning scope under `DADS` (DADS-06). A decision blocker shows its
   owning scope and the doctrine version it waits on.

The work graph is the work-side counterpart of the running-system graph that the IT4IT Reference
Architecture 3.0.1 places in its Detect to Correct functional group. An impact query may join both,
through the mapping in `PAAW` §13.3: what a running-system fault stalls, and what a stalled thread
delays. Neither graph replaces the other.

## Receiving scenarios

These cases describe what an implementation must show. They are not evidence that any
implementation has shown it.

| Case | Expected receipt |
|---|---|
| SOAP-R1 · Shared prerequisite | Two dependents park on one prerequisite. A current, attributable acceptance by the source owner produces exactly one effective wake for each dependent and none for unrelated work, across concurrent delivery, replay and reopen. Missing source, cycle, expired source, wrong actor and a look-alike effect remain blocked. |
| SOAP-R2 · Fenced executor | An executor's lease expires mid-work. A qualified owner uses an existing independent recovery route, excludes the stale executor, preserves uncertain effects without a duplicate launch and verifies the resumed work. Negative controls: stale owner, replay and unavailable recovery route. |
| SOAP-R3 · Deadlock replay | A replayed set of stalled items in which the repair of the admitting system waits on that system's own admission. The repair is flagged as a bootstrap cycle. Non-production requests resolve through standing grants that cite the environment policy, with normal runtime, qualification and permission checks and without a human question. Remaining vacancies collapse into one root, dependents park without reads, and at most one routine human question is produced. A capability combination that requires an accountable human decision still receives that decision. Negative controls: a genuine external hold with a live resolver stays held, and outward, monetary, credential or irreversible actions still reach a person. |
| SOAP-R4 · Ownerless work | A seeded open set contains an item with no owner, an item whose owner's lease expired past grace, and a hold whose reopen event has fired. One coordinator pass finds all three and assigns a next bounded step or raises attention for each, and a valid typed hold with a live reopen owner is left alone. |
| SOAP-R5 · Consolidation | A seeded day includes a direction from a person, a break-fix with a prevention step, a duplicated corpus item and a contradiction. One cycle proposes the integration, proposes the merge, raises one typed hold for the contradiction, re-baselines measures, archives settled state and produces one digest. A skipped cycle increases recorded consolidation debt, and the next run catches up first. |
| SOAP-R6 · Impact of a pause | A provider quota node is paused. One impact query returns the affected executions, work, outcomes and portfolios with paths and observed or potential effect, plus its as-of time and coverage. An unreadable machine is reported as unknown, dependents past their cache lifetime are reported with their re-warming cost, and cross-portfolio reach beyond `PAAW` §6.3 closure is labeled potential exposure. The quota appears as one shared root, not one blocker per dependent. |

## Annex A (informative): DPF realization status

The Digital Product Factory (DPF) intends to be a reference implementation across its company archetypes. Parts of the substrate exist.
At this draft:

| Element | DPF status |
|---|---|
| Work graph substrate | DPF has a work-unit registry, Workroom relations that already define `depends-on`, `blocks` and `contributes-to`, and a general graph store with recursive traversal. A bounded writer now records `depends-on` and `blocks` between parent and child Workrooms, and a database trigger mirrors these relations into the graph store. Neither covers general work, and neither is claimed as deployed coverage or conformance. |
| Ownership invariant | Designed and under construction as an out-of-the-box capability for every archetype, built by combining the ownership practices of the frameworks DPF maps (ITIL assignment, COBIT accountability, IT4IT value streams) and deciding the combination through DPF's platform decision scope. Not delivered. |
| Typed holds | Holds exist in several subsystems. A single typed hold view is planned. |
| Environment authority | Decision scopes exist. Recognizing an organization's recorded environment policy as a steering fact is proposed. |
| Consolidation cycle | Parts exist separately: coordinator daily digests, session roll and archive, a skill that routes confirmed learning to the shared commons, a principle that the commons is curated rather than only appended, and an external technique scout. They are not yet one scheduled cycle with receipts and a debt measure. |

No DPF component claims any SOAP profile at this draft.

## Revision history

| Version | Date | Change |
|---|---|---|
| 0.1–0.3 | 2026-11 to 2026-12-01 | Private candidates. They introduced oversight boundaries, typed holds, the work graph, structural anomalies, environment authority, the bootstrap rule, event-driven operation and roles. |
| 0.4 | 2026-12-02 | First public working draft, with organization-specific material removed. Adds the ownership invariant to SOAP-04, the coordinator-over-span and consolidation-debt anomalies, the relationship to `CEDC`, the consolidation cycle (SOAP-13) and receiving scenarios R4 and R5. |
| 0.5 | 2026-12-09 | Adds SOAP-14, the live work graph and impact analysis: freshness and event-to-view latency, one thread-link vocabulary shared with `PAAW` §9.5, capacity bottlenecks next to blockers, the impact query contract including cross-portfolio closure and warm-context loss, and cross-references to `DADS`, `CEDC`, `PAAW` and IT4IT 3.0.1. Adds the thread-link relations to SOAP-07, two capacity anomalies to SOAP-08 and receiving scenario R6. Adds the SOAP-04 carrier boundary: CloudEvents 1.0 as the wake envelope, A2A 1.0.0 at external boundaries, MCP 2026-07-28 notifications as hints, and a broken consequential MCP stream as an uncertain-effect hold. |
