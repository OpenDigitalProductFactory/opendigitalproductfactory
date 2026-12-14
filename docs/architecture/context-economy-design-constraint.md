# Context Economy Design Constraint (CEDC)

**Status:** working draft 0.1 · **Date:** 2026-12-02 · **Maturity:** design candidate. No
implementation conforms to this text yet, and none is claimed.
**Placement:** a member of the [standards family](agent-standards-family.md). It owns the shape
and sizing of AI coworker work. It owns no runtime control, identity, qualification or
permission.

## Abstract

An AI coworker works through a model whose working memory is finite, and that limit differs by
model and provider. A session holds only so much context, and recall degrades well before the
window is full. The provider caches that make long work affordable expire, and their lifetimes
vary by provider and caching option. When a session runs past its limit, many harnesses compact
or truncate it, and the agent is often given no clear account of what was lost. These are
design facts, not operating accidents.

Organizations already know this problem in human form. A manager can direct only so many people
before coordination breaks down. A hierarchy that is too deep loses alignment and context between
layers. A role with too many tools and too much to know produces poor work however capable the
person in it is. Organizational design answers these problems with structure: span of control,
layering and role design. It does not answer them with exhortation.

We propose that AI coworker work be designed the same way. The Context Economy Design Constraint
(`CEDC`) treats limited model memory as a constraint on how work is structured, not as a tuning
problem for one prompt. It defines an **economy envelope** for each coworker job. The envelope
sets the context, corpus and tool budget the job may need, the session bound, and the roll and
handoff rule. For a coordinator, it also sets the span and depth the coordinator may manage.
CEDC requires the harness to enforce the envelope, because a limit that the agent must remember
will eventually fail. It defines the measures that show when a job no longer fits. And it routes
the remedy to the organization. When a job exceeds its envelope, it is split across coworkers
through staffing, as an organization splits an overloaded role.

A key message of this document is that **context economy is an organizational property.** The
point is not to compress one agent's prompt further. The point is to give each coworker a job it
can actually hold, and to keep the structure of jobs healthy as the organization grows.

## 1. Scope

This standard specifies:

- the economy envelope and its required elements for an AI coworker job
- the coordinator and worker role classes and their economy obligations
- the session lifecycle: starting from a context packet, a bounded duration, and roll and handoff
  before compaction
- the obligations on a harness to enforce the envelope
- partitioning of work along an organizational taxonomy, with split and merge triggers
- the measures that show whether the envelope holds, and how they are re-baselined

It applies to:

- AI coworkers operating inside a platform under `TAK`
- external agents and clients acting for an organization through a governed interface
- coordinators of AI coworkers, whether the coordinator is itself an AI coworker or a person

It does not specify:

- how a single prompt, tool definition or tool result is written. That is per-call context
  engineering, and an implementation's own standard for it serves as CEDC's per-call layer (§6).
- which model or provider to route to. Routing eligibility belongs to `TAK-JSI` §9 and the
  implementation's router.
- whether work is moving or who it waits on. That is oversight, owned by
  [`SOAP`](systemic-oversight-and-progression.md).

## 2. Conformance

An implementation conforms only if it satisfies every `MUST` for its claimed profile.

| Profile | Meaning |
|---|---|
| `CEDC-Declared` | Every AI coworker job that can run a session declares an economy envelope (§7), and every coordinator job also declares span and depth limits (§8). Every envelope resolves against the actual routed model and harness. No claim of enforcement is implied. |
| `CEDC-Enforced` | The harness enforces the envelope (§10). It bounds the tool surface and session context, rolls sessions before compaction, and refuses admissions that would exceed a coordinator's span or depth. The enforcement mode is recorded per envelope and can be observed. |
| `CEDC-Measured` | The implementation publishes the §12 measures with denominators, evaluation period, environment and routed models, and links each published figure to its source records. Split and merge proposals (§11) cite these measures. |

An implementation:

- `MUST` declare the CEDC version it supports and the highest profile it claims
- `MUST NOT` claim `CEDC-Enforced` for an envelope that only instructions to the agent enforce
- `MUST NOT` claim `CEDC-Measured` from a design, a fixture or a single session

### 2.1 Versioning

