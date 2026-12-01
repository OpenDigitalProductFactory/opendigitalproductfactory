// BI-616132D0: drive_workroom_runtime's verify-pr action belongs to the PR
// repair launch's verification mode (lib/build/pr-ci-verify.ts). The pack
// routes it there so the runtime module never imports the repair launch, which
// would close an import cycle through the MCP tool registry.
import { describe, expect, it, vi } from "vitest";

const verifyPullRequestTool = vi.fn(async () => ({ success: true, message: "verifying" }));
const driveWorkroomRuntimeTool = vi.fn(async () => ({ success: true, message: "driven" }));

vi.mock("@dpf/db", () => ({ DISCOVERY_TRIAGE_AGENT_ID: "AGT-DISCOVERY", prisma: {} }));
vi.mock("@/lib/build/pr-ci-verify", () => ({ verifyPullRequestTool }));
vi.mock("@/lib/workroom-runtime/runtime-tools", () => ({ driveWorkroomRuntimeTool }));

describe("drive_workroom_runtime verify-pr routing", () => {
  it("sends verify-pr to the verification mode and every other action to the runtime module", async () => {
    const { workCapsulesPack } = await import("./work-capsules-pack");
    const drive = workCapsulesPack.handlers.drive_workroom_runtime!;
    const head = "a".repeat(40);
    await drive({ capsuleId: "WC-1", action: "verify-pr", headSha: head }, "u1", undefined as never);
    expect(verifyPullRequestTool).toHaveBeenCalledWith({ capsuleId: "WC-1", action: "verify-pr", headSha: head }, "u1", undefined);
    expect(driveWorkroomRuntimeTool).not.toHaveBeenCalled();
    await drive({ capsuleId: "WC-1", action: "status" }, "u1", undefined as never);
    expect(driveWorkroomRuntimeTool).toHaveBeenCalledTimes(1);
    expect(verifyPullRequestTool).toHaveBeenCalledTimes(1);
    const definition = workCapsulesPack.definitions.find((tool) => tool.name === "drive_workroom_runtime");
    expect((definition?.inputSchema as { properties: { action: { enum: string[] } } }).properties.action.enum).toContain("verify-pr");
  });
});
