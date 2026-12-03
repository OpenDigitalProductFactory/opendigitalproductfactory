# Complete protected-authority keys for one S5 v2 attempt

**BI-4DC2B9AE · Candidate for independent review.** S6 owns the read on the DPF installation that admitted the attempt. S5 (BI-687E7D81) supplies exact launch correlation, T2 (BI-67B2B608) owns subject-lineage facts, and DPF2 Control owns receiving acceptance and its local floors. This design does not enable a route or admit a session.

## Outcome and acceptance

**OBJ-01.** DPF2 can identify every applicable authority floor for one authenticated S5 v2 attempt. An owner that cannot prove the set complete returns a typed hold.

| Acceptance ID | Objective | Statement |
| --- | --- | --- |
| AC-1 | OBJ-01 | Pin the separate, versioned request and complete-or-held response contract by exact repository commit and contract-file blob hashes before implementing the read. |
| AC-2 | OBJ-01 | The owning installation computes one S6 qualification key and one T2 subject-binding key per applicable canonical Principal and WorkroomParticipant lineage from coherent current owner facts. It stores no key set. |
| AC-3 | OBJ-01 | Missing, ambiguous, stale and incomplete coverage hold. A grant string, epoch value or unverified caller tuple never substitutes for a key. Neither an empty nor a qualification-only set is complete. |
| AC-4 | OBJ-01 | S5 v2 launch bytes and semantics and S5 v1 behavior are unchanged. |
| AC-5 | OBJ-01 | The S5 owner supplies receiving evidence that the authenticated v2 launch resolves to the exact owner-side binding, not a sibling or reconstructed attempt. |

## Research & benchmarking

Source inspected at `c8c09e60a4e223f241b1ad8d382dd52d96353ba7`. S6 BI-5A866218 finished in #7247 at `4e7b9d8613`. The S5 v2 compatibility contract landed in #7292 at `2482ebb3`. This is source evidence, not a runtime join or receiving test.

