// apps/web/lib/auth.ts
import NextAuth, { type NextAuthResult } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import Apple from "next-auth/providers/apple";
import { prisma } from "@dpf/db";
import { verifyPassword, hashPassword } from "./password";
// BI-CEACBD0D: authentication now consults the Principal spine. Before this,
// auth.ts never read Principal — identity was decided without the spine that
// decides authority.
import {
  authorizeIdentityForSession,
  authorizePrincipalForSession,
} from "@/lib/identity/authentication";
import { determineSocialAuthFlow, createTempToken } from "./social-auth";
import { normalizeAuthRedirect } from "./auth-redirect";
import { resolveWorkforcePlatformRole } from "./auth-utils";
import { recordUserSeen } from "@/lib/identity/last-seen";

/**
 * Load social auth credentials from PlatformConfig DB into process.env.
 * Called at startup and after admin saves new credentials.
 * This bridges DB-stored credentials to NextAuth's env-var-based provider config.
 */
const SOCIAL_AUTH_DB_KEYS = [
  "google_client_id",
  "google_client_secret",
  "apple_client_id",
  "apple_client_secret",
  "apple_team_id",
  "apple_key_id",
];

export async function syncSocialAuthCredentials(): Promise<void> {
  try {
    const configs = await prisma.platformConfig.findMany({
      where: { key: { in: SOCIAL_AUTH_DB_KEYS } },
      select: { key: true, value: true },
    });
    for (const config of configs) {
      if (typeof config.value === "string" && config.value.length > 0) {
        const envKey = config.key.toUpperCase();
        process.env[envKey] = config.value;
      }
    }
    // Auto-enable social auth if at least Google is configured
    const hasGoogle = !!process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_ID !== "not-configured";
    const hasApple = !!process.env.APPLE_CLIENT_ID && process.env.APPLE_CLIENT_ID !== "not-configured";
    if (hasGoogle || hasApple) {
      process.env.ENABLE_SOCIAL_AUTH = "true";
      process.env.NEXT_PUBLIC_ENABLE_SOCIAL_AUTH = "true";
    }
  } catch {
    // DB not available yet — env vars will be used as-is
  }
}

// Lazy sync: credentials are loaded on first auth request, not at module load.
// Module-level calls fire during `next build` where the DB is unreachable,
// and Prisma logs noisy auth-failure errors to stderr even though we catch them.
let _socialAuthSynced = false;
async function ensureSocialAuthCredentials(): Promise<void> {
  if (_socialAuthSynced) return;
  _socialAuthSynced = true;
  await syncSocialAuthCredentials();
}

export type UserType = "admin" | "customer";

export type DpfSession = {
  user: {
    id: string;
    principalId?: string | null;
    email: string;
    type: UserType;
    // Admin fields
    platformRole: string | null;
    isSuperuser: boolean;
    // Customer fields
    accountId: string | null;
    accountName: string | null;
    contactId: string | null;
  };
};

// Session cookie isolation for runtimes sharing a browser hostname.
//
// Portal (localhost:3000) and sandbox (localhost:3035) share the same
// localhost domain. Browsers scope cookies by domain, NOT port, so the
// default NextAuth cookie name "authjs.session-token" is overwritten
// whenever you log into one from the same browser — you end up with the
// other app's session clobbering yours. Symptom: logging into sandbox
// hides your active FeatureBuild list on the portal because the portal
// receives a sandbox-DB userId that doesn't exist locally.
//
// Sandbox and the governed Contributor preview each get a distinct name.
// The preview runner supplies both development class and a lease identity;
// an ordinary dev portal or a stray production lease marker keeps its name.
// Auth.js collects cookie chunks with startsWith(name), so the preview name
// must not begin with the portal or sandbox name, even when otherwise unique.
// Portal keeps the default so existing sessions survive.
const isSandboxEnv = process.env.DPF_ENVIRONMENT === "sandbox";
const isContributorPreview = process.env.DPF_ENVIRONMENT_CLASS === "development"
  && Boolean(process.env.DPF_PREVIEW_LEASE_ID?.trim());
const sessionCookieName = isSandboxEnv
  ? "authjs.session-token.sandbox"
  : isContributorPreview ? "dpf-preview.authjs.session-token" : "authjs.session-token";

// `secure: true` on a cookie tells the browser to drop it over plain HTTP.
// In a self-hosted deploy, the portal can be reached three ways:
//   - http://localhost:3000           (single-machine dev)
//   - http://<lan-ip>:3000            (LAN / mDNS, plain HTTP)
//   - https://dpf.example.com         (public domain behind reverse proxy)
//
// Gating on NODE_ENV breaks the LAN case: the production build sets
// NODE_ENV=production, secure=true, the cookie is dropped over HTTP, every
// click after login sees no session and bounces back to /login.
//
// Gate on the *protocol* instead: secure only when the operator has
// explicitly declared an HTTPS public URL. This is the same convention
// used by Gitea, Outline, and other self-hosted Next.js / Auth.js apps.
const publicUrl = process.env.PUBLIC_URL ?? "";
const isHttps = publicUrl.startsWith("https://");

