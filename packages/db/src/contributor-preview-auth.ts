import { randomUUID } from "node:crypto";
import type { PrismaClient } from "../generated/client/client";
import { resolveCanonicalAgentId } from "./agent-identity";
import { hash as hashBcryptPassword } from "bcryptjs";

type PreviewDatabaseClient = {
  $queryRawUnsafe(query: string, ...values: unknown[]): Promise<Array<{ id: string }>>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
};

type PasswordHasher = (password: string) => Promise<string>;

export const CONTRIBUTOR_PREVIEW_ADMIN_EMAIL = "preview-admin@dpf.test";

export function requireContributorPreviewPassword(
  password: string | undefined,
): string {
  if (!password || password.length < 12) {
    throw new Error(
      "CONTRIBUTOR_PREVIEW_PASSWORD must be set to a development-only password of at least 12 characters",
    );
  }
  return password;
}

export async function provisionContributorPreviewAdmin(
  client: PreviewDatabaseClient,
  password: string,
  hashPassword: PasswordHasher = (value) => hashBcryptPassword(value, 12),
): Promise<void> {
  const users = await client.$queryRawUnsafe(
    `SELECT "id"
       FROM "User"
      WHERE "isActive" = true
        AND "isSuperuser" = true
      ORDER BY "id"
      LIMIT 1`,
  );
  const user = users[0];
  if (!user) {
    throw new Error("Sanitized Contributor preview has no active superuser to provision");
  }

  const passwordHash = await hashPassword(password);
  await client.$executeRawUnsafe(
    `UPDATE "User"
        SET "email" = $1,
            "passwordHash" = $2
      WHERE "id" = $3`,
    CONTRIBUTOR_PREVIEW_ADMIN_EMAIL,
    passwordHash,
    user.id,
  );
  console.log(`[sanitized-clone] Provisioned ${CONTRIBUTOR_PREVIEW_ADMIN_EMAIL} with the development-only preview credential`);
}

export const INVALIDATED_PASSWORD_HASH = "$2a$10$devhashplaceholdernotreal000000000000000000000";

/** Caller must be the exact admitted Contributor initializer, after destination identity checks. */
export async function provisionContributorPreviewFixture(dev: PrismaClient, env: NodeJS.ProcessEnv, now = new Date()) {
  if (env.DPF_PREVIEW_ISOLATED_FIXTURE !== "1") return null;
  const leaseId = env.DPF_PREVIEW_LEASE_ID;
  const sourceSha = env.DPF_PREVIEW_SOURCE_SHA;
  const assistantId = env.DPF_PREVIEW_FIXTURE_ASSISTANT;
  const clientId = env.DPF_PREVIEW_FIXTURE_CLIENT;
  const expiresAt = new Date(env.DPF_PREVIEW_FIXTURE_EXPIRES ?? "");
  const destination = URL.canParse(env.DATABASE_URL ?? "") ? new URL(env.DATABASE_URL!) : null;
  const redirect = URL.canParse(env.DPF_PREVIEW_FIXTURE_REDIRECT ?? "") ? new URL(env.DPF_PREVIEW_FIXTURE_REDIRECT!) : null;
  if (env.DPF_ENVIRONMENT !== "dev" || env.DPF_ENVIRONMENT_CLASS !== "development"
    || !leaseId || !/^NPEL-[A-Za-z0-9-]+$/.test(leaseId) || !sourceSha || !/^[a-f0-9]{40}$/.test(sourceSha)
    || !assistantId || resolveCanonicalAgentId(assistantId) !== assistantId || !clientId || !/^dpfoc_[A-Za-z0-9_-]+$/.test(clientId)
    || !(expiresAt > now) || !destination || !redirect || !["postgresql:", "postgres:"].includes(destination.protocol)
    || destination.hostname !== "dev-postgres" || destination.port !== "5432" || destination.pathname !== "/dpf"
    || destination.search || destination.hash
    || redirect.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(redirect.hostname)
    || !redirect.port || redirect.username || redirect.password || redirect.search || redirect.hash) {
    throw new Error("preview_fixture_prerequisites_unverified");
  }
  const resourceRef = "http://localhost:3001/api/mcp/v1";
  return dev.$transaction(async tx => {
    const agents = await tx.agent.findMany({ where: { agentId: assistantId, status: "active", archived: false,
      toolGrants: { some: { grantKey: "work_room_write" } } }, take: 2, select: { id: true } });
    if (agents.length !== 1) throw new Error("preview_fixture_approved_assistant_unavailable");
    const command = `isolated-preview-fixture:${leaseId}`;
    if (await tx.runtimeVerification.findFirst({ where: { command }, select: { id: true } }))
      throw new Error("preview_fixture_already_provisioned");

    const role = await tx.platformRole.upsert({ where: { roleId: "HR-600" },
      create: { roleId: "HR-600", name: "Workforce Member" }, update: {} });
    const run = await tx.runtimeVerification.create({ data: { verificationId: `RV-ISOLATED-${randomUUID()}`,
      kind: "ux", status: "running", command, startedAt: now } });
    const email = `preview-fixture-${randomUUID()}@dpf.test`;
    const user = await tx.user.create({ data: { email, passwordHash: INVALIDATED_PASSWORD_HASH,
      isActive: true, isSuperuser: false, automationVerificationId: run.id, automationProfile: "employee",
      automationSlot: 0, automationExpiresAt: expiresAt, groups: { create: { platformRoleId: role.id } },
      employeeProfile: { create: { employeeId: `EMP-ISOLATED-${randomUUID()}`, firstName: "Preview",
        lastName: "Verification", displayName: "Preview verification", status: "active" } },
    } });
    const client = await tx.oAuthClient.create({ data: { oAuthClientId: clientId,
      clientName: "Disposable Contributor verifier", registrationKind: "preregistered",
      redirectUris: [redirect.href], allowedScopes: ["dpf.read", "dpf.work"] } });
    await tx.authorityBinding.create({ data: { bindingId: `AB-ISOLATED-${randomUUID()}`,
      name: "Disposable preview OAuth delegation", status: "active", scopeType: "resource",
      resourceType: "mcp", resourceRef, appliedAgentId: agents[0]!.id,
      oauthPurpose: "delegation", oauthUserId: user.id, oauthClientId: client.id,
    } });
    const [personas, delegations] = await Promise.all([
      tx.user.count({ where: { automationVerificationId: run.id } }),
      tx.authorityBinding.count({ where: { oauthPurpose: "delegation", oauthUserId: user.id, status: "active" } }),
    ]);
    if (personas !== 1 || delegations !== 1) throw new Error("preview_fixture_binding_ambiguous");
    await tx.runtimeVerification.update({ where: { id: run.id }, data: { result: {
      isolated: true, disposable: true, leaseId, sourceSha, resourceRef,
      userId: user.id, email, clientId, clientRowId: client.id, assistantId, roleIds: ["HR-600"],
    } } });
    return { environmentClass: "development", leaseId, sourceSha, assistantId, eligibleCount: delegations };
  });
}
