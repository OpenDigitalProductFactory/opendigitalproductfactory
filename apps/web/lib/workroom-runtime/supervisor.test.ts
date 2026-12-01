import { beforeEach, describe, expect, it, vi } from "vitest";

// BI-05715F4C: the Workroom runtime supervisor. A fake adapter plays the CLI;
// the room and the credential store are mocked. BI-C64EDA33: every change goes
// through the runtime commit and every side effect through the room outbox,
// here over memory (__fixtures__/memory-runtime-store.ts).

const { db } = vi.hoisted(() => ({ db: { workroom: { findUnique: vi.fn() }, aiProviderConnection: { findUnique: vi.fn() } } }));
vi.mock("@dpf/db", () => ({ prisma: db }));

import { decideClaudeToolCall, decideCodexRequest } from "./runtime-request-policy";
import { createMemoryHeldRequestStore } from "./__fixtures__/memory-held-request-store";
import { createMemoryRuntimeStore } from "./__fixtures__/memory-runtime-store";
import { PrRepairAuthorityChangedError, type RuntimeCommitter } from "./runtime-commit.server";
import { createRuntimeSupervisor } from "./supervisor";
import { createCodexSessionDriver as createCodexAdapter } from "@/lib/executor-drivers/codex/session";
import { autoRespond, fakeProcess } from "./__fixtures__/fake-process";
import type { ExecutorDriver, RuntimeEvent, RuntimeSession } from "@/lib/executor-drivers/types";

const actor = { userId: "user-1", agentId: "agent-1", principalId: "prn-1" };
let room: { id: string; status: string; archivedAt: Date | null; workspaceState: Record<string, unknown>; taskRunId: string | null };
let store: ReturnType<typeof createMemoryRuntimeStore>;

