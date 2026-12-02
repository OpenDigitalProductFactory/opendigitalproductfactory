// apps/web/lib/govern/automation-sign-in.ts
//
// BI-9369DEB5 — the platform signs its own browser in.
//
// A fully automated installation is tested by agents in the operator's absence.
// Layout, type, colour and overrun can only be judged in a real browser, and
// most pages are session-gated, so the platform needs a way to put ITS OWN
// browser behind a session without a person typing a password and without any
// credential passing through an agent prompt. This module mints a one-time,
// short-lived sign-in for a seeded automation persona; the browser opens the
// link, the route below exchanges it for the same session cookie Auth.js would
// issue, and every action the persona takes is attributed to it.
//
// Safety:
//   - Permitted only on installations whose resolved environment class is
//     `development` or `test`, or where an operator recorded an explicit grant
//     in PlatformConfig (`automation.signIn.enabled: true`). A production
//     installation refuses by default.
//   - The link carries a signed token (AUTH_SECRET, HS256), expires in ten
//     minutes, and is consumed exactly once (its `jti` is recorded).
//   - The persona is an ordinary User + Principal + EmployeeProfile with an
//     unusable random password, so it can never sign in any other way, and the
//     identity spine (`authorizePrincipalForSession`) still decides.
//   - Nothing here is a bypass: the session is issued through the platform's
//     own front door, audited under the persona, and revocable like any user.

import { randomBytes, randomUUID } from "node:crypto";

import { SignJWT, jwtVerify } from "jose";

import { prisma, type Prisma } from "@dpf/db";

import { resolveWorkforcePlatformRole } from "@/lib/govern/auth-utils";
import { hashPassword } from "@/lib/govern/password";
import { authorizePrincipalForSession } from "@/lib/identity/authentication";
import { syncUserPrincipal } from "@/lib/identity/principal-linking";
import {
  loadEnvironmentClassResolution,
  type EnvironmentClassStore,
} from "@/lib/install/environment-class";
import { isRecord } from "@/lib/shared/coerce";
import type { FixtureActor, FixtureRequest } from "./automation-fixture";
import { AUTOMATION_PERSONA_EMAIL, AUTOMATION_PERSONA_DISPLAY_NAME } from "./automation-persona-identity";
import { automationOAuthConsentFor, type AutomationOAuthConsent } from "@/lib/auth/oauth-automation-consent";

export { AUTOMATION_PERSONA_EMAIL, AUTOMATION_PERSONA_DISPLAY_NAME } from "./automation-persona-identity";
export const AUTOMATION_SIGN_IN_PATH = "/api/automation/sign-in";
export const AUTOMATION_SIGN_IN_GRANT_KEY = "automation.signIn.enabled";
export const AUTOMATION_SIGN_IN_CONSUMED_KEY = "automation.signIn.consumed";
/** How long the one-time link stays valid. */
export const AUTOMATION_SIGN_IN_TOKEN_TTL_SECONDS = 10 * 60;
/** How long the resulting browser session lasts. */
export const AUTOMATION_SESSION_MAX_AGE_SECONDS = 2 * 60 * 60;
const TOKEN_PURPOSE = "dpf.automation-sign-in/1";
const ISOLATED_TOKEN_PURPOSE = "dpf.isolated-preview-sign-in/1";
type PreviewFixtureIdentity = { leaseId: string; sourceSha: string };
/**
 * Audience of the one-time link token (BI-7B4B5F5D). Other tokens share
 * AUTH_SECRET, so the exchange requires this audience as well as `purpose`, and
 * the mobile API verifier refuses this token because it lacks the mobile one.
 */
export const AUTOMATION_SIGN_IN_AUDIENCE = "dpf-automation-sign-in";
const ENVIRONMENT_CLASSES_PERMITTED_BY_DEFAULT = new Set(["development", "test"]);

type PlatformConfigRow = { value: unknown };

/** The slice of Prisma this module touches, so tests can inject a fake. */
export interface AutomationSignInDb {
  $transaction<T>(body: (db: AutomationSignInDb) => Promise<T>): Promise<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  user: {
    findUnique(args: unknown): Promise<
      | { id: string; email: string; isActive: boolean; isSuperuser: boolean; groups: Array<{ platformRole: { roleId: string } | null }> }
      | null
    >;
    create(args: unknown): Promise<{ id: string }>;
  };
  platformRole: { findUnique(args: unknown): Promise<{ id: string } | null> };
  employeeProfile: {
    findUnique(args: unknown): Promise<{ id: string } | null>;
    create(args: unknown): Promise<{ id: string }>;
  };
  platformConfig: {
    findUnique(args: unknown): Promise<PlatformConfigRow | null>;
    upsert(args: unknown): Promise<unknown>;
  };
}

