# Trustworthy AI Agent Standards Family

## Purpose

This page is the navigation and ownership map for the DPF-originated AI agent standards family.
It does not add normative controls. The individual standards remain authoritative for their own
subjects.

## Standards map

This table is the single canonical list of family members. Indexes, navigation and summary pages
generate their member lists from it, or link to it, and do not keep a separate list. A member is
added or retired here first.

| Standard | Canonical source | Question answered | Normative owner |
|---|---|---|---|
| Trusted AI Kernel (`TAK`) | [trusted-ai-kernel.md](trusted-ai-kernel.md) | May this agent act, under whose authority, through which tools and data, with what oversight and evidence? | Runtime harness, authority, action gating, memory, audit, safety, and earned-autonomy enforcement |
| Global AI Agent Identification and Governance (`GAID`) | [GAID.md](GAID.md) | Who is this agent, which operating profile is active, what claims are advertised, and how can a relying party verify their status? | Identity, AIDoc, claims, badges, receipts, lifecycle, and cross-boundary verification |
| Job-Specific Intelligence profile (`TAK-JSI`) | [job-specific-intelligence.md](job-specific-intelligence.md) | Is this identified operating profile qualified for this job, activity, data scope, and risk context, and what evidence keeps that qualification current? | Job definition, qualification scheme, evidence, surveillance, revalidation, and qualification-to-autonomy boundaries |
| Gated Permissions Process (`GPP`) — working draft | [gated-permissions-process.md](gated-permissions-process.md) | Which decision, in which owning authority scope, admits this class of tool use for this stage of this work, and is the model of that envelope complete and actually enforced? | The Gated Permission binding (scope gate × capability set × work-shape stage × subject × validity), the capability vocabulary, co-occurrence constraints, model completeness checks, and efficacy measures. Owns no runtime control. |
| Context Economy Design Constraint (`CEDC`) — working draft | [context-economy-design-constraint.md](context-economy-design-constraint.md) | Is this job shaped so that an AI coworker can actually hold it, within its model's finite context, and does the organization change its structure when a job no longer fits? | The economy envelope per coworker job (context, corpus and tool budgets, session bound, roll rule), coordinator span and delegation depth, the session lifecycle, harness-enforcement obligations, measures, and the split and merge triggers routed to staffing. Owns no runtime control, identity, qualification or permission. |
| Systemic Oversight And Progression (`SOAP`) — working draft | [systemic-oversight-and-progression.md](systemic-oversight-and-progression.md) | Is committed work moving, who owns it, what is it waiting on, and how does the organization consolidate what it learned today? | Oversight boundaries, the oversight job profile, typed holds and the ownership invariant, affected wake, the work graph and its anomalies, environment authority and the bootstrap rule, event-driven coordination, roles, and the daily consolidation cycle. Owns no execution, permission, identity or qualification. |
| Distributed Agentic Decisioning System (`DADS`) — working draft | [distributed-agentic-decisioning-system.md](distributed-agentic-decisioning-system.md) | Which owning scope's recorded judgment applies to this decision, in this job and work-shape stage, how current is it, and how does it improve? | Decision scopes and precedence, the doctrine, ruling and precedent record and its lifecycle, attachment of judgment to jobs and work-shape stages, risk and governance decision inputs, stakes thresholds, and true, false and maybe calibration. Owns no runtime control, permission, identity or qualification. |
| Gated Permission Process Control (`GPPC`) — working draft v0.20 | [gppc.md](gppc.md) ([Plain-English Explainer](gppc-explainer.md)) | Which active, issuing-system-bound permit in the tamper-evident central ledger admits this action within its data-sensitivity ceiling and delegation lineage? | Closed-loop central append-only permit ledger, hash-chain integrity, prose and transactional ticket issuance, monotonically attenuated sub-delegation, atomic cascading revocation, and `DADS` ceiling interlocks (plus a planned, informative custody warrant companion profile). `GPPC` owns permit-record and admission semantics; execution-time enforcement remains `TAK`. Strictly narrowing-only; never substitutes for `GAID`, `TAK-JSI`, or `TAK`. |

