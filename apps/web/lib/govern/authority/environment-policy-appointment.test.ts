import { X509Certificate } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readAttestedEnvironmentClass } from "@/lib/federation/environment-class-attestation";
import { ATTESTED_MEMBER_CERT_PEM, ATTESTED_ROOT_CERT_PEM } from "@/lib/federation/membership-fixtures";
import type { EffectiveAuthContext } from "@/lib/identity/effective-auth-context";
import type { GovernedExecuteArgs } from "@/lib/mcp-governed-execute-types";
import { roomMessagingPack } from "@/lib/mcp/packs/room-messaging-pack";

import { enforceCoworkerToolAuthority, setCoworkerToolAuthorityOverridesForTests } from "./coworker-tool-authority-gate";

const fixture = vi.hoisted(() => ({
  organizationId: "org-fixture",
  room: { id: "room-fixture", capsuleId: "WC-DEV-FIXTURE", participants: [] },
  appointee: { id: "appointee-fixture", principalId: "PRN-APPOINTEE", status: "active" },
  publication: { interactionId: "DI-DEV-FIXTURE", revisionId: "stance-revision-fixture", status: "published" },
}));

vi.mock("@dpf/db", () => ({
  prisma: {
    agent: { findFirst: async () => ({
      id: "agent-fixture", agentId: "AGT-COORDINATOR", slugId: "coordinator",
      sensitivity: "internal", hitlTierDefault: 2, governanceProfile: null,
    }) },
    organization: { findMany: async () => [{ id: fixture.organizationId }] },
    workroom: { findUnique: async () => fixture.room },
    principal: { findUnique: async () => fixture.appointee },
    coworkerActionEnvelope: { findFirst: async () => null, findMany: async () => [] },
  },
}));

vi.mock("@/lib/identity/load-effective-auth-context", () => ({
  loadEffectiveAuthContext: async () => ({
    principalId: "PRN-OPERATOR",
    principalAliases: [],
    population: "workforce",
    platformRole: "HR-600",
    isSuperuser: false,
    employeeId: null,
    managerScope: { directReportIds: [], indirectReportIds: [] },
    teamIds: [],
    accountScope: { accountIds: [], contactIds: [], partnerAccountIds: [] },
    sensitivityClearance: ["public", "internal"],
    authentication: { source: "session", methods: [], contextClassReference: null },
    actingHumanUserId: "operator-fixture",
    actingAgentId: "AGT-COORDINATOR",
    delegationGrantIds: [],
    grantedCapabilities: ["manage_backlog"],
  } satisfies EffectiveAuthContext),
}));

vi.mock("@/lib/federation/membership-material", async (importOriginal) => {
  const material = await importOriginal<typeof import("@/lib/federation/membership-material")>();
  const { ATTESTED_MEMBER_CERT_PEM, ATTESTED_ROOT_CERT_PEM } = await import("@/lib/federation/membership-fixtures");
  const { X509Certificate } = await import("node:crypto");
  return {
    ...material,
    readMembershipMaterial: async () => ({
      rootPem: ATTESTED_ROOT_CERT_PEM,
      rootFingerprint: new X509Certificate(ATTESTED_ROOT_CERT_PEM).fingerprint256.replaceAll(":", "").toLowerCase(),
      certPem: ATTESTED_MEMBER_CERT_PEM,
      keyPem: "",
    }),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  setCoworkerToolAuthorityOverridesForTests({
    authorizationDecisionCreate: null,
    authorityApprovalEnvelopeCreate: null,
    authorityExecutedOutcome: null,
    policyAuthorityProjectionAttempt: null,
  });
});

describe("environment policy for a coordinator appointment", () => {
  it("passes the actual authority gate without issuing a second approval in an attested DEV fixture", async () => {
    vi.stubEnv("DPF_ENVIRONMENT_CLASS", "development");
    const leaf = new X509Certificate(ATTESTED_MEMBER_CERT_PEM);
    expect(leaf.verify(new X509Certificate(ATTESTED_ROOT_CERT_PEM).publicKey)).toBe(true);
    expect(readAttestedEnvironmentClass(leaf.subjectAltName)).toBe("development");
    expect(fixture.publication.status).toBe("published");

    const writeDecision = vi.fn();
    const issueEnvelope = vi.fn(async () => ({ id: "envelope-fixture", status: "pending", expiresAt: null }));
    setCoworkerToolAuthorityOverridesForTests({
      authorizationDecisionCreate: writeDecision,
      authorityApprovalEnvelopeCreate: issueEnvelope,
      authorityExecutedOutcome: async () => null,
      policyAuthorityProjectionAttempt: async () => ({ outcome: "not-authorized" }),
    });
    const toolName = "appoint_room_coordinator";
    const tool = roomMessagingPack.definitions.find((definition) => definition.name === toolName)!;
    const execution: GovernedExecuteArgs = {
      toolName,
      rawParams: { capsuleId: fixture.room.capsuleId, principalRef: fixture.appointee.principalId, replaceExisting: false },
      userId: "operator-fixture",
      userContext: { platformRole: "HR-600", isSuperuser: false },
      context: { agentId: "AGT-COORDINATOR", organizationId: fixture.organizationId },
      source: "agentic-loop",
    };

    expect(tool.consequence).toBe("authority");
    const result = await enforceCoworkerToolAuthority(execution, tool, true);
    expect.soft(result).toMatchObject({ outcome: "allow", approvedEnvelopeId: null });
    expect.soft(issueEnvelope).not.toHaveBeenCalled();
    expect(writeDecision).toHaveBeenCalledWith(expect.objectContaining({
      rationale: expect.objectContaining({ escalationReason: "steered-by-environment-policy" }),
    }));
  });
});