export interface AutomationSignInDeps {
  db?: AutomationSignInDb;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  /** Installer-state reader for the environment class (tests inject). */
  readText?: (path: string) => Promise<string>;
  syncPrincipal?: (userId: string) => Promise<unknown>;
  authorizeSession?: (userId: string) => Promise<{ authorized: boolean; reason?: string }>;
}

function secretFor(env: Record<string, string | undefined>): Uint8Array {
  const secret = env["AUTH_SECRET"];
  if (!secret) throw new Error("AUTH_SECRET is not set; the automation sign-in cannot sign a token.");
  return new TextEncoder().encode(secret);
}

/**
 * Whether this installation may issue an automation sign-in at all: a
 * development/test class by default, anything else only with an explicit
 * operator grant recorded in PlatformConfig.
 */
export async function resolveAutomationSignInPermission(
  deps: AutomationSignInDeps = {},
): Promise<{ permitted: true; because: string } | { permitted: false; because: string }> {
  const db = deps.db ?? (prisma as unknown as AutomationSignInDb);
  const store: EnvironmentClassStore = {
    readConfig: async (key) => (await db.platformConfig.findUnique({ where: { key } }))?.value ?? null,
  };
  const resolution = await loadEnvironmentClassResolution(store, { env: deps.env, readText: deps.readText });
  const environmentClass = resolution.environmentClass;
  if (ENVIRONMENT_CLASSES_PERMITTED_BY_DEFAULT.has(environmentClass)) {
    return { permitted: true, because: `environment class ${environmentClass}` };
  }
  const grant = (await db.platformConfig.findUnique({ where: { key: AUTOMATION_SIGN_IN_GRANT_KEY } }))?.value;
  if (isRecord(grant) && grant["enabled"] === true) {
    return { permitted: true, because: `operator grant ${AUTOMATION_SIGN_IN_GRANT_KEY}` };
  }
  return {
    permitted: false,
    because: `environment class ${environmentClass} does not permit an automation sign-in; an operator can record ${AUTOMATION_SIGN_IN_GRANT_KEY}`,
  };
}

/**
 * The seeded persona: created on first use with an unusable password, its own
 * Principal and an EmployeeProfile, so session-gated operator surfaces treat it
 * like any signed-in platform manager. Idempotent.
 */
export async function ensureAutomationPersona(
  deps: AutomationSignInDeps = {},
): Promise<{ userId: string; email: string }> {
  const db = deps.db ?? (prisma as unknown as AutomationSignInDb);
  const syncPrincipal = deps.syncPrincipal ?? ((userId: string) => syncUserPrincipal(userId));
  let user = await db.user.findUnique({
    where: { email: AUTOMATION_PERSONA_EMAIL },
    select: { id: true, email: true, isActive: true, isSuperuser: true, groups: { select: { platformRole: { select: { roleId: true } } } } },
  });
  if (!user) {
    const role = await db.platformRole.findUnique({ where: { roleId: "HR-000" }, select: { id: true } });
    // 48 random bytes, hashed: nobody can ever sign this persona in by password.
    const passwordHash = await hashPassword(randomBytes(48).toString("base64url"));
    const created = await db.user.create({
      data: {
        email: AUTOMATION_PERSONA_EMAIL,
        passwordHash,
        isSuperuser: true,
        isActive: true,
        ...(role ? { groups: { create: { platformRoleId: role.id } } } : {}),
      },
      select: { id: true },
    });
    user = { id: created.id, email: AUTOMATION_PERSONA_EMAIL, isActive: true, isSuperuser: true, groups: [] };
  }
  await syncPrincipal(user.id);
  const employee = await db.employeeProfile.findUnique({ where: { userId: user.id }, select: { id: true } });
  if (!employee) {
    await db.employeeProfile.create({
      data: {
        employeeId: `EMP-AUTO-${randomUUID().slice(0, 8).toUpperCase()}`,
        userId: user.id,
        firstName: "Platform",
        lastName: "Automation",
        displayName: AUTOMATION_PERSONA_DISPLAY_NAME,
        workEmail: AUTOMATION_PERSONA_EMAIL,
        status: "active",
      },
      select: { id: true },
    });
  }
  return { userId: user.id, email: user.email };
}

