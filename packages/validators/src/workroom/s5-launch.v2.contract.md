# S5 Workroom launch and governed operations v2

DPF publishes `s5-launch.v2` for the WS3 identity and toolset receiver. Pin the [JSON Schema](s5-launch.v2.schema.json), [TypeScript validator](s5-governed-operations.ts), and [synthetic conformance fixture](s5-launch.v2.ws3.fixture.json) from the same immutable DPF source revision. The JSON Schema verifies structure. Consumers must also apply the cross-field and live-state checks below. Neither format grants authority or enables a live route.

## Admission and custody

Keep [v1](../../../../docs/architecture/workroom-bound-launch-contract-v1.md) unchanged, including its proposal-only coordination mode, pilot limits, and readback rules. A v2 peer must explicitly support v2. Never reinterpret a v1 launch as v2, downgrade a governed operation to a legacy T3 hook, or use generic MCP as a fallback. V2 represents the capacity for governed coordination or bounded coding. It does not register an executor, attest host confinement, publish an effect receipt, or enable a provider session.

Authenticate the DPF issuer and pinned Control audience. Integrity-protect each record in its entirety. Compare issuer, audience, host, Workroom, session, stage, attempt, and positive integer epoch with independent current state. V2 carries the current attempt authorization epoch from the S6 owner. It neither issues epochs nor owns the freshness floor. Refuse an unknown, stale, or future epoch, or a launch no longer valid under the applicable floor. The caller cannot choose the expectation or revive an old attempt.

The existing S5 eligibility composer remains the source of the ceiling. Compose from the admitted GAID and Principal, assigned job, applicable current JSI, explicit active binding and permit, current Workroom stage, live grants, host capabilities, and deployed registry. No role name causes a grant or filters an otherwise permitted action. Repeat the checks at the effect boundary. V2 uses the confined worktree mode for source edits. Unsupported operations, missing target adapters, or an unproved boundary are held. Keep credential custody separate, as in v1. The fixture's two launches are examples rather than defaults or grants.

## Operations

A call carries the launch binding and epoch, one opaque `room-operation:<uuid-v4>`, the operation, a typed normalized target, and the current `bindingRef`, `permitRef`, and required `grantKey`. The required grant comes from the domain owner's existing policy and is checked against the independently resolved action and all live authority requirements. A named grant is not sufficient on its own. Authorization never comes from a role, target string, or reference supplied by the model.

The protected broker resolves the exact immutable `commandRef` through the existing command owner and independently normalizes its complete arguments. The normalized target and authority must match the call. This reference binds arguments that are not part of the target, for example the text of a message. Changing them is a different command. The contract defines no new request store. Where the owner cannot resolve exact arguments and enforce the authority, the route remains held. Raw URLs, mutable aliases, credentials, or arbitrary provider payloads are not governed targets.

| Operation | Normalized target and owning authority |
| --- | --- |
| `get_workroom` | The admitted Workroom and its bounded assignment. The Workroom owner checks read access. |
| `delegate_task` | The admitted Workroom and exact delegated assignment. The coordinator owner checks staffing authority, destination, and the recipient's admitted scope. The parent does not lend its credentials or grants. |
| `t3_thread_send` | Registered environment, project and exact thread. The thread owner checks send authority and all destination restrictions before delivery. |
| `t3_thread_read` | Same thread identity. The thread owner checks read authority without advancing state. |
| `t3_thread_steer` | Same thread identity and exact current run. The thread owner checks steer authority and fences that run before altering it. Never reinterpret steer as a send. |
| `pull_request_create` | Canonical repository, fully qualified base and head branches, exact pinned head SHA. The governed publisher checks creation authority and gates. |
| `pull_request_review` | Canonical repository and positive PR number, with expected head SHA. The review owner checks review authority, qualifications and independence. |
| `pull_request_merge` | Same PR and expected head. The publisher checks queue authority and applicable gates. Queue admission only, never direct merge or branch protection changes. |
| `edit_source` | Exact admitted worktree and authorized source scope. The executor confines the resolved edit to both and verifies the current writer-session approval. |

