---
status: draft
---

# Offer a related Workroom result in the DPF composer

Backlog: BI-904D56D3
Workroom: WC-172B4642

## Decision in draft

Let a person bring an authorized result from a related Workroom into their current draft with one explicit action. Refocus can show or refresh the offer. It cannot alter the draft or submit a conversation turn. The result is useful because it is traceable to Workroom activity the person already has permission to read, not because a model guessed what they need.

Start with one offer in the existing installed DPF composer. Give it a source label and an **Insert into draft** action. Keep the existing Send control separate. Do not add a conversation stream, draft store, renderer, runtime, or autonomous send path.

**OBJ-1:** A person can see an authorized related result, decide whether to reuse it, and insert editable text without losing their draft.

**OBJ-2:** The installed DPF feature behaves the same way on Windows and Mac. Windows is the first evidence lane and does not wait on Mac.

**OBJ-3:** Related-result offers carry native proof of independent review and current acceptance for the exact immutable revision.

| Acceptance | Objective | Statement |
| --- | --- | --- |
| AC-RRC-1 | OBJ-1 | Refocusing the receiving Workroom shows the current authorized offer for the same synthetic company, without editing the draft. |
| AC-RRC-2 | OBJ-1 | After replacement, the old exact reference cannot resolve. Only an explicit user action on a current, authorized result can insert editable text into the matching receiving draft. |
| AC-RRC-3 | OBJ-1 | Withdrawal or revoked access hides the offer and refuses stale resolution while preserving the draft. Refocus, replacement, insertion, and withdrawal produce no sends. |
| AC-RRC-4 | OBJ-2 | Independently record exact installed DPF build and synthetic ordinary-session evidence for Windows first and Mac separately. Producer evidence, unit tests, or a host upgrade alone do not satisfy installed acceptance. |
| AC-RRC-5 | OBJ-3 | The governed writer binds independent review and acceptance to the exact related Workroom artifact revision. Missing proof, different organizations, replacement, withdrawal, and revoked access resolve as absent without editing the draft or sending. |

## Existing DPF integration points

- `AgentCoworkerPanel` owns the active conversation identity, loading state and submit path. Its established thread switches and authorization checks are the receiving boundary.
- `AgentMessageInput` owns editable input and invokes its separate `onSend` handler only through the existing Send path. Voice transcription provides an edit-only example, not authorization or provenance for this feature.
- The [Authorized Surface contract](../../architecture/orientation.md) separates what a principal can see from what the principal can do. The [background observation contract](../../architecture/background-operation-observation-contract.md) already separates durable snapshots from transient notification. Reuse those patterns and the existing Workroom custody and read checks. Do not introduce polling or replicate ACLs in the client.

## Native receiving contract

The producer integration owner confirmed a behavior-only handoff for BI-904D56D3. DPF can implement it entirely through its own Workroom, result, authorization, and composer interfaces. The source reference is the Workroom evidence for the producer's synthetic Mac Chrome fixture. That evidence establishes observable behavior, not Windows, installed-build, latency, or professional acceptance. No private DPF2 transport, code, configuration, fixtures, or credentials are required. DPF test data is independently authored.

Start with native Workroom outcome and evidence links, not a separate result ledger. `WorkroomRelation` records explicit related rooms, `WorkroomOutcomePacket` can point at an exact artifact and its evidence, and `resolveHumanWorkroomAccess` is the existing content boundary. For the pilot use an explicitly recorded relation from receiving room A to producing room B. Neither this edge nor a populated `verifiedByRef` grants access or proves independent review. The resolver must verify the actual authoritative review and acceptance for the same immutable artifact revision. A room marked complete, latest assistant turn, or an unrelated completed run is not such proof. If the native carrier lacks a current exact acceptance binding for a candidate, it produces no offer. The implementation plan starts with a fixture verifying that binding before connecting the composer.

Use a small native projection for two reads. **Discover** receives the present receiving conversation and returns at most one authorized offer: display label, origin label, and an opaque exact reference. **Resolve for insertion** checks that originally offered reference against the current result, its review and acceptance, the receiving conversation, and both Workroom and artifact content grants. It returns bounded editable plain text or a uniform unavailable result. An opaque reference is not a grant and must not disclose the source to an unauthorized caller. No public endpoint, table, or new workflow kind is assumed in this design.

1. On refocus, run the normal DPF read for the exact active context. Absent, unreviewed, unknown, nonterminal, withdrawn, and inaccessible have the same empty projection and no evidence affordance. When the latest accepted result replaces an old one, update the reference even when display wording is identical. Refocus cannot edit the draft.
2. Treat producer updates as invalidation, not instructions to write into the composer. Clear a stale offer when the conversation changes. A late answer for a prior workspace, session, conversation, or offer generation cannot win. Use the existing invalidation path rather than a new timed refresh loop. Brief read errors leave the normal composer usable.
3. Use a labeled keyboard- and pointer-accessible **Insert into draft** button. Normal Tab navigation remains normal. On click, resolve the exact original offered reference. Do not substitute a successor when resolving an unavailable old reference. Clear a withdrawn or inaccessible offer and its source affordance without showing whether a protected record exists.
4. Deliver text only after a current authenticated read. Check the current workspace, session, conversation, and offer generation again before applying the response to the latest local draft value. Reject a locally superseded or withdrawn selection. Preserve text typed while the request is pending and append once for that action. Do not rehydrate an old draft snapshot or interpret the text as HTML, slash commands, or a send instruction.
5. Withdrawal or revocation that precedes the final authorization read prevents delivery. A subsequent invalidation observed before client application prevents insertion. This is not a promise of atomic revocation after delivery or retrospective deletion of text a person already saw. Preserve the draft. Do not log raw result content or drafts.

