---
status: draft
---

# Route held governance decisions to their owning case

Status: author draft. This design does not authorize dispatch, change a grant, or approve a decision.

An externally executed Workroom can store an addressed decision request, but its messages deliberately do not wake platform coworkers. An owner name on the message is therefore not proof of delivery. Keep that hold intact. Route the decision to its owning case without changing custody of the source Workroom.

## Objectives

**OBJ-HANDOFF-1:** Make an eligible held decision actionable in its owning case without another user prompt.

**OBJ-HANDOFF-2:** Preserve source authority, recipient admission, independent approval, and once-only continuation through restart.

## Proposed flow

1. Resolve the existing held action from server records. Bind its immutable message reference, source case, current source state, and required decision role. A caller can identify the held action but cannot select a substitute recipient, assert its authority, or provide a different payload.
2. Resolve a current owner-side case and its admitted decision actor through the existing ownership and case-admission checks. For a remote home, require the verified current home relationship and an already-supported destination operation. Refuse stale or ambiguous ownership. A work-sync mirror, directory match, archived room, Git author, or federated claim grant is not commissioning or decision authority.
3. Deliver an opaque reference through the existing owner-side task or case machinery. Use the original action and its destination authority binding as the idempotent identity. Revalidate admission before delivery and before accepting an acknowledgment. Do not copy private policy bytes or start a review as part of routing. If no route is eligible, record the typed reason, accountable ownership scope, and the change that will reopen eligibility on the original case.
4. An acknowledgment proves receipt, not approval. Only the existing independent writer may record a decision. On a fresh qualifying receipt, the server evaluates the source case's next existing transition once. A stale source, revoked actor, or uncertain prior effect stays held. Treat test commissioning and assessment policy approval as distinct operations even when they use the same routing mechanism.

The implementation must identify the exact existing ownership reader, case-task writer, and changed-state wake consumer before source admission. If one cannot represent this operation, name the missing owning contract instead of creating a placeholder recipient or a second dispatcher.

## Acceptance

| ID | Objectives | Criterion |
| --- | --- | --- |
| AC-HANDOFF-1 | OBJ-HANDOFF-1 | In isolated DEV, addressing an external author room keeps its existing no-dispatch behavior. The separate owner-side route produces one durable receipt tied to the same held action under an independently admitted destination. |
| AC-HANDOFF-2 | OBJ-HANDOFF-1, OBJ-HANDOFF-2 | Repeat delivery and restart the responsible service with the originating client absent. One decision acknowledgment and one qualifying transition are recorded, without a manual nudge or duplicate effect. An acknowledgment alone never advances the approval gate. |
| AC-HANDOFF-3 | OBJ-HANDOFF-2 | Missing route, expired admission, wrong home, stale binding, and uncertain prior effects produce zero new privileged effects and an owned wait with a precise trigger. A genuine new binding wakes the held action once. |
| AC-HANDOFF-4 | OBJ-HANDOFF-2 | No new review or assessment allocation is consumed by routing. No archived case is revived, no prior unknown attempt is replayed, and no private artifact bytes leave canonical retention. |

Use synthetic cases and receipts. This test is separate from a live assessment and does not count as the Windows Build Studio commissioning or acceptance run.