An envelope `MUST` carry a version. A change to its budgets, session bound, span, depth, split
trigger or routed model class is a material change and `MUST` produce a new version. The envelope
is part of the operating composition that `TAK-JSI` qualifies (the Harness and Model/provider rows
of JSI §8). A material envelope change is therefore also a JSI material-change trigger (JSI §13).

## 3. References

### 3.1 Normative references

- [Trusted AI Kernel (`TAK`)](trusted-ai-kernel.md): §7.2 effective permission, §8.11 governed
  activity shapes, §11.1 delegation narrowing, §11.2 specialist and coordinator patterns, §12
  memory and context-window governance (including §12.3 truncation and summarization)
- [Job-Specific Intelligence (`TAK-JSI`)](job-specific-intelligence.md): §7 job profile
  requirements, §7.1 activity decomposition, §8 intelligence profile composition, §8.3 Workroom
  process overseer qualification, §9 model and provider suitability, §13 material change
- [Global AI Agent Identification and Governance (`GAID`)](GAID.md): §6.9 subject identity
  versus operating state, and receipts
- [Gated Permissions Process (`GPP`)](gated-permissions-process.md): §7 the binding and its
  capability set
- [Systemic Oversight And Progression (`SOAP`)](systemic-oversight-and-progression.md), working
  draft: work graph, ownership invariant, consolidation cycle
- [Distributed Agentic Decisioning System (`DADS`)](distributed-agentic-decisioning-system.md),
  working draft: doctrine references and their versions (DADS-03, DADS-05)

### 3.2 Informative references

- V. A. Graicunas, "Relationship in Organization" (1937), and L. Urwick on span of control
- J. R. Galbraith, *Designing Complex Organizations* (1973), on organizations as
  information-processing systems
- H. A. Simon, *Administrative Behavior*, on bounded rationality
- N. F. Liu et al., "Lost in the Middle: How Language Models Use Long Contexts" (2023)
- Provider documentation on context windows, prompt caching and cache lifetimes. These change
  often and differ by provider, so an implementation reads them from current sources rather than
  from this text.
- DPF [Context Engineering & Tool Efficiency Standards](context-engineering-standards.md), one
  implementation's per-call layer (see Annex A)

### 3.3 Reuse rule

When a requirement already lives in `TAK`, `GAID`, `TAK-JSI`, `GPP` or `SOAP`, CEDC references it
and does not restate it. A CEDC clause that appears to duplicate one of them is a defect in CEDC.

## 4. Terms and definitions

| Term | Definition |
|---|---|
| Context economy | How an organization allocates a model's finite working context, the provider's cache lifetime and the coworker's attention across the work it assigns to AI coworkers. |
| Economy envelope | The declared, versioned bounds for one coworker job: context, corpus and tool budgets, session bound, roll rule and, for a coordinator, span and depth (§7). |
| Session | One continuous model conversation under a harness, from its first prompt until it ends, rolls or is compacted. |
| Context packet | The bounded starting input for a session: the work reference, its acceptance, evidence links and the brief. A packet carries references, not copied bodies. |
| Roll | Deliberately closing a session and recording its checkpoint before it reaches its limit, then admitting a successor through the current gates from a fresh context packet, or recording a typed hold if no successor can be admitted (§9). |
| Compaction | Any harness or provider action that summarizes, truncates or drops earlier context so that a session can continue. Under CEDC, compaction signals a failure. It is not a working method. |
| Worker | A coworker role that owns one bounded outcome at a time and reports its result to its coordinator (§8.1). |
| Coordinator | A coworker role that owns an open set of work, assigns it to workers and keeps it owned (§8.2). |
| Span | The number of live child assignments a coordinator is managing at once, counted once per canonical work identity (§8.2). |
| Depth | The number of delegation layers in the recorded grant chain between the accountable owner of a piece of work and the worker performing it. |
| Delegation allowance | The number of further layers a job may itself create below it. A worker's allowance is zero. |
| Partition | The organizational taxonomy along which coworker jobs are divided, such as portfolios, value streams or departments. |
| Split trigger | The measured condition under which a job is proposed for division into more than one job (§11). |

## 5. Core principle

**Size each job to the coworker that holds it, enforce the size in the harness, and fix overload
by changing the organization.**

Three consequences follow:

1. **The organization is the unit of design.** A coworker that needs too many tools, too much
   corpus or too long a session to be effective has a role design problem. Tuning that one agent's
   prompt treats the symptom. Splitting the job treats the cause, as an organization does when it
   splits an overloaded role.
