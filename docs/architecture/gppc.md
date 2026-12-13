---
title: Gated Permission Process Control (GPPC) — Central Ledger Specification
description: Normative, vendor-neutral specification for GPPC v0.20 — a tamper-evident central permit ledger, issuing-system-bound execution tickets, monotonically attenuated sub-delegation, and data-sensitivity ceiling interlocks for humans and AI agents, plus an informative planned Custody Warrant companion profile.
lastUpdated: 2026-12-13
---

**Document Status:** Open Working Draft (`v0.20.0`) · **Audience:** Security architects, platform engineers, standards assessors, and governance leads  
**Schema Dialect:** JSON Schema Draft `2020-12` ([`gppc-central-ledger-permit.schema.json`](/schemas/gpp/v0.20.0/gppc-central-ledger-permit.schema.json), [`common.schema.json`](/schemas/gpp/v0.20.0/common.schema.json), `additionalProperties: false`)  
**Companion Reading:** [GPPC Plain-English Explainer Paper](gppc-explainer.md) · [Gated Permissions Process (`GPP`) Modeling Draft](gated-permissions-process.md) · [Trustworthy AI Agent Standards Family](agent-standards-family.md)

---

## Abstract

**Gated Permission Process Control (`GPPC`)** is an open, implementation-agnostic specification for governing operational authority across workforces composed of **humans and AI agents**. Building on the [Gated Permissions Process (`GPP`)](gated-permissions-process.md) binding model, `GPPC v0.20` defines a **closed-loop process control plane** grounded in three normative portable mechanisms:

1. **One tamper-evident, single-organization Central Permit Ledger** maintained as append-only, SHA-256 hash-chained records across permits, revocations, and execution receipts.
2. **Issuing-system-bound "Ticket to Ride" permits** that replace ambient Role-Based Access Control (RBAC) entitlements with explicit, revocable, time- or transaction-bounded authorization artifacts.
3. **Cascading, monotonically attenuated sub-delegation** down an acyclic reporting hierarchy, paired with orthogonal **data-sensitivity ceiling interlocks** and **atomic cascading revocation**.

An informative, non-normative **Custody Warrant Profile (Planned)** is also outlined in §6 for implementations that wish to pair ledger receipts with short-lived, single-use execution proofs at protected executors.

`GPPC` is strictly **narrowing-only** and **fail-closed by default**. It does not prescribe a specific programming language, database engine, model vendor, or orchestration framework.

---

## 1. Normative Conventions and Architectural Placement

### 1.1 Requirement Keywords

The key words `MUST`, `MUST NOT`, `REQUIRED`, `SHALL`, `SHALL NOT`, `SHOULD`, `SHOULD NOT`, `RECOMMENDED`, `MAY`, and `OPTIONAL` in normative sections (§1–§5 and §7) of this document are to be interpreted as described in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals. Informative sections (§6 and §7.4) do not define normative `GPPC v0.20` conformance requirements.

### 1.2 Normative References

- **RFC 8259:** The JavaScript Object Notation (JSON) Data Interchange Format.
- **RFC 8785:** JSON Canonicalization Scheme (JCS) — deterministic key-sorted UTF-8 serialization used prior to SHA-256 hashing.
- **JSON Schema Draft 2020-12:** Schema validation with `"additionalProperties": false` enforced on normative schema objects.
- **ISO 8601 / RFC 3339 (UTC):** Exact UTC instants (`YYYY-MM-DDTHH:MM:SS(.sss)?Z`) verified without calendar rollover.

### 1.3 Relationship to Companion Standards (`GPP`, `TAK`, `GAID`, `TAK-JSI`, `DADS`, `SOAP`)

`GPPC` belongs to the [Trustworthy AI Agent Standards Family](agent-standards-family.md) and preserves strict single-owner separation across companion specifications. The public GPP working draft 0.20 defines the binding model; GPPC v0.20 is an independently versioned central-ledger specification. When a control belongs to a companion standard, `GPPC` binds to it rather than duplicating or overriding it:

| Standard | Normative Question Owned | Composition Relationship with `GPPC` |
| --- | --- | --- |
| **[`GPP`](gated-permissions-process.md)** (Gated Permissions Process) | Which owning-scope decision admits a class of tool use for a work-shape stage, and is the binding model complete? | `GPPC` operationalizes `GPP` stage bindings into a closed-loop central permit ledger and cascading delegation tree (with a planned, informative Custody Warrant companion profile in §6). |
| **[`GAID`](GAID.md)** (Global AI Agent Identification and Governance) | Who is this actor, which operating profile is active, and how are identity claims and receipts verified? | `GAID` supplies enduring actor identity (`issuerActorId`, `recipientActorId`, `actorId`) from the trusted host boundary. A `GAID` identity claim is never live authorization. |
| **[`TAK-JSI`](job-specific-intelligence.md)** (Job-Specific Intelligence) | Is this operating profile empirically qualified for this job, activity, data scope, and risk context? | `TAK-JSI` supplies job-qualification preconditions. A qualification badge `MUST NOT` substitute for an active `GPPC` permit, and a `GPPC` permit does not prove job competence. |
| **[`TAK`](trusted-ai-kernel.md)** (Trusted AI Kernel) | May this action execute right now under OS confinement, credential custody, and effective-permission intersection? | `TAK` enforces runtime mediation, OS/filesystem/network confinement, and five-way effective-permission intersection. `GPPC` owns permit-record and admission semantics and narrows what `TAK` may admit; execution-time enforcement remains `TAK`. |
| **[`DADS`](distributed-agentic-decisioning-system.md)** (Distributed Agentic Decisioning System — working draft) | Which owning scope's recorded judgment (`WWMD`, `WWWD`, `WSID`) applies to this decision, and how is it attached and calibrated? | `DADS` owns decision scopes (`WWMD`, `WWWD`, `WSID`), doctrine, and precedence (and composes with `TAK-JSI` data stewardship). Every `GPPC` permit embeds an orthogonal `dadsBinding` data-sensitivity ceiling (`public < internal < confidential < restricted`), destination allowlist, and transformation floor that `GPPC` enforces fail-closed on execution and ledger reads. |
| **[`SOAP`](systemic-oversight-and-progression.md)** (Systemic Oversight And Progression — working draft) | Is committed work moving, who owns the current stage, and how are typed holds and shift handoffs recorded? | `SOAP` owns the live work graph, typed holds, and shift handoff continuity. `GPPC` supplies verifiable permits and execution receipts referenced by work stages without owning workflow state. |

