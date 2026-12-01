// BI-D95E97B1: the owner's funding guidance is appended by the provider adapter
// after payload screening, so it never passes the screen. A tokenized
// projection leaves only what the screen authorized; it carries no guidance.
// The investment snapshot for telemetry is unaffected.
export function systemPromptWithInvestmentGuidance(
  systemPrompt: string,
  guidance: string | null | undefined,
  attribution: { projected?: boolean } | undefined,
): string {
  return guidance && !attribution?.projected ? `${systemPrompt}\n\n${guidance}` : systemPrompt;
}
