import { createPrivateKey, createPublicKey } from "node:crypto";
import { PR_VERIFICATION_TRUST, signVerificationAdmission, verificationTrustConfigured, type VerificationAdmission, type VerificationTrust } from "../../../../scripts/lib/pr-head-verification-admission.mjs";
import { dispatchPrHeadVerificationWorkflow } from "./github-pr-readiness";

export type VerificationIssuer = (claim: VerificationAdmission) => Promise<"accepted" | "refused" | "expired">;

/** The operator configures one dedicated repository and dispatch credential. Never fall back to a read or PR writer token. */
export function prepareVerificationIssuer(
  repository: string,
  env: Record<string, string | undefined>,
  readToken: string | null,
  transport = dispatchPrHeadVerificationWorkflow,
  trust: VerificationTrust = PR_VERIFICATION_TRUST,
): VerificationIssuer | null {
  if (env.DPF_PR_VERIFY_REPOSITORY?.trim().toLowerCase() !== repository || !readToken || !verificationTrustConfigured(trust)) return null;
  const token = env.DPF_PR_VERIFY_DISPATCH_TOKEN?.trim();
  const pem = env.DPF_PR_VERIFY_SIGNING_KEY?.trim();
  if (!token || token === readToken || !pem) return null;
  try {
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== "ed25519" || !createPublicKey(key).equals(createPublicKey(trust.publicKey))) return null;
    const [owner, repo] = repository.split("/");
    if (!owner || !repo) return null;
    return async (claim) => {
      if (claim.repository !== repository) return "refused";
      return transport({ owner, repo, token,
        headSha: claim.headSha, baseSha: claim.baseSha, prNumber: claim.prNumber, requestId: claim.requestId,
        expiresAt: claim.expiresAt, admission: signVerificationAdmission(claim, key),
      });
    };
  } catch {
    return null;
  }
}
