# BI-7A2B65C4 — Settle a federated claim release before renewing it

The item’s home must know that the predecessor gave up its claim before another authorized Workroom can take the work. No confirmation or an old confirmation must not look like a current release.

## Acceptance criteria

- AC-1: A queued release for the originating Workroom’s exact claim generation takes precedence over renewal of that generation.
- AC-2: The home acknowledges only an actual matching release or a proven replay of it. The acknowledgment carries the exact release request ID and claim generation.
- AC-3: The acknowledgment survives transport. A bare, wrong-request, unknown-generation, or older-generation acknowledgment cannot release a newer local claim.
- AC-4: A two-install regression confirms home readback and successor admission after release, while preserving unknown and newer generations.

## Research and ownership

Implementation owner: **BI-7A2B65C4**. At main `e5d13a17d6f43d79f731ae029360ff61ea17293d`, the release path in `apps/web/lib/federation/work-claim-exchange.ts` returns a bare success even when no holder was found. Its requester projection accepts that success without checking the queued request. `apps/web/lib/federation/demand-delivery.ts` checks the transport response ID, then drops the request identity at the writer boundary. The existing exchange test expressly expects release success on an absent holder.

Reuse the home Workroom's peer-claim record, the requester Workroom's claim projection and the coalescing demand outbox. The home keeps authority. Use an opaque generation bound to the initiating claim request and a distinct release request ID. No new table, migration, authority, worker, or tool. BI-5FCE640E consumes the exact acknowledgment in its successor projection and owns bounded Workroom readback. This fix does not modify the consumer’s admission or readback.

## Ordered implementation

1. **Reproduce.** Claim exact runtime and test paths and follow the Workroom impact contract. Before editing runtime code, add failing tests for release without a holder, a stale or unknown generation, bare or wrong-request responses, and a release racing renewal. Use the existing exchange and delivery fixtures. A harness failure is not Red.
2. **Bind the home decision and release order.** In `packages/db/src/federated-demand-contract.ts` and `apps/web/lib/federation/work-claim-exchange.ts`, carry the generation within the existing claim exchange and preserve it across renewal. Queue the authoritative release before renewing that generation, including when a worker observes a stale snapshot. Use the existing fenced Workroom write and coalescing outbox instead of another queue. Match home holder and generation before releasing. An exact replay is successful only from recorded evidence of that exact release. For pre-change claims without a generation, permit safe refresh through the existing claim/renew path, but do not manufacture a release receipt.
3. **Bind acknowledgment and projection.** Carry the outbound request through `apps/web/lib/federation/demand-delivery.ts`. Match exact request and generation at the reply and before the conditional Workroom state write. Preserve newer rows, including newer pending outbox data. A legacy peer returning a bare release cannot create proof. Only the acknowledged generation is released.
4. **Verify the whole exchange.** Run the focused exchange, transport and neighboring contract suites with readback from home and requester. Exercise live holder, queued release, real release, safe replay, no holder, stale reply and successor admission. Verify the two-install scenario on isolated nonproduction installs when available. If unavailable, report the unit and integration results and separately name the remaining live proof. Run `apps/web/lib/verify/dockerfile-build-context.guard.test.ts` and `node scripts/check-fixture-copied-script-imports.mjs` when imports change. Run scoped typechecks and record exact source and test counts for independent cross-family review. Do not land.

Roll back the source phases as a unit if peer versions cannot coexist without creating false release evidence. Do not rewrite previously persisted claim or release evidence during rollback. Existing pre-change claims with unknown generations remain unknown until the home can establish the exact claim. No production runtime intervention is part of this delivery.

## Backlog coverage

Decision: atomic. BI-7A2B65C4 owns this whole fix. The home producer, transport correlation, and requester fence are not separately shippable because each depends on the same claim generation. BI-5FCE640E consumes the completed producer independently.

| Traceability lane | Reference |
| --- | --- |
| Requirement | REQ-BI-7A2B65C4-RELEASE-ORDER |
| Contract | CONTRACT-WORK-CLAIM-EXACT-GENERATION |
| Flow | FLOW-QUEUE-RELEASE-HOME-ACK |
| Verification | VERIFY-RELEASE-ORDER-AND-STALE-ACK |
