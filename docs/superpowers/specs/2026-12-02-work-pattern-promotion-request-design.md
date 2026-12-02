---
status: draft
---

# TAK Workroom request for build work-pattern promotion

BI-1D24C838 · EP-7DE25530 · WC-B444A29A · 2026-12-02

This slice lets a platform Workroom obtain a scoped binding readback and ask an eligible TAK principal to consider promotion. It neither promotes a binding nor unblocks a held build. The BI-8E81999D writer owns the ideate consumer separately.

## Scope baseline

**OBJ-READ:** Give an admitted platform Workroom a narrow readback of the recorded build binding and the qualified replay references carried by that binding.

**OBJ-ROUTE:** Deliver one attributable, typed promotion consideration request to an eligible local recipient using established Workroom coordination.

**OBJ-ISOLATE:** Preserve the existing authority, qualification, policy, and review boundary for every TAK promotion and activation.

| Acceptance ID | Objective ID | Statement |
| --- | --- | --- |
| AC-READ | OBJ-READ | The requesting room can receive scoped readback of binding status and evidence or an attributable refusal. |
| AC-ROUTE | OBJ-ROUTE | An eligible principal can receive one attributable promotion request through a governed route. Qualification, freshness, scope, policy, separation of review and actual grants are unchanged. |
| AC-ISOLATE | OBJ-ISOLATE | No default registry_write grant, no admission or promotion from the request itself, and no effects on the two builds held as test evidence. |

## Evidence and decision

On GitHub main `e5d13a17d6f43d79f731ae029360ff61ea17293d`, the coordinator's external non-review `request_coworker` call returned `independent_review_request_denied`. The [review guard](../../../apps/web/lib/mcp/independent-review-request.ts) checks the exact readiness packet for that connection, independently of the named target. [Candidate origination](../../../apps/web/lib/mcp/packs/work-pattern-experiment-pack.ts) correctly requires `registry_write`; it is not a request-to-review tool. The [binding reader](../../../apps/web/lib/tak/work-pattern-binding-reader.ts) has a parsed authority-scope projection, but neither it nor the room pack exposes this scoped read through MCP.

DI-5CF55F43EA72 records the ideate stop. DI-2420389E6A47 addresses selection of the existing `build.implement / dpf_dogfood / dpf-repository` pattern. The BI text records the recommendation. Decision reverification returned both questions and no recorded locators, so neither is fresh qualification or proof of a currently active binding. Research receipt `initiative-e97a08ca-eb94-4d10-b62d-0564263ac699` binds the reproduction to main. DI-3B6C29BD2D83 selected the typed room-message option over a general coworker handoff mode. DI-45DC041EAA9C recommended small before the exact source paths were known. The implementation gate `IRD-504A340704A7` raised it to effective large/high on `apps/web/lib/tak/agent-grants.ts`. That decision governs admission.

## Research and benchmarking

