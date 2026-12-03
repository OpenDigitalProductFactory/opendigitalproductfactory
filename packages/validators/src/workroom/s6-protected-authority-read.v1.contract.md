# S6 exact S5 v2 attempt authority-key read v1

Pin this contract, the [JSON Schema](s6-protected-authority-read.v1.schema.json), [Zod validators](s6-protected-authority-read.v1.ts) and [synthetic fixture](s6-protected-authority-read.v1.fixture.json) from the same reviewed immutable DPF commit. The owning design is [BI-4DC2B9AE](../../../../docs/superpowers/specs/2026-12-03-s6-exact-v2-attempt-authority-keys-design.md). This draft does not amend S5 launch v1 or v2 or enable transport or execution.

## Exchange

All three wire variants carry `schemaVersion: "s6-protected-authority-read.v1"`. Unknown fields or versions refuse. This is a separate exchange, not a new S5 launch variant.

| Kind | Fields besides version and kind |
| --- | --- |
| `read` | `attempt` — the exact S5 **v2** Workroom, session, stage, stage attempt and epoch. `receiver` — the owning installation, receiver host, receiver reference and registration. |
| `complete` | The matching `attempt` and `receiver`, plus the exhaustive `authorityKeys` array. |
| `held` | A closed `code` only. No key array, locator echo or diagnostic details. |

Authenticate and authorize the exact receiver on S6's existing resource- and audience-bound route before lookup. Integrity-protect the request and response. Locators are not credentials. The owner matches the authenticated receiver and independently resolves the current S5 v2 launch/admission and S6 binding. S5 v2 `issuer` maps to `sourceInstallationRef`, `hostRef` to `receiverHostRef`, and `audience` to `receiverRef`. The registration comes from the trusted S6 binding and authenticated channel. S5 supplies the current binding, permit, subject and scope correlation, including immutable origin. The body has no field for any of those facts to be asserted by a caller. An unauthenticated or foreign request receives the existing transport refusal, not a detailed lookup result.

For the same attempt, compare S5 v2 `workroomId` with S6 `roomRef` (the public capsule reference), and S5 v2 `epoch` with the current S6 binding's `qualificationEpoch`. The route stays disabled until BI-687E7D81 supplies evidence of the live exact-v2 join, including those mappings.

## Complete or held

A key is exactly `{sourceInstallationRef, receiverHostRef, authorityKind, authorityScopeRef}`. The first two fields match the correlated receiver. The first key is the sole `qualification-epoch` key, scoped to the issuer-owned qualification reference. The remaining keys are all `subject-binding` keys, in strictly ascending ASCII scope-reference order. That includes at least the admitted subject's Principal and exact WorkroomParticipant lineages. Each scope ref comes from the corresponding T2 owner. Include other lineages only when the exact trusted admission depends on them. A key's revision or an S5 grant string is not a scope reference.

Both lineage classes use `subject-binding` and opaque scope refs. The wire cannot distinguish a Principal from a WorkroomParticipant lineage. Even a response that passes both validators can omit a participant lineage. Only the T2 producer's coverage proof, checked by the owning read, rules out that omission.

Return a positive set only when one consistent current owner read proves the expected lineages and emitted keys agree, with no missing, duplicate or colliding lineage. A caller-provided tuple, even if it parses, is never accepted as a key. The v1 array bound is 3–64 keys. Overflow holds the whole answer. Never publish a partial or paged result. The JSON Schema checks closed shape, array bounds, exactly one qualification key and no duplicate whole keys. The Zod response validator also checks partition, qualification-first placement and strict subject ordering. Neither proves issuer authenticity, completeness, applicability, revision freshness or match against the pending request. The receiver checks the exact echo and separate live authority and floors at its effect boundary. Equality to a floor is not permission.

| Held code | Meaning |
| --- | --- |
| `missing` | An authenticated, authorized exact lookup cannot find the attempt, bound receiver or required admission. |
| `ambiguous` | The owner's correlation is not unique or distinct lineages collide. |
| `stale` | A located record changed, expired, regressed or was revoked. |
| `incomplete` | Exhaustive coherent coverage is not provable, including an overflow. |
| `lineage-unavailable` | The authoritative T2 producer is unavailable. |

A `held` reply carries no locator echo. Match it only through the authenticated request/response channel for that pending request. A timeout, malformed answer or uncorrelated reply is not a typed hold from the source, but the receiver still holds. There is no fallback to a cached positive, a qualification-only answer, another attempt or S5 v1. The synthetic fixture exercises wire data only. It grants nothing and does not claim a live T2 producer, S5 exact-correlation receiving proof or active route.