**Self-Contained Companion Note (`DADS` and `SOAP`):** Both [`DADS`](distributed-agentic-decisioning-system.md) and [`SOAP`](systemic-oversight-and-progression.md) are published working drafts on the [Trustworthy AI Agent Standards Family](agent-standards-family.md) page. `GPPC v0.20` remains completely self-contained for implementation and conformance: every `dadsBinding` vocabulary value, sensitivity ordering rule, and read-redaction rule required for `GPPC v0.20` is defined normatively in §5 and [`common.schema.json`](/schemas/gpp/v0.20.0/common.schema.json), and `GPPC` does not depend on any `SOAP` schema.

#### Non-Widening Composition Invariant

For any governed action, evaluation composes strictly in narrowing order:

```text
  Trusted Host Identity (GAID)
        |
        v
  Job Qualification Precondition (TAK-JSI)          [Competence != Permission]
        |
        v
  Central Permit Ledger & DADS Interlock (GPPC)     [Explicit Ticket + Data Ceiling]
        |
        v
  Optional Custody Warrant Profile (Informative §6) [Planned / Non-Normative in v0.20]
        |
        v
  Runtime Intersection & OS Confinement (TAK)       [Non-Bypassable Execution Boundary]
```

**No layer widens another.** A GPPC permit can only narrow the effective intersection admitted by `TAK`.

---

## 2. Central Append-Only Permit Ledger & Hash-Chain Integrity

### 2.1 Single-Organization Canonical Ledger

1. **Tenant Isolation (`cross-company-isolated`):** Each deployment installation `MUST` maintain **one canonical organization-scoped Central GPPC Ledger** anchored to a single immutable `(companyId, issuingSystemId)` pair. Implementations `MUST NOT` maintain per-agent shadow permission files, unverified local override caches, or cross-tenant shared permit stores. Any issuance, query, revocation, retirement, or execution request whose `companyId` differs from the ledger's `companyId` `MUST` fail closed with `cross-company-isolated`.
2. **Immutable Ledger Structure:** A Central GPPC Ledger comprises four strictly ordered components anchored to `companyId`, `issuingSystemId`, `createdAt`, and monotonic `lastTimestamp`:
   - `hierarchy[]`: The organization's acyclic reporting graph of actors (`person` and `ai-coworker`).
   - `permits[]`: Append-only hash-chained permit issuance records (normatively schema-validated by [`gppc-central-ledger-permit.schema.json`](/schemas/gpp/v0.20.0/gppc-central-ledger-permit.schema.json)).
   - `revocations[]`: Append-only hash-chained revocation records (including cascading descendant invalidations).
   - `receipts[]`: Append-only hash-chained execution evaluation receipts (`allow` and `deny`).

   *(In `GPPC v0.20`, the permit record and shared primitives have published JSON Schemas; the outer ledger container, revocation record, and execution receipt shapes are defined normatively in prose here and in §4.3–§5 and illustrated in the 16 conformance vectors in §7.2.)*

### 2.2 Tamper-Evident SHA-256 Hash Chains (`N29`)

1. **Canonical Preimage Hashing:** Every record appended to `permits[]`, `revocations[]`, and `receipts[]` `MUST` compute its digest (`recordHash`, `revocationHash`, `receiptHash`) as `sha256:<64-lowercase-hex>` over the RFC 8785 canonical JSON serialization of all record claims excluding the digest field itself.
2. **Linkage Invariant:** The first record in each chain `MUST` set `previousRecordHash` / `previousRevocationHash` / `previousReceiptHash` to `null`. Every subsequent record `MUST` set its previous-hash pointer to the exact hash of the immediately preceding record in that chain.
3. **Pre-Operation Stored-Ledger Integrity Verification:** Before performing **any** permit issuance, read projection, revocation, actor retirement, or execution evaluation against an existing ledger, the ledger engine `MUST` verify stored state:
   - Unbroken SHA-256 hash linkage and recomputed content digests across all stored permits, revocations, and receipts;
   - Unique identifiers within each stored chain (no duplicate stored `permitId`, `revocationId`, or `receiptId`);
   - Consistent `companyId` and `issuingSystemId` bindings across all stored chained records;
   - Acyclicity of `hierarchy[]` (cycles fail closed with `hierarchy-cycle-rejected`); and
   - Monotonic non-decreasing stored UTC timestamps bounded by `createdAt <= recordTimestamp <= lastTimestamp`.
4. **Fail-Closed Stored-Tamper Response (`N29`):** Any broken link, altered stored claim, forged hash, stored duplicate record ID, missing stored record, or stored timestamp rollback `MUST` immediately fail closed with `deny` (`ledger-chain-tampered`). Stored-state tampering (`ledger-chain-tampered`) is distinct from malformed incoming requests (`schema-validation-failed`) and incoming backdated timestamps (`permit-not-yet-valid`).

### 2.3 Strict UTC Monotonicity & Half-Open Validity Windows

- All timestamps (`issuedAt`, `expiresAt`, `revokedAt`, `retiredAt`, `evaluatedAt`) `MUST` be strict UTC ISO-8601 instants ending in `Z`, parsed without calendar rollover (for example, February 30 is invalid). A malformed timestamp on an incoming request fails closed with `schema-validation-failed`.
- Valid UTC timestamps on incoming operations appended to or evaluated against the ledger `MUST` be monotonically non-decreasing (`eventTimestamp >= ledger.lastTimestamp`); an incoming backdated operation fails closed with `permit-not-yet-valid`.
- Permit temporal validity is **half-open** `[issuedAt, expiresAt)`:
  - `now < issuedAt` -> `deny` (`permit-not-yet-valid`)
  - `expiresAt != null && now >= expiresAt` -> `deny` (`permit-expired`). Exact boundary equality (`now === expiresAt`) is expired.

---

## 3. Permit Issuance, Prose Standing Grants & System-Bound Tickets

### 3.1 "Ticket to Ride" vs. Ambient RBAC (`N27`, `N26`, `P25`)

Static Role-Based Access Control (RBAC) derives ambient, long-lived entitlements from directory group membership or executive title. Under autonomous agent execution, ambient privilege amplifies prompt injection, enables cross-environment replay, and persists long after a task ends.

