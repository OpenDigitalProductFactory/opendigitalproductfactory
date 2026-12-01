import type { KeyObject } from "node:crypto";

export type VerificationTrust = Readonly<{ actorId: string; publicKey: string }>;
export const PR_VERIFICATION_TRUST: VerificationTrust;
export function verificationTrustConfigured(trust?: VerificationTrust): boolean;

export type VerificationAdmission = {
  repository: string;
  prNumber: number;
  headSha: string;
  baseSha: string;
  requestId: string;
  expiresAt: number;
};

export function signVerificationAdmission(claim: VerificationAdmission, key: KeyObject): string;
export function verifiesWorkflowAdmission(env: Record<string, string | undefined>, now?: number, trust?: VerificationTrust): boolean;
