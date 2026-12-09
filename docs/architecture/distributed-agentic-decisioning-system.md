# Distributed Agentic Decisioning System (DADS)

**Status:** working draft 0.1 · **Date:** 2026-12-09 · **Maturity:** design candidate. This is the
first public text. No implementation conforms to it yet, and none is claimed.
**Placement:** a member of the [standards family](agent-standards-family.md). It owns how an
organization's recorded judgment is scoped, kept current, attached to jobs and work shapes, and
calibrated. It owns no runtime control, permission, identity or qualification.

DADS specifies how an organization's decisioning system distributes scoped judgment to jobs and
work shapes. It is not itself a runtime system, and a DADS recommendation is not a grant; `TAK`
and `GPP` decide what may happen.

## Abstract

An organization that runs AI coworkers makes thousands of small decisions a day. Most are routine,
some are consequential, and a few are new. People answer these questions from what they know about
the platform they work on, the business they work for and the profession they practice. An AI
coworker needs the same judgment, at the moment and in the stage of work where the question arises.

The common responses fail in predictable ways. One large corpus of guidance grows until no session
can hold it, and its rules contradict each other without anyone noticing. Guidance pasted into
prompts goes stale the day it is written. A coworker that cannot find a recorded answer asks a
person, the person answers in chat, and the same question returns next week. A newer direction
silently overrides a rule that was deliberately made permanent, or an old rule outlives the reason
it was made.

We propose the Distributed Agentic Decisioning System (`DADS`): a standard for **distributing
recorded judgment to where work happens, by the scope that owns it.** DADS defines decision scopes
and how they take precedence, the record of a principle, ruling or precedent and its lifecycle, how
judgment attaches to jobs and to the stages of a work shape, which risk and governance inputs a
decision must consider, and the closed loop that calibrates judgment from true, false and maybe
outcomes.

A key message of this document is that **judgment is distributed, but authority is not.** DADS
tells a coworker what its organization would decide and how sure that answer is. Whether the
coworker may act on it stays with the runtime and permission standards.

## 1. Scope

This standard specifies:

- decision scopes, subsidiarity and precedence between scopes (DADS-01, DADS-02)
- the doctrine, ruling and precedent record (DADS-03) and its lifecycle (DADS-04)
- how scoped judgment attaches to jobs and to work-shape stages (DADS-05)
- the risk and governance inputs to a decision (DADS-06) and stakes thresholds (DADS-07)
- true, false and maybe calibration and escalation (DADS-08)
- the non-widening and no-grant boundary (DADS-09)

It applies to any organization in which human and AI coworkers make governed decisions, whatever its
industry, and whether a decision is resolved by a scoring engine, a rules table, a model or a
person.

It does not specify:

- a scoring algorithm, an axis set or a vendor
- the activity shape, its triggers or its runtime safety rules; `TAK` §8.11 owns those
- the business work unit; the
  [Portfolio Aligned Agent and Workforce Operating Standard](four-portfolio-archetype-ai-workforce-operating-standard.md)
  (`PAAW`) §9.2 owns it
- which tool capabilities a stage may reach; `GPP` §7 owns that binding
- the single decision record and its execution controls; `TAK` §7.13 owns them
- the content of any scope's doctrine; each scope owner owns its own

## 2. Conformance

| Profile | Meaning |
|---|---|
| `DADS-Declared` | The organization's decision scopes are registered (DADS-01) with published precedence rules (DADS-02). Doctrine, rulings and precedents are recorded with provenance (DADS-03). Every governed advance of every declared work shape names the scope that resolves it (DADS-05). |
| `DADS-Distributed` | Doctrine versions are pinned into job profiles and into admitted work at admission (DADS-05). The decisioning system, not instructions to the coworker, applies the lifecycle rules (DADS-04) and stakes thresholds (DADS-07). |
| `DADS-Calibrated` | The implementation records true, false and maybe outcomes per decision class, publishes the DADS-08 measures with denominators, windows and trusted times, and links each figure to its source records. |

An implementation `MUST` declare the DADS version and the highest profile it claims. It `MUST NOT`
claim `DADS-Distributed` where judgment reaches a coworker only through prompt text, and it
`MUST NOT` claim `DADS-Calibrated` from a fixture or a single evaluation run.

## 3. References

