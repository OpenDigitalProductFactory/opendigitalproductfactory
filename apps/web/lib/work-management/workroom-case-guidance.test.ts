import { describe, expect, it } from "vitest";
import { projectWorkroomOperatorSummary } from "@/lib/work-capsules/workroom-operator-summary";
import { projectCaseGuidance } from "./workroom-case-guidance";
const base = { capsuleId: "WC-TEST", status: "working", liveness: "live", isLive: true, executorKind: "codex-desktop" };
describe("shared case guidance adapter", () => {
  it("uses the canonical unknown hold rather than a second decision rule", () => {
    const summary = projectWorkroomOperatorSummary({ ...base, decisions: [], drive: { action: "attention", reason: "unknown", attentionRecorded: true } });
    expect(projectCaseGuidance(summary, key => key)).toEqual({ attentionRequired: true,
      attentionReason: "inventory.status.attention", nextAction: "inventory.actor.unknown: inventory.action.decisionUnknown" });
  });
  it("retains the concrete decision and its origin without command arguments", () => {
    const summary = projectWorkroomOperatorSummary({ ...base, decisions: [{title:"Choose date",condition:"Select date"}], drive: { action: "attention", reason: "governed_decision", attentionRecorded: true } });
    expect(projectCaseGuidance(summary, key => key).nextAction).toBe("inventory.actor.decisionOwner: Choose date: Select date");
  });
  it("preserves owner setup priority", () => {
    const summary = projectWorkroomOperatorSummary({ ...base, accountability: { state: "setup-required",reason:"no-organization-owner-recorded",message:"No owner",atWorkroomId:null } });
    expect(projectCaseGuidance(summary,key=>key).nextAction).toBe("inventory.nextAction.owner");
  });
});
