# Gated Permissions Process (GPP)

**Status:** working draft 0.20 · **Date:** 2026-10-31 · **Epic:** EP-B932453F · **Backlog:** BI-2C3B3AC9
**Placement decision:** DI-5E0B3CA09D27 (WWMD, high confidence). GPP is the fourth member of the
[standards family](agent-standards-family.md) and owns the binding semantic only.

**Build review implementation:** an incomplete reviewer panel leaves its gate
closed without rejecting the document or requesting a new human approval.
Saved design and plan artifacts, completed semantic rounds and individual
reviewer evidence survive the execution wait. The browser presents that wait as
an incomplete review; recovery retains the existing authority boundaries. See
the [MCP recovery contract](mcp-tool-authorization-runbook.md).

## Abstract

The Gated Permissions Process (`GPP`) is a modeling standard for governing which tools an AI
agent may reach, and under whose decision. It defines one modelled unit, the **Gated
Permission**. A Gated Permission binds a decision gate in a named owning authority scope to a
bounded set of tool capabilities, for a specific stage of a specific work shape, with stated
evidence, validity and stop conditions.

GPP exists because neither of the two common ways to govern agent tool use holds up:

- **Per-call approval** asks a person to approve every tool call. People stop reading. One
  vendor reports that users approve 93–97% of prompts and catch a disguised dangerous command
  13.6% of the time (see the [market brief](agent-governance-market-landscape-2026.md#2-evidence-that-per-call-approval-fails)).
- **Blanket approval** ("YOLO" or skip-permission modes) approves nothing because it approves
  everything. The agent's standing credentials become its authority, and the 2024–2026 incident
  record shows what follows
  ([market brief §3](agent-governance-market-landscape-2026.md#3-incident-record-20242026)).

GPP moves the human or governed decision to the place where it carries information: **the
decision that admits a class of tool use for a bounded piece of work**. One decision, made by
the right authority and recorded, authorizes many deterministic tool calls inside a declared
envelope. Calls outside the envelope do not reach a human prompt. They are unreachable.

GPP does not enforce anything at runtime. [`TAK`](trusted-ai-kernel.md) enforces.
[`GAID`](GAID.md) identifies the actor and binds the receipt.
[`TAK-JSI`](job-specific-intelligence.md) qualifies the actor. GPP supplies the model that tells
each of them what the governed envelope is, and lets an assessor check that the model is
complete, consistent and actually enforced.

## 1. Scope

This standard specifies:

- the Gated Permission binding and its required elements
- how bindings attach to work shapes, shape stages and Workrooms
- how a binding names its owning decision scope and gate
- a shared capability vocabulary that resolves to enforceable tool grants
- capability co-occurrence constraints
- reuse, expiry and revocation of a gate decision across the tool calls it admits
- completeness and consistency checks over a set of bindings
- evidence and efficacy measures for a GPP implementation
- an informative textual notation and a SysML v2 mapping

It applies to:

- AI coworkers inside a platform
- external coding agents and other clients reaching the platform through MCP or another tool
  protocol
- human-plus-agent Workrooms, finite or standing
- any work shape that can reach a side-effecting tool

It does not:

- define runtime mediation, effective-permission intersection, proposal mode or the default
  safety rule; `TAK` §7.2, §8.4 and §7.12.1 own those
- define agent identity, operating profiles or receipts; `GAID` owns those
- define job qualification; `TAK-JSI` owns that
- define the doctrine inside a decision scope (WWMD, WWWD, WSID or another implementation's
  equivalent); the scope owner owns its doctrine, and the working-draft
  [`DADS`](distributed-agentic-decisioning-system.md) specifies how scoped doctrine is registered,
  kept current and attached to stages
- prescribe a policy engine, a scoring algorithm or a model vendor
- claim that a complete model makes an agent safe; a model is evidence of intent, and
  enforcement evidence is separate (§11)

## 2. Conformance

An implementation conforms only if it satisfies every `MUST` for its claimed profile.

| Profile | Meaning |
|---|---|
| `GPP-Modeled` | Every work shape that can reach a consequential tool declares Gated Permissions for each stage. Every capability token resolves to enforceable grants. The completeness and consistency checks in §10 pass. No claim of runtime enforcement is implied. |
| `GPP-Enforced` | The runtime refuses to make a consequential tool reachable unless a satisfied, current binding covers it. Enforcement mode (enforced, shadow, off) is recorded per binding and is observable. Requires a `TAK` profile that implements §7.2 and §8.4. |
| `GPP-Evidenced` | The implementation publishes the §11 measures with denominators, evaluation period and environment, and links each published claim to its source records. |

An implementation:

- `MUST` declare the supported GPP version and the highest profile claimed
- `MUST NOT` claim `GPP-Enforced` for a binding whose gate runs in shadow or advisory mode
- `MUST NOT` claim `GPP-Evidenced` from a model, a design or a test fixture alone

### 2.1 Versioning

A binding `MUST` carry a version. A change to its scope, gate, capability set, subject scope,
validity or stop conditions is a material change and `MUST` produce a new version. A gate
decision recorded against an earlier version `MUST NOT` authorize calls under a later one
(§9.3).

#### 2.1.1 Binding revision versus shape version

Work shapes are often pinned by the work that uses them: a Workroom may claim an exact shape
version. If every binding change forced a new shape version, tightening a binding would unbind
live work, and implementers would have a reason to avoid tightening. To prevent that:

- A binding's version `MUST` be tracked separately from the version of the work shape it
  attaches to.
- A revision that only **narrows** a binding — removes a capability, shrinks the subject scope,
  shortens validity, or adds a stop condition or precondition — `MAY` apply to work pinned to the
  existing shape version, and `MUST` take effect at the next reach (§9.3).
- A revision that **makes explicit** a capability already reachable under the binding's current
  effective envelope `MAY` apply without a shape version change. It `MUST` be recorded with its
  date and author, and C-6 reach reconciliation (§10) `MUST` confirm that the declaration did not
  widen reach.
- A revision that **widens** the effective envelope `MUST` produce a new binding version, and
  `MUST NOT` authorize calls for work admitted under an earlier version until that work's gate is
  resolved again for the new version.

## 3. References

### 3.1 Normative references

- [Trusted AI Kernel (`TAK`)](trusted-ai-kernel.md): §7.2 effective permission, §7.12.1 autonomy bounded by gate coverage, §7.13 principle-directed decision contract, §8.1 tool definitions, §8.4 default safety rule, §8.11 governed activity shapes
- [Global AI Agent Identification and Governance (`GAID`)](GAID.md): §10 receipts, §10.2.1 principle-directed execution binding
- [Job-Specific Intelligence (`TAK-JSI`)](job-specific-intelligence.md): §8.4 qualification of principle-directed work, §14 qualification and earned autonomy

### 3.2 Informative references

- [Market and thought-leadership landscape (2026)](agent-governance-market-landscape-2026.md)
- [External standards alignment](agent-standards-external-alignment.md)
- [Work shapes and the decision gate](work-shapes-and-the-decision-gate.md)
- [Principle-directed composition design](../superpowers/specs/2026-09-27-principle-directed-agent-composition-design.md)
- OMG SysML v2 / KerML, DMN 1.5, BPMN 2.0.2, CMMN 1.1; W3C PROV-O
- OWASP LLM06:2025 *Excessive Agency*; OWASP Top 10 for Agentic Applications 2026
- Meta, *Agents Rule of Two*; Simon Willison, *The lethal trifecta*
- EU AI Act Article 14 (human oversight)

### 3.3 Reuse rule

When a requirement already lives in TAK, GAID or TAK-JSI, GPP references it and does not restate
it. A GPP clause that appears to duplicate one of them is a defect in GPP.

## 4. Terms and definitions

| Term | Definition |
|---|---|
| Decision scope | The authority domain that owns a class of judgment. DPF binds three: **WWMD** (platform direction), **WWWD** (the organization's business choices), **WSID** (profession and craft judgment). Other implementations name their own. |
| Gate | A decision point inside a scope that resolves to `admit`, `refuse`, `hold` (missing evidence) or `escalate` (missing authority). A gate can be resolved by doctrine, by an accountable human, or by both. |
| Capability | A named class of tool use, such as `read`, `write-source`, `outward-publish` or `money-out`. A capability resolves to one or more enforceable tool grants. |
| Work shape | A versioned definition of governed work: triggers, stages, advance conditions, stop conditions, review point and evidence (TAK §8.11). |
| Stage | One step of a work shape with an accountable principal and an advance condition. |
| Gated Permission | The binding of a gate to a capability set for a shape stage (§7). |
| Envelope | The union of capabilities admitted by the satisfied Gated Permissions currently in force for an actor in a Workroom. |
| Gate decision | The recorded result of resolving a gate, with its scope, version, evidence and validity. |
| Reach | Whether a tool is offered to and executable by an actor. A tool outside the envelope is unreachable, not merely prompted. |

## 5. Core principle

**Authority is decided once per class of work, by the scope that owns it, and enforced on
every call.**

Three consequences follow:

1. **Approve the decision, not the keystroke.** A person or governed resolver decides whether a
   class of tool use is admissible for this work, and the runtime enforces that decision
   deterministically on each call. People supervise where they are effective. The market brief
   records users rejecting 39% of plans while approving 97% of prompts.
2. **Unreachable beats prompted.** A tool that no satisfied binding admits is not offered. It is
   never presented for approval, so it can never be approved by fatigue.
3. **Every consequential reach traces to a named authority.** For any consequential tool call
   the platform can answer *which gate admitted this class of action, in which scope, decided by
   whom, on what evidence, valid until when*. That answer is GPP's audit object.

## 6. Relationship to the family

| Standard | Question it answers | What GPP takes from it | What GPP gives it |
|---|---|---|---|
| `GAID` | Who is acting, under which operating profile? | The actor and profile a binding applies to; the receipt that records each admitted call | The binding reference to place in the receipt |
| `TAK-JSI` | Is this profile qualified for this job? | A qualification precondition a binding may require (§7, element 8) | The tool classes a job's work shapes actually reach, so assessment targets the real envelope |
| `TAK` | May this actor act now? | Runtime enforcement: effective-permission intersection, consequence classes, proposal mode, gate coverage | The envelope that the route/workflow/context term of TAK §7.2 intersects |
| [`DADS`](distributed-agentic-decisioning-system.md) decision scopes (WWMD/WWWD/WSID in DPF) | What does the owning scope's doctrine say about this choice? | The gate's resolver and doctrine | The specific classes of action each scope must rule on |

Composition order for one governed action:

1. `GAID` identifies the actor and profile.
2. `GPP` resolves the envelope for the actor's Workroom and stage, which is the set of satisfied
   Gated Permissions.
3. `TAK-JSI` confirms any qualification a binding requires.
4. `TAK` intersects principal authority, agent grants, the GPP envelope and data constraints,
   then mediates the call.
5. `GAID` records the receipt, including the binding reference and gate-decision reference.

No member widens another. An envelope never adds a grant the agent or principal lacks. It can
only narrow TAK's intersection.

## 7. The Gated Permission binding

A Gated Permission `MUST` declare the following elements.

| # | Element | Requirement |
|---|---|---|
| 1 | Identity and version | A stable identifier and version (§2.1). |
| 2 | Attachment | The work shape key and version, and the stage key, it applies to. A binding `MUST` attach to a stage, not only to a whole shape, when any stage of that shape reaches a consequential capability. |
| 3 | Owning scope | Exactly one decision scope that owns the admissibility judgment. Cross-scope material is advisory until the owning scope adopts it. |
| 4 | Gate | The gate within that scope and its resolution mode: `doctrine` (resolved by recorded principles under the scope's resolver), `accountable-human` (a named role decides), or `doctrine-then-human` (doctrine resolves; uncertainty or authority gaps escalate). |
| 5 | Capability set | The capabilities admitted, drawn from the shared vocabulary (§7.1). |
| 6 | Subject scope | What the admitted calls may act on (record set, repository, account, customer, external destination), as narrow as the work allows. |
| 7 | Validity | When the decision expires: a duration, a stage exit, a count of effects, or a combination. |
| 8 | Preconditions | Evidence that must exist before the gate resolves (for example a reproduction, a review receipt or a data classification), and any `TAK-JSI` qualification the actor must hold. |
| 9 | Escalation path | The accountable role that receives `hold` or `escalate` outcomes, and the disposition while waiting. |
| 10 | Stop conditions | What revokes the binding before expiry, such as a stage regression, a revoked grant, an incident, or evidence decay. |
| 11 | Enforcement mode | `enforced`, `shadow` or `off`, recorded with the binding and observable at runtime. |

A binding `MUST NOT` admit a capability for a stage whose accountable principal lacks the
authority to own that capability's consequence. Unresolved ownership is a `hold`, never an
`admit`.

### 7.1 Capability vocabulary

The capability vocabulary is the contract between modeled bindings and enforceable grants.

- Every capability token `MUST` resolve to a non-empty set of enforceable tool grants in the
  implementation's grant catalog.
- A token that resolves to nothing is a **dangling capability**. It `MUST` fail the §10
  consistency check. A dangling token fails safe at runtime (it admits nothing), but in the model
  it reads as authority that is in force when it is not.
- Capabilities `SHOULD` be classed by consequence, reusing the TAK §8.1 consequence classes, so
  that a binding's risk is legible without reading every tool.

**Minimum capability classes** (informative names; implementations may refine them):

| Class | Example tools | Consequence |
|---|---|---|
| `read` | search, list, get | none |
| `write-internal` | update a backlog item, record evidence | internal state |
| `write-source` | edit or commit source in a governed worktree | internal state, reversible |
| `worktree-provision` | plan a room's worktree, claim the paths it will edit | internal state, reversible |
| `authority` | grant, revoke, change identity or approval | authority |
| `outward` | send a message, publish, post | outward |
| `irreversible` | delete, transfer money, deploy to production | irreversible |

### 7.2 Gate resolution semantics

- A gate `MUST` resolve to exactly one of `admit`, `refuse`, `hold` or `escalate`.
- Hard constraints in the owning scope `MUST` be applied before any preference ranking
  (TAK §7.13). A preference score cannot turn a `refuse` into an `admit`.
- Missing evidence `MUST` yield `hold`. Where the owning scope is known but the required
  decision authority is missing, the gate `MUST` yield `escalate` through the binding's escalation
  path. If ownership itself is unresolved, §7's `hold` applies until ownership is established;
  routing an ownership question does not admit the action. Neither outcome overrides a TAK
  grant denial or defaults to `admit`.
- An `admit` `MUST` be recorded with the binding version, the scope, the resolver (doctrine
  reference and/or human principal), the evidence references and the validity.

### 7.3 The pairing at a glance

Every consequential tool call has two independent questions behind it. One is on the decision side:
*has the authority that owns this class of action decided it may happen?* The other is on the
permission side: *is this tool inside the envelope this actor may reach, for this stage of this
work?* GPP binds the two, and `TAK` enforces both on every call. Neither side can stand in for the
other. A high decision score does not make a tool reachable, and holding a grant does not answer who
decided.

```mermaid
flowchart TB
    req["An agent reaches for a tool<br/>coworker or external agent, identified by GAID"]

    subgraph decision["Decision side: who may decide"]
        scope{"Owning scope of<br/>this stage's gate"}
        wwmd["WWMD<br/>platform doctrine<br/>principle_decide"]
        wwwd["WWWD<br/>organization stance<br/>evaluate_org_business_decision"]
        wsid["WSID<br/>profession craft<br/>evaluate_profession_decision"]
        score["Hard constraints filter options,<br/>then preferences score what remains"]
        verdict{"Gate resolution"}
    end

    subgraph permission["Permission side: what may run"]
        stage["Work-shape stage<br/>declares its capability set"]
        intersect["Agent grants<br/>∩ acting user's capability<br/>∩ room and stage capability set<br/>∩ token scope"]
        envelope["Envelope:<br/>tools reachable now"]
    end

    req --> scope
    scope --> wwmd
    scope --> wwwd
    scope --> wsid
    wwmd --> score
    wwwd --> score
    wsid --> score
    score --> verdict
    req --> stage --> intersect --> envelope

    verdict -->|admit| bound["Gated Permission satisfied<br/>versioned decision, validity window"]
    verdict -->|hold: evidence missing| hold["Collect the missing evidence"]
    verdict -->|escalate: authority missing| esc["Accountable human rules"]
    verdict -->|refuse| refused["Recorded refusal"]
    esc -->|rules admit| bound

    bound --> tak{"TAK mediates the call"}
    envelope --> tak
    tak -->|admitted and in envelope| run["Execute"]
    tak -->|outside the envelope| unreachable["Unreachable:<br/>never offered, never prompted"]
    run --> receipt["GAID receipt cites the<br/>binding version and gate decision"]
```

How to read it:

- **The left side runs once per class of work, not once per call.** An `admit` stays valid for the
  binding's validity window (§9.1). Later calls inside the envelope reuse it, so nobody is asked
  again for each keystroke.
- **The right side runs on every call**, and it can only narrow. Each term of the intersection is
  owned by `TAK` §7.2; the room and stage term is what GPP models.
- **The two sides meet only at `TAK`.** A tool runs only when a current decision admits its class
  *and* the tool is in the envelope. Anything outside the envelope never reaches a human prompt.
- **The scoring stays inside its scope.** WWMD, WWWD and WSID are consulted according to which scope
  owns the gate, and their scores are never averaged into one number across scopes (§7.2,
  TAK §7.13). In DPF, a consequential call inside a Workroom also passes the WWWD × WSID alignment
  gate, where the most restrictive verdict wins (Annex A).

The diagram is the GPP model. Annex A says which parts of it DPF enforces today, and Annex C walks
through it for Build Studio.

## 8. Capability co-occurrence

A single envelope can combine capabilities that are each safe alone and dangerous together. GPP
adopts the *Agents Rule of Two* as a model-level constraint.

- An implementation `MUST` tag each capability with whether it introduces **untrusted input**,
  **sensitive access** or **state change / outward communication**.
- An envelope that combines all three for one actor in one session `MUST` require an actual
  accountable-human decision admitting that combination as a distinct, reviewable class. The
  decision `MUST` name the accountable principal and cover the binding version, subject scope
  and validity. Doctrine may inform it; a `doctrine-then-human` mode label without an actual
  human decision does not satisfy this requirement.
- An implementation `SHOULD` report every envelope that reaches the full combination, per actor.

This is a decision for a bounded class of work, not a fresh prompt for every call within the
approved envelope. Other capability combinations retain their declared resolution modes.
Validator-only admission is not specified by this revision: a future profile would need to define
validator identity, independence, authority and evidence before claiming that alternative. A
validator result alone `MUST NOT` be treated as the human decision required here. No runtime
binding is promoted by this draft clarification.

This constraint governs the model. Data-flow techniques such as capability-tagged values
(CaMeL-style) remain runtime controls under `TAK` and are complementary.

## 9. Bindings over time

### 9.1 Decide once, act within

A satisfied binding authorizes every call inside its capability set, subject scope and validity
without a further human prompt. This is the mechanism that removes approval fatigue without
removing authority. The decision is made at the granularity a person can judge, and enforcement
is per call.

### 9.2 Phase boundaries

A human checkpoint belongs at a stage boundary where a decision can change the outcome, not on
calls the decision has already admitted. An implementation `SHOULD NOT` re-prompt for calls a
current binding admits. A prompt that cannot change the decision is a rubber stamp and trains
inattention.

### 9.3 Expiry, revocation and material change

- A gate decision `MUST` stop authorizing when its validity ends, when a stop condition fires, or
  when the binding version changes.
- A change in the actor's operating profile that the applicable `TAK-JSI` rules treat as material
  `MUST` re-evaluate any binding that requires qualification.
- Revocation `MUST` take effect at the next tool reach. It `MUST NOT` wait for the envelope to be
  recomputed on some later schedule.

### 9.4 Narrowing only

A Workroom's posture, a proactivity setting or an autonomy level can narrow an envelope. None can
widen it (TAK §8.11.2). Raising autonomy changes how often a gated class proceeds without a
person. It does not admit a new class.

## 10. Completeness and consistency

A conforming `GPP-Modeled` implementation `MUST` be able to run the following checks over its
bindings and report every violation:

| Check | Fails when |
|---|---|
| C-1 Stage coverage | A stage of a shape can reach a consequential capability and no binding attached to that stage admits it |
| C-2 Vocabulary resolution | A capability token resolves to no enforceable grant (dangling) |
| C-3 Scope ownership | A binding names no owning scope, or more than one |
| C-4 Accountable authority | A binding's accountable principal cannot own the capability's consequence |
| C-5 Co-occurrence | An envelope combines untrusted input, sensitive access and state change without the §8 gate mode |
| C-6 Reach reconciliation | A tool reachable at runtime for an actor in a stage is not admitted by any binding (the model under-describes reality) |
| C-7 Mode honesty | A binding is presented as enforced while its gate runs in shadow or off |
| C-8 Transition path uniqueness | Two runtime paths perform the same stage transition while enforcing different gate sets. Every path that advances work from stage *A* to stage *B* `MUST` enforce the gate set the model declares for that transition. |
| C-9 Unmediated reach | A side-effecting tool can be reached by a code path that does not pass the reference monitor. Existing paths sit on a shrink-only list, and a new path fails the check. |

C-6 is the most important check. A model that the runtime does not match is documentation, not
governance. C-8 is its counterpart for transitions: a gate that one code path enforces and another
path skips is not a gate.

## 11. Evidence and efficacy measures

A `GPP-Evidenced` implementation `MUST` publish, for a stated period and environment, with
numerator and denominator:

| Measure | Question |
|---|---|
| M-1 Gate coverage | Of consequential tools reachable by each actor, what share is admitted only through a binding? (Reuses TAK §8.4.2, scoped per actor) |
| M-2 Human decisions per effect | How many human decisions were needed per consequential effect executed? Falling M-2 with stable M-5 is the approval-fatigue outcome GPP targets. |
| M-3 Resolution mix | Of gate resolutions, what share were doctrine-only, human, held or escalated? |
| M-4 Refusals before effect | How many consequential reaches were refused before any effect, and for which reason codes? |
| M-5 Unauthorized or unintended effects | How many consequential effects later proved unauthorized or unintended? |
| M-6 Shadow divergence | For bindings in shadow mode, how often would enforcement have refused a call that proceeded? |
| M-7 Decision outcome linkage | What share of admitted decisions have a recorded observed outcome? |

Measures `MUST` be computed from execution and decision records, not from configuration. A
published measure `MUST` state what it omits.

## 12. Notation

GPP does not require a particular notation. Two informative forms follow.

### 12.1 Textual form

```yaml
gatedPermission:
  id: gp.delivery-small.repair.write-source
  version: 1.0.0
  attach: { shape: delivery-small@1.0.0, stage: repair }
  scope: WWMD
  gate: { key: delivery-implementation, mode: doctrine-then-human }
  capabilities: [read, write-source]
  subject: { repository: platform, branch: "doc/*|fix/*|feat/*", worktree: governed }
  validity: { until: stage-exit, maxDuration: P7D }
  preconditions:
    evidence: [backlog-item-claimed, research-receipt]
    qualification: null
  escalation: { role: delivery-coordinator, whileWaiting: hold }
  stop: [grant-revoked, stage-regressed, pr-closed]
  enforcement: enforced
```

### 12.2 SysML v2 mapping

| GPP concept | SysML v2 / KerML construct |
|---|---|
| Work shape | `action def` with a `state def` for stages |
| Stage | `action` usage or `state` within the shape |
| Gate | `requirement def` with a `constraint` evaluated by a DMN decision |
| Capability set | `port def` / `interface` exposing tool items |
| Gated Permission | `allocation` of the capability interface to the stage, subject to the gate requirement |
| Owning scope | `part` representing the authority, linked by `satisfy` to the gate requirement |
| Evidence | `item` references; provenance via PROV-O |

The mapping is a modeling profile, not a claim of full SysML execution semantics. It composes the
existing [MBSE composition design](../superpowers/specs/2026-09-27-principle-directed-agent-composition-design.md).

### 12.3 The binding as a model

The same binding expressed as model elements. This is the view an MBSE tool, or a reviewer,
navigates, and it is the structure the §10 checks walk.

```mermaid
classDiagram
    class WorkShape {
        +key and version
        +triggers
        +stop conditions
        +review point
    }
    class Stage {
        +key
        +accountable principal
        +advance condition
    }
    class GatedPermission {
        +id and version
        +subject scope
        +validity
        +preconditions
        +stop conditions
        +enforcement mode
    }
    class Gate {
        +key
        +resolution mode
    }
    class AuthorityScope {
        +WWMD platform
        +WWWD organization
        +WSID profession
    }
    class CapabilitySet {
        +capability classes
    }
    class Tool {
        +name
        +consequence class
        +honouring grants
    }
    class Agent {
        +GAID identity
        +operating profile
    }
    class Qualification {
        +TAK-JSI status
    }
    class Receipt {
        +binding version
        +gate decision
        +effect
    }
    WorkShape "1" *-- "1..*" Stage : stages
    Stage "1" o-- "0..*" GatedPermission : attaches
    GatedPermission --> "1" Gate : resolved by
    Gate --> "1" AuthorityScope : owned by
    GatedPermission --> "1" CapabilitySet : admits
    CapabilitySet --> "1..*" Tool : resolves to, C-2
    Agent --> Stage : performs
    GatedPermission ..> Qualification : may require
    Tool ..> Receipt : each call leaves
    Receipt --> GatedPermission : cites
```

Each relationship maps to one completeness check:

| Relationship | Check |
|---|---|
| A stage that reaches a consequential capability has an attached binding | C-1 stage coverage |
| A capability set resolves to real tools | C-2 vocabulary resolution |
| A gate has exactly one owning scope | C-3 scope ownership |
| A stage's accountable principal can own the consequence | C-4 accountable authority |
| A receipt can be followed back to the binding and decision that admitted it | GPP-012 |
| Every tool actually reached is admitted by some binding | C-6 reach reconciliation |

### 12.4 From model to running system

A diagram that explains governance is not MBSE. In MBSE the model is precise enough to be
**interpreted and implemented** as the running workroom shape, and it stays **visible** both to the
people designing the work and to the people supervising it while it runs. This section makes that
requirement normative for `GPP-Modeled` and `GPP-Enforced`.

#### 12.4.1 The model is executable or verified

A conforming implementation:

- `MUST` hold its Gated Permission model in a machine-readable form. It uses typed elements for
  every §7 binding element and every §12.3 class, and identifiers that stay stable across versions.
- `MUST` either execute that model directly, so the declared shape *is* what the runtime runs, or
  verify the running configuration against it whenever either one changes. A model that exists only
  as prose or a picture does not satisfy `GPP-Modeled`.
- `MUST` declare, for each stage transition, the complete gate set that guards it: owning scope,
  resolver, whether it blocks or advises, and its mode. Every runtime path that performs that
  transition `MUST` enforce the same set (C-8).
- `MUST` map each model element to exactly one runtime artifact and publish that mapping, so an
  assessor can go from a clause to the code or configuration that realizes it.
- `SHOULD` derive participants, capability sets and gate bindings from the model, rather than
  configuring them separately and reconciling afterwards.

#### 12.4.2 The model is visible at design time and at runtime

| Requirement | What must be visible |
|---|---|
| V-1 Design view | The declared model, rendered without running any work: stages, transitions, each gate with its owning scope and mode, each stage's capability set, and accountable principals |
| V-2 Runtime view | For each live Workroom: the current stage, the bindings in force, a reference to the gate decision that satisfied each one, the effective envelope, and the enforcement mode of every gate |
| V-3 Shared identity | Every runtime node carries the identifier and version of the design element it instantiates, so a reviewer can move from a running room to its model element and back |
| V-4 Divergence | C-6 and C-8 findings appear in both views, as gaps attached to the elements they concern |

A view `MUST` be a projection of model and execution records. It `MUST NOT` infer a verdict the
records do not contain. A picture that disagrees with the ledger is worse than no picture, because
people act on the picture.

#### 12.4.3 DPF status

**Build Studio, Phase 5 (2026-10-31).** Its source is now the inert declared flow
`apps/web/lib/work-management/declared-flows/build-studio.gpp.json`, with the realization map,
writer inventory, element map and conformance tests alongside it. The generator emits
`generated/build-studio.flow.generated.ts` and an offline index. Neither enters the work-shape
registry or the runtime drive. Founder DI-119FB3749D46 ratifies the existing plan gate and
Option B, not a new executor, grant or approval policy. The declared cell is feature/medium
under the default playbook mode `off`; tests record all 16 cells and five rightsizing variants.

The following table is read from `PLAN_TO_BUILD_GATE_PROFILES` by
`planToBuildDivergences()` (base `ea62f5fb`). `blocking-soft` blocks the transition but reports
success to the caller; it has the same enforcement rank as `blocking`. `upstream` means
checked earlier; `not-evaluated-recorded` is a recorded skip, never an approval.

| Path | Readiness | Structural | Dependency | WWMD plan | Canonical caller checks absent |
|---|---|---|---|---|---|
| `advance-build-phase` | blocking | blocking | blocking | blocking | none |
| `advance-phase-route` | not-evaluated | blocking | not-evaluated | blocking | build owner |
| `perform-plan-to-build-transition` | blocking | blocking | blocking | autonomous-mode | build owner, Approve Start, canTransitionPhase |
| `save-phase-handoff` | not-evaluated | blocking-soft | not-evaluated | not-evaluated-recorded | build owner |

The fifth path, `build-on-plan-approval` (upstream readiness, no structural or WWMD gate), was retired
by BI-EB4BB4A0. The approved-plan run no longer moves the phase. `perform-plan-to-build-transition`
commits the phase write together with a `dispatch-build` Workroom effect, which the Workroom effect
worker runs once.

These are observed path differences, not new policy or proof that any alternate path is safe.
The remaining `save-phase-handoff` WWMD gap is BI-5D59A982; its broader path contract is
BI-BDB63485. A source scan pins 20 file/target groups (23 direct phase writes), including
entry/terminal, reset, repair and source-refresh paths; it cannot prove FROM phases or gate dominance.

The first real compile retains seven exact error findings: trigger/status entry (C-1/D-1,
BI-6854C1F4), the missing exact-action checkpoint for `recover_sandbox` (D-3, BI-F7BADDA2),
and ideate/review sandbox boundaries (C-7, BI-59900E8E). Their eligible-rule list can shrink
but cannot silently absorb new tool sets. No schema, resolver, ratification or unknown-host
error may be listed. C-5 remains **not evaluated**, and C-9 reach warnings remain visible.
The minimal schema compatibility repair accepts existing registered camelCase names; names
are not normalized and unresolved tools still fail compilation. Only one additional validator
source path was founder-authorized. The four registry/binding artifacts and enforcement source
remain byte-identical to the recorded current base as this delivery's publication evidence;
the historical migration fixture is retained. Permanent conformance checks guard this flow's
non-registration and absence of an active binding, without freezing unrelated registry changes.



| Requirement | DPF substrate | Mode |
|---|---|---|
| Executable model | Work shapes are declared models: `WorkShapeDefinition` (stages, accountable principals, `governed-decision{decisionScope}` advances, stop conditions, `grants`, stage `tools`, and stage `effort`, a routing tier that is not a binding element: BI-B3BBF9AD). The runtime reads the declared shape. One shape, `inquiry-response-watch@1.0.0`, is **document-compiled**: its source is the GPP shape document `apps/web/lib/work-management/shape-documents/inquiry-response-watch.gpp.json`, compiled by `pnpm --filter web build:gpp-shapes` into `generated/inquiry-response-watch.shape.generated.ts`, which `standing-operations-shapes.ts` registers in place of the hand-written literal. Its `send` advance carries the typed gate ratified in DI-BEEAF36D0244 (WWWD, enforced, blocking, accountable-human). Every other shape is **code-declared** in `work-shapes.ts`, `delivery-shapes.ts` and the other family files. Graph constructs (GPP Phase 3c, BI-8875C9DF): `CONSTRUCT_EXECUTABLE` (`packages/validators/src/gpp/executable-constructs.ts`) is the one switch read by both the compiler and the work-shape drive. **Parallel split/join** is executable since PR-3c-2: a shape that declares a `flow` with a split and its join runs one token per branch, one scheduled task per agent branch under the room's one lease, and the room view marks every current stage; `drive-parity-parallel.test.ts` proves the drive equal to the reference interpreter after every event. **Rework edges and refuse routes** are executable since PR-3c-3: an enforced, blocking gate that declares a refuse route (`onRefuse`, or the stage's single rework edge) holds its token for a verdict read off the stage's latest recorded decision; "Send back" routes it back (a bounded rework that starts a new iteration of the loop region, then the budget stop once the bound is spent) or to the declared stop, and `defer` holds it there (DI-0D9DFB0FC0EF); the stages left lose their permits through a revocation hook that has nothing to revoke until stage permits are minted. `drive-parity-rework.test.ts` proves it equal to the interpreter. **Stage deadlines** are executable since BI-086DC167 (implemented in PR-3c-4): the drive tick is the clock, and a token on a stage past its `afterDays` deadline never moves (the deadline is non-interrupting); the drive raises one notice per `<runKey>#<stageKey>#<iteration>`, tells the gate's escalation role (else the stage's accountable principal) through the room owner on the tick after it is committed, retries a send that failed and never repeats one that went out, and lists the stage in the attention inbox while it stays past its deadline. A graph room's marking is one **run** that crosses calendar boundaries: its key is the calendar cycle key of the day the run started, and a new run starts only after the previous one concluded, at most once per calendar day. So a deadline of any length, days included, comes due once, measured from the token's own entry. `drive-parity-deadline.test.ts` proves the deadline pass never changes the marking, as the interpreter's rule 8 says. **Sub-shapes** are executable since BI-086DC167 (implemented in PR-3c-5): a sub-shape runs its child as a separate, contained Workroom pinned to the declared `key@version`, created, completed and abandoned by the drive as system actor, with `child-completion` evidence advancing the parent and a child that stops any other way holding the parent with `sub_shape_stopped` (`drive-parity-sub-shape.test.ts`). A child is keyed by the parent's run, so a child still running across UTC midnight is neither abandoned nor created twice; only a concluded run's live children are abandoned when the next run starts. The compiler refuses a sub-shape that would widen its parent's grants or stage reach (D-9) or that does not resolve or forms a cycle (D-10). Every construct flag is on; setting one back to false is the kill switch: the compiler refuses new documents and a room whose shape uses it pauses with `construct_not_executable`. | **Implemented** for work shapes. The compiled shape is identical to the hand-written one under the legacy projection, and its binding diff is `unchanged` (GPP notation Phase 3b, PR-3b-6, BI-6DA17863). No runtime reader consumes the typed gate yet. Parallel split/join, rework/refuse, stage deadlines and sub-shapes are executable but no registered shape uses any of them yet; the first flow is the R2D reference room (BI-580A970A). Build Studio's flow is not yet one declared shape (Annex C). |
| Transition gate sets | Declared per shape stage (`advance`). Build Studio's plan → build gate sets are declared per path in `PLAN_TO_BUILD_GATE_PROFILES` (`apps/web/lib/build/plan-to-build-transition-core.ts`, re-exported by `plan-to-build-transition.ts`), and all five plan → build paths go through `transitionPlanToBuild` (GPP Phase 2 PR-F). Build Studio's other transitions are still spread across several modules (Annex C). | **Partial.** Plan → build: one transition function, gate sets declared but still unequal per path, so C-8 remains open (BI-45F9CB7A). Other Build Studio transitions: not yet declared. |
| V-1 Design view | The EA/SysML parity engine (`apps/web/lib/ea/reconcile-sysml-projections.ts`) re-derives projections of MCP tool authority, coworker authority, value streams, process models and work-pattern architecture from their sources | **Partial.** Bindings are not yet first-class elements in the projection. |
| V-2 Runtime view | `shape-projection.ts` renders a room's stages as a graph in `WorkroomShape.tsx`. Gate verdicts are read off receipts, never inferred. | **Partial.** Bindings in force, the envelope and gate modes are not yet shown. |
| V-3 Shared identity | Rooms pin `key@version` of their shape | **Partial.** Binding identifiers do not exist yet. |
| V-4 Divergence | Architecture-vs-execution drift in both directions, and participants derived from the architecture's participation matrix | **Not built.** Tracked as open items in EP-MBSE-WORKROOM-SPINE: BI-FA970AE2 (drift both ways), BI-A83D5FB8 (participants from the architecture), BI-580A970A (reference spine room), BI-B8B3FB70 (rooms at IT4IT value-stream stages). |

## 13. Hazards

| Unsafe control action | Prevention and detection |
|---|---|
| A binding admits more than the stage needs | Stage-level attachment (§7 element 2); subject scope; C-6 reach reconciliation |
| A dangling capability reads as authority in force | C-2 vocabulary resolution |
| A decision is reused after its basis changed | Versioned bindings; §9.3 expiry and revocation |
| An envelope silently assembles the lethal trifecta | §8 co-occurrence; C-5 |
| A shadow gate is reported as enforcement | Element 11; C-7; `GPP-Enforced` exclusion |
| Ownership is ambiguous, so the gate defaults to admit | §7.2 `escalate`; C-3, C-4 |
| A second code path advances the same transition with fewer gates | §12.4.1 declared gate set per transition; C-8 |
| A growing human queue drives operators back to blanket approval | M-2 and M-3 monitored; bindings sized so one decision covers a coherent class |

## 14. Security and privacy considerations

A binding names authorities, subjects and evidence. Binding records and gate decisions can
reveal organizational structure and sensitive subjects. They `MUST` be readable only by
principals entitled to the underlying work. A GPP model does not reduce the need for sandboxing,
egress control, credential isolation or data-flow controls. It determines what those controls
must permit.

## Qualification research narrows a stage binding

Initiative-readiness recovery can attach a signed `qualificationExperiment` to a scheduled Workroom-stage task. This is a refinement of the existing stage capability envelope, not a second authorization system. Runtime discovery and execution intersect the declared stage tools, the actor's grants, and the exact phase binding; a tool excluded by any layer is absent or refused.

The binding is one-start and fail-closed across task creation, scheduling, stage-mandate resolution, tool effects, Workroom evidence, and settlement. **Prepare** permits only the declared immutable readers, exact test/helper writes, and candidate evidence; it excludes test execution. After independent review of that candidate, **Verify** permits the exact test execution and terminal evidence, excludes all writes, and refuses `run_sandbox_tests(auto_fix: true)`. Neither phase authorizes production-byte changes or ordinary implementation.

The Workroom stores `issued → started → settled` with the token and binding digest. The scheduled TaskRun carries the same immutable phase binding. A stale, expired, widened, superseded, already-started, or cross-run binding is withheld. Positive Verify evidence must contain the exact binding digest, command, output digest, TaskRun, receipt ids, and ordered timestamps; other outcomes remain explicit and cannot satisfy readiness. The normal research writer remains independently governed and consumes only exact settled positive evidence.

The host-resource lease proves admission and process ownership, but not child
execution or output. Historical `workroom-host` rows are therefore audit-only:
they cannot settle qualification even when their lease, binding, command and
digests match. The machine-authenticated native Edge result path is the sole
trusted producer for terminal qualification evidence. It validates the exact
immutable action and phase binding before settlement and remains a closed
capability rather than a general remote shell. Failed, unauthorized, foreign,
expired, duplicate, sandbox-labelled or caller-authored results never
contribute evidence. Even a valid native Edge result does not itself satisfy
research; the normal governed research writer must still persist the research
receipt.

See [qualification research admission](../../apps/web/lib/backlog/initiative-readiness/qualification-research-admission.ts), [scheduled task runs](../../apps/web/lib/tak/scheduled-task-runs.ts), [stage mandate enforcement](../../apps/web/lib/work-management/room-stage-mandate.ts), and the [design](../superpowers/specs/2026-10-28-qualification-research-admission-design.md).

## Annex A (informative): DPF realization status

Assessed against repository source on 2026-09-30. Source presence is not runtime enforcement; the
mode column says which.

The portable toolkit's browser entry is `packages/validators/src/gpp/browser.ts`
(schemas, parsing, resolution, design rules and model transformations). Its Node
compiler entry, `packages/validators/src/gpp/compiler.ts`, adds the deterministic
digest and compile pipeline. DPF's `apps/web/lib/gpp/shape-language/dpf-toolkit.ts`
and `resolve-sources.ts` supply its existing policy and registry facts;
`apps/web/scripts/build-gpp-shapes.ts` retains the generated-file destinations.
Compilation and binding drafts grant no authority. Missing essential host facts
hold compilation; unevaluated capability and containment checks remain explicit
and do not qualify execution. A host-declared transition path is informational:
the compiler does not verify runtime mediation.

| GPP element | DPF substrate | Mode today |
|---|---|---|
| Build Studio declared model source (Phase 5) | `declared-flows/build-studio.gpp.json`, realization/writer/element maps and conformance tests under `apps/web/lib/work-management/`; `generated/build-studio.flow.generated.ts`. Default feature/medium cell, 80 recorded policy variants; exact current capabilities. | Compiled offline, excluded from the runtime registry/drive. Known findings retain severity. |
| Build Studio transition path inventory (Phase 5) | Five canonical plan profiles and computed caller/gate differences (§12.4.3); 20 file/target groups cover 23 direct phase writes on the recorded base. | Observed declarations, not proof of path equivalence or a C-8 repair. BI-5D59A982 remains open. |
| Work shapes and stages | `apps/web/lib/work-management/work-shapes.ts`, `delivery-shapes.ts` — 47 work shapes; each stage has an accountable principal and an advance that is a status change or a `governed-decision{decisionScope}` | Defined |
| Executable model source (GPP notation Phase 3b) | `inquiry-response-watch@1.0.0` is document-compiled: `apps/web/lib/work-management/shape-documents/inquiry-response-watch.gpp.json`, compiled by `apps/web/scripts/build-gpp-shapes.ts` (DRC, soundness and emit) into `generated/inquiry-response-watch.shape.generated.ts`. `check:gpp-shapes` and its vitest twin fail on a stale or hand-edited generated file. The other 46 current shapes and the 4 frozen prior versions are code-declared. The ratification table (`apps/web/lib/gpp/shape-language/gate-ratification.ts`) has one ratified scope, `outbound-customer-communication` (DI-BEEAF36D0244); the other scopes are proposed, so their shapes are not migrated. `migration-proof.test.ts` holds AC-NODISRUPT for the compiled shape: equal under the legacy projection, the typed gate the only added key, binding diff `unchanged`, registry order unchanged. PR-3b-R and PR-3b-6, BI-6DA17863. | **Document-compiled: one shape.** The typed gate is declared, not executed: the drive still advances on the recorded stage decision, as before. |
| Graph constructs in the drive (GPP Phase 3c) | The work-shape drive runs a shape that declares a graph construct on a marking (`packages/validators/src/workroom/marking.ts`, `drive-resolution-graph.ts`), gated by `CONSTRUCT_EXECUTABLE`. Parallel split/join is enabled (PR-3c-2): per-branch task ids fixed on each token, a per-token writeback latch, plural pending decisions, and the room view's several current stages. Rework edges and refuse routes are enabled (PR-3c-3): gate verdicts from recorded decisions, the "Send back" choice offered only where a refuse route is declared, iteration-scoped receipts in place of clearing, `gate_refused` and `refused_to_stop` conclusions, and the stage-permit revocation hook (`apps/web/lib/gpp/stage-permit-revocation.ts`). `drive-parity-parallel.test.ts` (four fixtures including the R2D four-branch fork) and `drive-parity-rework.test.ts` (seven fixtures including a rework inside a parallel branch) hold the drive equal to the reference interpreter; `drive-sequential-identity.test.ts` holds every sequential room byte-identical. Stage deadlines are enabled (implemented in PR-3c-4, on since BI-086DC167, when a graph marking became one run that crosses calendar boundaries): a non-interrupting notice per stage pass in `marking.deadlines` (`packages/validators/src/workroom-policy/drive-deadlines.ts`), sent after commit with retry (`apps/web/lib/queue/functions/workroom-drive-deadlines.ts`, `apps/web/lib/work-management/workroom-deadline-notice.ts`), a `workroom-drive-deadline` activity, and the overdue stage in the workroom-stall attention source; `drive-parity-deadline.test.ts` holds the deadline pass equal to the interpreter's rule 8. Sub-shapes are enabled (implemented in PR-3c-5, on since BI-086DC167, a child keyed by the parent's run so it survives midnight): the child-room lifecycle (`apps/web/lib/work-management/drive-child-rooms.ts`, `apps/web/lib/queue/functions/workroom-drive-children.ts`), `child-completion` evidence, the `awaiting_sub_shape` and `sub_shape_stopped` conclusions, a rebind refused while a child is live, and the D-9 and D-10 design rules; `drive-parity-sub-shape.test.ts` holds the drive equal to the interpreter's rule 9. BI-8875C9DF. | **All four graph constructs executable; no shape adopts any of them yet** (the R2D room, BI-580A970A, is the first flow). |
| Stage-level capability set (first slice) | `WorkShapeStage.tools` in `packages/validators/src/gpp/work-shape-contracts.ts`, re-exported by `work-shapes.ts` and read through `stageDeclaredTools` (`stage-briefing.ts`). Declared tools are pinned into each scheduled stage run by `scheduledToolsNeedingPin` (`apps/web/lib/tak/scheduled-task-runs.ts`). Parity test `apps/web/lib/work-management/stage-tool-parity.test.ts` asserts C-1 (GPP-001), C-2 (GPP-002) and the grant-held first condition of C-4. Stages that do not yet have the read tool they need are listed in the shrink-only `KNOWN_STAGE_TOOL_GAPS` (`stage-tool-gaps.ts`). BI-43C3E914, PR #5846, merge `a6557758ce41`. | **Declared and tested** for standing, coworker and orchestration stages. Pinning is used for scheduled runs. Delivery shapes are not yet covered. The declarations were added without shape version bumps, so §2.1.1 applies: C-6 must confirm they made existing reach explicit rather than widening it. |
| Read-only source inquiry | `source-inquiry@1.0.0` in `apps/web/lib/work-management/source-inquiry-shape.ts` declares named-version source readers on both inquiry stages and `tool:read` only. A source change requires reshaping to delivery before worktree provisioning. BI-D1FB8C4D. | Declared; live verification pending. |
| Shape-level capability set | Work-shape `grants` in the §7.1 vocabulary (`tool:read`, `tool:write-internal`, `tool:write-source`), resolved to enforceable grants by `WORK_SHAPE_CAPABILITY_GRANTS` in `roomGrantsFromWorkShape` (`room-turn-authority.ts`). The C-2 guard `apps/web/lib/work-management/work-shape-grants-resolve.test.ts` fails on any shape token that resolves to nothing, with a shrink-only list of the standing-shape tokens still dangling on 2026-10-01. Build Studio rooms admit their executing coworkers as contributors at attach and at resume (`build-studio-room-coworkers.ts`), so the room's participant term applies to them as members (BI-00588B51). | **Per shape, resolved and guarded** for the delivery shapes. Standing-shape tokens outside the vocabulary remain dangling until their owners resolve them; the guard stops new ones. |
| Owning scope | `Workroom.decisionScope` enum `wwmd \| wwwd \| wsid`; gate tools `principle_decide` (WWMD), `evaluate_org_business_decision` (WWWD), `evaluate_profession_decision` (WSID) | Defined; scope per room, not per binding |
| Envelope narrowing | `deriveRoomTurnAuthority` — agent grants ∩ user capability ∩ room grants; observers get the read baseline; room boundary `advise \| propose \| preauthorized` | Enforced |
| Effective permission (TAK) | `getAvailableTools` (discovery) and `governedExecuteTool` → `evaluateCoworkerAuthority` deny-ladder (identity, capability, grant, room, delegation, route, subject, integration, sensitivity, policy version, escalation) | Enforced on the governed path |
| Token scope for external agents | `requiredTokenScopeForTool` / `tokenAdmitsTool`; OAuth scopes map to granular grants; step-up challenge | Enforced |
| Tool consequence → collaboration shape | `collaborationShapeForTool` (outward → outward-review; irreversible → change-consequential) | Defined |
| Shape gate on consequential calls | `workroom-shape-governance-hook.ts` (BI-E0BFFF77) | **Shadow by default** (`DPF_WORKROOM_GATE_MODE`), audited as WorkroomActivity |
| WWWD × WSID alignment gate | `tak/alignment-tool-gate.ts`, `alignment-specialist-delegation.ts`; runs for every consequential tool inside a Workroom | Enforced (most-restrictive-wins) |
| Escalation gate | `govern/authority/escalation-gate.ts` — damaging → human; steered → automated | Enforced |
| Gate decision → exact-action authorization | `policy-authority-projector.ts`, `resolve-policy-action-authority.ts` — a sealed WWMD/WWWD/WSID judgment becomes a single-use, time-bound authorization | **11 tools only** (`PROJECTABLE_ACTIONS`) |
| Required-approver enforcement | `required-approvers.ts` computes who must approve | Not wired to an enforcement point (BI-F9ED8151) |
| Qualification precondition | `coordinator-eligibility.ts` | No JSI qualification table; returns not-applicable |
| Receipts | `ToolExecutionReceipt`, GAID actor envelope, mandatory receipt reservation for consequential calls | Enforced on the governed path |
| Critical-interaction map (Phase 1) | `apps/web/scripts/gpp-critical-interaction-map.ts` over `lib/gpp/critical-interaction-map.ts`. For every tool it shows: consequence class; grants and holders; alignment, escalation, projector, shape-gate and (since Phase 2) permit modes, taken from the runtime classifier, gate-mode resolver and binding table; and direct call sites. On 2026-10-01 it reported 436 tools: 246 side-effecting, 65 critical, 183 side-effecting with no consequence class, and 28 direct call sites (4 with a dynamic tool name). | On demand; not a CI gate |
| Consequence-classification ratchet (Phase 1) | `lib/gpp/consequence-classification-ratchet.test.ts` with the shrink-only `KNOWN_UNCLASSIFIED_SIDE_EFFECT_TOOLS` (183 entries) | **Enforced in CI** for new tools only. Existing gaps are listed, not fixed. |
| Unmediated-reach ratchet, C-9 (Phase 1) | `lib/gpp/unmediated-reach-ratchet.test.ts` with the per-file, shrink-only `KNOWN_UNMEDIATED_EXECUTE_SITES` (23 sites, 11 files since approval convergence PR-C). The same test pins the dynamic-name sites to zero | **Enforced in CI** for new paths only. Existing paths, including Build Studio's pipeline, are allowlisted, not routed. PR-H routed two of the four dynamic sites, `/ops/demand` actions and `screen_dispatch_action`, through the monitor. Approval convergence PR-C (BI-04E5A511) routed the other two, the proposal-approval paths: approving a legacy proposal, in the portal or through the superuser `execute-proposal` route, now runs convert-and-run (`lib/actions/proposal-convert-and-run.ts`) through the monitor, and a refusal leaves the proposal pending. No dynamic site is left, so none blocks a binding promotion. The `X-Ops-Token` shared-secret path on `execute-proposal` is removed (waiver W3). |
| Permit (Phase 2) | `GppPermit` and `GppPermitObservation` (`packages/db/prisma/schema/ai-coworker.prisma`); hand-declared bindings `tak-alignment-admit@1` and `human-checkpoint-admit@1` in `apps/web/lib/gpp/bindings.ts`; minting in `lib/gpp/permit-mint.ts`; verdicts in `lib/gpp/permit-verdict.ts`. When the alignment gate approves, or an approved human checkpoint admits, an outward, authority or irreversible call in `governedExecuteTool`, a single-use, 15-minute permit is minted. The monitor records one verdict per such call (`ungoverned`, `valid`, `absent`, `expired`, `revoked`, `exhausted`, `tool_not_in_capabilities`). It writes the verdict and the cited permit onto `ToolExecution.gppPermitVerdict` and `gppPermitRef`, and forwards the permit id to the handler. A direct `executeTool` call to such a tool records `unmediated`. MCP clients can replay a handle in `tools/call` `params._meta["com.opendigitalproductfactory/authorization-handle"]`. The permit stays a DB-backed row (DI-2DE3951FBB28). Since PR-D its handle is `gpp1.<permitId>.<keyId>.<mac>`: an HMAC-SHA256 over the canonical claims (`lib/gpp/permit-handle.ts`), and the claims bind `paramHash`, the SHA-256 of the exact call's canonical `{ tool, params }` (`lib/gpp/param-hash.ts`). Before the checks above, the monitor verifies the MAC (`mac_invalid` for an edited or invented row; `unsigned` when the install has no `DPF_GPP_PERMIT_SECRET`), the parameters (`param_mismatch` for a handle replayed with other arguments) and the lineage of the admitting decision (`lineage_missing`; `lineage_unsealed` when the `DecisionInteraction` is not sealed, or when the lineage is an `AuthorizationDecisionLog`, which is not hash-chained). It records the first failing check as the verdict and every check in the observation's `detail.checks`. The monitor returns the minted handle on `governance.permit`; the handler and the audit row get only the permit id. Since PR-G the MCP route returns that handle and its expiry on the `tools/call` result's `_meta["com.opendigitalproductfactory/authorization-handle"]`, a `permit_required` refusal's denial envelope also travels on `_meta["io.modelcontextprotocol/authorization"]`, and a permit's use is taken by one conditional update that is part of the verdict, so of two concurrent presentations of a single-use handle exactly one is `valid` and the other `exhausted`. The key has no fallback, to `AUTH_SECRET` or anything else, so an install without it records `unsigned`. Since BI-8541D491 every install path provisions it the way it provisions `DPF_GIT_WEBHOOK_SECRET`: compose passes it (and the optional `DPF_GPP_PERMIT_KEY_ID`) to the portal, the installers and setup scripts generate it, and a self-upgrade adds it to an install that lacks it (`scripts/promote.sh`, `scripts/installer/install-release-assets.mjs`). A value already set is never rotated; `scripts/installer/gpp-permit-secret-contract.test.mjs` guards every site. Since PR-E, enforcement is per binding (`lib/gpp/binding-enforcement.ts`, decided in `lib/gpp/permit-enforcement.ts`): a binding is enforced only when it has an entry in the checked-in `GPP_BINDING_ENFORCEMENT` table, and every other binding is on the shrink-only `KNOWN_SHADOW_BINDINGS` list. Under an enforced binding, an outward, authority or irreversible call without a valid permit from that binding is refused with `permit_required` (disposition `awaiting-input`), whose data carries the MCP extension draft's remediation hint (`handle_required`, `handle_invalid` or `handle_mismatch`, and the gate to pass); the refusal is audited and receipted like the other rejections, and the observation is recorded `enforced`. A call the binding cannot judge for a reason that is not the caller's runs as in shadow and records `enforcement_downgraded` with the reason: no permit key, unsealed lineage the ratifying decision did not accept, an infrastructure fault, or `DPF_GPP_ENFORCEMENT=shadow-all`. A forged, replayed, mismatched or expired permit is refused before any downgrade is considered. A direct `executeTool` call is never refused; instead a binding cannot be promoted while any of its tools has a direct site. BI-69415B68. | **Per binding; all shadow.** The enforcement table is empty, so no verdict changes a call's outcome, and mint, record and lineage-lookup failures are swallowed. Routine reads and ordinary writes are not observed. Forgery is detectable, not preventable, on installs where agents can read host secrets or write the database. |
| Transition path uniqueness, C-8 (Phase 2 PR-F) | `transitionPlanToBuild` and `PLAN_TO_BUILD_GATE_PROFILES` in `apps/web/lib/build/plan-to-build-transition-core.ts`, re-exported by `plan-to-build-transition.ts`. All five Build Studio plan → build paths call it: `advanceBuildPhase`, `POST /api/agent/build/advance-phase`, `performPlanToBuildTransition` (plan review and the pre-build resume), the `save_phase_handoff` auto-advance and the `dispatchBuildForApprovedPlan` fallback write. The function runs each path's declared steps in declared order and owns the phase write. Each path's gate set, order, modes and refusal form are unchanged and declared in its profile. The WWMD plan-advancement gate is blocking on the UI action and the admin route, follows the autonomous playbook mode on plan review and resume, is not evaluated but recorded (`gpp-c8-transition-gate-skipped`) on `save_phase_handoff`, and is not evaluated on the dispatch fallback. Approve Start (`lib/build/build-start-approval.ts`) is a caller check on the UI action, the admin route and `save_phase_handoff` (BI-BDB63485). Ship → complete: only `lib/build-flow-state.ts` calls the terminal transition, always behind `evaluateBuildCompletionPreconditions` (ship, forks terminal, deployed or upstream skipped); `lib/gpp/completion-path-ratchet.test.ts` holds it. Ship → review: only `lib/build/ship-source-refresh.ts` takes it, guarded on the row still being in ship, after a build that went behind main is rebased in its clone; it clears acceptance, verification and the stale source snapshot so review re-earns them on the published tree (BI-76BD65E6). `lib/gpp/direct-phase-writes-ratchet.test.ts` fails on any new write that can set `phase = "build"` outside that file, against the shrink-only `KNOWN_DIRECT_BUILD_PHASE_WRITES`. BI-45F9CB7A. | **Single path, gate sets unequal.** Visible and ratcheted, not yet uniform. Enforcing WWMD on `save_phase_handoff` is a separate decision on the shadow counts. Review → ship and the other transitions are not routed. |
| Governed rebind of a live Workroom to a new shape version (§2.1.1) | `work-shape-prior-versions.ts`, `work-shape-binding-diff.ts` and `workroom-shape-rebind.ts` / `.server.ts` in `apps/web/lib/work-management/`; MCP tool `rebind_workroom_shape`; `standing-shape-bumps.test.ts`. Four standing shapes moved 1.0.0 → 1.1.0 as a widening. Each owner rebind carried a rationale and was recorded as decision-record evidence plus a workshape-rebound activity. BI-CB5C0DCE, BI-EBF0F6EE, PRs #5860 and #5879. | **Implemented**: the first §2.1.1 reference implementation. A widening is applied only by a recorded owner rebind, never by a silent version change. |
| Make-explicit revision without a version change (§2.1.1, the narrowing path) | `issue-triage-watch` in `apps/web/lib/work-management/standing-operations-shapes.ts`. The shape description and the classify and dedupe stage conditions now name the issue source: triaging backlog items, read with the already-declared `query_backlog`. Tools, grants and stages are unchanged, and a guard test in `standing-operations-shapes.test.ts` holds the wording and the tool set. PR #5903, BI-8A2595A4. | **Implemented**: the first live make-explicit revision. It applies to the pinned 1.0.0 with no bump or rebind, because it admits nothing new. It resolves the off-binding call that the C-6 reconciliation below found in WC-9B26C12E: the stage brief did not name its source, so the stage searched for one. |
| Backlog stewardship standing shape | `backlog-steward-watch@1.0.0` in `apps/web/lib/work-management/standing-operations-shapes.ts` composes the existing backlog, epic, merge/link and Workroom-evidence tools. The portfolio advisor observes the complete eligible population and proposes or applies only actions admitted by the existing tool gates; ambiguous merges and peer-owned corrections move to the human-owned decision stage. | **Declared and tested** under BI-506706B7. The shape does not create a new permission path: its stage tools and shape grants remain subject to the same effective-permission intersection, consequence policy and Workroom evidence requirements described above. |
| First live C-6 reach reconciliation (standing rooms, 2026-10-02 00:00 UTC cycle) | `ToolExecution` rows per stage `TaskRun`, compared with each stage's declared `tools`. The cycle ran 12 stage runs across 11 standing rooms. In 8 rooms the stage called its declared read tool. Under-reach: two declared tools were not called that run. Off-binding reach: one dedupe stage (WC-9B26C12E) called an undeclared listing tool, then blocked. The two rooms on `KNOWN_STAGE_TOOL_GAPS` (declared tools empty) searched discovery tools and blocked for lack of a reader (BI-A0296614, BI-73FD4513). | **Run by hand, once.** C-6 found both kinds of divergence the check exists for: an off-binding call, where either the binding or the stage brief is wrong, and gaps where the model admits too little. Use `ToolExecution` and evidence rows rather than `TaskRun` status, which reported these runs as failed until BI-D48B3B0F (#5897). An automated C-6 report is not built. |
| Evidence for §11 | `AuthorizationDecisionLog`, `ToolExecution`, `DecisionInteraction`, `CoworkerActionEnvelope`, `WorkroomActivity`, `GppPermitObservation`; guard outcome runs as `ExternalEvidenceRecord` `guard-outcome.*` (BI-FEDD8F45, `apps/web/lib/gpp/efficacy/`) | **Published on `/ops/gate-efficacy`** for the last 14 days, each measure with numerator, denominator, unit and omission. M-1 is a call-based proxy (0 while every binding is shadow). M-2, M-5 and M-7 are published as **unknown**: approvals, decisions, effects and observed outcomes are not linked by distinct identity. M-2a, M-7a and M-7b are named subset proxies beside them, with the approval-request population by status. Guard measures G-1 to G-5 are pairing proxies, not causal findings. 23 direct `executeTool` call sites still bypass the governed audit |

**Promoting a permit binding to enforced (informative).** Each promotion is its own small, revertable
PR that adds one entry to `GPP_BINDING_ENFORCEMENT` in `apps/web/lib/gpp/binding-enforcement.ts` and
removes the binding from `KNOWN_SHADOW_BINDINGS`. Nothing in the database and no environment variable
can promote a binding; `DPF_GPP_ENFORCEMENT=shadow-all` is the only runtime override, and it can only
return every binding to shadow. `binding-enforcement.test.ts` refuses the entry unless:

1. it cites a WWMD decision id (`DI-` and 12 hex digits) from `principle_decide`, recorded with
   `dpf-record-decision-outcome`, a ratification date, and the evidence it rests on: at least 14 days
   of `GppPermitObservation` for the binding with no unexplained `mac_invalid`, `param_mismatch`,
   `lineage_missing`, `absent`, `ungoverned` or `unmediated` verdict for its tools;
2. the binding names an explicit `tools` list, and every tool is outward, authority or irreversible by
   `classifyConsequentialTool`. A predicate-wide binding, such as the two seeds, cannot be promoted;
3. no tool on the list has a direct `executeTool` site, and no direct site with a dynamic tool name
   exists. After Phase 2 PR-H two dynamic sites remain, the proposal-approval paths, so no binding is
   promotable yet;
4. for an alignment-admit binding, the alignment gate runs for every listed tool outside a Workroom;
5. the entry states how it treats unsealed lineage (R1): `sealed-required`, where an unsealed decision
   downgrades that call to shadow, or `unsealed-accepted`, which the decision must accept explicitly;
6. for a human-checkpoint binding, no listed tool can be called directly, that is, without a coworker
   agent (a person over REST, or an agent-unbound MCP token). The checkpoint gate runs only for coworker
   calls, so a direct call could never carry its permit. A direct call is not treated as its own
   checkpoint, because the platform cannot tell a person from an agent using that person's session or
   token. Every registered tool is directly callable today, so `human-checkpoint-admit` is not
   promotable over any tool (PR-G).

Every install path now generates `DPF_GPP_PERMIT_SECRET` (BI-8541D491); before a promotion the operator
confirms the install has it, since an install that predates it gets it at its next self-upgrade. Without it the binding
records `enforcement_downgraded` (`permit-key-unconfigured`) on every call rather than enforcing. To
demote a binding, revert its promotion PR. In an emergency the operator sets
`DPF_GPP_ENFORCEMENT=shadow-all`.

**Overall DPF status:**

- `GPP-Modeled`: **partial.** Standing, coworker and orchestration stages declare stage-level tools under a parity test that is a CI gate, with a shrink-only gap list. Delivery shapes bind at shape level in the §7.1 vocabulary under the C-2 guard; 26 standing-shape tokens remain dangling on a shrink-only list.
- `GPP-Enforced`: **partial.** Room narrowing, the alignment and escalation gates are enforced; the shape gate is in shadow mode, and the Phase 2 permit is enforced per binding with no binding promoted yet; exact-action projection covers 11 tools.
- `GPP-Evidenced`: **not yet.**

Scheduled Workroom recovery (BI-E458A9CB) keeps a pending required approval visible even when the same tool also records a successful blocked report or another required write is absent. An exact **Ask again** replacement can supersede its expired unanswered ancestor without retiring independent requests. These are existing scheduled-run and envelope contracts, not new permissions. The bounded reporting mandate, approval wait, lineage checks and unchanged completion rules are described in [Workroom cycle continuity](workroom-cycle-continuity.md).

A later scheduled run that raises an unchanged propose-boundary request joins the earlier run's open card instead of minting another (BI-AB0CF766). The join requires the same agent, person, tool, arguments and binding apart from the run, and an unanswered, unexpired card. A request that pauses its run keeps one card per run so that run can be resumed, and an approved, expired or settled card is never joined. One decision therefore reaches a person once, however often the cadence fires.

## Annex B (informative): proposed assertions

| ID | Assertion |
|---|---|
| GPP-001 | Every stage of every shape that can reach a consequential capability has an attached binding (C-1). |
| GPP-002 | Every capability token resolves to at least one enforceable grant (C-2). |
| GPP-003 | Every binding names exactly one owning scope (C-3). |
| GPP-004 | A preference score cannot convert a hard-constraint refusal into `admit`. |
| GPP-005 | Missing evidence or unresolved ownership yields `hold`; missing decision authority in a known owning scope yields `escalate`. Neither outcome bypasses a TAK denial or yields `admit`. |
| GPP-006 | A tool outside the envelope is absent from discovery and refused at execution. |
| GPP-007 | A decision recorded against binding version *n* does not admit calls under version *n+1*. |
| GPP-008 | Revocation takes effect at the next reach. |
| GPP-009 | An envelope combining untrusted input, sensitive access and state change/outward communication requires the attributable human decision in §8. A validator-only result or a doctrine-then-human label without that decision does not satisfy it. |
| GPP-010 | Every tool reachable at runtime for an actor in a stage is admitted by a binding (C-6). |
| GPP-011 | A shadow-mode binding is never reported as enforced (C-7). |
| GPP-012 | Each consequential receipt resolves to its binding version and gate decision. |
| GPP-013 | Every runtime path that advances a stage transition enforces the transition's declared gate set (C-8). |
| GPP-014 | A live Workroom's runtime view resolves each node to its design element identifier and version (V-3). |
| GPP-015 | Every side-effecting tool is reachable only through the reference monitor, or its path is on the shrink-only list (C-9). |

These are assessment designs. None has been executed by writing this draft. Executable form
belongs with the family's conformance work (BI-2AB781FA).

## Annex C (informative): Build Studio as a GPP model

Build Studio is DPF's own delivery flow: the path by which an idea becomes reviewed, merged and
shipped platform change. Its phases, transitions and per-phase tool permissions are the most fully
defined workroom flow DPF ships, so it is the first worked example. Everything below was read from
repository source at `02aca6a234` on 2026-10-01. Each element states its mode. The annex models what
exists and does not claim that the model is complete.

### C.1 The model

Phase 5 now declares this existing flow offline (the source and checks are in §12.4.3).
Under the default playbook mode `off`, neither the ideate-start nor autonomous ship WWMD
gate is evaluated; the plan gate remains blocking. Ideate dispatches a coding CLI in the
sandbox and review can act there. Current tagged tool counts are 52/42/50/52/46; the
declaration names the tools exactly and does not equate tags with enforced reach on every surface.

The diagram and original table below retain the October 1 record for comparison. Their
ideate sandbox and ship-gate wording is superseded by the Phase 5 observations above;
they do not describe current sandbox containment or the default `off` gate mode.

```mermaid
flowchart TB
    intake(["Backlog item<br/>approved to start"]) -->|"WWMD ideate-start gate<br/>autonomous mode only"| ideate
    ideate["IDEATE<br/>~52 tools: research, brief,<br/>design review, decomposition<br/>no sandbox write"] -->|"evidence: design doc,<br/>design review passed<br/>+ readiness 'plan'"| plan
    plan["PLAN<br/>~42 tools: plan review,<br/>project reads<br/>no sandbox write"] -->|"WWMD plan-advancement gate<br/>BLOCKING<br/>+ WSID consults, advisory<br/>+ evidence + readiness"| build
    build["BUILD<br/>~50 tools: sandbox read, write,<br/>edit, tests, schema checks"] -->|"evidence: typecheck passed<br/>+ releasable diff"| review
    review["REVIEW<br/>~51 tools: sandbox still writable,<br/>page evaluation, semantic review"] -->|"rework"| build
    review -->|"WWMD ship gate<br/>blocks in enforce mode only<br/>+ WSID consults, advisory<br/>+ acceptance evidence"| ship
    ship["SHIP<br/>~45 tools: PR, deploy,<br/>promotion, release bundle"] -->|"merge queue +<br/>delivery-acceptance decision"| done(["Complete"])
```

| Stage | Accountable | Transition gate into the next stage (scope, mode) | Capability set: admitted / withheld | Human checkpoint | Evidence to exit |
|---|---|---|---|---|---|
| Ideate | Build specialist and orchestrator; architecture and data-architect consults are advisory | WWMD ideate-start gate (`build-studio-ship-gate.ts`), runs only when the autonomous playbook mode is on | Research, brief, `reviewDesignDoc`, decomposition, project reads. Withheld: sandbox writes, ship tools, the decision-gate tools themselves | Approve Start; business brief accepted | Design doc; design review passed; intake ready; readiness lane `plan` |
| Plan | Enterprise architect and orchestrator | **WWMD plan-advancement gate** (`build-studio-gate.ts`), **blocking**. WSID acumen consults are **advisory**, chosen by the files touched. Plus evidence and readiness checks. | `reviewBuildPlan`, project reads. Withheld: sandbox writes | WWMD `escalate` goes to the owner | Build plan; plan review passed; readiness lane `implementation` |
| Build | Build orchestrator with software, frontend, data, QA and docs specialists | Evidence only | Sandbox read, write, edit, run and test; `validate_schema`; `propose_file_change`. Withheld: ship tools | None | Typecheck passed; at least one releasable source change |
| Review | Operations coordinator; change reviewer | Evidence only; UX verification is queued on entry | `evaluate_page`, semantic review, impact inspection; sandbox still writable. Rework returns to Build. | Acceptance recorded; UX override requires a written reason | Acceptance met; UX verification not blocking |
| Ship | Platform engineer and release orchestrators | **WWMD ship gate** (risk assessment): blocking in `enforce` mode only, otherwise shadow. WSID consults are advisory. | `create_portal_pr`, `deploy_feature`, promotion and release tools | PR checks and merge queue; the delivery shape's `delivery-acceptance` decision | PR, merged SHA, promotion; readiness lane `completion` |

**Where each part of the model lives today:**

| Part | Source |
|---|---|
| Phases and allowed transitions | `PHASE_ORDER` and `ALLOWED_TRANSITIONS` in `apps/web/lib/explore/feature-build-types.ts` |
| Evidence gates per transition | `checkPhaseGate` and `DEFAULT_LIFECYCLE_MATRIX` in `apps/web/lib/explore/build-process-matrix.ts` |
| Canonical transition | `advanceBuildPhase` in `apps/web/lib/actions/build.ts` |
| WWMD gates (gate key `build-studio`, mapped to WWMD by the authority projector) | `build-studio-gate.ts`, `build-studio-ship-gate.ts` |
| WSID advisory consults | `acumen-phase-consult.ts`, `acumen-impact.ts` |
| Capability sets | `buildPhases` tags on each MCP tool, applied by `filterToolsForCoworkerRuntime` after agent grants ∩ user capability |
| Workroom link | `attachBuildStudioWorkCapsule` creates a room with executor kind `build-studio` and binds the item's delivery shape |

### C.2 One binding, written out

The plan → build transition, expressed in the §12.1 notation. This is a model of what exists, not a
new configuration.

```yaml
gatedPermission:
  id: gp.build-studio.build.sandbox-write
  version: 0.1.0-model
  attach: { flow: build-studio, stage: build }
  scope: WWMD
  gate:
    key: build-studio            # evaluator gate key, projected to WWMD
    question: Start implementation from the reviewed plan?
    options: [start, revise-plan, escalate-to-owner]
    mode: doctrine-then-human    # escalate goes to the Build Studio owner
    blocking: true
  advisory:
    - scope: WSID                # acumen consults, chosen by the paths touched
      blocking: false
  capabilities: [read, write-source-sandbox, run-tests, schema-validate]
  subject: { sandbox: build-scoped }
  preconditions:
    evidence: [buildPlan, planReview-passed, happyPathIntake-ready]
    readiness: implementation    # initiative-readiness lane
    humanApproval: approve-start
  validity: { until: stage-exit }
  stop: [build-failed, build-abandoned, rework-from-review-reenters]
  enforcement: enforced          # on the canonical path only; see C.3 item 2
```

### C.3 What modeling it revealed

Writing the flow down as a model exposed six things that the code, read file by file, did not make
obvious. This is the practical argument for MBSE.

1. **The model is implicit.** Build Studio's stages, gates and capability sets are spread across at
   least six modules. A second, parallel model, the delivery shape's stages (design-note → implement
   → merge → accept for a medium item), governs the same work through initiative readiness. There is
   no single declared artifact a reviewer can inspect. That fails §12.4.1, and it is the first thing
   to fix.
2. **One transition, two gate sets (C-8).** `save_phase_handoff` is available in the plan phase and
   auto-advances plan → build after only the evidence check. The canonical path also enforces the
   blocking WWMD gate, initiative readiness and Approve Start. Recorded as BI-45F9CB7A; found by
   source reading, not yet reproduced at runtime. Approve Start now holds this path too, and the
   tool refuses any phase outside its own `buildPhases` tag, so it can no longer complete a ship
   build over external MCP (BI-BDB63485). WWMD and readiness stay open under BI-5D59A982.
3. **Accountable identity is not one thing (C-4).** The phase-handoff record and the IT4IT prompt map
   name different agents for the same phase, and neither ties back to the agent rows that hold tool
   grants. Until that is resolved, "can the stage's accountable principal own this consequence?"
   cannot be evaluated.
4. **WSID advises but never blocks, and the QA craft has no route.** Profession consults are chosen
   by file path, and no path rule selects the QA profession. Whether any WSID verdict should become
   blocking is an open decision for the platform scope, not something this annex can settle.
5. **The build engine's boundary is the environment, not the tool list.** The primary build path
   runs a coding CLI inside the build sandbox with its permission prompts disabled. The MCP phase
   filter does not apply there. The sandbox is the containment. That is a legitimate design, and it
   is the containment-first approach the market brief describes. GPP requires it to be **declared**
   as a binding whose capability set is "unrestricted inside the sandbox, nothing outside it", with
   its enforcement at the environment layer, rather than left implicit.
6. **The ship gate is shadow unless enforce mode is on (C-7).** Promotion is then approved
   automatically after `deploy_feature`. The model has to show that mode, and the public ledger
   (white paper §8) has to report it as shadow.

### C.4 Path to conformance

| Step | What changes | Checks it satisfies | Phase 5 status |
|---|---|---|---|
| 1 | Express the existing stages, tools and gate modes as one declared flow | §12.4.1; C-1, C-2 | Source compiled and conformance checked; seven known errors remain explicit, not repaired or waived. |
| 2 | Centralize transition gate sets | C-8 (BI-45F9CB7A) | Five plan profiles and all direct writers recorded; actual gate-mode differences remain. BI-5D59A982 owns the handoff WWMD gap. |
| 3 | Bind each stage to an accountable agent with its grants | C-4 | Open: the existing accountable role is `role:build-owner`, not an invented agent identity. |
| 4 | Declare sandbox environment boundaries | §7 element 11; C-7 | Build is declared; ideate/review are known findings (BI-59900E8E). Network egress remains uncontained; shared `AUTH_SECRET` remains BI-F1C680C7. No binding is activated (BI-69415B68). |
| 5 | Render the declared envelope and bindings | V-1, V-2 | Open for this inert flow: registry canvas/runtime behavior is unchanged. |
| 6 | Reconcile actual calls with declared phase reach | C-6 | Tags are held equal by tests; actual call reconciliation remains open. Coworker, pipeline and external-MCP reach differ. |

## Revision history

| Version | Date | Change |
|---|---|---|
| 0.20 | 2026-10-31 | Phase 5 describes Build Studio as an inert compiled flow, with current gate-profile divergences, writer inventory, lifecycle/rightsizing conformance, sandbox gaps and element traceability. Founder Option B and minimal registered-name compatibility amendment retained; no runtime activation or approval/grant change. |
| 0.1 | 2026-09-30 | Initial working draft (BI-2C3B3AC9). |
| 0.2 | 2026-10-01 | Added §2.1.1 binding revision versus shape version. Annex A now cites the first stage-level binding slice (BI-43C3E914, PR #5846). |
| 0.3 | 2026-10-01 | Added the §7.3 pairing diagram and §12.3 model diagram. Added §12.4 model-to-running-system requirements (executability, V-1…V-4 visibility). Added check C-8 and assertions GPP-013/014. Added Annex C, Build Studio as a GPP model (BI-D0AB33B5). |
| 0.4 | 2026-10-01 | Added check C-9 (unmediated reach) and assertion GPP-015. Annex A cites the Phase 1 critical-interaction map and both ratchets (BI-69415B68). |
| 0.5 | 2026-10-01 | Annex A cites the Phase 2 permit (PR-C shadow permits, PR-D MAC and paramHash, PR-E per-binding enforcement with an empty enforced set). Annex A and §12.4.3: Build Studio's five plan → build paths go through one transition function with declared per-path gate profiles, plus a direct phase-write ratchet (GPP Phase 2 PR-F, BI-45F9CB7A). C-8 stays open until the gate sets are made equal. |
| 0.6 | 2026-10-01 | Annex A: pre-promotion hardening of the Phase 2 permit (PR-G). A permit use is taken atomically as part of the verdict, the MCP route returns the minted handle and the `permit_required` denial envelope on result `_meta`, and promotion criterion 6 keeps a human-checkpoint binding off any tool a direct call can reach (BI-69415B68). |
| 0.7 | 2026-10-02 | Annex A and the promotion criteria: Phase 2 PR-H routed the `/ops/demand` actions and `screen_dispatch_action` through the monitor. The unmediated set is 26 sites in 13 files, and the two remaining dynamic sites are the proposal-approval paths (BI-69415B68). |
| 0.8 | 2026-10-02 | Annex A cites the first governed rebind (the §2.1.1 widening path), the first make-explicit revision (the narrowing path, #5903) and the first live C-6 reach reconciliation over the standing rooms. |
| 0.9 | 2026-10-02 | §12.4.3 and Annex A: `inquiry-response-watch@1.0.0` is the first document-compiled shape (GPP notation Phase 3b proof migration, PR-3b-6); every other shape stays code-declared. Its `outbound-customer-communication` gate is the first ratified gate (DI-BEEAF36D0244, PR-3b-R) (BI-6DA17863). |
| 0.10 | 2026-10-06 | §12.4.3 and Annex A: the work-shape drive executes parallel split/join (GPP Phase 3c PR-3c-2, BI-8875C9DF); its executable flag is on, with drive-versus-interpreter parity. Rework/refuse, stage deadline and sub-shape stay off. No registered shape uses a flow yet. |
| 0.11 | 2026-10-06 | §12.4.3 and Annex A: the work-shape drive executes rework edges and refuse routes (GPP Phase 3c PR-3c-3, BI-8875C9DF); the rework-edge flag is on, with drive-versus-interpreter parity. `defer` holds on a refuse-route stage (DI-0D9DFB0FC0EF) and keeps advancing everywhere else. Stage deadline and sub-shape stay off. No registered shape declares a refuse route yet. |
| 0.12 | 2026-10-06 | Annex A and Annex C.3 item 2: `save_phase_handoff` checks Approve Start and refuses phases outside its `buildPhases` tag; every ship → complete runs the delivery preconditions behind one function, held by a ratchet (BI-BDB63485). WWMD on that path stays with BI-5D59A982. |
| 0.13 | 2026-10-06 | §12.4.3 and Annex A: the work-shape drive executes stage deadlines (GPP Phase 3c PR-3c-4, BI-8875C9DF); the stage-deadline flag is on, with drive-versus-interpreter parity. A deadline never moves work: it raises one notice per stage pass to the escalation target. Sub-shape stays off. No registered shape declares a deadline yet. |
| 0.14 | 2026-10-06 | §12.4.3 and Annex A: the work-shape drive executes sub-shapes as contained child rooms (GPP Phase 3c PR-3c-5, BI-8875C9DF); the sub-shape flag is on, with drive-versus-interpreter parity, and the compiler gains D-9 (no widening) and D-10 (resolves, no cycle). Every construct flag is now on. No registered shape calls a sub-shape yet. |
| 0.15 | 2026-10-07 | §12.4.3 and Annex A: stage deadline and sub-shape are set back to not enabled (GPP Phase 3c, BI-8875C9DF). Both stay implemented and parity-proven, but graph markings reset at every cycle boundary, so a deadline of a day or more never fires and a child is abandoned at midnight; their flags stay off until BI-086DC167 is fixed. |
| 0.16 | 2026-10-07 | §12.4.3 and Annex A: stage deadlines are enabled again (GPP Phase 3c, BI-086DC167, BI-8875C9DF). A graph room's marking is now one run that crosses calendar boundaries (keyed by the day it started; a new run only after the previous one concluded), so a deadline of any length comes due once. Sub-shape stays implemented but not enabled until its own change. No registered shape declares a deadline yet. |
| 0.17 | 2026-10-07 | §12.4.3 and Annex A: sub-shapes are enabled again (GPP Phase 3c, BI-086DC167, BI-8875C9DF). A child is keyed by the parent's run, which crosses calendar boundaries, so a child running across midnight is neither abandoned nor created twice. Every construct flag is on again. No registered shape calls a sub-shape yet. |
| 0.18 | 2026-10-13 | Annex A: approving a legacy proposal runs through the monitor (approval convergence PR-C, BI-04E5A511, spec D5/D6). Both proposal-approval paths leave `KNOWN_UNMEDIATED_EXECUTE_SITES`; the unmediated set is 23 sites in 11 files with no dynamic site, and the `X-Ops-Token` path on `execute-proposal` is removed (waiver W3). |
| 0.19 | 2026-10-16 | Resolves the undefined independent-validator alternative in §8 using the existing accountable-human decision model, with a class-level decision rather than per-call prompting. Distinguishes unresolved-ownership hold from missing-decision-authority escalation and updates assertions GPP-005/009 (BI-A484D58F, advisory WWMD DI-3F413560AB76). Source clarification only; no enforcement promotion or runtime conformance claim. |