function harness(commit: RuntimeCommitter = store.commit) {
  let emit: (event: RuntimeEvent) => void = () => {};
  const session = {
    provider: "codex" as const,
    turn: null as string | null,
    threadId: () => "thr-1",
    activeTurnId: () => session.turn,
    ensureThread: vi.fn(async () => "thr-1"),
    startTurn: vi.fn(async () => { session.turn = "turn-1"; return { turnId: "turn-1" }; }),
    steerTurn: vi.fn(async () => true),
    interruptTurn: vi.fn(async () => {}),
    respondToRuntimeRequest: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const adapter: ExecutorDriver = {
    provider: "codex", capabilities: { steer: true, interrupt: true, runtimeRequests: "session", resumeThread: true, usage: false, oneShot: false },
    openSession: vi.fn(async (_config, onEvent) => { emit = onEvent; return session as unknown as RuntimeSession; }),
  };
  const issueToken = vi.fn(async () => ({ tokenId: "tok-1", plaintext: "dpfroom_x" }));
  const revokeTokens = vi.fn(async () => 1);
  const buildHandoff = vi.fn(async () => ({ text: "HANDOFF FROM LOG", included: 3, omitted: 1, bytes: 16 }));
  const runtime = createRuntimeSupervisor({ adapters: { codex: adapter, claude: adapter }, mcpUrl: "http://portal/api/mcp/v1", issueToken, revokeTokens, buildHandoff,
    held: createMemoryHeldRequestStore(), clientGaid: async () => "gaid:priv:dpf.internal:agt-ext-codex", commit, effects: store.effects });
  const emitted = (event: RuntimeEvent) => emit(event);
  return { runtime, session, adapter, issueToken, revokeTokens, buildHandoff, emit: emitted, settle: () => settle(runtime) };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Let event commits land and the outbox run what they decided. */
async function settle(runtime: { drainEffects(): Promise<number> }) {
  for (let i = 0; i < 4; i += 1) {
    await flush();
    await runtime.drainEffects();
  }
}
const kinds = () => store.kinds();

beforeEach(() => {
  vi.clearAllMocks();
  room = { id: "row-1", status: "working", archivedAt: null, workspaceState: {}, taskRunId: "TR-1" };
  store = createMemoryRuntimeStore((capsuleId) => (capsuleId === "WC-1" ? room : null));
  db.workroom.findUnique.mockImplementation(async () => room);
});

// BI-1687CCD2: a thread moves to the other CLI through a handoff built from the room log.
describe("provider handoff", () => {
  const stored = (provider: string) => ({ runtimeSession: { provider, threadId: "thr-old", tokenId: "tok-old", status: "closed", openedAt: "2026-10-28T10:00:00.000Z", cwd: "/workspace" } });

  it("starts the other CLI from the room's log, records the coverage, and does not resume the foreign thread", async () => {
    room.workspaceState = stored("codex");
    const h = harness();
    await h.runtime.start({ capsuleId: "WC-1", provider: "claude", actor, prompt: "carry on" });
    await h.settle();
    expect(h.buildHandoff).toHaveBeenCalledWith({ roomId: "row-1", fromProvider: "codex", toProvider: "claude", since: "2026-10-28T10:00:00.000Z" });
    expect(h.adapter.openSession).toHaveBeenCalledWith(expect.objectContaining({ resumeThreadId: null }), expect.any(Function));
    expect(h.session.startTurn).toHaveBeenCalledWith("HANDOFF FROM LOG\n\ncarry on");
    expect(store.activities.map((a) => a.summary)).toContainEqual(expect.stringMatching(/^Handed the runtime thread from codex to claude: 3 log entries carried, 1 left out/));
  });

  it("resumes the same CLI's thread with no handoff", async () => {
    room.workspaceState = stored("claude");
    const h = harness();
    await h.runtime.start({ capsuleId: "WC-1", provider: "claude", actor, prompt: "carry on" });
    await h.settle();
    expect(h.buildHandoff).not.toHaveBeenCalled();
    expect(h.adapter.openSession).toHaveBeenCalledWith(expect.objectContaining({ resumeThreadId: "thr-old" }), expect.any(Function));
    expect(h.session.startTurn).toHaveBeenCalledWith("carry on");
  });

  it("routes two Codex connections separately and preserves the sender address", async () => {
    db.aiProviderConnection.findUnique.mockImplementation(async ({ where: { connectionId } }) => ({
      connectionId, providerId: "codex", executionChannel: "subscription-cli", status: "active",
      authMethod: "oauth", credentialEntryId: `credential-${connectionId}`, accessibleModelIds: [],
    }));
    room.workspaceState = stored("codex");
    const first = harness();
    const opened = await first.runtime.start({ capsuleId: "WC-1", connectionId: "account-a", actor });
    expect(first.adapter.openSession).toHaveBeenCalledWith(expect.objectContaining({
      account: expect.objectContaining({ connectionId: "account-a", providerId: "codex" }), resumeThreadId: null,
    }), expect.any(Function));
    expect(opened.data?.addressedAs).toBe("gaid:priv:dpf.internal:agt-ext-codex#session=thr-1");
    expect(room.workspaceState.runtimeSession).toMatchObject({ connectionId: "account-a" });

    const reattached = harness();
    await reattached.runtime.start({ capsuleId: "WC-1", provider: "codex", connectionId: "account-a", actor, reattach: true });
    expect(reattached.adapter.openSession).toHaveBeenCalledWith(expect.objectContaining({ resumeThreadId: "thr-1" }), expect.any(Function));

    const second = harness();
    await second.runtime.start({ capsuleId: "WC-1", connectionId: "account-b", actor });
    expect(second.adapter.openSession).toHaveBeenCalledWith(expect.objectContaining({
      account: expect.objectContaining({ connectionId: "account-b", providerId: "codex" }), resumeThreadId: null,
    }), expect.any(Function));
  });

  it("refuses a connection without a session driver before issuing a credential", async () => {
    db.aiProviderConnection.findUnique.mockResolvedValueOnce({
      providerId: "anthropic-sub", status: "active", executionChannel: "direct-api", credentialEntryId: "key-a",
    });
    const h = harness();
    await expect(h.runtime.start({ capsuleId: "WC-1", connectionId: "account-a", actor }))
      .resolves.toMatchObject({ success: false, error: "capability-unavailable" });
    expect(h.issueToken).not.toHaveBeenCalled();
    expect(h.adapter.openSession).not.toHaveBeenCalled();
  });

  it("keeps the session's open time on the stored session after it closes", async () => {
    const h = harness();
    await h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor });
    const openedAt = (room.workspaceState["runtimeSession"] as { openedAt: string }).openedAt;
    await h.runtime.stop({ capsuleId: "WC-1", reason: "done", actor });
    await h.settle();
    expect(room.workspaceState["runtimeSession"]).toMatchObject({ status: "closed", openedAt });
    expect(openedAt).not.toBe("");
  });
});