Only the protected broker generates a fresh operation ID. The canonical owner must compare current state and reserve that ID atomically before the effect may start. The durable reservation binds the authenticated attempt and epoch, exact operation, command, target, and authority. Refuse exact and conflicting replay, including after restart, and refuse if the reservation cannot be proven absent. An uncertain effect does not justify a new ID or resend. Historical observation is separate and does not invoke a handler. The reference matcher assumes this transaction, proves matching only, and does not itself reserve an ID or authorize an effect.

## One writer approval per session

The approval owner records one approved decision covering the exact attempt, epoch, GAID and Principal, active binding, permit and edit grant, worktree, authorized source scope, and validity window. The approval record is not part of the tool arguments or a credential. Verify the current decision and check that its expiry does not extend the launch. Distinct otherwise permitted edits may reuse it without asking again. It is not valid for a sibling session, a different scope, an expired or revoked decision, or a later epoch. Send, steer, delegation and PR decisions continue to respect their own owning authority and consequence gates. Writer approval does not satisfy them.

## Receiving evidence

The fixture makes two different stage and job ceilings representable in the same Workroom. The tests verify v1 compatibility, target shapes, independent attempt and grant matching, stale epoch and replay refusal, and reuse of one synthetic approval for distinct edit calls. This is source-level evidence. The WS3 receiver still owns the versioned adapter, durable claim and current-state bindings, and joined hook-disabled proof. No live provider call, credential, or operational authority is established here.

## T2 subject binding — proposed protected carrier revision

This is the BI-67B2B608 contract candidate, not a change to the current strict S5 v2 payload. Use the existing protected projection and exact attempt-readback operations with a mutually pinned `s5-t2-carrier.v1` carrier revision. A supporting peer parses the existing exact `s5-launch.v2` bytes plus one protected `subjectBinding` attachment. Never insert an unknown field into the v2 JSON body, leak the attachment into model arguments, send an unbound side channel, or downgrade a T2-required start. A peer without this carrier revision holds. [T2 design and source basis](../../../../docs/superpowers/specs/2026-12-03-t2-workroom-attempt-subject-lineage-design.md).

### Launch projection

The attachment has precisely these fields. Treat the examples as synthetic wire values. Decode strictly, with no duplicate object keys, implicit coercion, extra fields or partial authority:

```json
{
  "version": "t2-subject-binding.v1",
  "subject": {
    "principalId": "PRN-00000000-0000-4000-8000-000000000001",
    "gaid": "gaid:priv:dpf.internal:t2-fixture-coordinator"
  },
  "profileFingerprint": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "authorityRevisions": [
    { "lineage": "principal", "authorityScopeRef": "t2:principal:fixture-a", "revision": 7 },
    { "lineage": "workroom-participant", "authorityScopeRef": "t2:participant:fixture-room-a", "revision": 11 }
  ],
  "validFrom": 1795600770000,
  "validUntil": 1795600860000
}
```