**Normative.** [`TAK`](trusted-ai-kernel.md) §7.2 effective permission, §7.12 earned autonomy,
§7.13 principle-directed decision contract, §8.4 default safety rule, §8.11 governed activity
shapes. [`GAID`](GAID.md) §10.2.1 principle-directed execution binding.
[`TAK-JSI`](job-specific-intelligence.md) §7 job profile, §8.1 WSID and vector decisioning, §8.4
qualification of principle-directed work, §13 material change.
[`GPP`](gated-permissions-process.md) §6 relationship to decision scopes, §7 the binding.
[`SOAP`](systemic-oversight-and-progression.md) SOAP-04 typed holds, SOAP-07 work graph, SOAP-12
impact queries, SOAP-13 consolidation cycle. [`CEDC`](context-economy-design-constraint.md) §7
economy envelope, §9 session lifecycle.
[`PAAW`](four-portfolio-archetype-ai-workforce-operating-standard.md) §6.3 portfolio dependency
contract, §9.2 work-unit definition.

**Informative.** The Open Group Open FAIR standards for risk taxonomy and risk analysis; The Open
Group IT4IT Reference Architecture 3.0.1, as mapped in PAAW §11.5 and §13.3; OMG DMN 1.5; NIST AI
Risk Management Framework; ISO/IEC 23894; the principle of subsidiarity as used in organizational
design. An implementation names the exact edition it uses.

**Reuse rule.** When a requirement already lives in another family member or in PAAW, DADS
references it and does not restate it. A DADS clause that appears to duplicate one of them is a
defect in DADS.

## 4. Terms and definitions

| Term | Definition |
|---|---|
| Decisioning system | The organization's means of resolving governed decisions from recorded judgment: scopes, doctrine, resolvers and their records. It may combine people, rules and models. |
| Scope | A bounded area of decision ownership, such as the platform, the organization or a profession, with an accountable owner and its own doctrine. |
| Doctrine | The recorded judgment a scope owns: principles, rulings and precedents. |
| Principle | A durable statement of what a scope values or prefers. It directs judgment. It does not constrain action or grant authority (`TAK` §7.13). |
| Ruling | An attributable decision by a scope's accountable owner on a question or class of questions. |
| Precedent | A resolved decision admitted as guidance for later decisions that match it in scope, subject and conditions. Design or style precedent kept elsewhere is not decision precedent. |
| Standing rule | A principle or ruling that its owner has marked as permanent, so that recency alone does not overturn it (DADS-04). |
| Governed advance | A stage transition in a work shape that requires a decision rather than a status change (`TAK` §8.11). |
| Recommendation | The output of the decisioning system: a proposed resolution with its scope, doctrine versions, inputs and confidence. |

## DADS-01: Scopes and subsidiarity

The organization `MUST` register its decision scopes. Each registered scope declares its owner,
the subjects it decides, its doctrine store and its resolver. A typical organization has at least
three kinds of scope:

- **platform**: the defaults and mechanisms of the system the work runs on
- **organization**: the organization's own values, priorities and business choices
- **profession**: the methods, evidence practices and judgment of a craft

DADS defines the contract between scopes, not their names. (DPF names these scopes WWMD, WWWD and
WSID. Other implementations name their own.) An implementation `MAY` register more scopes, such as a
portfolio, a jurisdiction or a customer, provided each satisfies this clause.

A decision is resolved at the lowest scope that owns its subject and can resolve it. Each scope owns
its doctrine and does not inherit doctrine from another scope. A question routed to the wrong scope
`MUST` be re-routed to its owner. Advice from a neighboring scope `MUST NOT` be treated as binding
(`TAK-PD-001`). A subject that no registered scope owns is a scope vacancy. It becomes one typed
hold with an accountable resolver (`SOAP-04`), not a question repeated to a person for every
instance.

## DADS-02: Precedence across scopes

Where more than one scope bears on a decision, these rules apply in order:

1. Hard constraints from any scope that owns part of the decision apply before preference ranking
   (`TAK-PD-003`).
2. A narrower scope can narrow a wider scope's position, never widen it. An organization can be
   stricter than its platform's defaults, and a profession stricter than its organization. Neither
   can relax a constraint that a wider scope owns.
