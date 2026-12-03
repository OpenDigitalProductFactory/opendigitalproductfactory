import { describe, expect, it } from "vitest";
import { projectEstatePayload } from "./projection-serialization";
import {
  DEMAND_ACTIVITIES,
  DEMAND_ATTRIBUTIONS,
  DEMAND_AUDIENCES,
  DEMAND_PROJECTION_TEMPLATES,
  DEMAND_SCHEMA_VERSIONS,
  computeDemandPayloadDigest,
  computeDemandResponseDigest,
  validateDemandEnvelopeV1,
  validateDemandResponseV1,
  DEMAND_RESPONSE_MAX_WEIGHT,
  workClaimEnvelopeId,
  validateDemandDigestV1,
  type DemandDigestV1,
  type DemandEnvelopeV1,
  type DemandResponseV1,
} from "./federated-demand-contract";
import { FEDERATION_RELATIONSHIP_PRESETS } from "./federation-link-types";

const envelope = (overrides: Partial<DemandEnvelopeV1> = {}): DemandEnvelopeV1 => {
  const value: DemandEnvelopeV1 = {
    specVersion: "dpf.demand/1",
    envelopeId: "dem_01",
    originInstallationId: "inst_opaque_a",
    originRecordRef: "ref_opaque_1",
    originVersion: 1,
    route: [],
    audience: "internal",
    title: "Shared platform demand",
    summary: "A share-safe summary",
    workType: "feature",
    applicability: { product: "DPF", capabilityRefs: ["CAP-1"] },
    evidence: [{ kind: "test", digest: "sha256:test" }],
    signal: { occurrenceCount: 2, affectedOrganizations: 1 },
    attribution: "pseudonymous",
    createdAt: "2026-07-19T20:00:00.000Z",
    updatedAt: "2026-07-19T20:00:00.000Z",
    payloadDigest: "sha256:pending",
    ...overrides,
  };
  if (overrides.payloadDigest === undefined) value.payloadDigest = computeDemandPayloadDigest(value);
  return value;
};

describe("federated demand registries", () => {
  it("pins the v1 schema, activity, audience, and attribution vocabulary", () => {
    expect(DEMAND_SCHEMA_VERSIONS).toEqual(["dpf.demand/1"]);
    expect(DEMAND_ACTIVITIES).toEqual([
      "dpf.demand.proposed",
      "dpf.demand.updated",
      "dpf.demand.withdrawn",
      "dpf.demand.interest-recorded",
      "dpf.demand.help-offered",
      "dpf.demand.adopted",
      "dpf.demand.dispositioned",
      "dpf.release.applicability-published",
    ]);
    expect(DEMAND_AUDIENCES).toEqual(["internal", "partner", "founder", "community"]);
    expect(DEMAND_ATTRIBUTIONS).toEqual(["named", "organization", "pseudonymous", "anonymous"]);
  });
});

describe("validateDemandEnvelopeV1", () => {
  it("accepts a conforming envelope", () => {
    expect(validateDemandEnvelopeV1(envelope())).toEqual([]);
  });

  it("rejects unknown vocabulary, oversized content, bad counts, and non-advancing versions", () => {
    const invalid = {
      ...envelope(),
      audience: "public",
      title: "x".repeat(241),
      signal: { occurrenceCount: -1 },
    };
    expect(validateDemandEnvelopeV1(invalid, { previousOriginVersion: 1 })).toEqual(expect.arrayContaining([
      "audience:unsupported",
      "title:too-long",
      "signal.occurrenceCount:invalid",
      "originVersion:not-advancing",
    ]));
  });

  it("rejects routes that loop through the receiver or repeat an installation", () => {
    const routed = envelope({
      route: [
        { installationId: "inst_b", relationshipKind: "channel", receivedAt: "2026-07-19T20:01:00.000Z", attestationDigest: "sha256:b" },
        { installationId: "inst_b", relationshipKind: "channel", receivedAt: "2026-07-19T20:02:00.000Z", attestationDigest: "sha256:c" },
        { installationId: "inst_receiver", relationshipKind: "channel", receivedAt: "2026-07-19T20:03:00.000Z", attestationDigest: "sha256:d" },
      ],
    });
    expect(validateDemandEnvelopeV1(routed, { receivingInstallationId: "inst_receiver" })).toEqual(expect.arrayContaining([
      "route:duplicate-installation:inst_b",
      "route:receiver-loop",
    ]));
  });

  it("rejects undeclared fields so a BacklogItem cannot masquerade as a demand envelope", () => {
    expect(validateDemandEnvelopeV1({
      ...envelope(),
      backlogItemId: "BI-PRIVATE",
      priority: "urgent",
      workCapsule: { id: "WC-PRIVATE" },
    })).toEqual(expect.arrayContaining([
      "field:not-allowed:backlogItemId",
      "field:not-allowed:priority",
      "field:not-allowed:workCapsule",
    ]));
  });

  it("rejects a payload whose claimed digest does not match its content", () => {
    expect(validateDemandEnvelopeV1(envelope({ payloadDigest: `sha256:${"0".repeat(64)}` })))
      .toContain("payloadDigest:mismatch");
  });
});

