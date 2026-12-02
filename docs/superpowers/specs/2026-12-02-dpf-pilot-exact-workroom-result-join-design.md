---
status: draft
backlog: BI-8E42D349
source-base: e5d13a17d6f43d79f731ae029360ff61ea17293d
---

# Bind an exact Workroom result to the DPF pilot composer

This design narrows the [parent's exact native acceptance binding](https://github.com/OpenDigitalProductFactory/opendigitalproductfactory/blob/c10eadeb18361aee1891d99b465ef89be01ecffc/docs/superpowers/specs/2026-11-29-dpf-related-result-composer-design.md#exact-native-acceptance-binding). In one synthetic animal-rescue company, the adopter follow-up room A explicitly depends on foster-placement room B. The person drafting a follow-up in A can inspect an offer and choose to insert the currently accepted placement text. A routine run or a completed room cannot publish a result for reuse.

**OBJ-1:** Work Management can assign independent review and separately authorize acceptance or withdrawal of one exact synthetic result through the existing Workroom lifecycle.

**OBJ-2:** An ordinary signed-in reader in the receiving Workroom can choose whether to reuse the still-current result without losing their draft or sending a message.

| Acceptance | Objective | Statement |
| --- | --- | --- |
| AC-PILOT-1 | OBJ-1 | An actual Workroom stage dispatch binds the independent reviewer to the producing room, task, execution fence and exact current managed document version and digest. That reviewer reads the document through the governed path and records an exact verdict. A failed or missing read, a failed verdict or an author acting as reviewer cannot create acceptance. |
| AC-PILOT-2 | OBJ-1 | The existing executor separately exercises current action authority to accept or withdraw a binding for the organization, producing room, outcome, document, version, digest and expected predecessor. A review verdict or ordinary completion cannot accept. The ordinary writer and legacy evidence alias cannot introduce reserved proof. |
| AC-PILOT-3 | OBJ-2 | An authenticated receiving read checks the current conversation, one directed relation, both Workroom grants, document grant, current revision and accepted outcome again at resolution. Discovery returns only display metadata and an opaque reference. Replaced, withdrawn, revoked, foreign or ambiguous results resolve as absent. |
| AC-PILOT-4 | OBJ-2 | The reader explicitly chooses to insert editable text into the latest matching draft once. Refocus and withdrawal preserve the draft, and the joined sequence sends zero messages. |

AC-PILOT-1 through AC-PILOT-4 are source and joined synthetic acceptance for this item. BI-904D56D3 retains independent installed Windows and Mac evidence for AC-RRC-4. Nothing here authorizes a rollout.

## Substrate verification

Main and the target file lines below were checked at `e5d13a17d6f43d79f731ae029360ff61ea17293d`. The code graph returned no exact lifecycle constructor at a different indexed main SHA; that read is not evidence of absence. The source sweep of `apps/web` and split `packages/db/prisma/schema` at the pinned main found neither `createExactOutcomeLifecycleEntry` nor `recordExactOutcomeReview`. The live EP-INPLATFORM-CODING query returned the parent and this BI as the relevant pair. No matching related-result or exact-outcome PR appeared in the open-PR overlap sweep. Main and held head differ by 44 and 7 commits respectively.

| Existing owner | Exact source on main | Use and limit |
| --- | --- | --- |
| Work Management, shape and issuer | `apps/web/lib/work-management/work-shapes.ts:12-36`, `apps/web/lib/work-management/room-stage-mandate.ts:370-395`, `apps/web/lib/queue/functions/workroom-drive-scheduling.ts:19` | The activity registry and scheduled role/mandate already dispatch governed stages. The existing backlog acceptance sweep (`acceptance-verification-shape.ts:1-8,58-87`) verifies an installed BI and is not placement-result authority. |
| Work Management, outcome and receipt | `apps/web/lib/work-management/room-types.ts:88-110`, `apps/web/lib/work-management/room-cycle-store.ts:314-368`, `apps/web/lib/work-capsules/command-receipts.ts:115-181` | An ordinary completion writes an outcome message under policy. Descriptive fields are not proof. Reuse the existing locked command/result receipt and Workroom activity (`packages/db/prisma/schema/work-coordination.prisma:497`). |
| Relations and authorization | `apps/web/lib/work-management/room-relations.ts:10-32,109-134`, `packages/db/prisma/schema/work-coordination.prisma:640-655`, `apps/web/lib/work-management/workroom-agent-access.server.ts:38-95` | Reuse explicit `depends-on` and exact-room content/action reads. A relationship, shared case or role name is not an access grant. |
| Documents | `packages/db/prisma/schema/knowledge-docs.prisma:49`, `apps/web/lib/documents/document-access.ts:21-63` | The managed version owns the bytes and the current reader predicate. The result binding does not duplicate the document or widen its access. |
| Composer | `apps/web/components/agent/AgentCoworkerShell.tsx:732-751`, `apps/web/app/api/v1/agent/thread/route.ts:11-24` | The shell owns the active thread and supplies the panel. The existing thread read uses the authenticated user's identity. No related-result source is supplied on main. The thread-read upsert is not the offer reader. |
| Independent review precedent | `apps/web/lib/backlog/initiative-readiness/bound-review-effect.ts:49-98,122-143` | Reuse exact task, actor, artifact and execution fencing as a pattern. An initiative review receipt or grant cannot decide a room result. |

The held BI-904D56D3 head `15b33c11d2ae236b926e74aac542aa6b6cc340e5` is a separate observation, not main or installed evidence. Its source introduces the bounded managed-text read and exact reviewer dispatch/load at `exact-outcome-stage-mandate.server.ts:47-83,89-163`; the scheduled prompt at `workroom-drive-scheduling.ts:151`; and the proof reader/recorder at `exact-outcome-review.server.ts:42-81` under `apps/web/lib/work-management/` or `apps/web/lib/queue/functions/` as appropriate. The Work Management lifecycle entry at `exact-outcome-lifecycle.server.ts:98-141` requires an authenticated `loadAuthority` and has only a test caller. The held MCP pack changes the `doc_load` schema and projection, reserves the exact review stage in the evidence writer and refuses it through the legacy alias. The held cycle writer also refuses all unknown packet keys. These are caller-visible changes, even when the new offer never appears.

## Design and ownership

### C-PILOT-ISSUE and F-PILOT-REVIEW

Provision one synthetic company, two rooms and one managed text result in an isolated admitted DEV target using the existing fixture and Workroom writers. Use the real work-shape scheduler and current role binding to issue the producing room's bounded review stage. Compose that stage in the existing Work Management registry without widening standing shapes or reusing the backlog acceptance sweep. Prove the existing stage's configurable bindings fit before editing the registry. If no existing definition fits, declare the pilot's bounded stage there, not in a new scheduler, role taxonomy or permission store.

The stage reads the durable outcome locator and current managed document version from its room, not a reviewer-supplied target. The real reviewer uses the assigned exact read and submits only a verdict. The runtime already owns identity and task fence. Check independent principal, admitted execution, actual immutable read and exact result again in the evidence writer. A missing, revoked, canceled or mismatched stage leaves the review pending or refused according to the native lifecycle. Never seed a passing verdict or replay a replaced dispatch.

### C-PILOT-EFFECT and F-PILOT-DECIDE

The producing Workroom's owner binds the existing executor to the exact acceptance action or withdrawal action through the existing action-policy path. The authenticated server seam supplies the actor and the actual action-specific decision to the lifecycle entry. No public mutation endpoint, generic evidence write, synthetic actor, broad tool grant, or trusting a client-provided receipt identifier. Resolve the concrete persisted authority and decision lookup from the admitted room and action before implementation. If no action-specific proof can be resolved in current policy, report the gap and do not install a permissive loader.

Accept requires an independent `pass` for the current target in addition to current action authority. Withdraw requires a distinct current action decision and the matching accepted predecessor. The decision binds organization, producing Workroom, outcome, document, immutable version and digest, action, effective principal and predecessor. Load those facts inside the governed receipt transaction. On races, define the existing DB dependency lock order or equivalent isolation and prove both write orders against real transaction behavior. A repeated command may return its old receipt only under the existing replay checks. That receipt says what happened then, not what may be resolved now. A different version, even with identical text, retires the old reference. A failed replacement must not revive it. Ordinary completion must remain descriptive and must never mint acceptance.

### C-PILOT-READ and F-PILOT-REUSE

Work Management owns the composed read and Documents supplies the current access and bounded immutable content check. Start from the authenticated conversation on the server and recover its receiving room without accepting actor or tenant assertions from the client. For A, use an indexed, bounded uniqueness read for outgoing `depends-on` targets (zero or more than one is absent). Recheck direction, same organization, receiving and producing room grants, current document grant, version, digest and typed accepted outcome. Use one consistent bounded authorization read or document the equivalent final recheck boundary and cover it with races. Return nothing that confirms a protected candidate exists. Discovery yields only label, source label and opaque exact reference bound to live context. Resolve re-derives current authority, matches that exact reference, does not substitute successors, and returns only bounded editable text or the uniform unavailable result. Disable shared caching and do not record document or draft text in telemetry.

The composer consumes this read from its authenticated shell context. Refocus refreshes the offer without writing the draft. Explicit insertion appends once to the latest value. Scope and offer generation checks apply immediately before client insertion, including after conversation switch or already-observed withdrawal. This does not retrospectively revoke bytes delivered while authorized. Preserve the existing Send path and its independent intent.

## Research & Benchmarking

- [Gerrit review labels](https://gerrit-review.googlesource.com/Documentation/config-labels.html) distinguish approval on a patch set from approval carried by a configured copy rule. Adopt exact reviewed identity. Reject carrying an earlier verdict across versions even if their text matches.
- [Zuul's dependent pipeline](https://zuul-ci.org/docs/zuul/latest/config/pipeline.html) tests dependent speculative changes together and drops superseded queued patch sets. Adopt joined receiving checks against the combined tree. Reject adding another pipeline or treating its result as business acceptance.
- [GitHub protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) can dismiss stale reviews or separately require approval of the most recent change. Adopt independent review and freshness as separate checks. Reject repository membership or a stale approval bit as proof for a document.
- [Azure Repos branch policy](https://learn.microsoft.com/en-us/azure/devops/repos/git/branch-policies?view=azure-devops) separates last-iteration approval and latest-pusher eligibility. Adopt the separation of effective actor from version freshness. Reject a PR vote as a Workroom effect authorization.
- [RFC 9110 §13.1.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1) uses a strong current validator for a conditional write. Adopt that lost-update property with the native exact predecessor and digest. No new public HTTP mutation or conditional header is part of this design.

Contracts 3, 4 and 10 in the [deployment contracts](2026-05-09-deployment-contracts.md) apply to native lifecycle, server identity and the client surface. The design changes no install, schema, host, service boundary or public mutation protocol. Arbitrate access with Work Management, Documents and the shell's current owners, not copied grants or a new ledger. Keep testing synthetic, source publication free of private fixture or company data, and installed acceptance with the parent.