3. Within its own subject, the owning scope's position prevails over preferences from other scopes.
4. A conflict that these rules do not settle is recorded as a scope conflict (`TAK-PD-005`) and
   routed to the owners of both scopes. A score does not settle it.

The implementation `MUST` publish the precedence order it applies, including any additional scope,
so that each recommendation can be explained by the rules that produced it.

## DADS-03: Doctrine, ruling and precedent records

Every principle, ruling and precedent `MUST` carry:

- its owning scope and accountable author or authority
- a stable identifier and version
- the date it was made or last affirmed, from a trusted time
- its subject, its conditions of applicability and any expiry
- its evidence basis and an evidence grade
- its status: proposed, confirmed, ruled, standing, superseded or retired
- the identifiers of anything it supersedes or is superseded by

Starter doctrine that an implementation seeds for a new organization `MUST` be marked as such. It
guides decisions until the organization confirms or replaces it, and it `MUST NOT` count as
precedent. A precedent applies only to a decision that matches its scope, subject and conditions. A
similar-looking case outside those conditions is a new decision.

Work references doctrine records; it does not copy them. A session carries the identifiers and
versions it needs and retrieves the content from the owning scope (`CEDC` §9).

## DADS-04: Lifecycle: recency, standing rules and supersession

Doctrine changes as the organization learns. DADS sets these rules:

- **Dated provenance.** Every change produces a new version with its date and author. Nothing is
  edited in place without a version.
- **Recency by default.** Within one scope and subject, newer guidance from the owning authority
  supersedes older guidance by default. The older record is marked superseded, not deleted.
- **Validation before a standing rule falls.** When newer guidance conflicts with a standing rule,
  the decisioning system `MUST NOT` apply the newer guidance silently. It `MUST` present the standing
  rule, its date and its recorded reason to the owning authority and obtain an attributable decision
  to keep, amend or retire it. Until then, the standing rule applies.
- **Freshness.** Material that the scope's owner did not author `SHOULD` carry a freshness measure
  that lowers its weight as it ages. First-party rulings do not decay with age, but remain subject
  to supersession.
- **Contradiction.** Two current records in one scope that contradict each other are a defect. The
  contradiction becomes one typed hold with an owner, raised through the consolidation cycle
  (`SOAP-13`).
- **Retirement.** Retired doctrine stays resolvable for audit. A decision record keeps the versions
  it was made under (`TAK-PD-002`), so later changes never rewrite history.

A material change to doctrine that a job profile pins is a material-change trigger for that job
(`TAK-JSI` §13), so the job's qualification is re-evaluated rather than drifting silently.

## DADS-05: Attachment to jobs and work shapes

Each concern has one owner:

| Concern | Owner |
|---|---|
| The activity shape: triggers, stages, advance conditions, stop conditions, review point and runtime safety rules | `TAK` §8.11 |
| The business work unit that a shape realizes | `PAAW` §9.2 |
| Which tool capabilities a stage may reach, and which gate admits them | `GPP` §7 |
| How scoped judgment attaches to each stage | `DADS` (this clause) |

A work shape with a governed advance `MUST` declare, for that advance, the scope that resolves it and
the doctrine it relies on. A shape `MAY` name several scopes for one advance, and DADS-02 then
applies. At admission, the decisioning system pins the doctrine versions in force into the admitted
work, alongside the shape version and the `GPP` binding revision, so that a decision made later in
the stage is made under known versions.

A job profile (`TAK-JSI` §7) `MUST` identify the scopes and doctrine versions the job relies on
(`TAK-JSI` §8.1). A coworker therefore carries a reference to the judgment its job needs, not the
whole corpus.

When doctrine pinned into running work changes, the implementation `MUST` either rebind the work to
the new version at its next governed advance, with a record of the change, or hold the advance until
the owning scope decides. It `MUST NOT` mix doctrine versions within one decision.

## DADS-06: Risk and governance inputs

A governed decision `MUST` consider the risk and governance inputs that apply to it. DADS defines
how these inputs enter a decision. It is not a separate risk standard, and it does not replace the
consequence classes of `TAK` §8.1 and §8.4.

- **Quantified risk.** Where data supports it, loss exposure `SHOULD` be expressed in the terms of
  the Open FAIR risk taxonomy: the probable frequency of a loss event and the probable magnitude of
  the loss, as ranges with their basis. Where data does not support quantification, a qualitative
  rating is used and labeled as such. An unknown input `MUST` stay unknown. It is never entered as
  zero or as a default.