`GPPC` replaces ambient entitlement with an explicit **"Ticket to Ride"** execution contract:

1. **Zero Ambient Execution (`N27`):** Organizational hierarchy rank, oversight roles (`company-read-all`), and broad human `authorityEnvelope` declarations `MUST NOT` authorize gated execution without an active permit. Any execution request presenting `permitId: null` or omitting an active permit `MUST` fail closed with `deny` (`gppc-ticket-required`) and record a hash-chained refusal receipt.
2. **Immutable Issuing-System Binding (`N26`, `P25`):** Every ledger and every permit `MUST` bind an immutable `issuingSystemId` identifying the specific control-plane authority (for example, `sys:prod-control-plane` vs. `sys:dev-lab-control-plane`), included inside every `recordHash` and `receiptHash` preimage. Every execution request `MUST` carry a host-authenticated `targetSystemId`. If `targetSystemId !== ledger.issuingSystemId` OR `targetSystemId !== permit.issuingSystemId`, evaluation `MUST` fail closed with `deny` (`issuing-system-mismatch`).
3. **Binding Modes & Elastic Workforce Lifecycles (`P25`):**
   - `bindingMode`: `"transactional"` (pinned to one policy transaction) or `"time-windowed"` (bounded shift or maintenance window with mandatory finite expiry).
   - `actorLifecycle`: `"permanent"`, `"temp-employee"`, or `"ephemeral-coworker"`. Temporary human contractors and short-lived task-scoped AI agents onboard into the exact same acyclic hierarchy and execute strictly under system-bound, finite-window tickets.

### 3.2 Dual Issuance Paths & Fail-Closed Non-Inflation (`P21`, `P22`, `N21`, `N24`)

`GPPC` cleanly separates **perpetual standing governance doctrine** (owned by organizational/platform/profession policy) from **bounded execution permits** (owned by the Central GPPC Ledger) via two issuance paths:

| Issuance Path | Default `bindingMode` | Anchor Field | Expiry Requirement | Primary Use Case |
| --- | --- | --- | --- | --- |
| `durable-policy-transactional` (`P21`) | `transactional` | Non-null `policyDecisionRef` | `SHOULD` carry finite `expiresAt > issuedAt` when bounded (`null` allowed for policy-governed transactions) | Deterministic transaction tickets minted from ratified policy decisions |
| `prose-compiled-standing` (`P22`) | `time-windowed` | Non-empty verbatim `proseGrantExcerpt` (1–1000 chars) | `MUST` carry finite `expiresAt > issuedAt` | Human-authorized shift or operational windows (e.g., 10-hour release window) |

Permits issued via `durable-policy-transactional` `SHOULD` carry a finite `expiresAt` (`expiresAt > issuedAt`) whenever a bounded execution window applies, whereas permits issued via `prose-compiled-standing` `MUST` carry a finite `expiresAt > issuedAt`.

Every permit `MUST` enforce four **Fail-Closed Non-Inflation Rules**:

1. **Human Authority Backing (`N21`):**
   - A root permit (`parentPermitId: null`, `delegationDepth: 0`) `MAY` be issued **only** by an active `person` actor whose registered `authorityEnvelope` covers every requested `allowedScopes` entry, `dadsCeiling`, and `permittedDestinations`.
   - An `ai-coworker` `MUST NEVER` issue a root permit (policy or prose). An AI coworker `MAY` issue a permit **solely** as a monotonically attenuated child (`parentPermitId != null`) of an active `delegable: true` parent permit that it currently holds. Violation fails closed with `prose-issuer-unbacked`.
2. **Disjoint Scopes and Explicit Exclusions (`N24`):**
   - `allowedScopes` (minimum 1, maximum 64 unique scope identifiers) and `explicitExclusions` `MUST` be disjoint at issuance (`prose-scope-excluded`).
   - Any scope present in the issuer's `authorityEnvelope` (root) or the parent's `allowedScopes` (child) but omitted from this permit's `allowedScopes` `MUST` be appended to `explicitExclusions`. Because [`gppc-central-ledger-permit.schema.json`](/schemas/gpp/v0.20.0/gppc-central-ledger-permit.schema.json) enforces `maxItems: 64` on `explicitExclusions`, any issuance where declared plus auto-appended exclusions would exceed 64 unique entries `MUST` fail closed with `schema-validation-failed`.
   - At execution time, `explicitExclusions` are checked first (`prose-scope-excluded`), followed by membership in `allowedScopes` (`prose-scope-not-allowed`). **Unstated scopes default fail-closed to excluded.**
3. **Immutable Hard Floors:** `hardFloors[]` records non-negotiable operational invariants (for example, `"tests-must-pass"`, `"no-schema-drop"`) that propagate monotonically onto every descendant permit.
4. **Universal Revocability:** Every permit `MUST` carry `"revocable": true`. Irrevocable permits are forbidden by the schema.

---

## 4. Cascading Attenuated Sub-Delegation, Revocation & Actor Lifecycle

### 4.1 Acyclic Reporting Hierarchy (`N30`)

Every organization ledger defines an explicit reporting graph (`hierarchy[]`) of `person` and `ai-coworker` nodes, each naming its `managerActorId` (`null` for top-level roots), `actorLifecycle`, `retiredAt` (`null` while active), `ledgerOversightRole` (`"standard"` or `"company-read-all"`), `dadsClearance`, and optional `authorityEnvelope` (for human root issuers).

- Every non-null `managerActorId` `MUST` reference a registered actor in the same ledger (an unregistered `managerActorId` or duplicate `actorId` in ledger creation fails closed with `schema-validation-failed`).
- The hierarchy `MUST` form a directed forest with **zero cycles and zero self-loops**. Any cycle detected at creation, issuance, read, revocation, or execution `MUST` fail closed with `hierarchy-cycle-rejected` (`N30`).

### 4.2 Six Monotonic Attenuation Invariants (`P23`, `N22`)

When an actor compiles a child permit referencing `parentPermitId != null`, the ledger `MUST` enforce all six invariants simultaneously:

1. **Active Delegable Parent Lineage:** `parentPermitId` `MUST` exist in the same `(companyId, issuingSystemId)` ledger, have `recipientActorId === child.issuerActorId`, carry `delegable === true` (`delegation-parent-not-delegable`), and have an unbroken chain of active, unrevoked, unexpired, non-exhausted ancestors all the way to root (`delegationDepth === 0`). Maximum `delegationDepth` is `16`.
2. **Strict Downward Hierarchy Descent:** `child.recipientActorId` `MUST` be a direct or transitive subordinate of `child.issuerActorId` in the acyclic reporting hierarchy. Lateral peer delegation and upward delegation `MUST` fail closed (`delegation-attenuation-violated`).
3. **Scope Contraction & Floor Inheritance:**
   - `child.allowedScopes ⊆ parent.allowedScopes \ parent.explicitExclusions`.
   - `child.explicitExclusions` `MUST` contain the union of the child's declared exclusions, all `parent.explicitExclusions`, and all scopes present in `parent.allowedScopes` that are omitted from `child.allowedScopes` (failing closed with `schema-validation-failed` if the resulting union exceeds the schema ceiling of `maxItems: 64`).
   - `child.hardFloors` `MUST` contain the union of the child's hard floors and all `parent.hardFloors` (subject to the schema ceiling of `maxItems: 64`).
4. **Temporal Contraction:** Whenever `parent.expiresAt != null`, `child.expiresAt` `MUST` be non-null and satisfy `child.expiresAt <= parent.expiresAt`.
5. **Subtree Usage-Budget Contraction:** Whenever `parent.maxUses != null`, `child.maxUses` `MUST` be a finite positive integer satisfying:
   ```text
   child.maxUses <= max(0, parent.maxUses - subtreeUsedCount(parent) - activeAllocatedChildRemaining(parent))
   ```
   where `subtreeUsedCount(permit)` counts all `allow` execution receipts recorded against `permit` and all of its descendants. At execution time, every ancestor's `maxUses` is re-checked against its subtree consumption so sub-delegation can never amplify a parent's effect budget (`effect-limit-exhausted`).
6. **DADS Containment Contraction:**
   - `rank(child.dadsCeiling) <= rank(parent.dadsCeiling)`
   - `child.permittedDestinations ⊆ parent.permittedDestinations`
   - `transformRank(child.transformationPolicy) >= transformRank(parent.transformationPolicy)` (children may require equal or stricter egress protection, never weaker).

Any violation of invariants 2–6 `MUST` fail closed with `delegation-attenuation-violated` (`N22`).

### 4.3 Atomic Cascading Ancestor Revocation (`N23`)

Revoking any permit `P` appends a single SHA-256 hash-chained `revocation` record listing `targetPermitId: P` and `cascadedPermitIds[]` enumerating every direct and transitive descendant of `P`:

- **Authorization to Revoke:** A permit `MAY` be revoked only by (a) its original `issuerActorId`, (b) a direct or transitive manager of the issuer or recipient in the reporting hierarchy, or (c) an active **human** oversight principal (`actorKind === "person" && ledgerOversightRole === "company-read-all"`).
- **Anti-Subversion Bounds:** A subordinate `MUST NOT` revoke an upward manager's permit (unless the subordinate was the original issuer), and an `ai-coworker` holding `company-read-all` has read-only audit oversight and `MUST NOT` revoke cross-subtree permits (`ledger-read-unauthorized`).
- **Immediate Descendant Cutoff (`N23`):** On any subsequent evaluation of a descendant permit, walking the ancestor chain detects the revoked ancestor and fails closed immediately with `ancestor-permit-revoked`. Revoked permits can never be revived.

```text
  [Depth 0] Human Ops Lead  -->  permit:root (10h, maxUses: 5, confidential)
                                        |
                    sub-delegated       v
  [Depth 1] Release Coord AI --> permit:child-1 (3h, maxUses: 3, internal)
                                        |
                    sub-delegated       v
  [Depth 2] Deploy Worker AI --> permit:leaf-2 (1h, maxUses: 1, public)

  Revoking permit:root appends ONE hash-chained revocation record:
    targetPermitId: "permit:root"
    cascadedPermitIds: ["permit:child-1", "permit:leaf-2"]
  => Next execution on permit:child-1 or permit:leaf-2 FAILS CLOSED (ancestor-permit-revoked).
```

### 4.4 Elastic Actor Retirement & Permanent Audit Retention (`N28`)

When a permanent employee, `temp-employee` contractor, or `ephemeral-coworker` completes their engagement or shift, an authorized manager or active human `company-read-all` oversight principal invokes actor retirement:

1. **Authorization Rules:** Self-retirement, retiring an upward manager, an AI coworker retiring a human person, and an AI `company-read-all` auditor retiring cross-subtree actors `MUST` fail closed (`ledger-read-unauthorized`).
2. **Atomic Cutoff:** The ledger records an immutable `retiredAt` UTC timestamp on the actor's hierarchy node and atomically appends hash-chained revocation records for **every active permit held by or issued by the retired actor, plus all direct and transitive descendants**.
3. **Post-Retirement Refusal (`N28`):** A retired actor `MUST NOT` issue permits, receive permits, revoke permits, query the live ledger, or execute under any residual permit (`actor-retired` / `authority-revoked`).
4. **Immutable Audit Retention:** Retirement `MUST NOT` delete, unlink, or scrub the retired actor's hierarchy entry, historical permits, revocation records, or execution receipts. Surviving reporting-line managers and `company-read-all` oversight principals retain full historical readback (continuously subject to DADS redaction).

---

## 5. Data Sensitivity Ceiling Enforcement & Hierarchical Ledger Visibility

### 5.1 Orthogonal GPPC × DADS Interlock (`N20`)

Action authority and data-containment authority are independent gates; neither may override the other. While [`DADS`](distributed-agentic-decisioning-system.md) is a published working draft on the [Standards Family](agent-standards-family.md) page owning decision scopes and doctrine precedence, this section and [`common.schema.json`](/schemas/gpp/v0.20.0/common.schema.json) define the complete, self-contained `dadsBinding` data-sensitivity ceiling contract required for `GPPC v0.20` conformance. Every GPPC permit `MUST` declare a `dadsBinding` object:

- `dadsCeiling`: Ordered sensitivity tier: `"public" (0) < "internal" (1) < "confidential" (2) < "restricted" (3)`.
- `permittedDestinations`: Non-empty allowlist (1–32 unique IDs) of authorized execution or egress targets (for example, `local-only`, `company-private-vpc`).
- `transformationPolicy`: Ordered egress-protection floor: `"none" (0) < "redact-before-egress" (1) < "tokenize-before-egress" (2) < "local-only-no-egress" (3)`.