`CEDC`, `SOAP` and `DADS` are working drafts. They carry no conformance claim, and no implementation,
including DPF, claims any of their profiles yet.

The family's relationship to NIST, ISO/IEC, IEEE, W3C, IETF, OpenID, 1EdTech, and adjacent
protocol work is maintained in the informative
[External Standards Alignment](agent-standards-external-alignment.md) companion. That document is
the single source of truth for cross-standard gap analysis, synergy, augmentation boundaries, and
venue allocation. The informative
[Standards Contribution Roadmap](agent-standards-contribution-roadmap.md) owns engagement
sequencing, readiness gates, contribution packages, and go/no-go criteria.

### Enterprise operating-model bridge

The
[Portfolio Aligned Agent and Workforce Operating Standard](four-portfolio-archetype-ai-workforce-operating-standard.md)
is an adjacent enterprise standard, not a member of the agent-assurance family. It owns where
AI coworkers sit in the four portfolios, how business Products and industry value streams relate to
DigitalProducts, how human/AI work is allocated, and how the resulting trace and gaps are assessed.
It composes this family whenever an AI coworker is realized as both a managed DigitalProduct and an
identity-bearing Performer; it does not redefine TAK, GAID, or TAK-JSI controls. PAAW also carries the
family's source-reviewed bridge to the IT4IT Reference Architecture 3.0.1: four functional groups and
seven value streams (PAAW §11.5, §13.3). Members cite those rows rather than keep their own IT4IT map.

## Composition rule

The standards compose around one governed action:

1. `GAID` resolves the enduring AI Coworker identity and the versioned operating profile.
2. `GPP` resolves the envelope: the satisfied Gated Permissions for the actor's Workroom and
   work-shape stage, each traceable to a gate decision in its owning scope; `GPPC` binds that
   authority into an active, issuing-system-bound central-ledger permit and data-sensitivity
   ceiling (with a planned, optional custody warrant companion profile at protected executors).
3. `TAK-JSI` determines whether that profile is qualified for the requested job/activity scope.
4. `TAK` intersects the principal's authority, the coworker's grants, the GPP envelope (the
   route/workflow term of TAK §7.2), the data constraints, and the applicable
   qualification/autonomy ceiling at execution time.
5. `GAID` binds the resulting action receipt, the binding and gate-decision references, and the
   current qualification status back to the identifiable subject.

Three members frame that action rather than sit inside it:

- `CEDC` shapes the work before the action exists. It sizes the job and the session, so the
  coworker that performs step 1 holds a job it can actually carry. It also bounds how many
  children a coordinator may have and how deep delegation may go.
- `SOAP` oversees the work around the action. It keeps every open item owned or held with a named
  reopen event, routes stalls to an owner who can act, and consolidates the day's learning into
  the corpus in the organization's quiet hours.
- `DADS` supplies the judgment the action relies on. It distributes each scope's recorded doctrine
  to jobs and work-shape stages, keeps it current, calibrates it from true, false and maybe
  outcomes, and returns a recommendation that `TAK` and `GPP` still decide on.

No document widens another document's authority:

- a `GAID` claim is not live authorization
- a `TAK-JSI` qualification is not permission to act
- a `TAK` permission is not evidence of job competence
- a `GPP` binding is not a grant; it can only narrow what `TAK` would otherwise allow
- a `GPPC` central-ledger permit is strictly narrowing-only; it can only narrow the effective intersection admitted by `TAK` and never substitutes for `GAID` identity, `TAK-JSI` qualification, or `TAK` runtime confinement
- a `CEDC` envelope is not a grant; it can only narrow what a session is given, or refuse an
  admission
- a `SOAP` oversight finding can trigger a request, never an entitlement
- a `DADS` recommendation is not a grant; `TAK` and `GPP` decide what may happen
- a model card, system card, or generic benchmark is not a job qualification

### Coordinators and workers

The family assigns role classes in one place and their obligations in the members that own them:

| Concern | Owner |
|---|---|
| The coordinator and specialist distinction | `TAK` §11.2 |
| The coordinator and worker role classes, their economy obligations, span, depth and delegation allowance | `CEDC` §8 |
| Recording a job's role class among its activities, separating the classes where one job has both, and qualifying the job | `TAK-JSI` job profile (§7, §7.1); a Workroom's canonical coordinator role is qualified under JSI §8.3 |
| The coordinator's ownership invariant: no open work without a live owner or a typed hold that names its reopen event and that event's owner | `SOAP-04` |
| What either role may actually do | `GPP` envelope, enforced by `TAK` |

## Principle-directed work and MBSE composition

A working-draft amendment makes the governing loop explicit:
scoped principles and evidence inform a recommendation; TAK separately checks
authority and mediates the effect; GAID binds receipts; JSI evaluates the operating
composition and its continuing qualification. Hard constraints precede preference
ranking. The normative owners are [TAK §7.13](trusted-ai-kernel.md#713-principle-directed-decision-contract),
[GAID §10.2.1](GAID.md#1021-principle-directed-execution-binding) and
[JSI §8.4](job-specific-intelligence.md#84-qualification-of-principle-directed-work).
The scopes, doctrine lifecycle and distribution of judgment that feed those clauses are specified
in the working-draft [`DADS`](distributed-agentic-decisioning-system.md); the clauses keep their
owners.

The informative [MBSE composition design](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/blob/250447587496308226abc10aca79ee006ecd10f6/docs/superpowers/specs/2026-09-27-principle-directed-agent-composition-design.md)
connects requirements, work shapes, decisions, controls and outcome evidence using
existing modeling approaches. It is an implementation profile proposal, not a new
general-purpose modeling language or a claim of full interchange conformance.
These amendments and their proposed assertions still require independent review
and execution evidence. Existing implementations do not become conformant by
publishing the amended text.

## Gated permissions and approval fatigue

Per-call approval fails in practice because people stop reading prompts, and blanket approval
fails because it removes the decision altogether. `GPP` places the decision at the class of work:
one recorded decision by the owning scope admits a bounded capability set for a work-shape stage,
`GPPC` operationalizes that decision as a revocable, system-bound permit in a hash-chained central
ledger (see the [GPPC Plain-English Explainer](gppc-explainer.md)), and `TAK` enforces the
effective intersection on every call. The evidence and market context are in the informative
[market and thought-leadership landscape](agent-governance-market-landscape-2026.md).

## Adjacent DPF concepts

| Concept | Relationship to the standards family |
|---|---|
| AI Coworker | DPF's managed dual-aspect concept: a DigitalProduct owns lifecycle, release, component, and deployment truth; BusinessProductOffering owns commercial terms, OperationalServiceOffering owns service commitments, and CoworkerOffer/CoworkerEngagement own coworker-service terms and acceptance. An AgentSubject/Performer carries a `GAID`, operating profile, job qualifications, assignments, and runtime authority under `TAK` |
| Portfolio Aligned Agent and Workforce Operating Standard | Owns enterprise portfolio, Product, industry-flow, work-allocation, human/AI composition, conformance, and gap semantics around the agent-assurance family |
| Decision scopes (WWMD, WWWD, WSID) | DPF's names for the platform, organization and profession scopes whose registration, precedence and doctrine lifecycle `DADS` specifies |
| [WSID](job-specific-intelligence.md#81-wsid-and-vector-decisioning) | Owns profession and craft doctrine: the knowledge, techniques, evidence practices, and decision axes a job requires |
| JSI | Composes job requirements, WSID material, data/tool/model constraints, evaluations, and outcome evidence into a qualification lifecycle |
| [Proactivity](job-specific-intelligence.md#61-proactivity-is-not-autonomy) | Expresses how readily a coworker should initiate or continue work; it cannot widen authority, qualification, or a regulatory/data ceiling |
| [Earned autonomy](trusted-ai-kernel.md#712-proactivity-earned-autonomy-and-assurance-posture) | The runtime permission level justified by evidence for a specific `(coworker × activity × risk)` scope |
| [Golden Triangle](job-specific-intelligence.md#62-the-golden-triangle-is-not-a-qualification-score) | Compiles human cost/quality/time posture into effort, model tier, verification depth, review depth, and retries; it allocates assurance resources but does not prove competence |
| [Data stewardship](job-specific-intelligence.md#10-data-stewardship-requirements) | Establishes the classification, quality, provenance, use, retention, residency, and accountable ownership constraints that both qualification and runtime routing must honor |
| Context engineering standards | DPF's [per-call standard](context-engineering-standards.md) for prompt, tool-definition and tool-result economy; under `CEDC` it is the per-call layer beneath job and session sizing |
| Four portfolios | The partition DPF uses for `CEDC`: coworker scope, tools and corpus divide along portfolio lines first, scaled to the organization's complexity |

## Why the combination matters

Each member solves a different problem, and none is sufficient alone. Identity without
qualification, qualification without an enforced envelope, an envelope without jobs sized to the
model's memory, judgment that never reaches the job that needs it, or all of these without anyone
keeping the work owned and moving: each pairing leaves a gap that shows up in real operations. The aim of the family is that an organization
implementing all of them together gets AI coworkers that are identifiable, qualified, permitted,
sized, guided by current judgment, overseen and improving. DPF intends to be a reference implementation of that combination, packaged so that
each company archetype receives it out of the box; parts of that substrate exist today, and
no working-draft member is claimed as implemented. The standards themselves are written to be
usable independently of DPF.

## Word editions

The standards listed below and the white paper are also published as Word documents, generated from the Markdown
above by `pnpm docs:agent-standards`. The Markdown is the source of truth; the Word file is a
publication snapshot and carries its generation date. `DADS`, `SOAP` and `CEDC` have no Word edition
yet.

| Document | Word edition |
|---|---|
| Trusted AI agent governance white paper | [Trusted-AI-Agent-Governance-White-Paper.docx](/architecture/Trusted-AI-Agent-Governance-White-Paper.docx) |
| `TAK` — Trusted AI Kernel | [Trusted-AI-Kernel-Architecture.docx](/architecture/Trusted-AI-Kernel-Architecture.docx) |
| `GAID` — Global AI Agent Identification | [GAID.docx](/architecture/GAID.docx) |
| `TAK-JSI` — Job-Specific Intelligence | [Job-Specific-Intelligence.docx](/architecture/Job-Specific-Intelligence.docx) |
| `GPP` — Gated Permissions Process | [Gated-Permissions-Process.docx](/architecture/Gated-Permissions-Process.docx) |

## Source-of-truth rule

Normative requirements belong in exactly one standard:

- runtime controls go in `TAK`
- identity and claim-envelope controls go in `GAID`
- job qualification controls go in `TAK-JSI`
- the gate-to-capability binding model, its vocabulary, completeness checks and efficacy
  measures go in `GPP`; `GPPC` owns permit-record and admission semantics (central permit ledger,
  cascading attenuation, revocation, and `DADS` ceiling interlocks, plus the planned informative
  custody warrant profile), while execution-time enforcement remains `TAK`
- coworker job and session sizing, coordinator span and depth, roll before compaction, and the
  split trigger go in `CEDC`; per-call prompt and tool economy stays with the implementation's
  context-engineering standard, which serves as CEDC's per-call layer
- oversight, ownership and holds, the live work graph and its impact queries, and the consolidation
  cycle go in `SOAP`
- decision scopes and precedence, the doctrine, ruling and precedent lifecycle, attachment of
  judgment to jobs and work-shape stages, risk and governance decision inputs, stakes thresholds,
  and decision calibration go in `DADS`
- enterprise portfolio, Product/value-flow, work-allocation, and dual-aspect controls go in the
  [Portfolio Aligned Agent and Workforce Operating Standard](four-portfolio-archetype-ai-workforce-operating-standard.md)

White papers, conformance rubrics, diagrams, DPF assessments, and generated Word files are derived
companions. They may summarize the standards but must link back to the canonical normative source.

External crosswalks are derived companions and belong in
[agent-standards-external-alignment.md](agent-standards-external-alignment.md). Submission
execution guidance belongs in
[agent-standards-contribution-roadmap.md](agent-standards-contribution-roadmap.md). Specific
technical requirements remain with the normative owner named above.