2. **The harness carries the load, not the agent.** The cognitive load of staying within limits
   moves from the person to the AI coworker, and from the coworker into code. A limit the agent
   has to remember will eventually be forgotten under pressure. The harness filters the tool
   surface, bounds the session, rolls before compaction and refuses any admission that would
   overload a coordinator.
3. **Short sessions, long roles.** A role can last for years, but a session cannot. Work state
   lives in canonical records and the work graph, not in a transcript. Any session can therefore
   end, and a fresh one can continue from a packet without loss.

## 6. Relationship to the family

| Standard | Question it answers | What CEDC takes from it | What CEDC gives it |
|---|---|---|---|
| `GAID` | Who is acting, under which operating profile? | The subject and profile an envelope belongs to, and the distinction between enduring subject identity and operating state (GAID §6.9) | Changed operating profiles when a split or merge narrows an existing job; a new subject only where a split creates a genuinely new coworker |
| `TAK-JSI` | Is this profile qualified for this job? | The job profile, its activity decomposition and the role class (§8) | The envelope as part of the composition JSI assesses, and split proposals that change job profiles |
| `GPP` | Which decision admits this class of tool use for this stage? | The capability set a stage may reach | A tool-surface budget that limits which of the admitted tools are offered in one session; the binding itself is unchanged |
| `TAK` | May this actor act now? | Enforcement through the harness and action gating; delegation narrowing (§11.1); the coordinator and specialist distinction (§11.2); memory and context-window governance (§12) | The limits the harness enforces: surface, session bound, roll, and span and depth admission |
| `SOAP` | Is the work moving, and who owns it? | The work graph, the ownership invariant and the consolidation cycle | Session and coordinator limits that oversight must respect, and measures that the consolidation cycle re-baselines |
| `DADS` | Which scope's judgment applies, and how current is it? | Doctrine that a job and session carry as versioned references (DADS-05) | A corpus budget that keeps doctrine retrieved by reference rather than copied into sessions |

No member widens another. An economy envelope never adds a tool, grant, data reach or
qualification. It can only narrow what a session is given, or refuse an admission.

An implementation's per-call context-engineering standard sits beneath CEDC. It governs how each
prompt, tool definition and tool result spends tokens. CEDC governs how much work a session and a
job are given in the first place. The two compose, and neither restates the other. Where a
per-call standard also addresses delegation to sub-contexts or continuation through compaction,
CEDC §8 and §9 govern, and the implementation maps the overlapping clauses explicitly (see Annex
A for one example).

## 7. The economy envelope

Every AI coworker job that can run a session `MUST` declare an economy envelope with the
following elements.

| # | Element | Requirement |
|---|---|---|
| 1 | Job reference | The `TAK-JSI` job profile and version the envelope applies to, and its role class (worker or coordinator, §8). |
| 2 | Model class | The model and provider classes the envelope has been resolved against. Budgets `MUST` be expressed against the actual routed model's window and cache behavior, not a generic figure. When routing changes the model class, the envelope `MUST` be re-resolved before the session starts. |
| 3 | Context budget | The maximum share of the routed model's context window a session may occupy before a roll is required. The budget `MUST` leave headroom below the point at which the harness or provider compacts. |
| 4 | Corpus reach | The corpus, decision scopes and records the job reaches, as references retrieved on demand. Standing policy `SHOULD` be reached through the owning scope's decision path, not restated in the prompt. |
| 5 | Tool surface | The maximum number of tools, and the maximum token cost of tool definitions, offered in a session. The offered tools `MUST` fall within what the stage's `GPP` capability set admits. A capability set admits tools; it does not require every admitted tool to be offered at once. The surface `SHOULD` stay below the selection-accuracy threshold measured for the routed model class. |
| 6 | Session bound | The target duration and turn bound for one session. Where the provider's cache economics matter, the bound `SHOULD` be aligned to the current cache lifetime for that provider and tier. |
| 7 | Roll rule | The condition that closes a session and records its checkpoint, the contents of the handoff packet, and how the successor is admitted or held (§9). |
| 8 | Span, depth and delegation allowance | For a coordinator, the maximum span, the maximum depth at which it may sit, and its delegation allowance (§8.2). For a worker, the delegation allowance is zero, because a worker does not delegate. |
| 9 | Measures | The §12 measures collected for the job, and their current baseline. |
| 10 | Split and merge triggers | The measured conditions that raise a split or merge proposal (§11), and the staffing owner that receives it. |

