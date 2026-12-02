import { describe, expect, it, vi } from "vitest";
import type { InitiativeReadinessDecision } from "@/lib/backlog/initiative-readiness";
import { readinessRequirement } from "@/lib/backlog/initiative-readiness/readiness-guidance";
import { DEFAULT_TERMINAL_RECOVERY_PORTS, resolveTerminalInitiativeRecovery } from "@/lib/backlog/initiative-readiness/terminal-recovery";

import { resolveInitiativeReviewerRecovery } from "./initiative-readiness-tool-grants";

const decision: InitiativeReadinessDecision = {
  decisionId: "IRD-RECOVERY",
  policyVersion: "initiative-readiness.v2",
  subject: { kind: "backlog-item", id: "BI-A45D744A" },
  transitionObject: {
    kind: "work-capsule",
    id: "WC-04941646",
    expectedVersion: "claim.v1",
    targetState: "implementation",
  },
  profile: "fix",
  target: "implementation",
  verdict: "input-required",
  satisfied: [],
  unmet: [],
  blockers: [],
  evaluatedAt: "2026-08-24T17:00:00.000Z",
};

const dispatchContext = {
  workroomId: "WC-04941646",
  repositoryFullName: "OpenDigitalProductFactory/opendigitalproductfactory",
  branchName: "fix/wordpress-operator-regressions-recovery",
  headSha: "21103703757a342c828dd6ef1bb9acc97a4b01f8",
};

const canonicalArtifact = {
  resolved: true as const,
  path: "docs/superpowers/specs/2026-08-24-wordpress-operator-regressions-design.md",
  providerBlobId: "9f2c1d4e6b8a0c2e4f6a8b0c2d4e6f8a0b2c4d6e",
};

function grantRow(grantKey: string, agentId: string, displayName: string) {
  return {
    grantKey,
    agent: {
      agentId,
      displayName,
      status: "active",
      archived: false,
      lifecycleStage: "production",
    },
  };
}

function boundGrantRows(grantKey: string, agentId: string, displayName: string) {
  return [
    grantRow(grantKey, agentId, displayName),
    grantRow("file_read", agentId, displayName),
  ];
}

