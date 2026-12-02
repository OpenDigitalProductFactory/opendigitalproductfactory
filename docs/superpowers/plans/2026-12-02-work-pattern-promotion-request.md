---
status: draft
---

# Plan for BI-1D24C838 — TAK promotion request and scoped read

The [design](../specs/2026-12-02-work-pattern-promotion-request-design.md) carries the scope of record for submission. Workroom WC-B444A29A. Base: `e5d13a17d6f43d79f731ae029360ff61ea17293d`. No work in the BI-8E81999D writer's ideate files.

## Readiness and dependencies

- Research receipt `initiative-e97a08ca-eb94-4d10-b62d-0564263ac699`, route decision DI-3B6C29BD2D83. `IRD-504A340704A7` is the implementation refusal at effective large/high after claiming the central grant map. Resolve the baseline and independent reviews; do not classify away the trigger or treat the initial small recommendation as admission.
- Publish the design and plan artifacts only after coordinator release. Read back the new Workroom head. Record the canonical design, obtain the independent approvals the gate issues, bind plan coverage to the approved scope and artifact, obtain independent plan review, and read back an allowed implementation claim.
- A room must already have an admitted holder of `registry_write` to route to. This is a deployment dependency to read back, not permission to change grants or include the holder's sensitive context. TAK's existing qualification/activation and BI-8E81999D remain separate.

## One atomic deliverable

The requester-to-owner path needs a read, a request, and proof that neither can confer authority. They are phased verification of one acceptance journey, not three independently shippable deliverables. Atomic coverage subject BI-1D24C838; requirements AC-READ, AC-ROUTE, AC-ISOLATE; contracts OBJ-READ, OBJ-ROUTE, OBJ-ISOLATE and existing Workroom message/TAK binding ownership in the design; flows FLOW-READ, FLOW-REQUEST, FLOW-NON-EFFECT; verification RED-ROUTE, GREEN-READ, GREEN-ROUTE, GREEN-AUTHORITY.

The requesting room can receive scoped readback of binding status and evidence or an attributable refusal.

An eligible principal can receive one attributable promotion request through a governed route. Qualification, freshness, scope, policy, separation of review and actual grants are unchanged.

No default registry_write grant, no admission or promotion from the request itself, and no effects on the two builds held as test evidence.

## Phases and verification

1. **RED-ROUTE.** After readiness, exercise the MCP room pack at the exact baseline with tests that expect an accepted typed request and a scoped read. On unchanged main both are missing. Retain the current review-guard test proving an unissued independent request refuses and the candidate-pack test proving `registry_write` remains required. Save the source ref, runner root, assertions and test counts.
2. **GREEN-READ.** Implement the bounded read in `apps/web/lib/tak/work-pattern-promotion-request.server.ts` using the binding reader for agentId `build-specialist` and the room access resolvers. Register it in `apps/web/lib/mcp/packs/room-messaging-pack.ts`. Extend its tests for exact fit, absent and conflicting bindings, stale and retired binding evidence, foreign/closed room, unauthorized caller, unrelated model/corpus and organization-scoped evidence. Check only the minimum evidence fields are exposed.
3. **GREEN-ROUTE.** Implement the typed request in the same adapter and pack. Use the caller-scoped WorkroomActivity command receipt and existing message writer in one transaction. Prove that a forced receipt-write failure leaves no message and that concurrent repeats produce one ordinary comment and one receipt. Changed profiles or rooms under the same caller key return `command_id_conflict`. The exact repeat returns the winning receipt without another wake. Test current admission and revocation, no artificial registry authority, recorded-versus-delivered readback and strict handler inputs. Confirm the normal room-wake tests still require current admission and bounded wake criteria.
4. **GREEN-AUTHORITY.** Add tool mappings to the existing grant map, not new grants or defaults. Check token/agent/room access intersection and registration/disclosure parity. The external writer with Workroom message authority can request, but without `registry_write` direct candidate origination still refuses. No activation/admission/experiment side effects from the request. Test closed reviews still reject generic calls. Any added path or generated output must be reconciled through the Workroom's impact contract before editing.
5. **Gate and handoff.** Run room pack, binding reader, promotion pack, independent request guard, room wake, grant/disclosure parity and graph-related checks in the claimed tree. Resolve the style and artifact checks from the fresh impact contract. This does not change the three architecture/procedure pages mapped to the grant registry unless their descriptions would become inaccurate; explicitly disposition each in the Workroom. Run host preflight, exact-head pregate with process-local `core.abbrev=12`, and send exact head/tree/parent and evidence to the coordinator for cross-family review. No push/PR until separately released. If a later served test is admitted, use a fresh authorized non-production room and exact tool identity; do not operate the two held builds.

Rollback is a normal revert of the adapters. Recorded coordination history stays in the room. No backfill, migration, binding rollback, grants, production use or live approval is implied.

## Backlog coverage

Pending. The canonical coverage writer needs the coordinator-released immutable plan commit and the approved scope baseline. No coverage receipt is claimed here.