- **Cross-portfolio blast radius.** Reach across portfolios `MUST` follow the directional and
  closure rules of `PAAW` §6.3. Reach those rules do not establish is reported as potential
  exposure, not as observed reach. The affected set comes from the impact queries of the work graph
  (`SOAP-12`); DADS scores its severity.
- **Exposure to role.** A job profile `SHOULD` carry only the risk reflexes relevant to what that job
  is exposed to: its data, tools, counterparties and the threats that reach them. These reflexes are
  compiled from the organization's shared threat and control catalogs and the family's
  [threat model companion](agent-standards-threat-model.md). They `MUST NOT` become a second,
  competing set of controls.
- **Governance obligations.** Regulatory, contractual and policy obligations that apply to the
  decision enter as hard constraints from the scope that owns them (DADS-02).

## DADS-07: Stakes thresholds and floors

Higher stakes require stronger evidence. The organization `MUST` declare, per decision class, the
confidence and evidence a recommendation needs before a coworker may act on it within its existing
authority, and the bands in which the coworker must propose instead. Thresholds rise with the risk
inputs of DADS-06.

Floors do not move. Actions that are outward-facing, monetary or irreversible, that touch
credentials or secrets, or that change access remain subject to the accountable decisions that
`TAK` §8.4 and `GPP` require, however confident the recommendation. The runtime standards grant
earned autonomy (`TAK` §7.12) on evidence. A high DADS confidence is an input to that evidence, not
a substitute for it.

Bands `SHOULD` also cap caution. A risk input that would hold every decision in a class for review
is itself a finding, routed to the owning scope, so that risk work does not stop the organization.

## DADS-08: True, false and maybe calibration and escalation

Every recommendation that is acted on or reviewed `MUST` receive a calibration outcome once its
result is known:

| Outcome | Meaning | What follows |
|---|---|---|
| **True** | The recommendation was right for the case, by the verified result. | Evidence for the doctrine and the decision class. |
| **False** | The recommendation was wrong, by the verified result or by an attributable correction from the owning scope. | A doctrine or threshold proposal to the owning scope; a recorded correction lowers confidence for that class. |
| **Maybe** | The case was ambiguous, the evidence was insufficient, or the result is not yet known. | Escalation for fuller context to the owning scope's decision path before a person is asked, with a record of what was missing. |

Agreement with a person is not by itself correctness. A recommendation that a reviewer accepted and
that later failed is false. Maybe is a valid, first-class outcome. It is not rounded to true or
false.

**Escalation.** A decision reaches a person only when the action is damaging, when nothing recorded
can steer it, or when a human decision is independently required. Before that, it goes to the owning
scope's decision path. A person's answer is captured in the owning scope as a ruling, so that
coworkers retrieve it rather than ask again. A repeated question is a corpus gap to close.

**Closing the loop.** Calibration outcomes feed the consolidation cycle (`SOAP-13`), which proposes
doctrine and threshold changes to the owning scope through its normal review. Calibration never
rewrites doctrine directly. When doctrine changes, the implementation `SHOULD` re-score a held-out
set of resolved decisions to detect drift.

**Measures.** Per decision class and window: the share of true, false and maybe outcomes; the
escalation rate and the share of escalations resolved without a person; the repeat-question rate;
the correction rate by the owning scope; and drift on the held-out set. Unknown outcomes are
reported as unknown, never as true.

## DADS-09: Non-widening and no-grant boundary

A DADS recommendation is not a grant. It `MUST NOT`:

- add a tool, grant, data reach or qualification
- substitute for the effective-permission intersection of `TAK` §7.2 or for a `GPP` binding
- raise a coworker's autonomy by itself (`TAK` §7.12)
- turn a proposal into an executed effect

DADS can only narrow. A scope's hard constraint can refuse an option or hold an advance, and DADS-07
can require a proposal where the runtime would otherwise allow action. The recommendation, its
scope, its doctrine versions and its calibration outcome are recorded with the decision
(`TAK-PD-002`) and bound to the receipt (`GAID` §10.2.1).

## Relationship to the family