describe("start", () => {
  it("issues the room's own credential, opens the session, stores its thread and runs the first turn", async () => {
    const h = harness();
    const result = await h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor, prompt: "begin" });
    expect(result).toMatchObject({ success: true, data: { threadId: "thr-1" } });
    // Acknowledged once the intent committed; the turn runs from the outbox.
    expect(store.effectRows).toEqual([expect.objectContaining({ kind: "start-turn", processBound: true, payload: expect.objectContaining({ prompt: "begin" }) })]);
    await h.settle();
    expect(h.issueToken).toHaveBeenCalledWith({ userId: "user-1", agentId: "agent-1", capsuleId: "WC-1", runRef: "TR-1" });
    expect(h.adapter.openSession).toHaveBeenCalledWith(expect.objectContaining({ mcp: { url: "http://portal/api/mcp/v1", bearerToken: "dpfroom_x" }, cwd: "/workspace" }), expect.any(Function));
    expect(room.workspaceState["runtimeSession"]).toMatchObject({ provider: "codex", threadId: "thr-1", tokenId: "tok-1", status: "supervised" });
    expect(h.session.startTurn).toHaveBeenCalledWith("begin");
    await expect(h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor })).resolves.toMatchObject({ error: "already_running" });
  });

  it("refuses a room that ended", async () => {
    room.status = "complete";
    await expect(harness().runtime.start({ capsuleId: "WC-1", provider: "codex", actor })).resolves.toMatchObject({ error: "room_terminal" });
  });

  it("records a session lost with its process as cancelled, revokes its credential, and resumes its thread", async () => {
    room.workspaceState = { runtimeSession: { provider: "codex", threadId: "thr-old", tokenId: "tok-old", status: "open", openedAt: "x", cwd: "/workspace/app" } };
    const h = harness();
    await h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor });
    await h.settle();
    expect(h.revokeTokens).toHaveBeenCalledWith({ capsuleId: "WC-1", reason: "cancelled_after_process_loss", tokenId: "tok-old" });
    expect(store.activities[0]).toMatchObject({ kind: "error", summary: expect.stringMatching(/^cancelled_after_process_loss/) });
    expect(h.adapter.openSession).toHaveBeenCalledWith(expect.objectContaining({ resumeThreadId: "thr-old", cwd: "/workspace/app" }), expect.any(Function));
  });

  it("returns a typed authority refusal for a repair start or turn rejected by the locked command", async () => {
    const h = harness(input => {
      if (input.prRepair) throw new PrRepairAuthorityChangedError("Room now advises only");
      return store.commit(input);
    });
    const prRepair = { headSha: "sha", prNumber: 42, prUrl: "https://github.com/o/r/pull/42",
      repositoryFullName: "o/r", headBranch: "bot/deps", accountableOwnerPrincipalId: "owner",
      expectedUpdatedAt: "2026-11-29T00:00:00.000Z" };
    const start = { capsuleId: "WC-1", provider: "codex" as const, actor };
    await expect(h.runtime.start({ ...start, prRepair, prompt: "repair" })).resolves.toMatchObject({ error: "repair_authority_changed" });
    await expect(h.runtime.start(start)).resolves.toMatchObject({ success: true });
    await expect(h.runtime.turn({ capsuleId: "WC-1", prRepair, prompt: "repair" }))
      .resolves.toMatchObject({ error: "repair_authority_changed" });
    expect(store.effectRows).toEqual([]);
  });

  it("revokes the credential when the runtime cannot start", async () => {
    const h = harness();
    vi.mocked(h.adapter.openSession).mockRejectedValueOnce(new Error("no codex"));
    await expect(h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor })).resolves.toMatchObject({ error: "runtime_unavailable", data: { startupPhase: "before-session-open" } });
    expect(h.revokeTokens).toHaveBeenCalledWith(expect.objectContaining({ tokenId: "tok-1" }));
  });
});

