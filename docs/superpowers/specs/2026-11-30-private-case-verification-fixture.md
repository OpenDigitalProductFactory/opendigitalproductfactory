---
status: active
---

# Private case verification fixture

BI-CAP-D366B13D supplies the test identity for BI-7903B3E2. This design is submitted for independent approval. It grants no installation access.

## Objective and acceptance

| Acceptance ID | Objective IDs | Statement |
| --- | --- | --- |
| AC-1 | OBJ-1 | An admitted verifier can create or recover one isolated synthetic customer, contact and open private case assigned to an eligible existing coworker. Concurrent and interrupted setup converges on the same records. |
| AC-2 | OBJ-1 | An expiring single-use sign-in reaches the assigned case as that contact through normal customer session checks. Foreign contacts, accounts, assignments, installations and expired or retired runs are refused. |
| AC-3 | OBJ-1 | The run retires deterministically, including after timeout or interruption. Prior sessions and unspent links cannot restore contact data after retirement. |
| AC-4 | OBJ-1 | DEV and production each supply installation-local admission and evidence. Production defaults to refusal. Release deployment alone cannot complete live acceptance. |

OBJ-1 gives an authorized verifier a disposable, isolated customer case on which to exercise the deployed private draft action.

## Setup and sign-in

Extend the run lifecycle in apps/web/lib/govern/automation-fixture.ts and the existing UX verification sign-in surface. Preserve workforce profile behavior. Keep customer identity construction separate from workforce roles. Resolve the local installation, authenticated verifier, workroom, approved run scope and expiry on the server. Serialize setup under the existing run lock. Bind the installation, owning room, verifier, finite expiry and slot to the run. Within one transaction, resolve or create a run-owned synthetic account, active contact with a non-deliverable example.invalid address, canonical customer principal, and source-backed open case visible through portal-case-loader.ts. Store their immutable IDs with the run. Never adopt an existing customer by email or display name. Assign an already eligible coworker using the ordinary assignment contract; deny when none is available. No new CRM permission is needed.

Exclude fixture records from customer communications, billing, external synchronization and operational customer reporting. If isolation cannot be enforced for the selected source type, refuse setup before writing. Mint a one-use link only after commit. Bind it to the customer's principal, run, installation, local case route and expiry. Consume it atomically; reject replay and external redirects. Establish an ordinary customer session capped by run expiry. Recheck active run and contact on each protected request, including restoration. Keep credentials, link material and addresses out of evidence.

## Installation admission

DEV requires an admitted local verification lease, the matching workroom and executor, and existing verifier permissions. Retain the existing two-hour upper bound and ten-minute link bound. Production must keep the current workforce fixture environment restriction. A distinct production customer-fixture decision must authorize this installation, verifier, room, synthetic-only case, permitted actions, expiry and cleanup before any write. A DEV lease, deploy approval, or peer identity cannot supply it. Until the production authority and isolation mechanism are implemented and approved, return a bounded refusal. Creating a real storefront customer is outside the design.

## Retirement and verification

Under the run lock, first invalidate new sign-ins and existing fixture sessions. Stop new fixture operations, report unsettled run-owned tasks, and recheck recipient access before returning buffered output. Close only the run-owned case, disable its contact and account, and retain bounded audit references. Leave the assigned coworker and unrelated records untouched. Make repeat retirement and expiry sweep safe after partial cleanup. Return retired only after access and pending work have been checked.

Test concurrent setup, aborted setup, link expiry and replay, case reassignment, foreign contact, revocation during inference, interrupted retirement, and isolation from outbound jobs. On each admitted installation record the running revision and three synthetic routing outcomes: ordinary work actually served by an eligible cloud provider; protected contact tokenized before dispatch and restored only to the current recipient; restricted control retained locally or refused. Capture selected and actual provider, bounded policy and transformation receipts, restoration outcome and retirement receipt. Missing evidence leaves the original acceptance open.
