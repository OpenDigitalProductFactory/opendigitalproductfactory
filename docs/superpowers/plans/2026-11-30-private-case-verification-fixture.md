---
status: active
---

# Private case fixture implementation plan

BI-CAP-D366B13D supplies the isolated case for BI-7903B3E2. The [design](../specs/2026-11-30-private-case-verification-fixture.md) defines OBJ-1 and AC-1 through AC-4.

1. Trace customer, case and contact writes through communications, billing, external sync and reporting. Verify that each sink excludes run-owned records. Return to design if the selected case source lacks an enforceable isolation marker.
2. Extend automation-fixture setup and retirement under its run lock. Commit the synthetic identity, assigned case and immutable run bindings atomically. Test concurrent setup, interrupted cleanup, pending tasks and expiry.
3. Bind single-use sign-in to the customer principal, installation and private case. Test ordinary case access, foreign and cross-org denial, expiry, replay and revocation before restoration. Invalidate existing sessions on retirement.
4. Exercise DEV under its own lease. Test production refusal before any write in the absence of distinct production admission. On each admitted install capture revision, selected and actual provider, transformation, restoration and retirement for ordinary, tokenized and restricted cases.

Ship the lifecycle atomically. Setup without isolation, bounded access and retirement would leave persistent customer-facing test data. The original two-install acceptance stays with BI-7903B3E2.