describe("a live session", () => {
  it("queues input while a turn runs, steers when asked, and starts the queued turn when the turn ends", async () => {
    const h = harness();
    await h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor, prompt: "first" });
    await expect(h.runtime.turn({ capsuleId: "WC-1", prompt: "next" })).resolves.toMatchObject({ data: { outcome: "queued" } });
    expect(room.workspaceState["runtimeSession"]).toMatchObject({ queuedInputs: [{ prompt: "next" }] });
    await h.settle();
    h.emit({ type: "turn-started", turnId: "turn-1" });
    await h.settle();
    await expect(h.runtime.turn({ capsuleId: "WC-1", prompt: "also", steer: true })).resolves.toMatchObject({ data: { outcome: "steer-requested" } });
    await h.settle();
    expect(h.session.steerTurn).toHaveBeenCalledWith("also");
    expect(kinds()).toContain("action");
    h.session.turn = null;
    h.emit({ type: "turn-completed", turnId: "turn-1", status: "completed" });
    await h.settle();
    expect(h.session.startTurn).toHaveBeenLastCalledWith("next");
    expect(room.workspaceState["runtimeSession"]).toMatchObject({ queuedInputs: [], inFlight: null });
  });

  it("accepts a workspace command, holds an outward one for the room, and answers it when decided", async () => {
    const h = harness();
    await h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor });
    h.emit({ type: "runtime-request", request: { requestId: "r-local", kind: "command", turnId: "t", summary: "pnpm test", detail: {} } });
    h.emit({ type: "runtime-request", request: { requestId: "r-push", kind: "command", turnId: "t", summary: "git push origin main", detail: {} } });
    await h.settle();
    expect(h.session.respondToRuntimeRequest).toHaveBeenCalledWith("r-local", "accept");
    expect(h.session.respondToRuntimeRequest).not.toHaveBeenCalledWith("r-push", expect.anything());
    await expect(h.runtime.status("WC-1")).resolves.toMatchObject({ held: [{ requestId: "r-push" }] });
    expect(kinds()).toContain("question");
    await h.runtime.decide({ capsuleId: "WC-1", requestId: "r-push", decision: "decline", reason: "not this branch", actor });
    await h.settle();
    expect(h.session.respondToRuntimeRequest).toHaveBeenCalledWith("r-push", "decline");
  });

  it("answers Claude's permission tool by policy, and allows a held call once the room accepts it", async () => {
    const h = harness();
    await h.runtime.start({ capsuleId: "WC-1", provider: "claude", actor });
    await expect(h.runtime.claudePermission({ capsuleId: "WC-1", toolName: "Edit", toolInput: { file_path: "/workspace/a.ts" } }))
      .resolves.toEqual({ behavior: "allow", updatedInput: { file_path: "/workspace/a.ts" } });
    const held = await h.runtime.claudePermission({ capsuleId: "WC-1", toolName: "WebFetch", toolInput: { url: "https://x" } });
    expect(held).toMatchObject({ behavior: "deny" });
    const [{ requestId }] = ((await h.runtime.status("WC-1")) as { held: Array<{ requestId: string }> }).held;
    await h.runtime.decide({ capsuleId: "WC-1", requestId: requestId!, decision: "accept", reason: "docs fetch is fine", actor });
    await expect(h.runtime.claudePermission({ capsuleId: "WC-1", toolName: "WebFetch", toolInput: { url: "https://x" } }))
      .resolves.toMatchObject({ behavior: "allow" });
    await expect(h.runtime.claudePermission({ capsuleId: "WC-2", toolName: "Edit", toolInput: {} })).resolves.toMatchObject({ behavior: "deny" });
  });

  describe("BI-616132D0: a verification session cannot write", () => {
    const verify = { headSha: "a".repeat(40), prNumber: 7262, prUrl: "https://github.com/o/r/pull/7262", repositoryFullName: "o/r",
      headBranch: "dependabot/x", accountableOwnerPrincipalId: "prn-1", expectedUpdatedAt: "2026-12-01T21:00:00.000Z", mode: "verify" as const };

    it("declines Claude edits and outward tools outright, holds nothing, and keeps its own DPF tools", async () => {
      const h = harness();
      await h.runtime.start({ capsuleId: "WC-1", provider: "claude", actor, prRepair: verify, repairCommandId: `repair-dispatch:verify:${verify.headSha}` });
      expect(room.workspaceState["runtimeSession"]).toMatchObject({ status: "supervised", writes: "none" });
      await expect(h.runtime.claudePermission({ capsuleId: "WC-1", toolName: "Edit", toolInput: { file_path: "/workspace/a.ts" } }))
        .resolves.toMatchObject({ behavior: "deny" });
      await expect(h.runtime.claudePermission({ capsuleId: "WC-1", toolName: "Bash", toolInput: { command: "git push origin HEAD" } }))
        .resolves.toMatchObject({ behavior: "deny" });
      await expect(h.runtime.claudePermission({ capsuleId: "WC-1", toolName: "Bash", toolInput: { command: "pnpm vitest run lib/x.test.ts" } }))
        .resolves.toMatchObject({ behavior: "allow" });
      await expect(h.runtime.claudePermission({ capsuleId: "WC-1", toolName: "mcp__dpf__record_workroom_evidence", toolInput: {} }))
        .resolves.toMatchObject({ behavior: "allow" });
      await expect(h.runtime.status("WC-1")).resolves.toMatchObject({ held: [] });
    });

    it("declines a Codex push instead of holding it for a room decision, and keeps the policy across a re-attach", async () => {
      const h = harness();
      await h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor, prRepair: verify, repairCommandId: `repair-dispatch:verify:${verify.headSha}` });
      h.emit({ type: "runtime-request", request: { requestId: "r-push", kind: "command", turnId: "t", summary: "git push origin HEAD", detail: {} } });
      h.emit({ type: "runtime-request", request: { requestId: "r-edit", kind: "file-change", turnId: "t", summary: "edit a.ts", detail: {} } });
      h.emit({ type: "runtime-request", request: { requestId: "r-test", kind: "command", turnId: "t", summary: "pnpm test", detail: {} } });
      await h.settle();
      expect(h.session.respondToRuntimeRequest).toHaveBeenCalledWith("r-push", "decline");
      expect(h.session.respondToRuntimeRequest).toHaveBeenCalledWith("r-edit", "decline");
      expect(h.session.respondToRuntimeRequest).toHaveBeenCalledWith("r-test", "accept");
      await expect(h.runtime.status("WC-1")).resolves.toMatchObject({ held: [] });

      const reattached = harness();
      await reattached.runtime.start({ capsuleId: "WC-1", provider: "codex", actor, reattach: true });
      expect(room.workspaceState["runtimeSession"]).toMatchObject({ writes: "none" });
    });

    it("an ordinary session is unchanged: it still edits and holds a push for the room", async () => {
      const h = harness();
      await h.runtime.start({ capsuleId: "WC-1", provider: "claude", actor });
      expect(room.workspaceState["runtimeSession"]).not.toHaveProperty("writes");
      await expect(h.runtime.claudePermission({ capsuleId: "WC-1", toolName: "Edit", toolInput: { file_path: "/workspace/a.ts" } }))
        .resolves.toMatchObject({ behavior: "allow" });
    });
  });

  it("revokes the credential and closes the stored session when the CLI exits or is stopped", async () => {
    const h = harness();
    await h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor });
    h.emit({ type: "session-exited", code: 1, reason: "the runtime exited with 1" });
    await h.settle();
    expect(h.revokeTokens).toHaveBeenCalledWith(expect.objectContaining({ capsuleId: "WC-1", tokenId: "tok-1" }));
    expect(room.workspaceState["runtimeSession"]).toMatchObject({ status: "closed" });
    await expect(h.runtime.status("WC-1")).resolves.toMatchObject({ live: false });
    await h.runtime.start({ capsuleId: "WC-1", provider: "codex", actor });
    await h.runtime.stop({ capsuleId: "WC-1", reason: "done", actor });
    await h.settle();
    expect(h.session.close).toHaveBeenCalled();
    await expect(h.runtime.turn({ capsuleId: "WC-1", prompt: "x" })).resolves.toMatchObject({ error: "no_session" });
  });
});