An envelope `MUST NOT` be satisfied by instructions that ask the agent to be brief, to remember
its limits or to summarize itself. Those are not controls.

## 8. Coordinator and worker roles

`TAK` §11.2 distinguishes coordinators, which decompose, route and synthesize, from specialists,
which work within narrower scopes. CEDC defines two role classes on that distinction, coordinator
and worker, and attaches economy obligations to each. The role class is recorded in the job's
`TAK-JSI` profile, among its activities and its human and oversight roles (JSI §7). It is
declared, not inferred from the agent's behavior or from the thread it runs in. A job `MAY` include
both classes only if its activity decomposition (JSI §7.1) separates them and each activity has its
own envelope. Where a coordinator occupies a Workroom's canonical coordinator role, its
process-oversight activity is qualified under JSI §8.3.

### 8.1 Worker

A worker:

- `MUST` own one bounded outcome at a time, with its acceptance stated in the context packet
- `MUST` start each session from a context packet and `MUST NOT` depend on a predecessor's
  transcript for working state
- `MUST` report its result, refusal or uncertainty to its coordinator in a form the coordinator
  can act on without rereading the session
- `MUST NOT` hold an open set of work that only it tracks
- `MUST NOT` end a session on a question that no reader will receive. Questions go to the
  coordinator or to the owning decision scope.

### 8.2 Coordinator

A coordinator owns an open set: the work it has accepted responsibility for keeping owned and
moving. A coordinator:

