# Environment policy steering for vacant Workroom appointments

Platform scope for BI-27701D0B. This is the reusable design. It includes no
organization decision, installation history, or live approval evidence.

**OBJ-STEER:** Do not ask for a redundant human decision when an existing,
current organization authorization can steer one routine, local appointment.
Do not let a configuration setting stand in for authorization.

## Decision and scope

The Workroom appointment command owns the proposed effect. The organization
owns its policy and may revoke it. GPP owns binding the policy to an exact tool
call and keeping the existing action grants in force. The escalation gate owns
routing and the recorded reason. These are separate responsibilities.

The tool declares an authority consequence because it can replace a coordinator
or change a room's authority. The current gate considers damage before
ordinary steering. A generic policy label would neither narrow the effect
nor prove authority. A coworker-specific standing envelope and a per-coworker
delegation have the wrong scope. Search results and policy prose are not
authorization.

## Design

- Read this installation's member certificate from the trusted membership
  material path. Require a valid organization CA chain and an attested
  development or non-production class matching the effective local class.
  A local class declaration alone is not enough.
- Add one GPP binding for `appoint_room_coordinator`. Its only policy source is
  an active, expressly authorized, typed organization binding to the exact
  published standing revision. Resolve and match the organization, source
  revision, local proof, action and normalized target server-side on each call.
  A stale, missing or revoked binding does not steer.
- Keep the tool's static authority consequence. The command owner can narrow the
  per-call consequence only for a vacant local room, an active local appointee,
  no replacement, and no additional effects outside that bounded appointment.
  Unknown scope stays consequential. Do not convert permission to steer into
  a tool, room, human-capability, or data grant.
- Add the new steering kind after standing rulings. Keep proposal and propose
  boundary, explicit always-ask, damaging or protected effects, and
  consequential Work Case precedence. Record which policy revision steered
  the call without exposing its content.
- Reconcile on a durable publication event for the exact revision. Re-evaluate
  pending requests through the same resolver. Conditionally withdraw matching
  pending requests once and record the revision, but never execute a withdrawn
  request. Leave other requests alone. Revocation affects fresh calls only.

## Acceptance

| ID | Objectives | Statement |
| --- | --- | --- |
| AC-1 | OBJ-STEER | The real authority gate allows a correctly bound fixture appointment in an attested qualifying installation, records the steering reason, and creates no additional envelope. The static consequence stays authority. |
| AC-2 | OBJ-STEER | A durable publication withdraws only matching pending requests through the conditional transition. Replaying it changes nothing and no approval is executed. |
| AC-3 | OBJ-STEER | Missing, stale or revoked policy, missing or mismatched attestation, production, replacement, an existing coordinator, mirrored or remote rooms, inactive or nonlocal appointees, unproven or extra effects, restricted or confidential data, proposals, propose boundaries, an explicit always-ask policy, and consequential Work Cases retain their refusal or human gate. |
| AC-4 | OBJ-STEER | Revocation sends a new identical call to the normal gate without replaying or reinstating a withdrawn request. |
| AC-5 | OBJ-STEER | The executable conformance walk covers the new steering kind and its precedence. Review the matching platform principle as proposed doctrine. Client labels, arguments and prose do not steer. |

Live acceptance is separate. A fixture publication supplies no authority for
any installation or organization.