Even when a request presents an active, unexpired, system-matched permit whose `allowedScopes` and `maxUses` permit the operation, evaluation `MUST` fail closed if:

- `rank(payloadSensitivity) > rank(permit.dadsBinding.dadsCeiling)` -> `deny` (`dads-ceiling-exceeded`, `N20`); OR
- `destination ∉ permit.dadsBinding.permittedDestinations` OR (`transformationPolicy === "local-only-no-egress"` AND `destination !== "local-only"`) -> `deny` (`dads-destination-disallowed`).

### 5.2 Hierarchical Read Visibility (`P24`, `N25`)

Every ledger read query (`callerActorId`, optional `targetActorId`) enforces strict reporting-tree scoping:

- **Company-Wide Oversight (`ledgerOversightRole: "company-read-all"`):** Authorized executives and audit principals may inspect permits and receipts across all actors in the single company ledger.
- **Standard Actors (`ledgerOversightRole: "standard"`):** Every individual person and AI coworker may inspect **only** permits and execution receipts within `{self} ∪ descendants(self)`.
- **Anti-Peer & Anti-Upward Read (`N25`):** Queries targeting lateral peers, upward managers, disjoint reporting branches, unregistered callers, or foreign companies `MUST` fail closed with `ledger-read-unauthorized` or `cross-company-isolated`.

### 5.3 Mandatory Non-Overridable DADS Redaction on Every Read (`P24`)

Organizational oversight never escalates data confidentiality clearance. On **every** ledger query — explicitly including `company-read-all` audits:

- For each returned **permit**, if `rank(permit.dadsBinding.dadsCeiling) > rank(caller.dadsClearance)`, the projection `MUST` set `dadsRedacted: true` and redact sensitive detail fields (`allowedScopes: []`, `explicitExclusions: []`, `hardFloors: []`, `policyDecisionRef: "[REDACTED:DADS]"`, `proseGrantExcerpt: "[REDACTED:DADS]"`, `revokedReason: null`) while preserving non-sensitive cryptographic lineage (`permitId`, `effectiveStatus`, `dadsBinding`, `recordHash`).
- For each returned **execution receipt**, let `effectiveSensitivity = max(rank(receipt.payloadSensitivity), rank(boundPermit.dadsBinding.dadsCeiling))`. If `effectiveSensitivity > rank(caller.dadsClearance)`, the projection `MUST` set `dadsRedacted: true` and redact `scope` and `reason` to `"[REDACTED:DADS]"` while preserving cryptographic audit metadata (`receiptId`, `verdict`, `code`, `payloadSensitivity`, `receiptHash`).

---

## 6. Informative: Custody Warrant Profile (Non-Normative, Planned)

> **Status: Informative / Planned — Not Part of `GPPC v0.20` Conformance.** This section outlines a planned optional companion profile for environments that want a short-lived, single-use cryptographic execution proof between the Central GPPC Ledger and a protected tool or host executor. Nothing in §6 is required for `GPPC v0.20` conformance; conformance in `v0.20` is determined exclusively by §2–§5 and the 16 normative ledger conformance vectors in §7.

Between the Central GPPC Ledger (which records an `allow` execution receipt) and a protected host or tool executor (which performs a concrete side effect), the planned **Custody Warrant Profile** provides a short-lived, tamper-evident, single-use execution proof pinned to one exact action and target — without creating a second authority store.

### 6.1 Non-Widening Custody Properties

Under this planned profile, every warrant issuance and verification result is designed to be:

- **Mandatory fail-closed gate** (`advisoryOnly: false`): verification gates execution rather than acting as an advisory hint.
- **Non-granting** (`grantsAuthority: false`): a warrant never creates permission on its own.
- **Non-widening** (`widensAuthority: false`): a warrant never exceeds the backing Central GPPC Ledger receipt and permit.

### 6.2 Planned Warrant Claims & Cryptographic Binding

In the planned profile, a custody warrant binds a single execution step via constant-time **HMAC-SHA256** (or an equivalent authenticated MAC/signature) computed over RFC 8785 canonical JSON of:

| Claim Field | Planned Profile Description |
| --- | --- |
| `warrantId` | Deterministic content-derived identifier (`SHA-256` prefix over canonical warrant claims) |
| `gppcPermitId` | Exact `permitId` from the verified Central GPPC Ledger `allow` receipt |
| `gppcReceiptId` | Exact `receiptId` recorded verbatim in the Central GPPC Ledger |
| `gppcReceiptHash` | Exact `sha256:...` digest of the recorded ledger receipt |
| `companyId` | Exact single-company tenant boundary |
| `executionCompartmentId` | Exact execution-compartment identifier isolating the work context |
| `actorId` | Exact authenticated executing actor |
| `normalizedAction` | Exact normalized operation identifier matching `receipt.scope` |
| `targetDigest` | Exact `sha256:...` digest of the normalized target/arguments |
| `nonce` | High-entropy, single-use random token (`22–128` URL-safe characters, screened against credential prefixes) |
| `issuedAtUtc` | Exact UTC issuance instant (`>= receipt.evaluatedAt`) |
| `expiresAtUtc` | Short bounded TTL (`1 ms <= (expiresAtUtc - issuedAtUtc) <= 300,000 ms`, at most 5 minutes) that does not exceed the backing GPPC permit's or any ancestor permit's `expiresAt` |
| `mac` | Constant-time verified HMAC-SHA256 tag computed with a strong signing key (`>= 32` high-entropy bytes) |

### 6.3 Planned Fail-Closed Verification Sequence

A protected executor adopting this planned profile checks all of the following fail-closed before executing any side effect:

1. **Standing Execution-Hold Check:** When the executor reports a standing execution hold or unavailability, verification refuses immediately (`executor-held`). A valid warrant never bypasses a standing execution hold.
2. **Input & Secret/PII Hygiene:** All inputs are validated as strict plain objects with exact allowed keys (rejecting prototype-pollution keys and proxy traps) and screened to reject embedded credentials, bearer tokens, URL userinfo, email addresses, control characters, or local host filesystem paths (`unsafe-secret-or-pii`, `unsafe-input`).
3. **Key Strength & Constant-Time MAC Verification:** Weak signing keys (`< 32` bytes or low byte diversity -> `weak-signing-key`) are rejected, and both `mac` (via constant-time comparison) and derived `warrantId` are verified (`signature-invalid`).
4. **Exact Context Pinning:** Exact equality of `companyId`, `executionCompartmentId`, `actorId`, `normalizedAction`, and `targetDigest` is verified between the warrant and the live execution context (`company-mismatch`, `compartment-mismatch`, `actor-mismatch`, `action-mismatch`, `target-digest-mismatch`).
5. **Half-Open Window Check:** Verification checks `asOfUtc >= issuedAtUtc` (`warrant-not-yet-valid`), `asOfUtc < expiresAtUtc` (`warrant-expired`), and `expiresAtUtc - issuedAtUtc <= 300,000 ms` (`ttl-out-of-bounds`).
6. **Live Central Ledger Re-Verification:** The executor re-verifies the Central GPPC Ledger's full hash-chain integrity (`gppc-ledger-invalid`), confirms the referenced `allow` receipt exists verbatim in the ledger (`gppc-receipt-unverified`, `gppc-receipt-not-allowed`, `gppc-receipt-mismatch`), and confirms that the backing permit, every ancestor permit, and the executing actor are still active, unrevoked, unexpired, and unretired at `asOfUtc` (`gppc-permit-inactive`). Even an unexpired 5-minute warrant is defeated immediately if an ancestor permit is revoked or the actor is retired.
7. **Single-Use Nonce / Warrant Replay Defense:** Verification checks that `warrantId` is not already recorded in an implementation-neutral single-use nonce registry (`warrant-replayed`). Upon admission, `warrantId` is atomically recorded as consumed so the warrant cannot be replayed.

---

## 7. Normative JSON Schema & Conformance Verification Matrix

### 7.1 Permit Schema Contract (`gppc-central-ledger-permit.schema.json`)

The normative `GPPC v0.20` JSON Schema artifacts are published directly alongside this specification:

- **Permit Schema:** [`/schemas/gpp/v0.20.0/gppc-central-ledger-permit.schema.json`](/schemas/gpp/v0.20.0/gppc-central-ledger-permit.schema.json) (`$schema: https://json-schema.org/draft/2020-12/schema`, `schemaVersion: "gppc.central-ledger-permit/0.20.0"`, `additionalProperties: false`)
- **Common Primitives Schema:** [`/schemas/gpp/v0.20.0/common.schema.json`](/schemas/gpp/v0.20.0/common.schema.json) (referenced relatively via `./common.schema.json#/$defs/...`)

The permit schema requires 28 explicit fields:

- **Identity & System Isolation:** `schemaVersion`, `permitId`, `companyId`, `issuingSystemId`
- **Lifecycle & Mode:** `bindingMode` (`transactional | time-windowed`), `actorLifecycle` (`permanent | temp-employee | ephemeral-coworker`), `issuancePath` (`durable-policy-transactional | prose-compiled-standing`), `status` (`active | revoked | expired | exhausted`)
- **Principals & Delegation Lineage:** `issuerActorId`, `issuerKind`, `recipientActorId`, `recipientKind`, `parentPermitId` (`PlainId | null`), `delegationDepth` (`0..16`), `delegable` (`boolean`)
- **Capability & Policy Bounds:** `allowedScopes` (`1..64` unique IDs), `explicitExclusions` (`0..64` unique IDs), `hardFloors` (`0..64` strings), `policyDecisionRef`, `proseGrantExcerpt`
- **Orthogonal Data Containment:** `dadsBinding` (`{ dadsCeiling, permittedDestinations, transformationPolicy }`)
- **Temporal, Volume & Revocation Bounds:** `issuedAt`, `expiresAt` (`UtcTimestamp | null`, mandatory non-null for prose permits), `maxUses`, `usedCount`, `revocable` (`const: true`), optional `revokedAt`, `revokedBy`, `revokedReason`
- **Hash-Chain Integrity:** `previousRecordHash` (`Sha256Digest | null`), `recordHash` (`Sha256Digest`)

Any unknown or undeclared property in an incoming permit submission or request `MUST` be rejected fail-closed (`schema-validation-failed`).

**Schema Scope Note for `v0.20`:** Standalone JSON Schema files are published in `v0.20` for the permit record (`gppc-central-ledger-permit.schema.json`) and shared primitives (`common.schema.json`). The outer ledger container, revocation record, and execution receipt shapes are not yet formalized as standalone JSON Schema files in `v0.20`; their required fields and hash-chain invariants are defined normatively in prose (§2, §4.3, §5) and demonstrated across the 16 conformance vectors below.

### 7.2 GPPC Conformance Matrix

An implementation claiming conformance with `GPPC v0.20` Central Ledger semantics `MUST` pass all 16 deterministic conformance vectors (`P21`–`P25` positive flows and `N20`–`N30` fail-closed negative flows):

#### Positive Conformance Vectors (`P21`–`P25` — Valid Admission & Projection)

| Vector ID | Fixture File | Operation | Scenario & Normative Invariant Verified | Expected Verdict / Code |
| --- | --- | --- | --- | --- |
| **`P21`** | [`P21-gppc-policy-transactional-dads-allow.json`](/conformance/gppc/v0.20.0/vectors/valid/P21-gppc-policy-transactional-dads-allow.json) | `gppc-ledger-execute` | Durable policy transactional permit executes within `allowedScopes`, matching `issuingSystemId`, `dadsCeiling: "confidential"`, and permitted destination `company-private-vpc`. | `allow` / `admitted` |
| **`P22`** | [`P22-gppc-prose-standing-human-10h-allow.json`](/conformance/gppc/v0.20.0/vectors/valid/P22-gppc-prose-standing-human-10h-allow.json) | `gppc-ledger-execute` | Prose-compiled 10-hour standing permit issued by an authorized human executes cleanly within scope, time window, and DADS bounds. | `allow` / `admitted` |
| **`P23`** | [`P23-gppc-cascading-attenuated-subdelegation-allow.json`](/conformance/gppc/v0.20.0/vectors/valid/P23-gppc-cascading-attenuated-subdelegation-allow.json) | `gppc-ledger-compile-prose` | Delegating AI coworker holding a `delegable: true` parent permit compiles a strictly attenuated child prose permit for a direct subordinate (narrower scope, stricter DADS ceiling, explicit exclusions inherited). | `allow` / `admitted` |
| **`P24`** | [`P24-gppc-hierarchical-ledger-read-and-dads-redaction.json`](/conformance/gppc/v0.20.0/vectors/valid/P24-gppc-hierarchical-ledger-read-and-dads-redaction.json) | `gppc-ledger-read` | `company-read-all` oversight principal reads all permits in the company ledger while permits whose `dadsCeiling` exceeds caller `dadsClearance` are automatically projected with `dadsRedacted: true`. | `allow` / `admitted` *(with DADS redaction on higher-ceiling permit)* |
| **`P25`** | [`P25-gppc-issuing-system-bound-temp-ephemeral-allow.json`](/conformance/gppc/v0.20.0/vectors/valid/P25-gppc-issuing-system-bound-temp-ephemeral-allow.json) | `gppc-ledger-execute` | Issuing-system-bound time-windowed GPPC ticket admits an elastic `ephemeral-coworker` executing on the matching control plane (`sys:prod-control-plane`). | `allow` / `admitted` |