// Exported for the automation sign-in route (BI-9369DEB5), which must issue
// the SAME cookie under the SAME encoding salt so `auth()` reads it as a
// normal session. One definition; the route never restates the rule.
export const SESSION_COOKIE_NAME = sessionCookieName;
export const SESSION_COOKIE_SECURE = isHttps;

const nextAuth: NextAuthResult = NextAuth({
  trustHost: true,
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  cookies: {
    sessionToken: {
      name: sessionCookieName,
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: isHttps,
      },
    },
  },
  providers: [
    // Admin/workforce login
    Credentials({
      id: "workforce",
      name: "Workforce",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        await ensureSocialAuthCredentials();
        try {
          if (!credentials?.email || !credentials?.password) return null;
          const user = await prisma.user.findUnique({
            where: { email: credentials.email as string },
            include: { groups: { include: { platformRole: true } } },
          });
          if (!user || !user.isActive) return null;
          const { valid, needsRehash } = await verifyPassword(credentials.password as string, user.passwordHash);
          if (!valid) return null;
          if (needsRehash) {
            const newHash = await hashPassword(credentials.password as string);
            await prisma.user.update({ where: { id: user.id }, data: { passwordHash: newHash } });
          }
          // The credential is verified; now the SPINE decides whether this
          // identity may act. An inactive Principal cannot log in even when the
          // User row still says active — deactivation is an invariant here, not
          // a sync that may not have run yet (BI-CEACBD0D).
          const spine = await authorizePrincipalForSession(user.id);
          if (!spine.authorized) {
            console.warn(`[auth] workforce login refused by the principal spine: ${spine.reason}`);
            return null;
          }
          await recordUserSeen(prisma, user.id);
          return {
            id: user.id,
            principalId: spine.principalId,
            email: user.email,
            type: "admin" as const,
            platformRole: resolveWorkforcePlatformRole(user.groups),
            isSuperuser: user.isSuperuser,
            accountId: null,
            accountName: null,
            contactId: null,
          };
        } catch (err) {
          console.error("[auth] workforce authorize error:", err);
          return null;
        }
      },
    }),
    // Customer portal login
    Credentials({
      id: "customer",
      name: "Customer",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        await ensureSocialAuthCredentials();
        if (!credentials?.email || !credentials?.password) return null;
        const contact = await prisma.customerContact.findUnique({
          where: { email: credentials.email as string },
          include: { account: { select: { id: true, accountId: true, name: true, status: true } } },
        });
        if (!contact || !contact.isActive || !contact.passwordHash) return null;
        if (contact.account.status === "inactive") return null;
        const { valid, needsRehash } = await verifyPassword(credentials.password as string, contact.passwordHash);
        if (!valid) return null;
        if (needsRehash) {
          const newHash = await hashPassword(credentials.password as string);
          await prisma.customerContact.update({ where: { id: contact.id }, data: { passwordHash: newHash } });
        }
        const spine = await authorizeIdentityForSession({
          population: "customer",
          credentialId: contact.id,
        });
        if (!spine.authorized) {
          console.warn(`[auth] customer login refused by the principal spine: ${spine.reason}`);
          return null;
        }
        return {
          id: contact.id,
          principalId: spine.principalId,
          email: contact.email,
          type: "customer" as const,
          platformRole: null,
          isSuperuser: false,
          accountId: contact.account.accountId,
          accountName: contact.account.name,
          contactId: contact.id,
        };
      },
    }),
    // Social providers — credentials sourced from PlatformConfig DB (admin settings page)
    // with env var fallback. Always registered; if credentials are empty, the OAuth
    // redirect will fail at the provider's end with a clear error.
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID ?? "not-configured",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "not-configured",
    }),
    Apple({
      clientId: process.env.APPLE_CLIENT_ID ?? "not-configured",
      clientSecret: process.env.APPLE_CLIENT_SECRET ?? "not-configured",
    }),
  ],
  callbacks: {
    // BI-86165533: guarantee the post-login redirect targets an operator-visible
    // host. With trustHost + no AUTH_URL, Auth.js can derive its base URL from the
    // 0.0.0.0 bind address on some request paths; a relative redirectTo then
    // resolves to http://0.0.0.0:3000/… which no browser can follow, leaving the
    // user stranded on /login with no error. normalizeAuthRedirect repairs the
    // host (PUBLIC_URL when set, else localhost) while preserving Auth.js's
    // open-redirect guard.
    redirect({ url, baseUrl }) {
      return normalizeAuthRedirect({ url, baseUrl, publicUrl: process.env.PUBLIC_URL });
    },

    async signIn({ user, account }) {
      await ensureSocialAuthCredentials();
      // Credential providers: pass through (existing behavior)
      if (!account || account.type !== "oauth") return true;

      // Social sign-in: determine flow
      const flow = await determineSocialAuthFlow({
        provider: account.provider,
        providerAccountId: account.providerAccountId ?? "",
        email: user.email ?? "",
        name: user.name ?? null,
      });

      if (flow.flow === "blocked") return false;

      if (flow.flow === "sign-in") {
        const spine = await authorizeIdentityForSession({
          population: "customer",
          credentialId: flow.contact.id,
        });
        if (!spine.authorized) {
          console.warn(`[auth] social login refused by the principal spine: ${spine.reason}`);
          return false;
        }
        user.id = flow.contact.id;
        user.principalId = spine.principalId;
        user.type = "customer";
        user.platformRole = null;
        user.isSuperuser = false;
        user.accountId = flow.contact.account.accountId;
        user.accountName = flow.contact.account.name;
        user.contactId = flow.contact.id;
        return true;
      }

      // For "link" and "onboard" flows, redirect with temp token
      const tempToken = await createTempToken({
        provider: account.provider,
        providerAccountId: account.providerAccountId ?? "",
        email: user.email ?? "",
        name: user.name ?? null,
      });

      if (flow.flow === "link") {
        return `/customer-link-account?token=${encodeURIComponent(tempToken)}`;
      }
      return `/customer-complete-profile?token=${encodeURIComponent(tempToken)}`;
    },

    async jwt({ token, user }) {
      if (token.isolatedAutomationSession === true) {
        const consent = token.automationOAuthConsent;
        if (user || !consent || typeof token.sub !== "string") return null;
        const { readIsolatedPreviewFixture } = await import("./automation-fixture");
        const nextPath = "/api/oauth/authorize?" + new URLSearchParams({
          client_id: consent.clientId, code_challenge: consent.codeChallenge,
        });
        const fixture = await readIsolatedPreviewFixture(prisma, {
          leaseId: process.env.DPF_PREVIEW_LEASE_ID ?? "", sourceSha: process.env.DPF_PREVIEW_SOURCE_SHA ?? "",
          baseUrl: "http://localhost:3001", nextPath, now: new Date(), env: process.env,
        }).catch(() => null);
        if (!fixture || fixture.userId !== token.sub || fixture.userId !== token.id || fixture.email !== token.email) return null;
        const alias = await prisma.principalAlias.findFirst({
          where: { aliasType: "user", aliasValue: fixture.userId, issuer: "" },
          select: { principal: { select: { principalId: true, status: true } } },
        }).catch(() => null);
        if (alias?.principal?.status !== "active" || alias.principal.principalId !== token.principalId) return null;
      }
      if (user) {
        token.id = user.id;
        token.principalId = user.principalId;
        token.type = user.type ?? "admin";
        token.platformRole = user.platformRole ?? null;
        token.isSuperuser = user.isSuperuser ?? false;
        token.accountId = user.accountId ?? null;
        token.accountName = user.accountName ?? null;
        token.contactId = user.contactId ?? null;
      }
      return token;
    },

    session({ session, token }) {
      if (session.user) {
        session.user.id = typeof token.id === "string" ? token.id : token.sub ?? "";
        session.user.principalId = typeof token.principalId === "string" ? token.principalId : "";
        session.user.type = (token.type as UserType) ?? "admin";
        session.user.platformRole = token.platformRole ?? null;
        session.user.isSuperuser = token.isSuperuser ?? false;
        session.user.accountId = (token.accountId as string) ?? null;
        session.user.accountName = (token.accountName as string) ?? null;
        session.user.contactId = (token.contactId as string) ?? null;
        // Written only by the automation sign-in route, never by a person's sign-in (BI-F586F8A5).
        if (token.automationOAuthConsent) session.user.automationOAuthConsent = token.automationOAuthConsent;
        if (token.isolatedAutomationSession === true) session.user.isolatedAutomationSession = true;
      }
      return session;
    },
  },
});

// Each export names its NextAuthResult member so `lib` declaration emit never
// has to spell next-auth's internal route-handler types (TS2883).
export const handlers: NextAuthResult["handlers"] = nextAuth.handlers;
export const signIn: NextAuthResult["signIn"] = nextAuth.signIn;
export const signOut: NextAuthResult["signOut"] = nextAuth.signOut;
export const auth: NextAuthResult["auth"] = nextAuth.auth;
