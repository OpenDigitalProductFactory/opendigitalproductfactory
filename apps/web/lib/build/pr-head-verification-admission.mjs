// Wire contract shared by the server-side issuer and protected-main verifier.
// Sign the encoded bytes, never reserialize JSON for verification.
import { createPublicKey, sign, verify } from "node:crypto";

const MAX_LIFETIME_MS = 5 * 60_000;
const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const REPO = /^[a-z\d._-]+\/[a-z\d._-]+$/;
const ACTOR = /^[1-9]\d{0,19}$/;

// Operator-provisioned public values. Change only through protected-main review.
export const PR_VERIFICATION_TRUST = Object.freeze({ actorId: "", publicKey: "" });

export function verificationTrustConfigured(trust = PR_VERIFICATION_TRUST) {
  return ACTOR.test(trust.actorId) && Boolean(trust.publicKey);
}

export function signVerificationAdmission(claim, key) {
  const payload = Buffer.from(JSON.stringify({ v: 1, ...claim })).toString("base64url");
  return payload + "." + sign(null, Buffer.from(payload), key).toString("base64url");
}

export function verifiesWorkflowAdmission(env, now = Date.now(), trust = PR_VERIFICATION_TRUST) {
  const repository = env.GITHUB_REPOSITORY?.toLowerCase() ?? "";
  if (env.GITHUB_EVENT_NAME !== "workflow_dispatch" || env.GITHUB_REF !== "refs/heads/main"
      || env.GITHUB_REF_PROTECTED !== "true" || env.GITHUB_RUN_ATTEMPT !== "1"
      || !verificationTrustConfigured(trust) || env.GITHUB_ACTOR_ID !== trust.actorId
      || !REPO.test(repository) || !/^[1-9]\d{0,7}$/.test(env.VERIFY_PR ?? "")
      || !SHA.test(env.VERIFY_HEAD ?? "") || !SHA.test(env.VERIFY_BASE ?? "")
      || !UUID.test(env.VERIFY_REQUEST_ID ?? "")) return false;
  const ticket = env.VERIFY_ADMISSION ?? "";
  if (!/^[A-Za-z0-9_-]{1,1200}\.[A-Za-z0-9_-]{86}$/.test(ticket)) return false;
  try {
    const [payload, signature] = ticket.split(".");
    const publicKey = createPublicKey(trust.publicKey);
    if (publicKey.asymmetricKeyType !== "ed25519"
        || !verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64url"))) return false;
    const claim = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return claim.v === 1 && claim.repository === repository && claim.prNumber === Number(env.VERIFY_PR)
      && claim.headSha === env.VERIFY_HEAD && claim.baseSha === env.VERIFY_BASE && claim.requestId === env.VERIFY_REQUEST_ID
      && Number.isSafeInteger(claim.expiresAt) && claim.expiresAt > now && claim.expiresAt <= now + MAX_LIFETIME_MS;
  } catch {
    return false;
  }
}