- [Kubernetes CertificateSigningRequest](https://kubernetes.io/docs/reference/access-authn-authz/certificate-signing-requests/). Creation, approval and the signing controller are separate. Adopt separate request and decision ownership. Do not add a request table or a new signing-like service when an attributable Workroom message and TAK already own these parts.
- [Tekton Chains](https://tekton.dev/docs/chains/). TaskRun/PipelineRun provenance comes from observed execution rather than from a request. Read existing replay references carried by a binding. Do not accept requester-provided replay, add attestations, or copy run payloads.
- [GitHub protected environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments). Required reviewers and controls remain attached to deployment, not delegated by the request. Keep TAK checks at promotion. Do not transpose GitHub deployment semantics or add a bypass.
- [Vault control groups](https://developer.hashicorp.com/vault/docs/enterprise/control-groups). An accessor locates a request separately from authorizer action. Adopt the distinction between a receipt locator and permission. Do not issue a wrapping token, handle that can execute later, or a new approval channel.

No new external component or protocol is needed. The MCP shape follows existing DPF tool registration, grants and Workroom access. The [room communication design](2026-08-12-work-room-multi-agent-communication-substrate-design.md) owns room membership and delivery. [TAK-JSI qualification and activation](2026-11-25-tak-jsi-qualification-issuance-design.md) owns the continued separation of evidence, qualification and activation.

## Contract

### FLOW-READ

`read_work_pattern_binding` takes a canonical open Workroom capsule ID and the bounded Build Studio model-profile selector (`frontier-coding` or `local-coding` at this source). The server resolves the capsule to the work item, verifies it is platform work in the commissioned DPF source, and checks content access for both the authenticated person and acting coworker. Unknown, closed, out-of-scope or unauthorized rooms reveal no binding or recipient data. No caller-provided company, agent, install identity or target overrides are accepted.

The TAK adapter projects the exact `build.implement / dpf_dogfood / dpf-repository / profile` binding for agentId `build-specialist` when present. Use the platform dogfood scope actually consumed by [the runtime](../../../apps/web/lib/build/autonomous-build-phase-runtime.ts), which supplies no organization ID. Do not fall back to an unrelated active binding or disclose organization-scoped evidence. An exact active binding wins over its matching history; conflict between exact active records fails closed instead of picking arbitrarily. If no match exists, return `no-scoped-binding`, not “no candidate or replay exists.”

Return the binding ID, status, pattern key/version and only its recorded source experiment and corroboration references, evidence freshness timestamp, and promotion policy key/version. A historical or stale record is readback only. Return no raw replay payloads, prompts, run outputs, roster, organization lists or credentials. The read does not independently validate the referenced evidence, determine current operational eligibility or grant authority. Unbound replay and candidate discovery are not part of this read.

### FLOW-REQUEST

`request_work_pattern_promotion` takes the same bounded input and an idempotency key. It requires existing action access instead of content access. It accepts neither a recipient nor caller-authored prompt, tool list, authority, review packet, candidate payload, binding, or evidence. Apply effective grants/capabilities at the MCP boundary and current participant checks in the domain path. Keep `request_coworker` and its independent-review contract unchanged.

Select a local active, unarchived production coworker with the current unrevoked `registry_write` grant and existing action admission to this room. Reuse the live grant and Workroom access owners. Exclude the requester, then select deterministically from admitted eligible holders. A registry label, seed grant, broad membership, or a disabled/retired holder is not evidence of eligibility. In particular, AGT-ORCH-800's promotion-oriented role does not establish the grant. If no recipient qualifies, return `no-eligible-promotion-owner`; the room coordinator can arrange admission through the established room path, and an accountable grant issuer owns actual grant gaps. This tool cannot invite, grant, or broaden either party's clearance.

Reuse `postWorkItemComment`, canonical addressing and the post-commit wake. Leave `WorkItemMessage.messageId` and `messageType` as the writer generates them, with a cuid and `comment`. Deduplicate through the existing [WorkroomActivity](../../../packages/db/prisma/schema/work-coordination.prisma) unique `(commandScopeKey, commandKey)`, with the [caller-only `commandAuthorityScopeKey`](../../../apps/web/lib/work-capsules/command-receipts.ts) and the caller's idempotency key. Bind the receipt to the normalized room, request kind and profile. Within the same transaction, write the ordinary addressed message and its command receipt with the resulting message ID and selected recipient. An identical retry returns the historical receipt without another wake or recipient selection. A changed payload under the same key returns `command_id_conflict`. Concurrent duplicates converge on the winning receipt. Add no unique constraint to the message and no request table. If wake delivery is unavailable after commit, retain the addressed message for normal readback and recovery. “Recorded and addressed” does not mean the recipient read it, decided, or promoted anything.

The fixed request asks the recipient to inspect TAK's existing records, respond with recorded evidence or a named hold, and use the normal authorized promotion workflow only if independently eligible. Neither API calls activation, originates a candidate, launches an experiment, spends money, widens an allowlist, or conveys permission to a wake executor. Review and effect-time principal checks are unchanged.

### FLOW-NON-EFFECT

No change to qualification, freshness, corroboration, final human decisions, decision policy, source routing, approval controls, or the production writer. No grants or memberships are seeded, no table or TaskRun request store is added, and the held autonomy-test builds remain untouched. The first live receipt after delivery must verify the recipient is configured and actually received the bounded request. Local tests cannot establish that production fact.

## Release boundary

The design and companion plan require immutable artifact registration, independent spec and architecture review, actual coverage and plan review before implementation admission. Publish no artifacts without the coordinator's release. Revert the MCP adapters if necessary; already addressed messages remain ordinary Workroom history and never become grants. No schema or binding rollback is attributable to this slice.