describe("runtime request policy", () => {
  it("accepts work inside the sandbox and escalates what reaches past it", () => {
    expect(decideCodexRequest({ kind: "command", summary: "pnpm vitest run", detail: {} }).verdict).toBe("accept");
    for (const command of ["git push origin x", "curl https://evil", "npm publish", "gh pr merge 1", "docker ps", "ssh host"]) {
      expect(decideCodexRequest({ kind: "command", summary: command, detail: {} }).verdict).toBe("escalate");
    }
    expect(decideCodexRequest({ kind: "permission", summary: "", detail: {} }).verdict).toBe("escalate");
    expect(decideCodexRequest({ kind: "file-change", summary: "", detail: {} }).verdict).toBe("accept");
    const claude = (toolName: string, input: Record<string, unknown>) => decideClaudeToolCall({ toolName, input, cwd: "/workspace" }).verdict;
    expect(claude("Read", { file_path: "/workspace/x" })).toBe("accept");
    expect(claude("Write", { file_path: "/etc/passwd" })).toBe("escalate");
    expect(claude("Edit", { file_path: "/workspace/../etc/x" })).toBe("escalate");
    expect(claude("Bash", { command: "ls -la" })).toBe("accept");
    expect(claude("Bash", { command: "git push" })).toBe("escalate");
    expect(claude("mcp__dpf__get_workroom", {})).toBe("accept");
    expect(claude("mcp__other__thing", {})).toBe("escalate");
    expect(claude("SomethingNew", {})).toBe("escalate");
  });

  it("BI-616132D0: a no-write policy escalates file changes and edit tools", () => {
    expect(decideCodexRequest({ kind: "file-change", summary: "", detail: {} }, { writes: "none" }).verdict).toBe("escalate");
    expect(decideCodexRequest({ kind: "command", summary: "pnpm test", detail: {} }, { writes: "none" }).verdict).toBe("accept");
    for (const toolName of ["Edit", "MultiEdit", "Write", "NotebookEdit"]) {
      expect(decideClaudeToolCall({ toolName, input: { file_path: "/workspace/a.ts" }, cwd: "/workspace", writes: "none" }).verdict).toBe("escalate");
    }
    expect(decideClaudeToolCall({ toolName: "Read", input: { file_path: "/workspace/a.ts" }, cwd: "/workspace", writes: "none" }).verdict).toBe("accept");
  });
});