export type MintAutomationSignInResult =
  | { issued: true; url: string; path: string; expiresAt: string; persona: string; because: string; runId?: string }
  | { issued: false; reason: string };

/**
 * Mint a one-time sign-in link for the persona. `nextPath` is where the
 * browser lands once the session cookie is set (a path on this portal only).
 */
export async function mintAutomationSignIn(
  input: { nextPath?: string; baseUrl: string; requestedBy: string; fixture?: FixtureRequest; actor?: FixtureActor; isolatedPreview?: PreviewFixtureIdentity },
  deps: AutomationSignInDeps = {},
): Promise<MintAutomationSignInResult> {
  const env = deps.env ?? process.env;
  const now = deps.now?.() ?? new Date();
  if (input.isolatedPreview) {
    const nextPath = sanitizeNextPath(input.nextPath);
    const db = deps.db;
    if (!db || input.fixture || input.actor) return { issued: false, reason: "isolated-fixture-unverified" };
    const { readIsolatedPreviewFixture } = await import("./automation-fixture");
    const bound = await readIsolatedPreviewFixture(db as unknown as Prisma.TransactionClient, {
      ...input.isolatedPreview, baseUrl: input.baseUrl, nextPath, now, env, readText: deps.readText,
    });
    if (!bound || !env.AUTH_SECRET || bound.expiresAt.getTime() - now.getTime() < 1000)
      return { issued: false, reason: "isolated-fixture-unverified" };
    const expiresAt = new Date(Math.min(now.getTime() + AUTOMATION_SIGN_IN_TOKEN_TTL_SECONDS * 1000, bound.expiresAt.getTime()));
    const token = await new SignJWT({
      purpose: ISOLATED_TOKEN_PURPOSE, next: nextPath, preview: input.isolatedPreview,
      baseUrl: input.baseUrl,
    }).setProtectedHeader({ alg: "HS256" }).setSubject(bound.userId)
      .setAudience(AUTOMATION_SIGN_IN_AUDIENCE).setJti(randomUUID())
      .setIssuedAt(Math.floor(now.getTime() / 1000)).setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(secretFor(env));
    if (deps.syncPrincipal) await deps.syncPrincipal(bound.userId);
    const path = `${AUTOMATION_SIGN_IN_PATH}?token=${encodeURIComponent(token)}`;
    return { issued: true, url: `${new URL(input.baseUrl).origin}${path}`, path,
      expiresAt: expiresAt.toISOString(), persona: bound.email, because: "attested disposable preview" };
  }
  const permission = await resolveAutomationSignInPermission(deps);
  if (!permission.permitted) return { issued: false, reason: permission.because };
  const nextPath = sanitizeNextPath(input.nextPath);
  if (input.fixture && !input.actor) return { issued: false, reason: "An authenticated verification owner is required." };
  const fixture = input.fixture ? await (await import("./automation-fixture")).prepareFixture(input.fixture, input.actor!, input.baseUrl) : null;
  const persona = fixture ?? await ensureAutomationPersona(deps);
  const jti = randomUUID();
  const expiresAt = new Date(Math.min(now.getTime() + AUTOMATION_SIGN_IN_TOKEN_TTL_SECONDS * 1000, fixture?.expiresAt.getTime() ?? Infinity));
  const token = await new SignJWT({ purpose: TOKEN_PURPOSE, next: nextPath, requestedBy: fixture?.requestedBy ?? input.requestedBy,
    ...(fixture ? { fixture: { runId: fixture.runId, profile: fixture.profile, slot: fixture.slot, requestedBy: fixture.requestedBy } } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(persona.userId)
    .setAudience(AUTOMATION_SIGN_IN_AUDIENCE)
    .setJti(jti)
    .setIssuedAt(Math.floor(now.getTime() / 1000))
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(secretFor(env));
  const path = `${AUTOMATION_SIGN_IN_PATH}?token=${encodeURIComponent(token)}`;
  console.info("[automation-sign-in] issued", { persona: persona.email, requestedBy: input.requestedBy, next: nextPath, expiresAt: expiresAt.toISOString(), because: permission.because });
  return {
    issued: true,
    url: `${input.baseUrl.replace(/\/$/, "")}${path}`,
    path,
    expiresAt: expiresAt.toISOString(),
    persona: persona.email,
    because: permission.because,
    ...(fixture ? { runId: fixture.runId } : {}),
  };
}

/** The session claims the route encodes into the Auth.js cookie. */
export interface AutomationSessionClaims {
  sub: string;
  id: string;
  principalId?: string;
  email: string;
  type: "admin";
  platformRole: string | null;
  isSuperuser: boolean;
  accountId: null;
  accountName: null;
  contactId: null;
  /** The one OAuth request this session may approve as the persona (BI-F586F8A5). */
  automationOAuthConsent?: AutomationOAuthConsent;
  isolatedAutomationSession?: true;
}

/**
 * What a refused exchange still knows about the token it refused. Present only
 * for `token-already-used`, where the token was well-formed and single use is
 * the only thing standing in the way: the caller may replay the redirect for a
 * browser that already holds the session this token created (BI-D146D071).
 * Absent for every other refusal, so no other reason can be replayed.
 */
export interface AutomationSignInReplay {
  sub: string;
  nextPath: string;
}

export type ConsumeAutomationSignInResult =
  | { accepted: true; claims: AutomationSessionClaims; nextPath: string; maxAge?: number }
  | { accepted: false; reason: string; replay?: AutomationSignInReplay };

/**
 * Exchange a one-time token for session claims. Verifies signature, purpose and
 * expiry; refuses a token that was already used; re-checks the installation
 * permission and the identity spine at exchange time, not only at mint time.
 */
export async function consumeAutomationSignIn(
  token: string,
  deps: AutomationSignInDeps = {},
): Promise<ConsumeAutomationSignInResult> {
  const env = deps.env ?? process.env;
  const db = deps.db ?? (prisma as unknown as AutomationSignInDb);
  const now = deps.now?.() ?? new Date();
  const authorizeSession = deps.authorizeSession ?? ((userId: string) => authorizePrincipalForSession(userId));

  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(token, secretFor(env), {
      currentDate: now,
      audience: AUTOMATION_SIGN_IN_AUDIENCE,
      algorithms: ["HS256"],
    });
    payload = verified.payload as Record<string, unknown>;
  } catch {
    return { accepted: false, reason: "token-invalid-or-expired" };
  }
  const isolated = payload["purpose"] === ISOLATED_TOKEN_PURPOSE;
  if (!isolated && payload["purpose"] !== TOKEN_PURPOSE) return { accepted: false, reason: "token-wrong-purpose" };
  const userId = typeof payload["sub"] === "string" ? payload["sub"] : "";
  const jti = typeof payload["jti"] === "string" ? payload["jti"] : "";
  const exp = typeof payload["exp"] === "number" ? payload["exp"] : 0;
  if (!userId || !jti || !exp) return { accepted: false, reason: "token-malformed" };

  if (isolated) {
    const preview = payload["preview"];
    const baseUrl = payload["baseUrl"];
    if (!isRecord(preview) || typeof preview.leaseId !== "string" || typeof preview.sourceSha !== "string"
      || typeof baseUrl !== "string" || payload["fixture"] !== undefined) return { accepted: false, reason: "token-malformed" };
    const { readIsolatedPreviewFixture } = await import("./automation-fixture");
    const nextPath = sanitizeNextPath(typeof payload["next"] === "string" ? payload["next"] : undefined);
    return db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(731094281)`;
      const bound = await readIsolatedPreviewFixture(tx as unknown as Prisma.TransactionClient, {
        leaseId: preview.leaseId as string, sourceSha: preview.sourceSha as string, baseUrl, nextPath, now, env,
        readText: deps.readText,
      });
      if (!bound || bound.userId !== userId) return { accepted: false, reason: "isolated-fixture-unverified" };
      const maxAge = Math.floor((bound.expiresAt.getTime() - now.getTime()) / 1000);
      if (maxAge <= 0) return { accepted: false, reason: "isolated-fixture-expired" };
      const spine = await (deps.authorizeSession ? deps.authorizeSession(userId)
        : authorizePrincipalForSession(userId, tx as unknown as Prisma.TransactionClient));
      if (!spine.authorized) return { accepted: false, reason: `principal-refused:${spine.reason ?? "unknown"}` };
      if (!await markConsumedInTransaction(tx, jti, exp, now)) return { accepted: false, reason: "token-already-used" };
      return { accepted: true, nextPath, maxAge: Math.min(maxAge, AUTOMATION_SESSION_MAX_AGE_SECONDS), claims: {
        sub: userId, id: userId, ...("principalId" in spine ? { principalId: spine.principalId } : {}),
        email: bound.email, type: "admin", platformRole: "HR-600", isSuperuser: false,
        accountId: null, accountName: null, contactId: null,
        isolatedAutomationSession: true, automationOAuthConsent: bound.consent,
      } };
    });
  }

  const permission = await resolveAutomationSignInPermission(deps);
  if (!permission.permitted) return { accepted: false, reason: permission.because };

  let fixtureExpiry: Date | null = null;
  if (payload["fixture"] !== undefined) {
    const fixture = payload["fixture"];
    if (!isRecord(fixture) || typeof fixture.runId !== "string" || typeof fixture.profile !== "string"
      || typeof fixture.slot !== "number" || typeof fixture.requestedBy !== "string") return { accepted: false, reason: "token-malformed" };
    const { getPortalUrl } = await import("@/lib/portal-url");
    try {
      fixtureExpiry = await (await import("./automation-fixture")).validateFixtureExchange(userId,
        { runId: fixture.runId, profile: fixture.profile, slot: fixture.slot, requestedBy: fixture.requestedBy }, await getPortalUrl());
    } catch {
      return { accepted: false, reason: "This verification sign-in is no longer authorized. Start a new run with current permissions and an active lease." };
    }
  }

  const consumed = await markConsumed(db, jti, exp, now);
  if (!consumed) {
    return {
      accepted: false,
      reason: "token-already-used",
      replay: { sub: userId, nextPath: sanitizeNextPath(typeof payload["next"] === "string" ? payload["next"] : undefined) },
    };
  }

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, isActive: true, isSuperuser: true, groups: { select: { platformRole: { select: { roleId: true } } } } },
  });
  if (!user || !user.isActive || (!fixtureExpiry && user.email !== AUTOMATION_PERSONA_EMAIL)) {
    return { accepted: false, reason: "persona-not-signable" };
  }
  const spine = await authorizeSession(user.id);
  if (!spine.authorized) {
    return { accepted: false, reason: `principal-refused:${spine.reason ?? "unknown"}` };
  }

  console.info("[automation-sign-in] consumed", { persona: user.email, requestedBy: payload["requestedBy"] ?? null, next: payload["next"] ?? "/" });
  const nextPath = sanitizeNextPath(typeof payload["next"] === "string" ? payload["next"] : undefined);
  const oauthConsent = automationOAuthConsentFor(nextPath);
  return {
    accepted: true,
    ...(fixtureExpiry ? { maxAge: Math.max(0, Math.floor((fixtureExpiry.getTime() - Date.now()) / 1000)) } : {}),
    nextPath,
    claims: {
      sub: user.id,
      id: user.id,
      ...("principalId" in spine ? { principalId: spine.principalId } : {}),
      email: user.email,
      type: "admin",
      platformRole: resolveWorkforcePlatformRole(user.groups),
      isSuperuser: user.isSuperuser,
      accountId: null,
      accountName: null,
      contactId: null,
      ...(oauthConsent ? { automationOAuthConsent: oauthConsent } : {}),
    },
  };
}

/** Only a same-origin path may be the landing page; anything else lands on `/`. */
export function sanitizeNextPath(candidate: string | undefined): string {
  const value = (candidate ?? "").trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

/**
 * Record the token id as used. The consumed set lives in PlatformConfig keyed by
 * jti with its expiry, pruned on every write, so it never grows past the number
 * of links issued in a ten-minute window. Returns false when already present.
 */
async function markConsumed(db: AutomationSignInDb, jti: string, exp: number, now: Date): Promise<boolean> {
  return db.$transaction(async tx => {
    // One lock protects the existing consumed map, including links minted before this release.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(731094281)`;
    return markConsumedInTransaction(tx, jti, exp, now);
  });
}

async function markConsumedInTransaction(db: AutomationSignInDb, jti: string, exp: number, now: Date): Promise<boolean> {
  const row = await db.platformConfig.findUnique({ where: { key: AUTOMATION_SIGN_IN_CONSUMED_KEY } });
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const current: Record<string, number> = {};
  if (isRecord(row?.value)) {
    for (const [key, value] of Object.entries(row.value)) {
      if (typeof value === "number" && value > nowSeconds) current[key] = value;
    }
  }
  if (jti in current) return false;
  current[jti] = exp;
  await db.platformConfig.upsert({
    where: { key: AUTOMATION_SIGN_IN_CONSUMED_KEY },
    create: { key: AUTOMATION_SIGN_IN_CONSUMED_KEY, value: current },
    update: { value: current },
  });
  return true;
}
