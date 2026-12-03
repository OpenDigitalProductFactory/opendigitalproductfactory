# BI-67B2B608 Step B — Workroom attempt subject-lineage implementation plan

**Draft for the coordinator.** No implementation, activation or PR is released by this plan. Anchor: [T2 design](../specs/2026-12-03-t2-workroom-attempt-subject-lineage-design.md), the [S5 carrier contract](../../../packages/validators/src/workroom/s5-launch.v2.contract.md#t2-subject-binding--proposed-protected-carrier-revision), and the [S6 owner plan](2026-11-25-workroom-execution-host-routing.md). Independent D1 re-review covered `21773a9148526acc2cda1910b9559fff45133559` and passed with notes. The follow-up notes are `3c4ad2748f6dc9bfa7c33b79bcb782a49a2854e4`. WWMD DI-842D14F79C40 accepted the three S5 design changes. DI-7D2DF2EAF3D1 chose one store for both lineages.

**Outcome.** DPF2 can check that the exact coworker admitted to a Workroom attempt still owns the Principal and local GAID in the JSI selector. DPF owns the sole subject-lineage producer. The receiving Control Store can hold and reconcile the original attempt without a resend. BI-4DC2B9AE consumes the two T2 keys and the separate S6 qualification key. It must not invent another producer or treat qualification-only coverage as success.

## Delivery decision and holds

Recommend **`delivery-large@1.0.0`**. The recorded `delivery-medium@1.0.0` allows one domain, one week and up to three PRs. This plan adds a shared fence model, changes the Identity-to-Workroom and S5/S6 contracts, and requires five reviewable PRs. The source-local work totals **15–23 engineering days before overlap**, excluding reviews, checkpoint-carrier setup, governed release and joined acceptance. Large is the minimum fitting governance route, not a promise that the wall clock fits its three-week appetite. The coordinator should budget the overlap and split into governed child work if the forecast exceeds that appetite. Do not change the shape or create child items from this docs release.

S1–S5 are internal merge units under BI-67B2B608, not independently activatable features. Each gets its own PR after release, failing behavior tests before repairs, immutable RED/GREEN evidence at the correct test root, and exact-head independent review. The native PR review repair is already staffed. While reviews end uncertain, preserve each exact candidate and wait for the governed landing path to be restored; do not resubmit an uncertain review or treat local checks as publication permission. The docs-only Workroom impact contract resolves no runtime obligations for this draft. Each implementation Workroom must claim concrete edit paths and resolve its own impact obligations before RED.

**ISSUANCE HELD.** Checkpoint-carrier identification and qualification are prerequisites to real issuance, not to writing or testing inert S1–S5 code. Keep the operational producer and negotiated route disabled in all five slices. Use synthetic applications, exact fixtures and test doubles only for candidate checks. A missing, partitioned or regressed checkpoint holds the entire result. No assertions of live authority, no production data, new credentials, native execution, rollout or DPF2 cutover follow from merging these candidates.

## Backlog acceptance (verbatim)

- Dec 1–4, 2026: agree the exact wire contract with S5 and DPF2, and provide a synthetic versioned fixture and negative vectors on the S5 fixture window. This is the target for the producer/consumer contract, not production proof.
- Dec 7–11: DPF producer candidate and source-local conformance, assuming agreed S5 fields/carrier and independent review slot. Exercise correct binding, missing/inactive/unissued, ambiguous, wrong issuer/audience/attempt/subject/profile, stale/unreadable, and retry/readback; retain helper compatibility.
- Dec 14–22: conditional joint synthetic protected-path proof, aligned with N1 and the optimistic S6 route window, only if authenticated freshness/revocation and acknowledgement are agreed and available. Prove disable/rebind, restart, concurrent revocation, partition and original-attempt stop/readback with hooks off. Reforecast if the shared fence misses; no cutover clearance on an unproven fence. January stays independently gated on real JSI issuance and release evidence.

The dates above are the BI's historical targets, not new commitments. Track contract pin and vectors against OBJ-1/AC-1, producer conformance against OBJ-1/AC-2, and the joined synthetic proof against OBJ-1/AC-3.

**OBJ-1:** Prove exact current attempt subject binding from the DPF owner to the DPF2 receiving boundary, with durable freshness, no fallback on holds, and no replay.

## Five implementation PRs when released

### S1 — Shared fence store and logical position · 3–4 engineering days

**Owner/dependency.** DPF identity owner and data steward, with Workroom owner concurrence. Require the applicable data-review gate on the model, retention, key constraints and lock order before writing or landing schema. No live checkpoint carrier is required to exercise this store in nonproduction. References: AC-2, C-T2-FENCE, F-T2-ORDER, V-T2-STORE.

- **RED:** Add tests against the intended inactive store on a disposable Postgres fixture. Concurrent first inserts for one key leave exactly one row; duplicate position rows for one installation are refused; different installations are isolated. A rollback must not advance the observable committed position. Two transactions touching different lineage kinds cannot expose commit positions out of order. Delete/re-add must not reset the mark, and deleting a linked fixture room or alias cannot cascade-delete its fence. Fail the metadata parser test on omitted retention and lock in the valid permanent tag.
- **GREEN:** Add one Prisma model and additive migration in `packages/db/prisma/schema/` and `packages/db/prisma/migrations/`, using the current model-metadata parser and migration guard. Seed no authority. Enforce kind-appropriate unique keys and a single unique position row per installation. Land the fenced transaction port and inert state, lock domain/key then shared position in a documented order, and preserve canonical source rows. No new identity table, directory or runtime service.
- **Exit:** Disposable migrate and rollback/restart tests, migration-safety guard, `scripts/check-model-metadata-tags.mjs`, DB package checks and applicable impact gates. Freeze the small API and exact source for S2/S3. S1 is the shared substrate in the Principal-side estimate, not a second producer.

### S2 — Principal writer routing · 5–8 engineering days

**Owner/dependency.** DPF identity owner; consumes the S1 store/position. References: AC-2, C-T2-PRINCIPAL, F-T2-MUTATE-AND-READ, V-T2-PRINCIPAL.

- **RED:** Cover the design's complete Principal/alias inventory in `apps/web/lib/identity/`, edge/federation enrollment and peer writers, `apps/web/lib/govern/automation-fixture.ts`, the edge bootstrap script, and DB convergence and seed writers. Reproduce local alias rebind/delete/re-add, status and relevant-clearance changes, foreign alias exclusion, two-sided reassignment, concurrent change plus rollback, and a direct/nested/raw unchecked writer. A fixture-only or display-only exclusion needs a test, not just a comment.
- **GREEN:** Route each applicable writer through the identity owner's fenced transaction. Serialize both affected keys for transfers. Resolve the active canonical Principal and its unique locally issued GAID from one consistent snapshot, with exact typed holds and no new-send clearance while issuance is off. Keep `getAgentGaidMap` unchanged.
- **Exit:** Inventory guard covers direct writes, seed, bootstrap and future data migrations, or proves exclusion. Run focused identity/convergence and associated writer tests, verify irreversible generation on restoration of identical content, and preserve bulk helper behavior.

### S3 — Workroom roster and reinstall routing · 4–6 engineering days

**Owner/dependency.** DPF Workroom participation owner. Can prepare tests after the S1 contract freezes, but **cannot finish or land before S1's shared store and position land**. Integrate with S2 for the joined exact-subject query. References: AC-2/AC-3, C-T2-PARTICIPANT, F-T2-ASSIGN-RESTORE, V-T2-ROSTER.

- **RED:** Exercise every participant writer listed in the design, including nested creation, coordinator appointment, stale-verifier rebind and explicit assignment. Reproduce removal/re-add and the former workspaceState lost-update scenario. Exercise the captured bundle and reinstall via `packages/db/scripts/capture-backlog-bundle.ts` and `restore-workrooms.ts`: `Workroom.id` changes but `Workroom.capsuleId` persists; copied workspaceState cannot import or reset a fence.
- **GREEN:** Under the room lock, bind the participant mark to installation, `capsuleId` and canonical `principalId`, and advance in the same owning transaction. Preserve marks across archival and retire hard-deleted identities. Reinstall keeps admission/issuance held pending owner-backed checkpoint recovery. Leave old applied migrations unchanged.
- **Exit:** Room ownership/assignment and bundle/reinstall tests on disposable data, with no same-content generation reuse and no admission on an unverifiable restore. Prove no new bypass via direct or nested roster writes.

### S4 — S5 projection and original-attempt readback · 1–2 engineering days

**Owner/dependency.** DPF S5 Workroom admission/runtime owner, implementing the accepted extension to BI-687E7D81. Contract tests can start with synthetic snapshots after S1 API freeze; the composed producer must use both S2 and S3. References: AC-1/AC-2, C-T2-S5, F-T2-BIND-READBACK, V-T2-S5.

- **RED:** Extend `packages/validators/src/workroom/s5-governed-operations.test.ts` and the existing S5 admission, projection, dispatch and protected readback tests under `apps/web/lib/workroom-runtime/`. Pin the documented digests, strict framing, wrong issuer/audience/attempt/subject/profile holds, scope prefix/collision precedence, version/digest mismatch, lost launch reply, retry with original identity and no duplicate reserve/send.
- **GREEN:** Wrap exact v2 projection bytes with `s5-t2-carrier.v1` and its authenticated attachment. Preserve original S5 v1/v2 schemas, fixtures and semantics. Resolve expected subject/profile independently and write `acceptedSubjectBinding` into the existing exact receipt once. A historical receipt remains observation only. No fallback or legacy downgrade.
- **Exit:** Validator conformance and source-local admission/readback checks preserve the exact v2 bytes and the original attempt. No route activation.

### S5 — S6 subject key fence delivery · 2–3 engineering days

**Owner/dependency.** DPF Workroom Runtime **protected-authority control owner** from BI-5A866218 / BI-AFF3F2BD. Consume T2's S2/S3 source proofs, pair with the S4 carrier/readback and BI-4DC2B9AE's complete-key read. References: AC-2/AC-3, C-T2-S6, F-T2-FENCE-RECONCILE, V-T2-S6.

- **RED:** Extend `protected-authority-control.server.test.ts` and the protected dispatch/readback tests. Prove qualification-only code currently refuses a subject-binding invalidation. Test wrong key/revision, duplicate/conflicting delivery, lost acknowledgement, restart/restore, incomplete affected attempts, and both floor/start orderings. A foreign or incomplete key must never modify a floor.
- **GREEN:** In `apps/web/lib/workroom-runtime/protected-authority-control.server.ts`, dispatch by the existing authority kind, require the exact durable T2 source fence, use the same authenticated host route, and accept only complete matching acknowledgements. Preserve qualification epoch cases. BI-4DC2B9AE returns the qualification key plus exactly the two T2 keys for this carrier, or a typed hold; no authority derived from an alias map, grant string or partial result.
- **Exit:** Hook-independent source-local race and recovery proof with synthetic transport. A floor acknowledgement identifies the original attempts to reconcile, not their terminal outcomes, and never permits a resend.

## Joined receiving and rollback

After the five PRs, recheck the exact landed source and receiving pins. Name and independently qualify the installation backup/restore checkpoint carrier outside the rollback boundary. Prove the external ceiling, logical committed position, restart, unavailable carrier and rollback/restore for both kinds before any operational issuance. Then separately release a joined synthetic DPF → S6 → DPF2 Control test with hooks off and independent acceptance. Prove the BI's race, partition, revocation/rebind, original stop/readback and binding completeness requirements. DPF2 owns its Store actor and permit expectations. DPF2 step 4 stays blocked on the real producer and joined acceptance, not merely these five merges.

If a candidate fails, leave producer/route off and back out only inactive adapters through the governed path. Do not drop model rows or tombstones as rollback, decrement a high-water mark, or remove a floor to restore function. If a later admitted deployment fails, hold issuance and admission, reconcile exact in-flight attempts and record verified readback. Restore only under the attested recovery procedure using a revision above the old external ceiling. Preserve S5 v1/v2 and S6 qualification behavior in every fallback.

## Backlog coverage

Umbrella: BI-67B2B608. The five PRs are ordered internal pieces of one producer, not a grant to create independent work or activate a partial route. The receiving BI-4DC2B9AE and S6 owner items remain separate and are not replaced. The plan records the five dependency/contract/flow/verification sets above. Governed receipt status follows exact-head readiness for the current or later authorized shape. A Markdown plan or a permitted readiness projection is not implementation admission, plan approval or independent acceptance.