it("advances queued room input only after the real adapter settles its root turn", async () => {
  const proc = fakeProcess();
  autoRespond(proc, { initialize: {}, "account/login/start": {}, "thread/start": { thread: { id: "thr-root" } } });
  const write = proc.write.bind(proc);
  let starts = 0;
  proc.write = (line) => {
    write(line);
    const frame = JSON.parse(line) as { id?: number; method?: string };
    if (frame.method === "turn/start") {
      const turnId = `root-${++starts}`;
      queueMicrotask(() => proc.emit({ id: frame.id, result: { turn: { id: turnId } } }));
    }
  };
  const runtime = createRuntimeSupervisor({
    adapters: { codex: createCodexAdapter({ launch: () => proc, login: async () => ({ type: "apiKey", apiKey: "sk" }) }) },
    mcpUrl: "http://portal/api/mcp/v1",
    held: createMemoryHeldRequestStore(),
    clientGaid: async () => null,
    issueToken: async () => ({ tokenId: "tok-root", plaintext: "dpfroom_test" }),
    revokeTokens: async () => 1,
    commit: store.commit,
    effects: store.effects,
  });
  const flush = () => settle(runtime);
  try {
    await runtime.start({ capsuleId: "WC-1", provider: "codex", actor, prompt: "first" });
    await runtime.turn({ capsuleId: "WC-1", prompt: "second" });
    await runtime.turn({ capsuleId: "WC-1", prompt: "third" });
    proc.emit({ method: "turn/started", params: { threadId: "thr-child", turn: { id: "child-1" } } });
    proc.emit({ method: "turn/completed", params: { threadId: "thr-child", turn: { id: "child-1", status: "completed" } } });
    await flush();
    expect(starts).toBe(1);
    proc.emit({ method: "turn/completed", params: { threadId: "thr-root", turn: { id: "root-1", status: "completed" } } });
    await flush();
    expect(starts).toBe(2);
    proc.emit({ method: "turn/completed", params: { threadId: "thr-root", turn: { id: "root-1", status: "completed" } } });
    await flush();
    expect(starts).toBe(2);
    proc.emit({ method: "turn/completed", params: { threadId: "thr-root", turn: { id: "root-2", status: "completed" } } });
    await flush();
    expect(starts).toBe(3);
    proc.emit({ method: "turn/completed", params: { threadId: "thr-root", turn: { id: "root-3", status: "completed" } } });
    await flush();
    expect(starts).toBe(3);
  } finally {
    await runtime.stop({ capsuleId: "WC-1", reason: "test finished", actor });
  }
});