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