## Exact native acceptance binding

The first implementation check did not find a current native reader for an ordinary Workroom result that also proves independent review and acceptance of the same revision. The outcome packet's verifier label is not an authority decision. Document lifecycle events bind publication to the document rather than to its exact version and verifier. Neither is enough for this pilot.

Extend the existing Workroom outcome and acceptance path with a narrowly typed reference to the accepted result. Use the existing authoritative result content and history. For the first pilot restrict this to one producing Workroom B linked to receiving Workroom A through an explicitly recorded A-depends-on-B relation. Use one managed plain-text or Markdown document version as the reusable result. Keep its bytes in the existing document store. Neither source title, chat prose, room completion, generic activity notes, nor publication state can substitute for the exact result acceptance.

Publish the binding through a governed acceptance effect, never a caller-writable evidence field. The ordinary Workroom lifecycle does not currently have this exact result action. Extend its existing work-shape mandate and command receipts with an independent review for the exact result and a distinct server-owned accept or withdraw effect. The stage issuer must bind the review to its authenticated executor, exact task and execution fence, and the actual immutable read. The effect must be action-authorized for the current result and purpose. This is a new narrow action in the existing lifecycle, not a broader grant, independent scheduler, or public task-write endpoint.

Bind the organization, producing Workroom and outcome identifier, exact artifact version and digest, current outcome state, independent review receipt, and acceptance receipt. Resolve the author, reviewer, and accepting principal from the admitted execution and its authority, not from supplied labels. The independent verdict and acceptance must cover this exact revision and purpose. Verify that the reviewer is independent of the artifact author. Record a stable receipt for replay. Review completion alone has no accepting effect. Until the issuer and writer can act under normal policy, live offers remain absent, but local receiving and draft-only behavior can advance and be tested independently. Do not insert manual or author-issued acceptance into the fixture.

The precedent is the exact task, actor, artifact and authority check in `bound-review-effect.ts` and the independence/digest checks in `receipt-schema.ts`. Reuse those invariants and shared helpers where applicable, not an initiative-review grant or an unrelated initiative receipt. Preserve the current baseline, read and purpose checks at the Workroom and document boundaries. Make the acceptance effect the single writer of the typed binding with the existing outcome lifecycle owning replacement or withdrawal. Use the existing per-Workroom sequencing and activity indexes for the current pointer or event. Do not backfill legacy unverifiable outcomes or add a new result ledger, scheduler, provider policy, or broader role grant.

Acceptance is a conditional update against the current exact result. Replacement, even with identical text, makes the previous reference unavailable. An unaccepted replacement must not revive a previously accepted version. Withdrawal is terminal for that reference, and current grants are always checked rather than copied into the binding. Resolve current producing/receiving organization, Workroom and artifact content access before exposing even an affordance. Exact resolution checks the offered pointer, acceptance and current artifact version/digest again at the final authenticated read. No full result bytes, verifier identity or grant details go in the discover projection. A stale/foreign/withdrawn result is externally indistinguishable from absent. A later client-observed change before application prevents edit. This is not atomic revocation after response delivery.

The pilot ceiling is one explicit eligible relation and one current artifact in an ordinary same-company session. An ambiguous relation or current outcome is absent. Resolve through existing indexed lookups or a complete bounded uniqueness check, never an unbounded sibling/result scan or arbitrary latest activity. Multi-producer and cross-company discovery remain outside BI-904D56D3 and are not enabled by this amendment.

## Research & Benchmarking

These are interaction references, not dependencies or authority models. The following patterns are DPF adaptations.

- **A2UI.** Its shared component catalog and typed action/function split make an explicit human gesture legible. Adopt that distinction in the existing DPF surface model. Reject an agent event or remotely invoked renderer function for insertion. [Catalogs](https://a2ui.org/concepts/components/) and [actions](https://a2ui.org/concepts/actions-and-functions/).
- **AG-UI.** Its full snapshots and incremental state updates distinguish what the UI currently knows from what changed. Use a fresh authorized projection when refocusing. Do not replace the local draft with the server's offer state or introduce an additional input stream. [State management](https://docs.ag-ui.com/concepts/state).
- **VS Code Copilot Chat.** Deliberately adding context is separate from creating and sending a prompt. Keep the result's provenance visible and make insertion a distinct gesture. Blindly attaching an old identifier would not meet DPF's replacement or authorization requirements. [Add context to chat](https://code.visualstudio.com/docs/chat/copilot-chat-context).
- **ChatGPT Canvas.** A suggestion can be inspected and edited in the context of work rather than accepted as a finished output. Keep DPF insertion editable while avoiding a second editor or an automatic rewrite. [Introducing Canvas](https://openai.com/index/introducing-canvas/).

## Windows-first evidence and containment

Use ordinary installed Windows DEV with a synthetic animal-rescue company. Leave an adopter follow-up draft in Workroom A, add a foster-placement result in linked Workroom B, then refocus A. Record the build identity, receiving-session identity, and relevant reference/version evidence without real customer data. Check fresh offer, replacement, stale click, authorized insert, withdrawal, different recipient or company, and revocation. Include a response that arrives after a thread switch and a draft edit while insertion is in flight. Check the transcript and dispatch evidence for zero sends across the sequence. Also show keyboard access and that editing the inserted text still works. A deliberate real Send is outside the pilot.

Request the signed Windows build through the existing design, plan, review and build gates. First prove that the native result carrier meets the receiving contract. A later independent Mac installed check is still owed for AC-RRC-4 but is not a Windows prerequisite. This draft does not authorize an install, live acceptance, release, production action or private-source access. Rollback should remove the offer affordance while leaving existing composer, Send and Workroom behavior intact.