describe("repo-backed spec approval after design-spec passes", () => {
  const approvalDecision = { ...decision, unmet: [
    readinessRequirement({ code: "SPEC_APPROVAL_REQUIRED", state: "missing", accountableRole: "design-checklist-reviewer" }),
  ] };
  const artifactRef = {
    kind: "repo-blob-at-commit",
    repositoryFullName: dispatchContext.repositoryFullName,
    commitSha: dispatchContext.headSha,
    path: canonicalArtifact.path,
    providerBlobId: canonicalArtifact.providerBlobId,
  };
  const pass = {
    id: "receipt-current-design-spec",
    gateKey: "design_spec",
    payload: {
      schemaVersion: 1, receiptId: "receipt-current-design-spec", gate: "design-spec", decision: "pass",
      policyVersion: "initiative-readiness.v3", subject: decision.subject,
      artifactRef, artifactDigest: `sha256:${"a".repeat(64)}`,
      artifactAuthorRef: "principal:PN-AUTHOR|agent:AGT-002-AUTHOR",
      reviewerPrincipalId: "PN-REVIEWER", reviewerAgentId: "AGT-001-DESIGN",
      authorityDecisionId: "AUTH-REVIEW",
      authoritySnapshot: { decision: "allow", effectiveHumanCapability: "manage_backlog",
        effectiveAgentGrant: "initiative_design_review", tokenScope: "organization", organizationId: "platform",
        actionKey: "record_initiative_design_review", policyVersion: "coworker-authority.v1" },
      reason: "The current design satisfies the checklist.", findingRefs: [], resolvedFindingRefs: [],
    },
  };
  type PrincipalMatch = {
    principalId?: { in: string[] };
    principal?: { principalId: { in: string[] } };
  };
  type AliasFilter = PrincipalMatch & {
    aliasType: string;
    issuer: string;
    aliasValue: { in: string[] };
    OR?: PrincipalMatch[];
  };
  type Alias = {
    aliasValue: string;
    aliasType: string;
    issuer: string;
    principalId: string;
    principal: { principalId: string };
  };
  function agentAlias(aliasValue: string, principalId: string, principalKey: string): Alias {
    return { aliasValue, aliasType: "agent", issuer: "", principalId, principal: { principalId: principalKey } };
  }
  function aliasLookup(aliases: Alias[]) {
    const matchesPrincipal = (alias: Alias, filter: PrincipalMatch) =>
      (!filter.principalId || filter.principalId.in.includes(alias.principalId))
      && (!filter.principal || filter.principal.principalId.in.includes(alias.principal.principalId));
    return { findMany: vi.fn(async ({ where }: { where: AliasFilter }) => aliases.filter((alias) =>
      alias.aliasType === where.aliasType && alias.issuer === where.issuer
      && where.aliasValue.in.includes(alias.aliasValue)
      && matchesPrincipal(alias, where)
      && (!where.OR || where.OR.some((filter) => matchesPrincipal(alias, filter))))
      .map(({ aliasValue }) => ({ aliasValue }))) };
  }
  function roster(distinct: boolean, receipt = pass) {
    return {
      agentToolGrant: { findMany: vi.fn().mockResolvedValue([
        ...boundGrantRows("initiative_design_review", "AGT-001-DESIGN", "Design Reviewer"),
        ...boundGrantRows("initiative_design_review", "AGT-002-AUTHOR", "Actual Author"),
        ...boundGrantRows("initiative_design_review", "AGT-003-ALIAS", "Author's other agent identity"),
        grantRow("initiative_design_review", "AGT-004-WRITER-ONLY", "Cannot read the source"),
        ...(distinct ? boundGrantRows("initiative_design_review", "AGT-005-APPROVER", "Independent Approver") : []),
      ]) },
      backlogItemActivity: { findMany: vi.fn().mockResolvedValue([receipt]) },
      principalAlias: aliasLookup([agentAlias("AGT-003-ALIAS", "cfixtureauthorrow", "PN-AUTHOR")]),
    };
  }

  it("issues the exact spec-approval packet only to a distinct qualified coworker", async () => {
    const db = roster(true);
    const recovery = await resolveInitiativeReviewerRecovery({
      decision: approvalDecision, currentAgentId: "AGT-COORDINATOR", db, dispatchContext, canonicalArtifact,
    });
    expect(recovery.escalations).toEqual([]);
    expect(recovery.reviewerRoutes).toHaveLength(1);
    expect(recovery.reviewerRoutes[0]).toMatchObject({
      gate: "spec-approval", targetAgentId: "AGT-005-APPROVER", independent: true,
      requestCoworker: {
        targetAgent: "AGT-005-APPROVER",
        requiredToolNames: ["record_initiative_design_review", "read_source_at_version"],
        initiativeReviewBinding: {
          writerToolName: "record_initiative_design_review", itemId: decision.subject.id, gate: "spec-approval",
          expectedCurrentBaselineId: null, workroomRef: { kind: "workroom-head", ...dispatchContext }, artifactRef,
        },
      },
    });
    expect(db.backlogItemActivity.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { backlogItem: { itemId: decision.subject.id }, kind: "initiative_gate_receipt", gateKey: "design_spec" },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    }));
  });

  it("returns a typed, owned staffing hold when there is no distinct eligible coworker", async () => {
    const recovery = await resolveInitiativeReviewerRecovery({
      decision: approvalDecision, currentAgentId: "AGT-COORDINATOR", db: roster(false), dispatchContext, canonicalArtifact,
    });
    expect(recovery.reviewerRoutes).toEqual([]);
    expect(recovery.escalations).toEqual([{
      accountableRole: "design-checklist-reviewer", toolName: "record_initiative_design_review", grant: "initiative_design_review",
      reason: "no-eligible-reviewer",
      nextAction: expect.stringMatching(/assign or activate.*distinct.*design-spec.*artifact author/i),
    }]);
  });

  it.each([true, false])("reads back repository-backed recovery from the Workroom projection (alternate: %s)", async (distinct) => {
    const recovery = await resolveTerminalInitiativeRecovery({
      decision: approvalDecision,
      currentAgentId: "AGT-COORDINATOR",
      refusedWorkroomId: dispatchContext.workroomId,
      ports: {
        ...DEFAULT_TERMINAL_RECOVERY_PORTS,
        loadLiveRooms: async () => [{
          capsuleId: dispatchContext.workroomId, backlogItemId: decision.subject.id,
          repositoryFullName: dispatchContext.repositoryFullName, baseSha: "a".repeat(40),
          headBranch: dispatchContext.branchName, headSha: dispatchContext.headSha, isLive: true,
        }],
        loadBaselinePayloads: async () => [],
        loadBacklogBody: async () => null,
        discoverArtifact: async () => ({ resolved: true, artifact: canonicalArtifact }),
        loadPlanArtifact: async () => ({ resolved: false, nextAction: "No plan has been recorded." }),
        resolveRecovery: (input) => resolveInitiativeReviewerRecovery({ ...input, db: roster(distinct) }),
      },
    });

    if (distinct) {
      expect(recovery.reviewerRoutes).toMatchObject([{
        targetAgentId: "AGT-005-APPROVER",
        requestCoworker: { initiativeReviewBinding: {
          gate: "spec-approval", workroomRef: { workroomId: dispatchContext.workroomId }, artifactRef,
        } },
      }]);
      expect(recovery.escalations).toEqual([]);
    } else {
      expect(recovery.reviewerRoutes).toEqual([]);
      expect(recovery.escalations).toMatchObject([{ accountableRole: "design-checklist-reviewer", reason: "no-eligible-reviewer" }]);
    }
  });

  it("keeps the passing reviewer excluded across an unrelated Workroom head change", async () => {
    const laterHead = { ...dispatchContext, headSha: "b".repeat(40) };
    const recovery = await resolveInitiativeReviewerRecovery({
      decision: approvalDecision, currentAgentId: "AGT-COORDINATOR", db: roster(true),
      dispatchContext: laterHead, canonicalArtifact,
    });
    expect(recovery.reviewerRoutes).toMatchObject([{
      targetAgentId: "AGT-005-APPROVER",
      requestCoworker: { initiativeReviewBinding: {
        workroomRef: { headSha: laterHead.headSha }, artifactRef: { ...artifactRef, commitSha: laterHead.headSha },
      } },
    }]);
  });

  it.each([true, false])("excludes a repository author's alias by row id and the reviewer by principal key (alternate: %s)", async (distinct) => {
    const authorRowId = "cm00000000000000000000001";
    const repoPass = { ...pass, payload: { ...pass.payload,
      artifactAuthorRef: `principal:${authorRowId}|agent:null`,
    } };
    const db = {
      ...roster(distinct, repoPass),
      agentToolGrant: { findMany: vi.fn().mockResolvedValue([
        ...boundGrantRows("initiative_design_review", "AGT-001-DESIGN", "Design Reviewer"),
        ...boundGrantRows("initiative_design_review", "AGT-003-ALIAS", "Author Agent Alias"),
        ...boundGrantRows("initiative_design_review", "AGT-004-ALIAS", "Design Reviewer's Other Alias"),
        ...(distinct ? boundGrantRows("initiative_design_review", "AGT-005-APPROVER", "Independent Approver") : []),
      ]) },
      principalAlias: aliasLookup([
        agentAlias("AGT-003-ALIAS", authorRowId, "PN-AUTHOR"),
        agentAlias("AGT-004-ALIAS", "cm00000000000000000000002", pass.payload.reviewerPrincipalId),
        agentAlias("AGT-005-APPROVER", "cm00000000000000000000003", "PN-APPROVER"),
      ]),
    };
    const recovery = await resolveInitiativeReviewerRecovery({
      decision: approvalDecision, currentAgentId: "AGT-COORDINATOR", db, dispatchContext, canonicalArtifact,
    });
    if (distinct) {
      expect(recovery.reviewerRoutes).toMatchObject([{
        gate: "spec-approval", targetAgentId: "AGT-005-APPROVER",
        requestCoworker: { initiativeReviewBinding: { artifactRef } },
      }]);
      expect(recovery.escalations).toEqual([]);
    } else {
      expect(recovery.reviewerRoutes).toEqual([]);
      expect(recovery.escalations).toMatchObject([{
        accountableRole: "design-checklist-reviewer", reason: "no-eligible-reviewer",
      }]);
    }
  });

  it("holds when the current receipt store is missing rather than treating it as no receipt", async () => {
    const db = { ...roster(true), backlogItemActivity: undefined };
    const recovery = await resolveInitiativeReviewerRecovery({
      decision: approvalDecision, currentAgentId: "AGT-COORDINATOR", db, dispatchContext, canonicalArtifact,
    });
    expect(recovery.reviewerRoutes).toEqual([]);
    expect(recovery.escalations).toMatchObject([{
      accountableRole: "design-checklist-reviewer", reason: "reviewer-independence-unavailable",
    }]);
  });

  it("does not issue a spec-approval packet when separation cannot be verified", async () => {
    const db = roster(true);
    db.principalAlias.findMany.mockRejectedValue(new Error("identity store unavailable"));
    const recovery = await resolveInitiativeReviewerRecovery({
      decision: approvalDecision, currentAgentId: "AGT-COORDINATOR", db, dispatchContext, canonicalArtifact,
    });
    expect(recovery.reviewerRoutes).toEqual([]);
    expect(recovery.escalations).toMatchObject([{
      accountableRole: "design-checklist-reviewer", reason: "reviewer-independence-unavailable",
    }]);
  });

  it("does not confuse a design-spec pass on other bytes with a pass on the current design", async () => {
    const db = roster(true, { ...pass, payload: { ...pass.payload, artifactRef: { ...artifactRef, providerBlobId: "f".repeat(40) } } });
    const recovery = await resolveInitiativeReviewerRecovery({
      decision: approvalDecision, currentAgentId: "AGT-002-AUTHOR", db, dispatchContext, canonicalArtifact,
    });
    expect(recovery.reviewerRoutes).toMatchObject([{ gate: "spec-approval", targetAgentId: "AGT-001-DESIGN" }]);
    expect(recovery.escalations).toEqual([]);
  });
});
