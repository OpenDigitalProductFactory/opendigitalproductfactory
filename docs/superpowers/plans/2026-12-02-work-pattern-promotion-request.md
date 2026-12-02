---
status: active
---

# Plan for BI-1D24C838 — TAK promotion request and scoped read

This plan is ready for independent plan review. The [approved design](../specs/2026-12-02-work-pattern-promotion-request-design.md) carries the scope of record under `baseline-4b364d92-eeb9-44b8-af11-2d7fe91bdf0b`. Workroom WC-B444A29A. Base `e5d13a17d6f43d79f731ae029360ff61ea17293d`. No work in the BI-8E81999D writer's ideate files.

## Readiness and dependencies

- Research receipt `initiative-6717023c-c372-41cd-8706-1eb511a7fce6` is bound to the approved design. Route decision DI-3B6C29BD2D83. Keep the effective large/high classification for the central grant map. The earlier small recommendation does not authorize implementation.
- Design spec, spec approval and architecture review passed. The approved spec is not changed by this plan amendment. Use the exact current plan coverage and independent review procedure below. Start implementation only after the Workroom's implementation claim is allowed.
- A room must already have an admitted holder of `registry_write` to route to. This is a deployment dependency to read back, not permission to change grants or include the holder's sensitive context. TAK's existing qualification/activation and BI-8E81999D remain separate.

## One atomic deliverable

The requester-to-owner path needs a read, a request, and proof that neither can confer authority. They are phases of one acceptance journey, not three independently shippable deliverables. Atomic coverage subject BI-1D24C838 uses objectives OBJ-READ, OBJ-ROUTE, OBJ-ISOLATE, the Workroom message and TAK binding contracts, flows FLOW-READ, FLOW-REQUEST, FLOW-NON-EFFECT, and verification criteria AC-READ, AC-ROUTE, AC-ISOLATE. The execution evidence comes from RED-ROUTE, GREEN-READ, GREEN-ROUTE and GREEN-AUTHORITY below.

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

Atomic coverage receipt `cmx6mvngw12l70eml1t070ksa` was independently read back as valid against predecessor commit `e638e3eb157476800f83145014d524d1a4b517d0` and its plan blob `dddd297ed6b4f379c67ccfe8737e9073ac69af0e`. The immutable predecessor still called itself a draft and described coverage as pending, producing findings `IF-66879C379A8578D8` and `IF-75E04DB7525974B0`. This amendment makes the plan review-ready and records the coverage lineage. The predecessor receipt is not evidence for different bytes.

For the authoritative receipt on this revision, read the coordinator-released commit back from origin and bind that full SHA to WC-B444A29A. Call `record_plan_backlog_coverage` for BI-1D24C838 with the atomic deliverable and reference sets above, this repository-relative plan path, and the `repo-blob-at-commit` locator containing the full published SHA, exact plan blob ID and `OpenDigitalProductFactory/opendigitalproductfactory`. Read back the returned ID with `check_plan_backlog_coverage` for the same item and plan path. The governed receipt, not a copy of its ID in a new revision of the Markdown, proves coverage for this immutable plan. Submit only the current issuer-provided `plan-review` packet unchanged. An eligible independent reviewer's governed receipt settles the two findings against these exact bytes.