| Where the join should come from | What this exact source establishes |
| --- | --- |
| [S6 binding and effect](../../../apps/web/lib/workroom-runtime/runtime-commit.server.ts), lines 103–129; [binding definition and reader](../../../apps/web/lib/workroom-runtime/protected-execution-binding.ts), lines 16–33, 62–65, 87–89, 109–115, 123–156 | The command checks the exact admitted target and stores the binding in the existing Workroom workspace record with a pending effect. Resolve the exact Workroom, then its unique session and stage attempt. The binding pins the installation, host, receiver, registration, origin, worktree and qualification. It does not contain the S5 binding and permit or the T2 lineages. |
| [S6 transport](../../../apps/web/lib/workroom-runtime/protected-execution-transport.server.ts), lines 26–34 and 43–59; [protected authority control](../../../apps/web/lib/workroom-runtime/protected-authority-control.server.ts), lines 9–12, 25–30, 37–72 and 119–139 | The route checks the authenticated receiver against the pinned host and registration. The current positive read re-resolves one binding and returns just the qualification key and its revision and expiry. The floor ACK goes the other way, from one revocation key to exact affected attempts. It cannot establish complete keys for an attempt. |
| [S5 v2 validators](../../../packages/validators/src/workroom/s5-governed-operations.ts), lines 4–10, 43–67 and 112–133; [launch v2 custody](../../../packages/validators/src/workroom/s5-launch.v2.contract.md), lines 5–15; [shared authority fields](../../../packages/validators/src/workroom/s5-launch.ts), lines 36–43 and 58–66 | The authenticated v2 envelope carries issuer, audience, host, Workroom, session, stage, stage attempt and S6 epoch, with the subject and binding/permit/grant references. The matcher expects independent current facts. The envelope does not identify the owner-held Principal and membership fence lineages by itself. |
| [S5 admission](../../../apps/web/lib/workroom-runtime/s5-admission.server.ts), lines 108–134; [existing v1 emitter](../../../apps/web/lib/workroom-runtime/s5-launch-projection.server.ts), lines 33–46 and 64–67; [rehearsal owner reads](../../../apps/web/lib/workroom-runtime/s5-rehearsal-owner.server.ts), lines 61–111, 119–128 and 135–159 | The composer joins a locator to the current assignment and binding, but takes the admitted subject from a port. The v1 emitter is not a v2 owner adapter. The rehearsal shows a **synthetic-only** join from room and TaskRun to credential, binding, permit, Principal and local GAID. There is no live exact-v2 join to the admitted Principal and WorkroomParticipant at this revision. S5 must prove it for this read. |
| [Principal and PrincipalAlias](../../../packages/db/prisma/schema/core-identity.prisma), lines 229–246, 306–311 and 327–338; [WorkroomParticipant](../../../packages/db/prisma/schema/work-coordination.prisma), lines 595–613 | Principal holds the canonical semantic `principalId` separately from its relational row ID. The exact Workroom participant holds its own row ID, the room, the relational Principal foreign key, lifecycle and role context, unique per room and Principal. The records hold present identity and membership, not monotonic, restore-safe subject-binding revisions. |
| [Exact-room access](../../../apps/web/lib/work-management/workroom-agent-access.server.ts), lines 44–50, 60–73 and 93–113; [local alias helper](../../../apps/web/lib/identity/principal-linking.ts), lines 536–573; [S6/T2 agreement](../plans/2026-11-25-workroom-execution-host-routing.md#companion-subject-binding), lines 103–111 | Use the room owner's exact membership predicate and T2's independent canonical identity association. The existing GAID Map does not prove uniqueness. No producer of opaque, monotonic T2 authority-binding lineages was found at this revision. The agreement leaves those facts with T2 and rules out timestamps and the WorkroomActivity sequence as substitutes. BI-67B2B608 is open. |

Three comparisons informed the boundary:

- **Zanzibar's zookies.** Adopt a coherent authority snapshot so independently changing membership and authority cannot yield a mixed answer. Do not introduce a global ACL store or client-selected freshness with a zookie. [Zanzibar, §§2.2 and 2.4.4](https://www.usenix.org/conference/atc19/presentation/pang)
- **Kubernetes TokenReview.** Adopt independent audience verification from the authentication boundary. Do not treat an authentication bit or token audience as proof of the complete lineage set. This operation does not accept tokens in its body or become a generic token reviewer. [Kubernetes TokenReview v1](https://kubernetes.io/docs/reference/kubernetes-api/definitions/token-review-v1-authentication/)
- **OAuth token introspection.** Adopt a restricted, live query to the current authority owner. Do not publish claims from underlying credentials, use OAuth introspection as the wire format or make a held result reveal other tenants' state. Retain the S6 route's existing audience/resource binding. [RFC 7662, §§2.1–2.2](https://www.rfc-editor.org/rfc/rfc7662.html#section-2.1) · [RFC 8707](https://www.rfc-editor.org/rfc/rfc8707.html)

## Placement and decision for review

DI-21A91C549250 puts the read at the S6 owner interface, and DI-46EFC90A8C65 puts the follow-up here without reopening BI-5A866218. A DPF2 raw-lineage export would split authority. Returning only the S6 qualification would omit the two subject-lineage classes.

The positive read cannot run on current source. The independent reviewer must disposition one of these two options explicitly:

1. **Bring the producer into this item.** Expand delivery to include the T2-owned producer and coordinate all canonical identity and membership change paths with T2. This may shorten the end-to-end path if T2 transfers that scope. It would require durable, restore-safe revision state in or alongside the existing owner records where that fact is absent, including coverage of the fenced membership schema if needed. It is not authority to edit `packages/db/prisma/schema/work-coordination.prisma`, and it leaves S5 correlation as a separate receiving obligation.
2. **Depend on T2 and hold until it can prove lineage. Recommended.** Keep BI-67B2B608 as producer and BI-687E7D81 as correlation owner. The contract can be pinned against synthetic fixtures and explicit holds. A request that passes authentication and exact lookup but cannot obtain the T2 producer returns `lineage-unavailable`. No positive path ships until both owners' joined evidence exists. T2 must still demonstrate durable owner revisions and restore safety, with any storage or held-path edits governed in T2.

Neither option stores or exports a derived key-set ledger. No plan, scope transfer or editor release follows from this recommendation. BI-960BD96F and #7348 stay separate.

## Contract and completeness

Publish `s6-protected-authority-read.v1` beside the S5 validators, with JSON Schema, Zod types, contract prose and synthetic vectors. The request carries the exact v2 attempt locator (Workroom, session, stage, stage attempt and launch epoch) and receiver locator (source installation, host, receiver and registration). These must match the authenticated route and trusted current S5 and S6 records. The request carries no authority key, Principal, membership, binding, permit, grants or credential. The owner resolves those facts independently. An unauthenticated or foreign caller gets the existing transport refusal before discovery.

For an authenticated request, extend the S6 live-read boundary without changing the existing single-key function's contract. Locate the pinned binding and the S5 owner's exact current launch/admission, matching the full versioned attempt, issuer, audience, host, registration, origin and admitted authority (including the resolved binding and permit). Require current qualification, active assignment and independent T2 identity and exact admitted membership coverage in one consistent owner snapshot, or an equivalent fenced read that detects a changing input. Reject expiry and comparisons across revisions or lineages. Do not infer membership from room visibility, coordinators' roles, same-person aliases, the launch subject or a roster scan.

The complete result echoes the exact correlated attempt and receiver and returns only the canonical four-field keys. Produce one qualification key using the current owner qualification reference. Derive subject scopes from opaque T2 owner references for every Principal and WorkroomParticipant on which the exact admission depends. The admitted subject must supply its Principal scope and its exact participant scope. Extra subjects are included only when the independent admission record makes their lineages applicable. Prove expected coverage and emitted coverage agree in both directions, including distinct scopes for Principal and membership, before emitting anything. Distinct owner lineages that collapse to the same tuple are ambiguous. Reject duplicate keys rather than letting a set silently erase lineage. Sort the qualification key first, then subject keys by ASCII scope reference. Return no subset when any required source is missing.

| Held code | Meaning |
| --- | --- |
| `missing` | An authorized exact lookup cannot find the attempt, bound receiver or required current admission. |
| `ambiguous` | More than one owner record fits, or distinct lineages collide. |
| `stale` | A located binding, epoch, assignment or lineage changed, expired, regressed or was revoked. |
| `incomplete` | The owner cannot prove coherent and exhaustive coverage, or the set exceeds the v1 bound. |
| `lineage-unavailable` | The authoritative T2 producer is not available to establish subject lineage. |

Holds include no keys or detail about other candidates. A timeout or invalid wire record is not an owner answer, and the receiver holds locally. The wire parser can check shape, unique keys, receiver partition and the minimum required key kinds. Only owner evidence proves that every applicable lineage is represented. The key set is not a set of revisions, an authorization, a cache or permission to retry. DPF2 must separately verify current per-key authority and apply every floor against the exact attempt in its existing workspace transaction before the protected transition. A revision is never an `authorityScopeRef`. No v1 fallback, new transport, mirror, floor store, release or activation.

## Bounds and later acceptance

Look up one Workroom and its bounded existing S6 binding list (64 bindings at this source). T2 and S5 lookups must stay scoped to that one admission and its indexed owner relations. Propose up to 64 keys on the v1 wire as an explicit candidate ceiling, not a claim about the size of a room or about capacity already tested. Detect overflow with one excess result or equivalent completeness proof and hold the whole request. No partial pages or scans across rooms or installations. EP-INPLATFORM-CODING owns any later larger-set contract and receiving proof.

The independent review checks scope ownership, exact correlation, the disposition of the T2 dependency, and whether the wire can mistake a partial answer for complete. S5 receiving evidence must pin the exact v2 source and show a positive joined match and refusals for a sibling attempt, wrong receiver/host, stale epoch, different origin and changed binding or permit. The later S6/DPF2 conformance must exercise missing and colliding subject scopes, distinct applicable members, revoked membership, expiry, restoration, overflow, a lineage change during the read and the receiver refusing a stale per-key floor. Fixtures alone prove shape only. Runtime and receiving results are unrun.