- **Subject and profile.** Use the existing S5 subject, reference and JSI fingerprint formats. The redundant subject and fingerprint in the attachment must exactly match the protected launch and its eligible selector. DPF resolves them from the admitted current owner records. DPF2 separately resolves the Store actor and expected `coworkerGaid`/permit/profile, then compares both. A direct echo of the launch into the expected record is invalid.
- **Fence.** Exactly one Principal association and one room participant revision, in that order for v1. Each source-issued positive safe integer has meaning only as an opaque ordering value within its complete authority key. Bind both using S6's existing `ProtectedAuthorityKey`: source installation, exact receiver host, `authorityKind: "subject-binding"`, and the case-sensitive opaque `authorityScopeRef`. The Principal scope is stable across GAID rebind and the participant scope across replacement of the same logical membership. The producer must not mint a new scope or reset a revision to escape a floor. Compare only within the same key. Require equality with the authenticated current revision and honor the installed minimum floor; an unrecognized or higher presented revision never raises the floor. BI-4DC2B9AE gets both keys from T2 and the separate qualification key from S6. Qualification/grant strings are not subject lineages. Each `authorityScopeRef` uses S6's `executionHostRef` grammar, `^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,191}$` (1–192 ASCII characters and no slash). Additionally, T2 v1 scope refs **must** start with `t2:principal:` for the Principal lineage or `t2:participant:` for the Workroom participant lineage, followed by a nonempty opaque suffix within the same total length limit. These disjoint namespaces prevent cross-kind collisions in valid issuer output. Reject a nonmatching lineage prefix, even when the suffix or whole ref passes S6's general shape. For this T2 v1 carrier, the complete S6 subject-binding set must equal the two distinct attachment scope refs exactly, scoped to the same installation and receiver host. Compare sets: S6 sorts by ASCII scope ref, whereas the attachment orders by lineage. Fewer, extra or different scope refs hold as `incomplete` when an authoritative T2 pair exists. Validation order matters. For a received attachment, validate shape and lineage prefixes first: the same ref on both kinds necessarily fails one prefix, so refuse it as malformed rather than return `ambiguous`. The `ambiguous` hold is for duplicate or colliding lineage results found in trusted owner resolution, before any attachment or key set is emitted. A received invalid key response is not an authenticated typed hold from its source. Never merge the lineages. A future additional applicable lineage needs a compatible negotiated carrier, not truncation.
- **Validity.** Nonnegative safe-integer UTC Unix milliseconds, half-open interval `[validFrom, validUntil)`. It must be nonempty and wholly within the admitted S5 launch, current JSI qualification, permit and route windows. Use trusted clocks. Expiry or future validity holds and a still-valid interval never replaces live current status.
- **Integrity.** The protected launch carrier wraps the exact existing projection bytes and the attachment, with body fields `carrierVersion`, `projectionBytes`, and `subjectBinding`. The `carrierVersion` value is exactly `s5-t2-carrier.v1`. For a JSON transport, `projectionBytes` is unpadded base64url; decode strictly before hashing or parsing. The existing protected envelope authenticates and integrity-binds the carrier revision, DPF installation/issuer, exact Control audience, host, Workroom, stage, session and stage attempt, exact v2 launch bytes and full attachment. Bind the outer authenticated route to the same source, host and audience independently of the payload. Verify before consuming the attachment. No attachment or digest is a bearer credential.