#### Negative Conformance Vectors (`N20`–`N30` — Fail-Closed Refusal & Adversarial Defenses)

| Vector ID | Fixture File | Operation | Adversarial / Invalid Condition Verified | Expected Verdict / Code |
| --- | --- | --- | --- | --- |
| **`N20`** | [`N20-gppc-dads-ceiling-escalation-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N20-gppc-dads-ceiling-escalation-denied.json) | `gppc-ledger-execute` | Valid action permit fails closed when payload sensitivity (`restricted`) exceeds permit `dadsCeiling` (`internal`). | `deny` / `dads-ceiling-exceeded` |
| **`N21`** | [`N21-gppc-ai-coworker-unbacked-prose-permit-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N21-gppc-ai-coworker-unbacked-prose-permit-denied.json) | `gppc-ledger-compile-prose` | AI coworker attempts to compile a root prose permit (`parentPermitId: null`) without an active `delegable: true` parent permit. | `deny` / `prose-issuer-unbacked` |
| **`N22`** | [`N22-gppc-subdelegation-attenuation-violation-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N22-gppc-subdelegation-attenuation-violation-denied.json) | `gppc-ledger-compile-prose` | Cascading sub-delegation attempts to widen `dadsCeiling` or extend `expiresAt` beyond its parent permit. | `deny` / `delegation-attenuation-violated` |
| **`N23`** | [`N23-gppc-cascading-ancestor-revocation-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N23-gppc-cascading-ancestor-revocation-denied.json) | `gppc-ledger-execute` | Execution against a child permit fails closed immediately after its parent/ancestor permit is revoked. | `deny` / `ancestor-permit-revoked` |
| **`N24`** | [`N24-gppc-prose-explicit-exclusion-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N24-gppc-prose-explicit-exclusion-denied.json) | `gppc-ledger-execute` | Execution targeting an explicitly excluded scope (`release.drop.tables`) under an otherwise active prose standing permit fails closed. | `deny` / `prose-scope-excluded` |
| **`N25`** | [`N25-gppc-peer-ledger-read-unauthorized-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N25-gppc-peer-ledger-read-unauthorized-denied.json) | `gppc-ledger-read` | Standard actor attempts to inspect a lateral peer actor's permits in the Central GPPC Ledger. | `deny` / `ledger-read-unauthorized` |
| **`N26`** | [`N26-gppc-cross-system-ticket-replay-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N26-gppc-cross-system-ticket-replay-denied.json) | `gppc-ledger-execute` | Valid permit issued on a development/lab control plane is replayed against `sys:prod-control-plane`. | `deny` / `issuing-system-mismatch` |
| **`N27`** | [`N27-gppc-ambient-rbac-without-ticket-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N27-gppc-ambient-rbac-without-ticket-denied.json) | `gppc-ledger-execute` | Executive principal with `company-read-all` oversight and broad `authorityEnvelope` attempts execution with `permitId: null` (ambient RBAC only). | `deny` / `gppc-ticket-required` |
| **`N28`** | [`N28-gppc-actor-retired-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N28-gppc-actor-retired-denied.json) | `gppc-ledger-execute` | Retired `ephemeral-coworker` attempts execution under a residual permit after retirement. | `deny` / `actor-retired` |
| **`N29`** | [`N29-gppc-ledger-chain-tampered-denied.json`](/conformance/gppc/v0.20.0/vectors/invalid/N29-gppc-ledger-chain-tampered-denied.json) | `gppc-ledger-execute` | Permit record in the Central GPPC Ledger carries a forged or modified `recordHash` breaking SHA-256 chain integrity. | `deny` / `ledger-chain-tampered` |
| **`N30`** | [`N30-gppc-hierarchy-cycle-rejected.json`](/conformance/gppc/v0.20.0/vectors/invalid/N30-gppc-hierarchy-cycle-rejected.json) | `gppc-ledger-read` | Cyclic reporting hierarchy (`ops-a -> ops-b -> ops-a`) fails closed before read resolution. | `deny` / `hierarchy-cycle-rejected` |

### 7.3 Normative Ledger Verdict Codes (v0.20)

All normative verdict codes in `GPPC v0.20` correspond 1:1 with the `VerdictCode` enum in [`common.schema.json`](/schemas/gpp/v0.20.0/common.schema.json) (45 enum values total: 22 active GPPC Central Ledger codes below, plus 23 companion `GPP` binding/interoperability codes reserved in the shared enum).

#### GPPC Central Ledger Verdict Codes (22 Codes)

| Code | Verdict | Triggering Condition |
| --- | --- | --- |
| `admitted` | `allow` | Permit issuance, ledger read, or execution satisfied all normative invariants |
| `schema-validation-failed` | `deny` | Incoming request/permit schema violation, undeclared property, malformed UTC timestamp, duplicate incoming `permitId` / `actorId`, unregistered `managerActorId`, or `explicitExclusions` exceeding `maxItems: 64` |
| `cross-company-isolated` | `deny` | Incoming request crossed single-company ledger isolation boundary |
| `issuing-system-mismatch` | `deny` | `targetSystemId` did not match ledger or permit `issuingSystemId` |
| `gppc-ticket-required` | `deny` | Execution attempted with `permitId: null` (ambient RBAC insufficient) |
| `actor-retired` | `deny` | Retired actor attempted issuance, execution, revocation, or live read |
| `hierarchy-cycle-rejected` | `deny` | Reporting hierarchy contains a cycle or self-loop |
| `ledger-chain-tampered` | `deny` | Stored ledger SHA-256 hash chain, recomputed digest, stored duplicate ID, stored tenant/system binding, or stored timestamp monotonicity verification failed |
| `ledger-read-unauthorized` | `deny` | Unauthorized read, cross-subtree revocation, or unauthorized actor retirement |
| `stale-permit` | `deny` | Unknown permit ID or permit recipient mismatch |
| `authority-revoked` | `deny` | Permit directly revoked |
| `ancestor-permit-revoked` | `deny` | Ancestor permit revoked (cascading descendant invalidation) |
| `permit-not-yet-valid` | `deny` | Incoming valid UTC timestamp precedes `permit.issuedAt` or `ledger.lastTimestamp` monotonicity floor |
| `permit-expired` | `deny` | `now >= expiresAt` (exact boundary is expired) |
| `prose-scope-excluded` | `deny` | Scope appears in `explicitExclusions` |
| `prose-scope-not-allowed` | `deny` | Scope omitted from `allowedScopes` |
| `prose-issuer-unbacked` | `deny` | Issuer lacks human `authorityEnvelope` or active `delegable` parent permit |
| `delegation-parent-not-delegable` | `deny` | Sub-delegation referenced a parent with `delegable: false` |
| `delegation-attenuation-violated` | `deny` | Child widened scope, expiry, budget, DADS ceiling/destinations, transformation floor, or hierarchy target |
| `effect-limit-exhausted` | `deny` | Permit or ancestor subtree `maxUses` budget exhausted |
| `dads-ceiling-exceeded` | `deny` | Payload sensitivity exceeds permit `dadsCeiling` |
| `dads-destination-disallowed` | `deny` | Execution destination or transformation policy violates `dadsBinding` |

#### Companion `GPP` Verdict Codes Reserved in `common.schema.json#/$defs/VerdictCode` (23 Codes)

To keep [`common.schema.json`](/schemas/gpp/v0.20.0/common.schema.json) aligned across `GPP` and `GPPC`, `VerdictCode` also defines 23 companion `GPP` stage-binding, situational-trigger, and interoperability verdict codes:

`effect-replayed`, `authority-floor-stale`, `param-digest-mismatch`, `binding-version-widened`, `signer-not-accountable-human`, `grant-revoked`, `revocation-actor-not-grantor`, `outside-delegation-envelope`, `tool-not-in-session-scope`, `unadmitted-craft-capability`, `tool-release-gate-unmet`, `permit-already-used`, `receipt-integrity-invalid`, `gpp-full-combination`, `session-class-decision-required`, `financial-threshold`, `life-or-safety`, `irreversible-business-consequence`, `regulation-change`, `unattested-environment`, `uncertain-effect`, `uncertain-effect-blocks-progress`, `degraded-retrieval-context`.

### 7.4 Informative Custody Profile Refusal Codes (Planned)

> **Non-Normative:** The codes below correspond to the planned Custody Warrant Profile in §6. They are **not** part of `common.schema.json#/$defs/VerdictCode` and are **not** required for `GPPC v0.20` conformance.

| Planned Code | Triggering Condition (Informative §6) |
| --- | --- |
| `executor-held` | Protected executor reports a standing execution hold or unavailability |
| `weak-signing-key` | Signing key shorter than 32 bytes or insufficient byte diversity |
| `ttl-out-of-bounds` | Warrant TTL outside `1..300,000 ms` or extends past permit/ancestor expiry |
| `signature-invalid` | Constant-time MAC or content-derived `warrantId` verification failed |
| `warrant-not-yet-valid` / `warrant-expired` | Verification time outside `[issuedAtUtc, expiresAtUtc)` |
| `warrant-replayed` | Warrant ID already present in the single-use nonce registry |
| `gppc-ledger-invalid` / `gppc-receipt-not-allowed` / `gppc-receipt-unverified` / `gppc-receipt-mismatch` / `gppc-permit-inactive` | Backing ledger, allow receipt, permit lineage, or actor failed live re-verification |
| `company-mismatch` / `compartment-mismatch` / `actor-mismatch` / `action-mismatch` / `target-digest-mismatch` | Warrant claim failed exact binding against live execution context |
| `unsafe-secret-or-pii` / `unsafe-input` | Input contained rejected credentials, URL userinfo, email, host path, control characters, or non-plain objects |

---

## 8. Honest Boundaries and Non-Goals

In keeping with open protocol honesty, `GPPC` explicitly states what it does **not** solve on its own:

1. **Not an OS Sandbox:** `GPPC` validates authority and data ceilings (and, under the planned §6 profile, custody warrants). If an agent runtime can bypass the governed mediation layer via a raw host shell, ambient environment variables, or direct database access, `GPPC` alone cannot stop it. OS confinement and credential custody belong to `TAK` and the host substrate.
2. **Not a Competence Assessment:** An active `GPPC` permit proves an accountable authority admitted a bounded class of action—not that the model or prompt will perform it accurately. Empirical job qualification belongs to `TAK-JSI`.
3. **Not External Exactly-Once Delivery:** Atomic ledger consumption prevents duplicate local permit-budget consumption, but cannot make remote third-party network side effects atomic; uncertain external dispatches must reconcile through verified readback before retry.
4. **Conforming Fixtures Are Not Production Certification:** Passing the 16 normative JSON conformance vectors establishes deterministic protocol behavior against the specification; production assurance still requires host confinement verification, key custody, and observed operational evidence.

---

## Further Reading

- **[Why GPPC? The Plain-English Explainer Paper](gppc-explainer.md)** — Executive and engineering guide to solving approval fatigue and ambient privilege with real-world operational scenarios.
- **[Gated Permissions Process (`GPP`) Modeling Draft](gated-permissions-process.md)** — Stage-level Gated Permission bindings, capability co-occurrence rules, completeness checks, and efficacy measures.
- **[Trustworthy AI Agent Standards Family](agent-standards-family.md)** — Ownership and composition map across `TAK`, `GAID`, `TAK-JSI`, `GPP`, and `GPPC`.