| Member | What DADS takes from it | What DADS gives it |
|---|---|---|
| `TAK` | The decision contract (§7.13), the activity shape (§8.11), consequence classes and floors (§8.1, §8.4) and enforcement | Scoped, versioned recommendations with confidence; it never authorizes |
| `GAID` | Receipts that bind decision and authorization references (§10.2.1) | Scope and doctrine references to place in the receipt |
| `TAK-JSI` | The job profile and the qualification of principle-directed work (§7, §8.1, §8.4) | The scopes and doctrine versions a job relies on, and doctrine changes as material-change triggers |
| `GPP` | The binding of capabilities to stages, and the gate in its owning scope (§6, §7) | The doctrine the gate's resolver applies |
| `SOAP` | Decision blockers on the work graph, impact queries and the consolidation cycle | Owning scopes for decision blockers, and calibration outcomes for consolidation |
| `CEDC` | The economy envelope and context packets | References to doctrine instead of copied corpus |
| `PAAW` | The business work unit, portfolio dependencies and closure rules | Scoped judgment for work allocation and cross-portfolio decisions |

The principle-directed clauses keep their owners: `TAK-PD` in TAK, `GAID-PD` in GAID and `JSI-PD` in
TAK-JSI. DADS references them and does not restate them.

## Receiving scenarios

These cases describe what an implementation must show. They are not evidence that any
implementation has shown it.

| Case | Expected receipt |
|---|---|
| DADS-R1 · Scope routing | A profession question raised in an organization-scoped stage is re-routed to the profession scope. A subject with no owning scope produces one typed hold, not a question per instance. |
| DADS-R2 · Recency against a standing rule | Newer guidance conflicts with a standing rule. The standing rule is presented with its date and reason, applies until the owner decides, and the decision is recorded. Negative control: newer guidance on an ordinary rule supersedes it without a question. |
| DADS-R3 · Pinned versions | Doctrine changes while admitted work is between stages. The next governed advance either rebinds with a record or holds. No single decision mixes versions. |
| DADS-R4 · Unknown risk | A decision with an unknown loss magnitude reports it as unknown and falls in a proposal band. It is never scored as zero. |
| DADS-R5 · Maybe escalation | An ambiguous case is marked maybe, escalates to the owning scope's decision path and is answered there. The answer is captured as a ruling, and the same question in a later case is resolved from it without a person. |
| DADS-R6 · No grant | A high-confidence recommendation for a monetary action still reaches the accountable decision that `TAK` §8.4 requires. |

## Annex A (informative): DPF realization status

The Digital Product Factory (DPF) intends to be a reference implementation across its company
archetypes. Parts of the substrate exist. At this draft:

| Element | DPF status |
|---|---|
| Scopes | DPF partitions decision authority into non-inheriting platform, organization and profession scopes, plus a per-decision override ([vector decisioning and JSI](vector-decisioning-and-jsi.md) §1). |
| Attachment to work shapes | A decision gate routes a consequential action in a Workroom to the scope that owns it, within the bounds of the room's shape ([work shapes and the decision gate](work-shapes-and-the-decision-gate.md)). Pinning doctrine versions into admitted work is not yet delivered. |
| Doctrine and lifecycle | Organization stances move through a confirmation ladder (§3.1), and evidence is discounted for freshness (§2.3) ([vector decisioning and JSI](vector-decisioning-and-jsi.md)). The standing-rule validation of DADS-04 is not yet delivered. |
| Risk inputs | A closed registry of decision axes includes blast radius and reversibility ([decision vectors](decision-vectors.md)). Open FAIR quantification and exposure-to-role reflexes are not yet delivered. |
| Calibration | Owner overrules lower confidence for a decision class ([vector decisioning and JSI](vector-decisioning-and-jsi.md) §2.3). A recorded true, false and maybe outcome per decision is not yet delivered. |

No DPF component claims any DADS profile at this draft.

## Annex B (informative): open questions

1. How should precedence work between scopes that are neither wider nor narrower than each other,
   such as two professions sharing one stage?
2. What evidence should a standing rule's owner see before deciding to retire it?
3. How long should a maybe outcome stay open before it is treated as a corpus gap?
4. Which parts of the Open FAIR taxonomy are practical for routine coworker decisions, and which only
   for consequential ones?

## Revision history

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-09 | First public working draft. |
