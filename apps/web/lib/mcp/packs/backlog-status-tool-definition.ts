import type { RegisteredToolDefinition } from "@/lib/mcp-tool-types";
import { DEFERRAL_INPUT_SCHEMA } from "@/lib/backlog/deferral-contract";
import { BACKLOG_STATUS_VALUES } from "@/lib/explore/backlog";

export const backlogStatusToolDefinition: RegisteredToolDefinition = {
  name: "update_backlog_item_status",
  description: "Move a backlog item between lifecycle statuses. Enforces the legal-transition table. A same-status deferred call reviews the active deferral instead of returning a no-op. status='deferred' requires deferral metadata; status='retired' is terminal removed demand and requires a reason. Agent callers setting status='done' must supply completionEvidence that cites fresh, server-resolved evidence proportional to documentation, verified-existing, implementation, or operational work. Setting status='triaging' on an already-triaged item is the retriage path. Moving an item to in-progress acquires its work claim; it does not start Build Studio.",
  inputSchema: {
    type: "object",
    properties: {
      itemId: { type: "string", description: "Semantic backlog item id" },
      status: { type: "string", enum: [...BACKLOG_STATUS_VALUES], description: "Target status. 'awaiting-acceptance' is coding close-out at PR submit; 'done' records verification acceptance or server-proven canonical deployment of direct platform work; deployment closure preserves the actual acceptance state separately. 'triaging' from a triaged status is allowed and clears the prior triage decision." },
      reason: { type: "string", description: "Free-text rationale captured in the activity row. Required when status=triaging from a triaged status." },
      resolution: { type: "string", description: "Outcome summary, required when status=done" },
      recurrenceEvidenceId: { type: "string", description: "For status=open on a completed defect, cite its post-completion test_fail, ux_fail, or manual_fail activity. Reopens the defect and its linked prevention together." },
      force: { type: "boolean", description: "When moving to in-progress, take over a claim already held by another active session (default false). The takeover is recorded on the status_change activity row." },
      deferral: DEFERRAL_INPUT_SCHEMA,
      completionEvidence: {
        type: "object",
        description: "Required for agent callers when status=done. Cite evidence activity IDs; implementation work must explicitly classify UX and migration as verified or not-applicable with a concrete reason.",
        properties: {
          workClass: {
            type: "string",
            enum: ["documentation", "verified-existing", "implementation", "operational"],
          },
          evidenceActivityIds: {
            type: "array",
            items: { type: "string" },
            maxItems: 50,
          },
          useActiveBuildEvidence: { type: "boolean" },
          ux: {
            type: "object",
            properties: {
              disposition: { type: "string", enum: ["verified", "not-applicable"] },
              reason: { type: "string" },
            },
            required: ["disposition"],
          },
          migration: {
            type: "object",
            properties: {
              disposition: { type: "string", enum: ["verified", "not-applicable"] },
              reason: { type: "string" },
            },
            required: ["disposition"],
          },
        },
        required: ["workClass", "evidenceActivityIds"],
      },
    },
    required: ["itemId", "status"],
  },
  workroomAccess: "outside-workroom",
  requiredCapability: "manage_backlog",
  sideEffect: true,
};