- `MUST` keep the `SOAP` ownership invariant over its open set. Every open item has a live owner,
  or a typed hold that names its reopen event and that event's owner
  ([`SOAP-04`](systemic-oversight-and-progression.md#soap-04-typed-holds-ownership-and-affected-wake)).
- `MUST` keep its own working state in canonical records and the work graph, so that its sessions
  can roll at any time without loss
- `MUST` delegate leaf work rather than perform it. A coordinator that executes leaf work carries
  two envelopes in one session, and both degrade.
- `MUST` stay within its declared **span**. The unit of span is one live child assignment, counted
  once per canonical work identity however many sessions, retries or aliases it has. Span `MUST`
  be counted from authoritative assignment or claim records, not from planned work, visible
  threads or native process lists. A claim whose outcome is uncertain, including one whose lease
  has expired, keeps counting until it is reconciled: settled, refused, or fenced with its recovery
  recorded.
- `MUST` stay within its declared **depth** and **delegation allowance**. Depth `MUST` be counted
  along the recorded chain of delegation grants, not along dependency paths, thread forks or the
  visible structure of a client application. Each delegation narrows authority and context as
  `TAK` §11.1 requires.

Span and depth limits rest on the same reasoning as their human counterparts. Coordination load
rises faster than span, because the relationships among coordinated pieces of work multiply.
Each additional layer of depth loses some alignment and context. An AI coordinator reads context
faster than a person, which may justify a wider span, but its session context still bounds it.
Limits `MUST` therefore be set per model class and validated by the §12 measures, not copied from
human norms.

### 8.3 Who coordinates the coordinator

Every coordinator `MUST` itself have an owner: a higher coordinator, a portfolio owner or an
accountable person. The chain `MUST` end at an accountable human authority within the declared
depth. A coordinator role that nobody owns is an orphan under `SOAP`.

## 9. Session lifecycle

1. **Start from a packet.** A session `MUST` start from a context packet containing the canonical
   work reference, its acceptance, evidence links and a brief. The brief `SHOULD` cite standards
   and decisions by reference and version rather than restating them. A brief that grows by
   appending each new direction is a defect, because the direction belongs in its owning scope.
2. **Bound the session.** A session `SHOULD` complete its bounded outcome within the envelope's
   session bound. Work that cannot finish within the bound is split into further bounded outcomes
   before it starts. It should not be discovered to be too large after compaction.
3. **Roll before compaction.** When the roll rule fires, and in any case before the session
   exceeds its observable context bound, the harness `MUST` close the session and record its
   checkpoint: the result so far and the handoff packet. The successor is then admitted through
   the current gates, as any new session is. If it cannot be admitted, the work receives a typed
   hold (`SOAP-04`) rather than waiting silently. The successor `MUST` start from a fresh packet
   built from canonical records and the predecessor's checkpoint. A roll `MUST NOT` revive the
   predecessor's transcript as working state. Where context must be shortened inside a session,
   `TAK` §12.3 governs what is kept.
4. **Hand off explicitly.** The handoff packet `MUST` name the outcome, what was verified, what
   remains, the open questions and their owners, and evidence references. It `MUST NOT` carry
   credentials or copied restricted payloads.
5. **Treat compaction as a signal.** Every session that ends in compaction `MUST` be recorded as
   an envelope breach (§12) and counted toward the split trigger. Successful work after compaction
   does not erase the breach.

Annex C (informative) explains why rolling at a planned boundary is preferred to compaction, in
cost as well as in fidelity.

## 10. Harness enforcement

The harness enforces the envelope, and the agent works within it. A `CEDC-Enforced` harness:

- `MUST` offer only the tool surface that the envelope and the stage's `GPP` binding allow,
  filtered before the session starts
- `MUST` bound the context packet and the session's context use against the routed model's
  budget, and roll when the rule fires
- `MUST` refuse to admit a delegated child when doing so would exceed the coordinator's span or
  depth, or any delegation allowance that applies along the grant chain, and `MUST` refuse any
  delegation by a worker. Each refusal records a typed hold rather than a silent queue.
- `MUST NOT` retry a failed call by rereading large context. Idempotent tools and typed results
  `SHOULD` make retries unnecessary, and every retry that does occur is counted (§12).
- `MUST` record the envelope version, routed model class and enforcement mode (enforced, shadow
  or off) for each session

Enforcement is per provider. Context windows, cache lifetimes, compaction behavior and tool limits
differ between models and providers, and they change. An implementation `MUST` keep the resolved
limits current from provider evidence. It `MUST` treat an unknown limit as unknown, not as
unbounded. Where the harness or provider cannot observe or enforce a bound, such as a provider
that compacts without reporting it, the envelope's enforcement mode for that bound is shadow,
and the implementation `MUST NOT` claim `CEDC-Enforced` for it.

## 11. Partitioning and the split trigger

### 11.1 Partition along the organization

Coworker jobs `SHOULD` be partitioned along an existing organizational taxonomy, such as
portfolios, value streams or departments, rather than along a new taxonomy invented for agents.
When a job is too broad, the partition is the first place to look: divide along it before
dividing by technique. The number and breadth of jobs scale with the organization. A small
organization runs fewer, broader coworkers, and a complex organization runs more, narrower ones.
The same standard covers both.

### 11.2 The split trigger

Every envelope `MUST` declare a split trigger. The trigger fires when the job's measures show
sustained overload over a declared observation window, with a minimum sample. Examples:

- any sessions ending in compaction
- tool surface or corpus reach above budget in most sessions
- peak context share regularly above the context budget
- rolls per outcome rising, with rework after each roll
- a coordinator's span or depth held at its limit while work waits

When a split trigger fires, the implementation `MUST` raise a **split proposal** to the owner of
staffing and job design, that is, the role that owns `TAK-JSI` job profiles and positions for that
part of the organization. The proposal `MUST` cite the measures and name the proposed jobs, their
partition and their envelopes. A split changes job profiles. Where an existing coworker keeps a
narrowed job, its operating state changes and its enduring identity stays (GAID §6.9). Where the
split creates a genuinely new coworker, that coworker is identified under `GAID`. In either case,
each changed or new profile `MUST` be qualified under `TAK-JSI` for its job before it acts. A split
`MUST NOT` give any resulting job wider data, tool or authority reach than the original job had.

Tuning the overloaded coworker, for example by compressing its prompt or trimming its tools, `MAY`
be done as an interim measure. It `MUST NOT` close the split proposal unless the measures return
inside the envelope over a full observation window.

### 11.3 The merge trigger

Splitting has a cost. Every additional coworker adds coordination load, and multi-agent
arrangements spend substantially more tokens than one agent doing the same work. A merge trigger
`SHOULD` be declared alongside the split trigger. It fires when related jobs run consistently far
inside their envelopes while the coordination usage between them is high. A merge proposal
follows the same route as a split proposal.

## 12. Measures

A `CEDC-Measured` implementation `MUST` publish the following measures per job and per
coordinator, with denominators, observation window, environment and routed model classes:

| Measure | What it shows |
|---|---|
| Tool surface per session: count and definition tokens | Whether the job's tool budget holds |
| Corpus reach per session | Whether the job's knowledge needs fit |
| Peak context share per session | Headroom against the context budget |
| Sessions ending in compaction | Envelope breaches, with a target of zero |
| Rolls per accepted outcome, and rework after roll | Handoff quality |
| Session duration against the session bound, and cache reuse where reported | Cache economics |
| Coordinator span (live children) and depth, over time | Coordinator load |
| Coordination usage against delivery usage | Whether coordination is consuming the work it serves (see `SOAP-10`) |
| Retries and repeated reads per outcome | Waste that well-shaped tools should remove |
| Tokens, cost and elapsed time per accepted outcome | The economy itself |

Unknown usage `MUST` be reported as unknown, not as zero. Where measures are collected, they
`MUST` be refreshed at least daily in the `SOAP` consolidation cycle
([`SOAP-13`](systemic-oversight-and-progression.md#soap-13-consolidation-cycle)). Measures `MUST`
be kept as separate cohorts per model class, harness and envelope version, so that a change starts
a new cohort rather than mixing the evidence. A refresh `MUST NOT` discard the history that the
split trigger's observation window and minimum sample rely on.

## 13. Hazards

| Hazard | Response |
|---|---|
| Splitting jobs to pass the measure | A split is judged on outcomes per unit of total usage, including coordination, not on per-job figures alone. |
| Over-splitting | The merge trigger (§11.3) and the coordination-to-delivery measure. |
| Handoff loss | The rework-after-roll measure and the handoff packet requirements (§9). |
| Stale packet | Packets carry references resolved at session start, not copied state. |
| Chasing cache hits over quality | Cache reuse is reported but is never a target on its own. Acceptance comes first. |
| Provider change | Envelopes are re-resolved when a model or provider limit changes. An unknown limit is not an unbounded one. |
| Policy in prompts | Briefs cite by reference. Growth of a brief over time is measured and treated as a defect. |

## 14. Security and privacy considerations

Context packets and handoffs carry references, not copied business records, messages,
credentials or restricted payloads. A split `MUST NOT` give any resulting job broader data reach
than the original, and every resulting coworker carries its own identity and qualification.
Measures report counts and references, and they `MUST` respect existing access, retention and
purpose limits. A reader who cannot see a coworker's work cannot see its measures either.

## Annex A (informative): DPF realization status

The Digital Product Factory (DPF) intends to be a reference implementation of this standard
across its company archetypes. Parts of the substrate exist. At this draft:

| Element | DPF status |
|---|---|
| Partition | DPF's [four-portfolio operating standard](four-portfolio-archetype-ai-workforce-operating-standard.md) is the partition. Coworker scope, tools and corpus divide along portfolio lines first. Archetypes give a new company its starting structure. |
| Per-call layer | DPF's [Context Engineering & Tool Efficiency Standards](context-engineering-standards.md) (P1–P14) cover the economy of prompts, tool definitions and tool results (P1–P8, P12, P13). Under CEDC these form the per-call layer, and P10 (deterministic enforcement) matches CEDC §10. Three clauses overlap CEDC and are mapped as follows. P9 (isolating heavy work in sub-contexts) is subject to CEDC §8 span, depth and delegation allowance. P11 (persisting and re-injecting state across compaction) is existing behavior that keeps work alive through compaction. It is not CEDC-compliant continuation, which rolls before compaction (§9). P14 governs the always-on instruction plane, the standing instructions every session reads, and is a separate control from CEDC §9's session briefs. The two share an aim: keep instructions short by pointing to an enforced source rather than restating it. |
| Tool-surface measure | A per-turn gauge of tool surface and selection accuracy exists (context-engineering P12). It observes but does not yet enforce an envelope. |
| Economy envelopes | Not yet declared per coworker job. |
| Roll before compaction | Coordinating agents roll by instruction, which this standard says is not a control. Harness enforcement is designed, not delivered. |
| Coordinator span and depth | Designed against the existing delegation and session records, counting from authoritative claims and ordered grants. Not delivered. |
| Split trigger | Not yet implemented. The staffing, position and job-profile owners that would receive it already exist. |

No DPF component claims any CEDC profile at this draft.

## Annex B (informative): open questions

1. What default span and depth suit each model class, and how quickly should they adapt to
   measures?
2. Should the context budget be expressed as a share of the window, an absolute token figure, or
   both, given that recall degrades before the window is full?
3. How should an envelope treat a session whose model is switched partway through an outcome by
   provider fallback?
4. What observation window and minimum sample make a split proposal trustworthy without delaying
   relief for an overloaded job?

## Annex C (informative): shift rotation rationale

This annex explains why §9 rolls a session at a planned boundary instead of letting it compact. It
adds no requirement. Where it appears to differ from §9 or §10, those clauses govern.

### C.1 The two options

When a session approaches its context limit, there are two ways to continue the work:

- **Endless session, reactive compaction.** The session runs until the harness or provider
  summarizes, truncates or drops earlier context so that it can continue.
- **Planned shift rotation.** The session is closed at a declared boundary, a curated and verified
  handoff is recorded, and a fresh session starts from a packet and re-reads the live system.

Organizations that operate around the clock already know the answer in human form. An operations
center does not keep one operator awake for three days and ask them to write themselves a note
whenever their memory starts to slip. It rotates shifts. CEDC applies the same practice to AI
coworkers.

### C.2 Why compaction alone falls short

1. **It fires late.** Compaction happens near the window limit, after the session has re-read a
   large context on every turn for a long time.
2. **Recall degrades before the window is full.** Published long-context evaluations show that
   models use information less reliably as input grows, and least reliably when it sits in the
   middle of a long context. Constraints stated early and not repeated are the first to fade.
3. **The summary is written by the degraded session.** What the session had already stopped
   attending to is the most likely to be dropped, and nothing records what was lost.
4. **The summary cannot be verified.** It is prose. It carries no record identities or revisions,
   so a later turn cannot tell a stale sentence from current truth.
5. **It preserves stale beliefs.** Whatever the session believed about its tools, role, policy and
   ownership survives into the summary, even if the live system has changed.

### C.3 Cache economics

Provider prompt caches bill a re-read prefix at a discount. They make long sessions affordable,
but not free. The figures below are illustrative multiples of the base input-token price, chosen
to match the structure most providers publish. Actual prices and cache lifetimes differ by
provider, model, tier and retention option, and an implementation reads them from current provider
evidence (§10), never from this annex.

| Component | Illustrative price | Paid when |
|---|---|---|
| Cache read | 0.1 x base input per cached token | Every turn while the prefix is warm |
| Cache write | 1.25 x base input per written token | When a prefix is first cached, or re-cached after it changes or expires |

**A large cached prefix is still expensive.** Cache-read cost grows in step with the prefix:

| Cached prefix per turn | Cache-read cost per turn (base-input equivalents) | Relative to 100K |
|---|---|---|
| 100,000 tokens | 10,000 | 1x |
| 400,000 tokens | 40,000 | 4x |
| 500,000 tokens | 50,000 | 5x |

A session carrying 400K to 500K cached tokens pays roughly four to five times as much per turn as
one carrying 100K, on every turn, while its recall is worse. The discount lowers the slope. It
does not remove it.

**Compaction pays the cost of a rotation without its benefits.** Compaction rewrites the prefix,
so the next turn misses the cache and pays one cache write on the shorter prefix. Later turns are
cheaper. A fresh session has the same cost profile, but its prefix is a curated, verified packet
rather than an unverified summary.

**Cache expiry is a free rotation boundary.** When a session sits idle longer than the provider's
cache lifetime, its next turn rewrites the whole accumulated prefix at the cache-write price:

| First turn after an idle gap longer than the cache lifetime | Illustrative cost (base-input equivalents) |
|---|---|
| Resume the old 500K-token session | 500,000 x 1.25 = 625,000 |
| Roll to a fresh session from a 20K-token packet | 20,000 x 1.25 = 25,000 |

Once the cache is cold, staying in the old session has no economic advantage left. The cold write
is paid either way, and paying it on a small, current packet is far cheaper than paying it on
stale history. Expiry is therefore a moment at which rolling costs nothing extra and restores full
fidelity. Cache lifetimes vary and change, so an unknown lifetime is treated as unknown (§10). An
implementation holds rather than guessing whether the cache is still warm.

### C.4 The shift change

A good shift change has two halves, and a CEDC roll has the same two.

**A curated, verified handoff.** The outgoing session hands over a short, deliberate packet rather
than a replay of everything that happened (§9 step 4):

- active commitments, with their owners and next due events
- exact record identities and revisions the work depends on, so that the successor can check they
  are still current
- unresolved effects: anything dispatched whose outcome is uncertain, held for reconciliation and
  never replayed
- the next bounded action

The handoff is committed so that the outgoing session can no longer decide or dispatch before the
successor claims it. There is never a moment with two holders of the same work.

**Fresh re-grounding against the living system.** An incoming operator does not rely on the
briefing alone. They walk the floor and read the boards. A fresh session likewise re-reads, at its
start, the current state rather than any summary of it:

- the current work graph: open items, owners, holds and blockers
- the live governing decisions and permission bindings, in their owning scopes
- the coworker's current job profile and qualification
- the tools actually admitted now, including read-only tools added or upgraded since the previous
  session started
- current capacity and cache telemetry

This is the half that compaction can never provide. A compacted session keeps the tools, policy
and beliefs it started with. A fresh session picks up whatever improved or changed while the
previous one ran. Rotation is how a long-lived role benefits from a living system.

The previous session's transcript is archived and remains searchable. It is not deleted, and it
is not revived as working state (§9 step 3). Late reports for the previous session are forwarded
unchanged to the new holder.

### C.5 Delegated workers start fresh

Rotation matters most for coordinators, whose roles are long-lived and whose open sets never close
(§8.2). Workers (§8.1) follow a simpler pattern. Each delegated task, such as a bounded coding,
review or research task, starts from a fresh context with no accumulated history, receives a
bounded packet, completes one outcome, reports it and ends. Its whole context budget goes to that
outcome. It cannot inherit the coordinator's stale beliefs, because it never sees the
coordinator's session. The coordinator's context grows by the worker's result, not by the worker's
working.

### C.6 Comparison

| Dimension | Endless session, reactive compaction | Planned shift rotation |
|---|---|---|
| When it happens | Near the window limit, after recall has degraded | At a declared boundary below the limit, or when the cache expires |
| Cost per turn beforehand | Grows with the cached prefix (4x to 5x at 400K to 500K against 100K) | Bounded by the roll rule |
| Cost of the event | One cache write on an unverified summary | One cache write on a small packet, in effect free at cache expiry |
| Resume after an idle gap | Rewrites the whole stale history | Rewrites only the fresh packet |
| What carries forward | An unverifiable summary written by a degraded session | Commitments, exact revisions, unresolved effects and the next action, through a committed handoff |
| Truth afterwards | Stale beliefs about tools, policy, role and ownership survive | Re-read from the live work graph, decisions, job profile, tools and telemetry |
| Loss accounting | Silent | Explicit in the handoff packet, and measured as rework after roll (§12) |
| Unknown telemetry | Ignored; compaction fires regardless | Held; nothing is guessed |

An implementation's roll rule can be read as one advisory decision with four outcomes, evaluated in
order, first match wins:

1. **Hold on unknown telemetry** when a required measurement, the provider's cache lifetime or the
   time of the last provider call is unknown or contradictory, or when a roll is due but the
   handoff packet cannot be built from current records.
2. **Roll before compaction** when any session bound reaches the roll threshold. This outranks a
   cold cache, because compaction is lossy.
3. **Roll on cold cache** when the session has been idle at least as long as the actual cache
   lifetime.
4. **Continue** otherwise.

The decision is advice to the harness. It grants nothing. The roll itself follows §9.

### C.7 Limits of this annex

The prices in C.3 are illustrative, not any provider's current rates. The degree of recall
degradation for a given model and task is an empirical question for the §12 measures. Rolling
reduces handoff loss but does not remove it, which is why rework after roll is measured.

Informative sources: N. F. Liu et al., *Lost in the Middle: How Language Models Use Long
Contexts*, Transactions of the Association for Computational Linguistics, 2024; Chroma Research,
*Context Rot: How Increasing Input Tokens Impacts LLM Performance*, 2025; and the current
prompt-caching documentation of the provider in use.

## Revision history

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-02 | First working draft. |
| 0.1 | 2026-12-13 | Added Annex C (informative): shift rotation rationale. No normative change. |