describe("relationship projection templates", () => {
  it("defines a minimum-necessary template for every relationship preset", () => {
    expect(Object.keys(DEMAND_PROJECTION_TEMPLATES).sort()).toEqual([...FEDERATION_RELATIONSHIP_PRESETS].sort());
  });

  it.each(FEDERATION_RELATIONSHIP_PRESETS)("never projects local planning state for %s", (preset) => {
    const result = projectEstatePayload(DEMAND_PROJECTION_TEMPLATES[preset], {
      demand: {
        ...envelope(),
        backlogItemId: "BI-PRIVATE",
        workCapsuleId: "WC-PRIVATE",
        priority: "urgent",
        estimate: 13,
        discussion: "private rationale",
        customerContext: { customerName: "Private Customer" },
      },
      localBacklog: { status: "in-progress" },
      attachments: [{ fileContents: "private" }],
    });

    expect(result.projected).toHaveProperty("demand");
    expect(JSON.stringify(result.projected)).not.toContain("BI-PRIVATE");
    expect(JSON.stringify(result.projected)).not.toContain("WC-PRIVATE");
    expect(JSON.stringify(result.projected)).not.toContain("private rationale");
    expect(JSON.stringify(result.projected)).not.toContain("Private Customer");
    expect(result.excluded.slices).toEqual(expect.arrayContaining(["localBacklog", "attachments"]));
  });
});

describe("validateDemandDigestV1", () => {
  const digest: DemandDigestV1 = {
    specVersion: "dpf.demand-digest/1",
    originInstallationId: "inst_opaque_a",
    generatedAt: "2026-07-20T06:00:00.000Z",
    records: [{
      originRecordRef: "ref_opaque_1",
      originVersion: 3,
      payloadDigest: "sha256:payload",
      withdrawn: false,
    }],
  };

  it("accepts a bounded digest made only of opaque demand identities", () => {
    expect(validateDemandDigestV1(digest)).toEqual([]);
  });

  it("rejects oversized or malformed reconciliation inventories", () => {
    expect(validateDemandDigestV1({
      ...digest,
      records: Array.from({ length: 1_001 }, () => ({
        originRecordRef: "", originVersion: 0, payloadDigest: "", withdrawn: "no",
      })),
    })).toEqual(expect.arrayContaining(["records:too-many"]));
  });
});