For the existing durable receipt define `bindingDigest` as lower-case `sha256:` plus SHA-256 of the [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785.html#section-3.2) UTF-8 canonical JSON array below. `projectionSha256` is the same digest format applied to the exact verified v2 projection bytes, without reserializing them. Context entries use the exact authenticated S5 wire values. The digest is an equality check, not an authority source or signature.

```text
["s5-t2-carrier.v1", issuer, audience, hostRef, workroomId, stageKey,
 sessionRef, stageAttemptRef, projectionSha256, subjectBinding]
```

### Existing attempt readback

Read through the same authenticated protected receiver and existing attempt receipt. Locate by `sessionRef + stageAttemptRef` within the independently bound room, issuer, audience and host, preserving the existing origin key and observation cursor. In the negotiated carrier, an observation backed by a verified admission receipt carries `acceptedSubjectBinding: { version: "t2-subject-binding.v1", bindingDigest }` from the original admission. Never reconstruct this field from current bindings or caller input. Legacy readback does not imply the field or report current T2 admission. Compare the version and digest against the original sent record. Missing or mismatching evidence cannot settle the T2 attempt. A scoped authenticated historical receipt can still describe the original attempt after revocation. The historical receipt does not clear a current hold.

A retry targets the original exact attempt and looks up its persisted receipt. An identical tuple and digest after a durable reservation is readback-only, even after restart or a lost send response. A different digest for the same tuple holds. Uncertain history never authorizes resend, a replacement attempt or fresh credentials. A genuinely new attempt uses the normal Workroom admission policy and new attempt identity. Tool calls and proposal receipts keep their own existing idempotency rules.

### Typed holds and S6 mapping

Return `{ kind: "held", reason: <code> }` on the authorized protected surface. Deny before disclosing lineage or identity details if the caller is not admitted. Authenticated context mismatches are detected before source resolution. A proven revocation or rebind takes precedence over generic staleness; do not manufacture a specific cause when the owning read is unavailable. Held results carry no partial key set, alias list, proof of a terminal outcome or execution authority.

S5 retains `subject-unavailable` in the legacy admission composer's `HoldReason` (`apps/web/lib/workroom-runtime/s5-admission.server.ts:75–76`). Non-T2 callers keep that coarse behavior. A T2-capable adapter retains the exact T2 code as its authenticated outcome. It may present `subject-unavailable` only as an outer S5 disposition where the old shape requires it, never as a substitute for the underlying reason on the negotiated route. A legacy coarse hold with no trusted T2 detail cannot be expanded into a specific cause. S6 reports `lineage-unavailable` if the authoritative producer cannot supply detail.

Map trusted T2 results to BI-4DC2B9AE's five S6 codes at its owning adapter, after transport authorization. The S6 held response carries only its `code`, not the T2 code or any key. Wrong or unauthenticated outer issuer/audience is the existing transport refusal and does not produce a typed S6 reply. The mapping for those codes applies when an authorized request finds internally inconsistent source evidence.

| T2 held reason | S6 code | Interpretation |
| --- | --- | --- |
| `lineage-unavailable` | `lineage-unavailable` | The producer or its required lineage capability is not available. |
| `lineage-missing` | `missing` | An authoritative exact lookup found no required record. |
| `lineage-inactive` | `stale` | A located identity or membership is not active. |
| `lineage-unissued` | `missing` | The owner confirms that it has never issued the required local alias or revision. |
| `lineage-ambiguous` | `ambiguous` | More than one authoritative match, or a scope ref collision. |
| `wrong-issuer` | `incomplete` | Internally wrong/untrusted source evidence prevents a coherent set. |
| `wrong-audience` | `incomplete` | Internally wrong receiver binding prevents a coherent set. |
| `wrong-attempt` | `missing` | The authoritative read has no exact matching attempt/admission. |
| `wrong-subject` | `stale` | The located admission no longer matches the expected current subject. |
| `wrong-profile` | `stale` | The exact current eligible profile does not match. |
| `lineage-stale` | `stale` | Expired, regressed, or otherwise noncurrent revision or validity. |
| `lineage-unreadable` | `lineage-unavailable` | An authenticated S6 owner cannot get a trusted T2 result, including an inner timeout or partition. |
| `lineage-revoked` | `stale` | Non-resendable; reconcile and stop/read back only the original attempt. |
| `lineage-rebound` | `stale` | Non-resendable; the original attempt cannot inherit the replacement. |
| `attempt-binding-conflict` | `stale` | Non-resendable; the exact attempt's immutable binding differs. |

If the S6 receiver's request to the S6 owner itself times out or returns an uncorrelated or malformed response, that is no authenticated typed reply. The receiver holds as unknown and may only read back the original attempt when the connection permits. All S6 holds block start and never confer resend authority. Mapping to `stale` does not clear the locally retained revocation/rebind disposition or let a caller recreate an attempt under another key.

### Synthetic vectors

For the base vector, use the [existing WS3 coordinator fixture](s5-launch.v2.ws3.fixture.json). Use the UTF-8 bytes of RFC 8785 canonical JSON for its `coordinator` object, the attachment above, trusted time `1795600800000`, independently matching Store/permit facts, and live revisions/floors `7` and `11`. Production binds received bytes without reserializing them. Each negative vector varies only the named fact, with unrelated checks still valid.

- Expected projection SHA-256: `sha256:44afe790da0c858c1b743bf3c4133750ab185acacbeb8964a4ffc4769753e090`.
- Expected accepted binding digest: `sha256:9673c760efa104957fda39172baa08d9e2df3ee250ede0788b9c83daa550621f`.
- Participant revision alone changes from 11 to 12: `sha256:2d6d2d3e18159f97ee4be97c9680114c4adb8bd3dfd0a6541a68f1322ac9a719`.
- `stageAttemptRef` changes to `t2-fixture-attempt-3` in the correlation field **and** the canonical fixture projection. The recomputed `projectionSha256` is `sha256:964c45a63c562ed51cdf6c0f09ef62ead2dae03b31cfc0221026774ec1038df9` and the binding digest is `sha256:2fbec71f0e080d2363cca31a452af14faa645ce8f3174cbc16d256213bc3ce23`. This cannot be accepted as a retry of the original. Changing only the correlation field also fails exact matching.

| Synthetic variation | Expected result |
| --- | --- |
| Base; admission and start current, receipt matches | Positive on the existing admission path, exact version/digest on readback |
| Same attempt after lost response or restart; exact original digest | Readback-only, no second launch |
| No T2 producer or carrier version; producer cannot supply either required lineage | `lineage-unavailable` |
| Valid attachment, but S6 returned qualification-only, an extra key, or different subject scope refs | S6 `incomplete`, no accepted binding |
| Trusted owner resolution finds a collision before producing an attachment or key set | T2 `lineage-ambiguous` → S6 `ambiguous` |
| Received attachment repeats the same ref under Principal and participant | Wrong-prefix shape refusal first, not a typed `ambiguous` hold |
| Scope ref has the wrong prefix for its declared lineage, or an empty suffix | Refuse input shape, no accepted binding |
| Scope ref contains a slash or is 193 ASCII characters | Refuse input shape, no accepted binding |
| No current Principal, participant or alias where expected | `lineage-missing` |
| Known nonactive Principal or participant at initial verification | `lineage-inactive` |
| Only a foreign/unissued alias or an unissued revision | `lineage-unissued` |
| Two locally issued aliases or multiple authoritative matches | `lineage-ambiguous` |
| Wrong installation, issuer, or protected integrity proof | `wrong-issuer` |
| Wrong audience, receiver or host | `wrong-audience` |
| Wrong room, stage, session, attempt or origin | `wrong-attempt` |
| Different canonical Principal or GAID than the independent admission | `wrong-subject` |
| Changed selector fingerprint, or no eligible exact profile | `wrong-profile` |
| Expired/not-yet-valid interval, revision below a floor, or revision not equal to current | `lineage-stale` |
| Current owner read inaccessible, timed out, inconsistent, or unverifiable | `lineage-unreadable` |
| Revocation floor commits before the concurrent receiver start | T2 `lineage-revoked` → S6 `stale`; no start, no resend |
| Receiver start commits before concurrent floor application | Apply exact floor, reconcile and stop/read back the original attempt; T2 `lineage-revoked` → S6 `stale` for further use, no inferred terminal outcome |
| Receiver may have committed the floor but its acknowledgement is lost | Source remains fenced and acknowledgement uncertain; recover on the same authenticated revocation/attempt identities, no replacement send or inferred outcome |
| After rollback/restore the source presents a revision below the last accepted revision or tries to reopen issuance at/below the old externally reserved ceiling | Hold as T2 `lineage-stale` → S6 `stale` on proven regression, or `lineage-unreadable` → `lineage-unavailable` if checkpoint cannot be verified; quarantine issuance and never lower/reuse the revision |
| Alias or participant rebind, including removal and restoration to identical content | `lineage-rebound`; old attempt never inherits replacement |
| Same attempt with different bytes or accepted digest | `attempt-binding-conflict` |
| Only an old receipt or no accepted digest for the negotiated carrier | `lineage-unavailable` for current T2 proof |

These are inert vectors. No schema, runtime enforcement, S6 live authorization, receiver proof or acceptance follows from this document.