describe("validateDemandResponseV1", () => {
  const response = (overrides: Partial<DemandResponseV1> = {}): DemandResponseV1 => {
    const value: DemandResponseV1 = {
      specVersion: "dpf.demand-response/1",
      responseId: "rsp_opaque_1",
      envelopeId: "dem_01",
      originInstallationId: "inst_opaque_a",
      originRecordRef: "ref_opaque_1",
      responseKind: "help-offer",
      message: "We can help reproduce and validate this need.",
      responderAttribution: "organization",
      createdAt: "2026-07-20T06:00:00.000Z",
      payloadDigest: "sha256:pending",
      ...overrides,
    };
    if (overrides.payloadDigest === undefined) value.payloadDigest = computeDemandResponseDigest(value);
    return value;
  };

  it("accepts an opaque, bounded collaboration response", () => {
    expect(validateDemandResponseV1(response())).toEqual([]);
  });

  it("rejects source-local planning context and oversized messages", () => {
    expect(validateDemandResponseV1({
      ...response(),
      backlogItemId: "BI-PRIVATE",
      workCapsuleId: "WC-PRIVATE",
      message: "x".repeat(1_001),
    })).toEqual(expect.arrayContaining([
      "field:not-allowed:backlogItemId",
      "field:not-allowed:workCapsuleId",
      "message:invalid",
    ]));
  });

  describe("weight (BI-626A4ECA)", () => {
    const interest = (overrides: Partial<DemandResponseV1> = {}) =>
      response({ responseKind: "interest", message: undefined, ...overrides });

    it("accepts an interest with no weight — absent means 1", () => {
      expect(validateDemandResponseV1(interest())).toEqual([]);
    });

    it("accepts a weighted interest up to the maximum", () => {
      for (let weight = 2; weight <= DEMAND_RESPONSE_MAX_WEIGHT; weight++) {
        expect(validateDemandResponseV1(interest({ weight }))).toEqual([]);
      }
    });

    it("refuses an explicit 1, so the canonical form never changes an unchanged response's digest", () => {
      expect(validateDemandResponseV1(interest({ weight: 1 }))).toContain("weight:invalid");
    });

    it("refuses an out-of-range or fractional weight", () => {
      for (const weight of [0, DEMAND_RESPONSE_MAX_WEIGHT + 1, 2.5]) {
        expect(validateDemandResponseV1(interest({ weight }))).toContain("weight:invalid");
      }
    });

    it("refuses a weight on anything but an interest", () => {
      expect(validateDemandResponseV1(response({ weight: 3 }))).toContain("weight:not-applicable");
    });

    it("binds the weight into the digest, so a re-weight is a different response", () => {
      expect(computeDemandResponseDigest(interest({ weight: 3 })))
        .not.toBe(computeDemandResponseDigest(interest({ weight: 2 })));
    });
  });

  describe("a claim request at the item's home (BI-30EDDB7F)", () => {
    const workClaim = {
      itemId: "BI-HOME", action: "claim" as const, requesterInstallationId: "inst_dev",
      requesterWorkroomId: "WC-DEV", repositoryFullName: "org/repo", headBranch: "feat/x",
    };
    const claim = (overrides: Partial<DemandResponseV1> = {}) => response({
      envelopeId: workClaimEnvelopeId("BI-HOME"), originRecordRef: "BI-HOME", message: undefined, workClaim, ...overrides,
    });

    it("validates bounded generations and binds them to the response digest", () => {
      const request = claim({ workClaim: { ...workClaim, claimGeneration: "rsp_generation_1" } });
      expect(validateDemandResponseV1(request)).toEqual([]);
      expect(validateDemandResponseV1({ ...request, workClaim: { ...workClaim, claimGeneration: "rsp_generation_2" } }))
        .toContain("payloadDigest:mismatch");
      expect(validateDemandResponseV1(claim({ workClaim: { ...workClaim, claimGeneration: "" } })))
        .toContain("workClaim.claimGeneration:invalid");
    });

    it("accepts a help-offer whose subject is the work-synced item", () => {
      expect(validateDemandResponseV1(claim())).toEqual([]);
      expect(validateDemandResponseV1(claim({ workClaim: { ...workClaim, action: "release", releaseReason: "finished" } }))).toEqual([]);
    });

    it("refuses a claim that names another subject, an interest, or an incomplete request", () => {
      expect(validateDemandResponseV1(claim({ originRecordRef: "BI-OTHER" }))).toContain("workClaim:subject-mismatch");
      expect(validateDemandResponseV1(claim({ responseKind: "interest" }))).toContain("workClaim:requires-help-offer");
      expect(validateDemandResponseV1(claim({ workClaim: { ...workClaim, action: "release" } }))).toContain("workClaim.releaseReason:unsupported");
      expect(validateDemandResponseV1(claim({ workClaim: { ...workClaim, releaseReason: "finished" } }))).toContain("workClaim.releaseReason:not-allowed");
      expect(validateDemandResponseV1(claim({ workClaim: { ...workClaim, headBranch: "" } }))).toContain("workClaim.headBranch:invalid");
    });

    it("refuses a repository or branch name git and GitHub would not accept", () => {
      for (const repositoryFullName of ["repo", "org/repo/x", "org /repo", "org/re po"]) {
        expect(validateDemandResponseV1(claim({ workClaim: { ...workClaim, repositoryFullName } }))).toContain("workClaim.repositoryFullName:invalid");
      }
      for (const headBranch of ["feat x", "feat..x", "-x", "x/", "x.lock", "a~b", "a@{b", "a\\b"]) {
        expect(validateDemandResponseV1(claim({ workClaim: { ...workClaim, headBranch } }))).toContain("workClaim.headBranch:invalid");
      }
      expect(validateDemandResponseV1(claim({ workClaim: { ...workClaim, headBranch: "feat/cross-install-claims" } }))).toEqual([]);
    });

    it("checks a claim request's digest against its body", () => {
      const tampered = { ...claim(), workClaim: { ...workClaim, action: "release" as const, releaseReason: "abandoned" as const } };
      expect(validateDemandResponseV1(tampered)).toContain("payloadDigest:mismatch");
    });
  });
});

describe("versionVector (BI-67315C4A)", () => {
  it("accepts an envelope carrying a valid version vector", () => {
    expect(validateDemandEnvelopeV1(envelope({ versionVector: { inst_a: 2, inst_b: 0 } }))).toEqual([]);
  });

  it("treats versionVector as an allowed field", () => {
    expect(validateDemandEnvelopeV1(envelope({ versionVector: { inst_a: 1 } }))).not.toContain(
      "field:not-allowed:versionVector",
    );
  });

  it.each([
    { inst_a: -1 },
    { inst_a: 1.5 },
    { "": 1 },
    { inst_a: "3" },
  ])("rejects a malformed version vector %o", (bad) => {
    expect(
      validateDemandEnvelopeV1(envelope({ versionVector: bad as unknown as Record<string, number> })),
    ).toEqual(expect.arrayContaining(["versionVector:invalid"]));
  });

  it("EXCLUDES the version vector from the payload digest (idempotent re-projection)", () => {
    const base = envelope({ versionVector: { inst_a: 1 } });
    const reprojected = { ...base, versionVector: { inst_a: 2, inst_b: 5 } };
    expect(computeDemandPayloadDigest(reprojected)).toBe(computeDemandPayloadDigest(base));
  });
});
