import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

import { discoverCanonicalDesignArtifact, discoverCanonicalReviewArtifact, prepareCurrentDesignObservation, readCurrentDesignArtifact } from "./canonical-artifact-discovery";
import { receipt } from "./entry-adapter.test-fixtures";
import * as repository from "./repository-artifact";
import { adoptWorktreeCapsule, claimBacklogItemWorkspace } from "@/lib/work-capsules/work-capsule-store";

const BASE_SHA = "1111111111111111111111111111111111111111";
const HEAD_SHA = "2222222222222222222222222222222222222222";
const BLOB_SHA = "9f2c1d4e6b8a0c2e4f6a8b0c2d4e6f8a0b2c4d6e";
const OTHER_BLOB_SHA = "0a1b2c3d4e5f60718293a4b5c6d7e8f900112233";

describe("current canonical design observation", () => {
  afterEach(() => vi.restoreAllMocks());
  const snapshot = () => ({
    kind: "bound" as const, itemRowId: "item-row", itemId: "BI-X", selection: "docs/superpowers/specs/x.md",
    baselineId: "baseline-1", baselineDigest: "sha256:old",
    artifactRef: { kind: "repo-blob-at-commit" as const, repositoryFullName: "org/repo", commitSha: BASE_SHA,
      path: "docs/superpowers/specs/x.md", providerBlobId: BLOB_SHA },
    room: { capsuleId: "WC-X", repositoryFullName: "org/repo", baseSha: BASE_SHA, headSha: HEAD_SHA, headBranch: "fix/x" },
  });
  function ports() {
    return { loadBinding: vi.fn().mockResolvedValue(snapshot()),
      readCurrentArtifact: vi.fn().mockResolvedValue({ state: "verified", digest: "sha256:new" }),
      lockBinding: vi.fn().mockResolvedValue(undefined) };
  }
  it("reads immutable bytes outside the transaction and revalidates without another provider call", async () => {
    const p = ports();
    const prepared = await prepareCurrentDesignObservation({ itemId: "BI-X", ports: p });
    expect(prepared.evidence).toEqual({ state: "verified", digest: "sha256:new" });
    expect(p.lockBinding).not.toHaveBeenCalled();
    expect(await prepared.admissionGuard({} as never)).toEqual(prepared.evidence);
    expect(p.lockBinding).toHaveBeenCalledTimes(1);
    expect(p.readCurrentArtifact).toHaveBeenCalledTimes(1);
  });
  it.each(["baselineId", "selection"] as const)("refuses a same-head concurrent %s change", async field => {
    const p = ports();
    const prepared = await prepareCurrentDesignObservation({ itemId: "BI-X", ports: p });
    p.loadBinding.mockResolvedValue({ ...snapshot(), [field]: "changed" });
    expect(await prepared.admissionGuard({} as never)).toEqual({ state: "unavailable" });
  });
  it("refuses a concurrent head change during the provider read", async () => {
    const p = ports();
    p.readCurrentArtifact.mockImplementation(async () => {
      p.loadBinding.mockResolvedValue({ ...snapshot(), room: { ...snapshot().room, headSha: "f".repeat(40) } });
      return { state: "verified", digest: "sha256:new" };
    });
    expect((await prepareCurrentDesignObservation({ itemId: "BI-X", ports: p })).evidence).toEqual({ state: "unavailable" });
  });
  it("retains explicit provider unavailability instead of old baseline success", async () => {
    const p = ports(); p.readCurrentArtifact.mockResolvedValue({ state: "unavailable" });
    const prepared = await prepareCurrentDesignObservation({ itemId: "BI-X", ports: p });
    expect(prepared.evidence).toEqual({ state: "unavailable" });
    expect(await prepared.admissionGuard({} as never)).toEqual({ state: "unavailable" });
  });
  it("does not read provider bytes without an own design or research receipt", async () => {
    const p = ports(); p.loadBinding.mockResolvedValue({ kind: "not-applicable" });
    const { store } = stored(); store.backlogItemActivity.findMany.mockResolvedValue([]);
    const prepared = await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never, ports: p });
    expect(prepared.evidence).toEqual({ state: "not-applicable" });
    expect(p.readCurrentArtifact).not.toHaveBeenCalled();
  });
  function stored() {
    const bound = snapshot();
    const baselineRow = { id: "baseline-row", kind: "initiative_scope_baseline", gateKey: null, recordedAt: new Date(0),
      payload: { schemaVersion: 1, baselineId: bound.baselineId, supersedesBaselineId: null,
        subject: { kind: "backlog-item", id: "BI-X" }, profile: "feature", artifactDigest: bound.baselineDigest,
        artifactRef: bound.artifactRef } };
    const store = { backlogItem: { findFirst: vi.fn().mockResolvedValue({ id: "item-row", itemId: "BI-X", body: bound.selection }) },
      backlogItemActivity: { findMany: vi.fn().mockResolvedValue([baselineRow]) },
      workroom: { findMany: vi.fn().mockResolvedValue([bound.room]) } };
    return { store, baselineRow };
  }
  function multipleRooms() {
    const fixture = stored();
    const rooms = [snapshot().room, { ...snapshot().room, capsuleId: "WC-OTHER", headBranch: "fix/other" }]
      .map(room => ({ ...room, backlogItemId: "item-row", archivedAt: null as Date | null, status: "ready" }));
    fixture.store.workroom.findMany.mockImplementation(async (query: unknown) => {
      const { where } = query as { where: Record<string, unknown> & {
        backlogItemId: { in: string[] }; status: { notIn: string[] } } };
      return rooms.filter(room =>
      where.backlogItemId.in.includes(room.backlogItemId) && room.archivedAt === null
      && !where.status.notIn.includes(room.status)
      && ["capsuleId", "repositoryFullName", "headBranch", "baseSha", "headSha"].every(key =>
        where[key] === undefined || where[key] === room[key as keyof typeof room]))
      .map(({ backlogItemId, archivedAt, status, ...room }) => room);
    });
    return { ...fixture, rooms };
  }
  it("binds the exact persisted claim source among multiple subject rooms", async () => {
    const { store } = multipleRooms();
    const readCurrentArtifact = vi.fn().mockResolvedValue({ state: "verified", digest: "sha256:new" });
    const prepared = await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
      claimSource: snapshot().room,
      allowArchivedBootstrap: true, ports: { readCurrentArtifact, lockBinding: vi.fn() } });
    expect(prepared.evidence).toEqual({ state: "verified", digest: "sha256:new" });
    expect(readCurrentArtifact).toHaveBeenCalledWith(snapshot());
    expect(await prepared.admissionGuard(store as never)).toEqual(prepared.evidence);
    expect(store.workroom.findMany).toHaveBeenCalledTimes(3);
    expect(store.workroom.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ repositoryFullName: "org/repo", headBranch: "fix/x",
        baseSha: BASE_SHA, headSha: HEAD_SHA, backlogItemId: { in: ["item-row", "BI-X"] }, archivedAt: null }) }));
  });
  it("selects the exact room even when another preserved room has the identical source tuple", async () => {
    const { store, rooms } = multipleRooms();
    rooms[1]!.headBranch = rooms[0]!.headBranch;
    const readCurrentArtifact = vi.fn().mockResolvedValue({ state: "verified", digest: "sha256:new" });
    expect((await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
      claimSource: { ...snapshot().room, workroomId: "WC-X" }, ports: { readCurrentArtifact } })).evidence)
      .toEqual({ state: "verified", digest: "sha256:new" });
    expect(readCurrentArtifact).toHaveBeenCalledWith(snapshot());
    expect((await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
      claimSource: snapshot().room, ports: { readCurrentArtifact } })).evidence).toEqual({ state: "unavailable" });
  });
  it("keeps an unscoped read ambiguous with the same multiple rooms", async () => {
    const { store } = multipleRooms(); const readCurrentArtifact = vi.fn();
    expect((await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
      ports: { readCurrentArtifact } })).evidence).toEqual({ state: "unavailable" });
    expect(readCurrentArtifact).not.toHaveBeenCalled();
  });
  function archivedHandoff() {
    const { store, baselineRow } = stored();
    const source = { ...snapshot().room, capsuleId: undefined, headBranch: "feat/implementation",
      baseSha: HEAD_SHA, headSha: HEAD_SHA };
    const archived = { ...snapshot().room, status: "archived", archivedAt: new Date(1) as Date | null };
    const bytes = Buffer.from("Approved design bytes");
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const approval = receipt("r-approval", "spec-approval");
    Object.assign(approval.payload, { subject: baselineRow.payload.subject,
      artifactRef: baselineRow.payload.artifactRef, artifactDigest: digest });
    const scope = { ...baselineRow, payload: { ...baselineRow.payload, artifactDigest: digest,
      approvalReceiptId: approval.id } };
    store.backlogItemActivity.findMany.mockImplementation(async query =>
      query.where.kind === "initiative_gate_receipt" ? [approval] : [scope]);
    store.workroom.findMany.mockImplementation(async query => query.where.archivedAt === null ? [] : [archived]);
    const observe = (allowArchivedBootstrap = true) => prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
      claimSource: source, allowArchivedBootstrap, ports: { lockBinding: vi.fn() } });
    return { store, approval, scope, source, archived, bytes, digest, observe };
  }
  it("verifies an approved archived design at the fresh implementation head without restoring the room", async () => {
    const f = archivedHandoff();
    const read = vi.spyOn(repository, "readRepositoryProviderBlob").mockResolvedValue({ ok: true, data: f.bytes,
      blobId: BLOB_SHA });
    const prepared = await f.observe();
    expect(prepared.evidence).toMatchObject({ state: "verified", digest: f.digest });
    expect(await prepared.admissionGuard(f.store as never)).toEqual(prepared.evidence);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ repositoryFullName: "org/repo", commitSha: HEAD_SHA,
      path: f.scope.payload.artifactRef.path, expectedBlobId: BLOB_SHA });
  });
  function withArchivedHistory() {
    const f = archivedHandoff();
    f.scope.payload.artifactRef.commitSha = HEAD_SHA;
    const successorBase = "3".repeat(40);
    Object.assign(f.source, { baseSha: successorBase, headSha: successorBase });
    const { archived } = f;
    const tracker = { ...snapshot().room, capsuleId: "WC-TRACKER", headBranch: "fix/tracker",
      headSha: OTHER_BLOB_SHA, status: "archived", archivedAt: null };
    const unrelated = { ...archived, capsuleId: "WC-UNRELATED", headBranch: "fix/unrelated", headSha: BASE_SHA,
      status: "complete" };
    const history = [tracker, unrelated, archived];
    const coverage = { id: "r-coverage", kind: "plan_backlog_coverage", recordedAt: new Date(2),
      payload: { schemaVersion: 2, decision: "atomic", planPath: "docs/superpowers/plans/x.md", deliverables: [{ key: "successor" }],
        scopeBaselineId: f.scope.payload.baselineId, scopeBaselineArtifactDigest: f.digest,
        planArtifactDigest: "sha256:" + "a".repeat(64),
        planArtifactRef: { kind: "repo-blob-at-commit", repositoryFullName: "org/repo", commitSha: HEAD_SHA,
          path: "docs/superpowers/plans/x.md", providerBlobId: "d".repeat(40) } } };
    const coverageRows = [coverage];
    f.store.backlogItemActivity.findMany.mockImplementation(async ({ where, take, orderBy }) => {
      if (where.kind === "plan_backlog_coverage") return [...coverageRows].sort((a, b) =>
        (a.recordedAt.getTime() - b.recordedAt.getTime()) * (orderBy[0].recordedAt === "desc" ? -1 : 1)
        || a.id.localeCompare(b.id) * (orderBy[1].id === "desc" ? -1 : 1)).slice(0, take);
      return where.kind === "initiative_gate_receipt" ? [f.approval] : [f.scope];
    });
    f.store.workroom.findMany.mockImplementation(async ({ where, take }) => history.filter(room => {
      if (where.archivedAt === null) return room.archivedAt === null && !where.status?.notIn?.includes(room.status)
        && ["capsuleId", "repositoryFullName", "headBranch", "baseSha", "headSha"].every(key =>
          where[key] === undefined || where[key] === room[key as keyof typeof room]);
      return (where.headSha === undefined || room.headSha === where.headSha)
        && (where.repositoryFullName === undefined || room.repositoryFullName === where.repositoryFullName)
        && room.headBranch !== where.headBranch?.not
        && (!where.OR || where.OR.some((clause: { status?: string; archivedAt?: { not: null } }) =>
          (clause.status === undefined || room.status === clause.status)
          && (clause.archivedAt?.not !== null || room.archivedAt !== null)));
    }).slice(0, take));
    return { ...f, history, archived, tracker, coverage, coverageRows };
  }
  const stubApprovedDesign = (f: ReturnType<typeof withArchivedHistory>) =>
    vi.spyOn(repository, "readRepositoryProviderBlob").mockResolvedValue({ ok: true, data: f.bytes, blobId: BLOB_SHA });
  it("selects the exact approved archive beyond the first two history rows", async () => {
    const f = withArchivedHistory();
    const read = stubApprovedDesign(f);
    const prepared = await f.observe();
    expect(prepared.evidence).toMatchObject({ state: "verified", digest: f.digest });
    expect(await prepared.admissionGuard(f.store as never)).toEqual(prepared.evidence);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each(["baseline ID", "baseline digest", "repository", "commit"] as const)(
    "refuses newer coverage with the wrong %s instead of using older valid coverage", async field => {
      const f = withArchivedHistory();
      const latest = { ...f.coverage, id: "r-new-coverage", recordedAt: new Date(3), payload: {
        ...f.coverage.payload, planArtifactRef: { ...f.coverage.payload.planArtifactRef },
      } };
      if (field === "baseline ID") latest.payload.scopeBaselineId = "different-baseline";
      if (field === "baseline digest") latest.payload.scopeBaselineArtifactDigest = "sha256:" + "e".repeat(64);
      if (field === "repository") latest.payload.planArtifactRef.repositoryFullName = "other/repo";
      if (field === "commit") latest.payload.planArtifactRef.commitSha = f.tracker.headSha;
      f.coverageRows.push(latest);
      const read = stubApprovedDesign(f);
      expect((await f.observe()).evidence).toEqual({ state: "unavailable" });
      expect(read).not.toHaveBeenCalled();
    });
  it("refuses a multi-history bootstrap without coverage", async () => {
    const f = withArchivedHistory();
    f.coverageRows.length = 0;
    const read = stubApprovedDesign(f);
    expect((await f.observe()).evidence).toEqual({ state: "unavailable" });
    expect(read).not.toHaveBeenCalled();
  });
  it.each(["receipt", "blob", "digest"] as const)("binds the plan %s in the locked observation", async field => {
    const f = withArchivedHistory();
    const read = stubApprovedDesign(f);
    const prepared = await f.observe();
    expect(prepared.evidence.state).toBe("verified");
    if (field === "receipt") f.coverage.id = "r-replacement";
    if (field === "blob") f.coverage.payload.planArtifactRef.providerBlobId = "e".repeat(40);
    if (field === "digest") f.coverage.payload.planArtifactDigest = "sha256:" + "e".repeat(64);
    expect(await prepared.admissionGuard(f.store as never)).toEqual({ state: "unavailable" });
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each(["no exact archive", "competing exact archives", "unarchived exact room",
    "archived tracker at the approved head", "archived tracker at the approved head on the claim branch",
    "only exact archive on the claim branch"])(
    "holds multi-room history with %s without reading bytes", async scenario => {
      const f = withArchivedHistory();
      if (scenario.startsWith("archived tracker")) f.archived.status = "complete";
      if (scenario === "no exact archive") f.archived.headSha = BASE_SHA;
      else if (scenario === "competing exact archives") f.history.push({
        ...f.archived, capsuleId: "WC-OTHER-ARCHIVE", headBranch: "fix/other-archive", status: "complete",
      });
      else if (scenario === "unarchived exact room") Object.assign(f.archived, { status: "complete", archivedAt: null });
      else if (scenario === "only exact archive on the claim branch") f.archived.headBranch = f.source.headBranch;
      else Object.assign(f.tracker, { headSha: HEAD_SHA,
        headBranch: scenario.endsWith("on the claim branch") ? f.source.headBranch : f.tracker.headBranch });
      const read = stubApprovedDesign(f);
      expect((await f.observe()).evidence).toEqual({ state: "unavailable" });
      expect(read).not.toHaveBeenCalled();
    });
  it("rechecks archived predecessor uniqueness inside admission without another provider read", async () => {
    const f = withArchivedHistory();
    const read = stubApprovedDesign(f);
    const prepared = await f.observe();
    expect(prepared.evidence.state).toBe("verified");
    f.history.push({ ...f.archived, capsuleId: "WC-LATE-ARCHIVE", headBranch: "fix/late-archive" });
    expect(await prepared.admissionGuard(f.store as never)).toEqual({ state: "unavailable" });
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("reclaims the admitted ordinary room at the same head and after its new head is synced", async () => {
    const f = withArchivedHistory();
    const actor = { userId: "owner", agentId: "assistant", principalId: "principal" };
    const input = { ...f.source, backlogItemId: "BI-X", worktreePath: "/fixture/successor",
      executorKind: "codex-desktop" as const, executorRef: "successor-session" };
    const create = vi.fn(async ({ data }) => {
      const row = { ...data, id: "successor-row", archivedAt: null };
      f.history.push(row);
      return row;
    });
    const update = vi.fn(async ({ data }) => Object.assign(f.history.at(-1)!, data));
    const store = { ...f.store, backlogItem: { ...f.store.backlogItem, update: vi.fn() },
      workroom: { ...f.store.workroom, create, update,
        findFirst: vi.fn(async ({ where }) => f.history.find(row =>
          row.repositoryFullName === where.repositoryFullName && row.headBranch === where.headBranch) ?? null) },
      workroomActivity: { create: vi.fn() } };
    const read = vi.fn().mockResolvedValue({ state: "verified", digest: f.digest });
    const observe = (source = input) => prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
      claimSource: source, allowArchivedBootstrap: true, ports: { readCurrentArtifact: read, lockBinding: vi.fn() } });
    const claim = (source = input) => claimBacklogItemWorkspace({ db: store as never, input: source, actor });
    expect((await observe()).evidence.state).toBe("verified");
    const first = await claim();
    expect(first).toMatchObject({ claimed: true, conflict: null });
    expect((await observe()).evidence.state).toBe("verified");
    expect(read.mock.lastCall?.[0]).toMatchObject({ room: { capsuleId: first.capsuleId, headSha: input.headSha } });
    expect(read.mock.lastCall?.[0]).not.toHaveProperty("archivedBootstrap");
    expect(await claim()).toMatchObject({ capsuleId: first.capsuleId, claimed: true });
    await expect(claimBacklogItemWorkspace({ db: store as never, input: { ...input, headBranch: "fix/competitor" },
      actor: { ...actor, principalId: "other" } })).rejects.toMatchObject({ code: "backlog_item_already_claimed" });
    const advanced = { ...input, headSha: "4".repeat(40) };
    expect((await observe(advanced)).evidence).toEqual({ state: "unavailable" });
    await adoptWorktreeCapsule({ db: store as never, input: { ...advanced, title: "Successor", objective: "Continue" }, actor });
    expect(update.mock.calls[0]?.[0].data.headSha).toBe(advanced.headSha);
    expect(await (await observe(advanced)).admissionGuard(store as never)).toEqual({ state: "verified", digest: f.digest });
    expect(read.mock.lastCall?.[0]).toMatchObject({ room: { capsuleId: first.capsuleId, headSha: advanced.headSha } });
    expect(read.mock.lastCall?.[0]).not.toHaveProperty("archivedBootstrap");
    expect(await claim(advanced)).toMatchObject({ capsuleId: first.capsuleId, claimed: true });
    expect(create).toHaveBeenCalledTimes(1);
  });
  it.each(["changed-blob", "changed-bytes", "unavailable-provider", "missing-approval", "foreign-repo",
    "different-approval-artifact", "superseded-before-lock", "read-only-observation", "different-design-selection", "archive on the claim branch"])(
    "refuses an archived handoff with %s", async scenario => {
      const f = archivedHandoff();
      if (scenario === "missing-approval") f.store.backlogItemActivity.findMany.mockResolvedValue([f.scope]);
      if (scenario === "foreign-repo") f.source.repositoryFullName = "different/repo";
      if (scenario === "archive on the claim branch") f.archived.headBranch = f.source.headBranch;
      if (scenario === "different-approval-artifact") Object.assign(f.approval.payload, { artifactRef: {
        ...f.scope.payload.artifactRef, path: "docs/superpowers/specs/other.md",
      } });
      if (scenario === "different-design-selection") f.store.backlogItem.findFirst.mockResolvedValue({
        id: "item-row", itemId: "BI-X", body: "docs/superpowers/specs/unapproved.md",
      });
      const read = vi.spyOn(repository, "readRepositoryProviderBlob").mockResolvedValue(scenario === "unavailable-provider"
        ? { ok: false, code: "IMMUTABLE_SOURCE_UNAVAILABLE", error: "Provider unavailable" }
        : { ok: true, data: scenario === "changed-bytes" ? Buffer.from("Changed design") : f.bytes,
          blobId: scenario === "changed-blob" ? OTHER_BLOB_SHA : BLOB_SHA });
      const prepared = await f.observe(scenario !== "read-only-observation");
      if (scenario === "superseded-before-lock") {
        expect(prepared.evidence.state).toBe("verified");
        f.scope.payload.approvalReceiptId = "r-new-approval";
      }
      expect(await prepared.admissionGuard(f.store as never)).toEqual({ state: "unavailable" });
      if (scenario === "archive on the claim branch") expect(read).not.toHaveBeenCalled();
    });
  it("does not turn inherited-only scope into a claim-owned amendment", async () => {
    const { store } = multipleRooms(); store.backlogItemActivity.findMany.mockResolvedValue([]);
    const readCurrentArtifact = vi.fn();
    expect((await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
      claimSource: snapshot().room, ports: { readCurrentArtifact } })).evidence).toEqual({ state: "not-applicable" });
    expect(store.workroom.findMany).not.toHaveBeenCalled();
    expect(readCurrentArtifact).not.toHaveBeenCalled();
  });
  it.each([
    { baseSha: undefined }, { headSha: null }, { headSha: "bad" },
    { repositoryFullName: "other/repo" }, { headBranch: "fix/missing" },
    { baseSha: "a".repeat(40) }, { headSha: "b".repeat(40) },
  ])("refuses an incomplete or nonmatching claim source %j", async change => {
    const { store } = multipleRooms(); const readCurrentArtifact = vi.fn();
    expect((await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
      claimSource: { ...snapshot().room, ...change }, ports: { readCurrentArtifact } })).evidence)
      .toEqual({ state: "unavailable" });
    expect(readCurrentArtifact).not.toHaveBeenCalled();
  });
  it.each(["foreign-subject", "archived", "abandoned", "head-changed", "room-replaced", "baseline-changed", "selection-changed"])(
    "refuses %s before admitting the selected claim", async scenario => {
      const { store, rooms, baselineRow } = multipleRooms();
      const prepared = await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
        claimSource: snapshot().room, ports: { readCurrentArtifact: vi.fn().mockResolvedValue({ state: "verified", digest: "sha256:new" }),
          lockBinding: vi.fn() } });
      expect(prepared.evidence.state).toBe("verified");
      if (scenario === "foreign-subject") rooms[0]!.backlogItemId = "foreign-row";
      if (scenario === "archived") rooms[0]!.archivedAt = new Date();
      if (scenario === "abandoned") rooms[0]!.status = "abandoned";
      if (scenario === "head-changed") rooms[0]!.headSha = "f".repeat(40);
      if (scenario === "room-replaced") rooms[0]!.capsuleId = "WC-REPLACED";
      if (scenario === "baseline-changed") baselineRow.payload.baselineId = "baseline-changed";
      if (scenario === "selection-changed") store.backlogItem.findFirst.mockResolvedValue({
        id: "item-row", itemId: "BI-X", body: "docs/superpowers/specs/other.md" });
      expect(await prepared.admissionGuard(store as never)).toEqual({ state: "unavailable" });
    });
  it("rejects selected source drift during the provider read", async () => {
    const { store, rooms } = multipleRooms();
    const prepared = await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never,
      claimSource: snapshot().room, ports: { readCurrentArtifact: async () => {
        rooms[0]!.headSha = "f".repeat(40); return { state: "verified", digest: "sha256:new" };
      } } });
    expect(prepared.evidence).toEqual({ state: "unavailable" });
  });
  it("loads the actual subject baseline and room instead of accepting a caller digest", async () => {
    const { store } = stored();
    const readCurrentArtifact = vi.fn().mockResolvedValue({ state: "verified", digest: "sha256:new" });
    const prepared = await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never, ports: { readCurrentArtifact } });
    expect(prepared.evidence).toEqual({ state: "verified", digest: "sha256:new" });
    expect(readCurrentArtifact).toHaveBeenCalledWith(snapshot());
    expect(store.workroom.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 2,
      where: expect.objectContaining({ backlogItemId: { in: ["item-row", "BI-X"] }, archivedAt: null }) }));
  });
  it("reads the current baselined design while retaining three historical references", async () => {
    const { store } = stored();
    const body = "docs/superpowers/specs/ancestor.md docs/superpowers/specs/previous.md docs/superpowers/specs/x.md";
    store.backlogItem.findFirst.mockResolvedValue({ id: "item-row", itemId: "BI-X", body });
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      type: "file", path: "docs/superpowers/specs/x.md", sha: OTHER_BLOB_SHA,
    }) });
    const result = await discoverCanonicalDesignArtifact({ ...args(fetchImpl as typeof fetch),
      ...snapshot().room, backlogBody: body,
      subjectItemId: "BI-X", db: { ...db, ...store,
        platformDevConfig: { findUnique: vi.fn().mockResolvedValue({ upstreamRemoteUrl: "https://github.com/org/repo.git" }) } } as never });
    expect(result).toEqual({ resolved: true, artifact: { path: "docs/superpowers/specs/x.md", providerBlobId: OTHER_BLOB_SHA } });
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining(`/contents/docs/superpowers/specs/x.md?ref=${HEAD_SHA}`), expect.anything());
    await expect(store.backlogItem.findFirst.mock.results[0]?.value).resolves.toMatchObject({ body });
    const readBlob = vi.fn().mockResolvedValue({ ok: true, data: new TextEncoder().encode("amended current bytes"), blobId: OTHER_BLOB_SHA });
    const evidence = await readCurrentDesignArtifact({ ...snapshot(), selection: body }, {
      discoverArtifact: async input => discoverCanonicalDesignArtifact({ ...input, fetchImpl: fetchImpl as typeof fetch,
        db: { ...db, ...store, platformDevConfig: { findUnique: vi.fn().mockResolvedValue({ upstreamRemoteUrl: "https://github.com/org/repo.git" }) } } as never }),
      readBlob,
    });
    expect(evidence).toMatchObject({ state: "verified", digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) });
    expect(evidence).not.toMatchObject({ digest: snapshot().baselineDigest });
    expect(readBlob).toHaveBeenCalledWith(expect.objectContaining({ commitSha: HEAD_SHA,
      path: snapshot().artifactRef.path, expectedBlobId: OTHER_BLOB_SHA }));
  });
  it.each(["missing", "malformed", "fork", "foreign-subject", "foreign-repository", "wrong-branch", "body-race", "unreferenced-path"])(
    "does not disambiguate historical references with a %s binding", async scenario => {
      const { store, baselineRow } = stored();
      const body = "docs/superpowers/specs/ancestor.md docs/superpowers/specs/previous.md docs/superpowers/specs/x.md";
      store.backlogItem.findFirst.mockResolvedValue({ id: "item-row", itemId: "BI-X", body });
      if (scenario === "missing") store.backlogItemActivity.findMany.mockResolvedValue([]);
      if (scenario === "malformed") baselineRow.payload.schemaVersion = 99;
      if (scenario === "fork") store.backlogItemActivity.findMany.mockResolvedValue([baselineRow,
        { ...baselineRow, id: "fork", payload: { ...baselineRow.payload, baselineId: "fork" } }]);
      if (scenario === "foreign-subject") baselineRow.payload.subject.id = "BI-OTHER";
      if (scenario === "foreign-repository") baselineRow.payload.artifactRef.repositoryFullName = "other/repo";
      if (scenario === "wrong-branch") store.workroom.findMany.mockResolvedValue([]);
      if (scenario === "body-race") store.backlogItem.findFirst.mockResolvedValue({ id: "item-row", itemId: "BI-X", body: "changed" });
      if (scenario === "unreferenced-path") baselineRow.payload.artifactRef.path = "docs/superpowers/specs/unrelated.md";
      const fetchImpl = vi.fn();
      const result = await discoverCanonicalDesignArtifact({ ...args(fetchImpl as typeof fetch), ...snapshot().room,
        backlogBody: body, subjectItemId: "BI-X", db: { ...db, ...store,
          platformDevConfig: { findUnique: vi.fn().mockResolvedValue({ upstreamRemoteUrl: "https://github.com/org/repo.git" }) } } as never });
      expect(result).toMatchObject({ resolved: false, code: "ambiguous-canonical-design" });
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  it("attaches the missing-objective parser error without treating other bytes as that failure", async () => {
    const marked = ["**OBJ-1:** Preserve the source.", "", "| ID | Objectives | Criterion |", "| --- | --- | --- |", "| AC-1 | OBJ-1 | Keep all source text. |"].join("\n");
    const readBlob = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: new TextEncoder().encode("design with no markers"), blobId: BLOB_SHA })
      .mockResolvedValueOnce({ ok: true, data: new TextEncoder().encode(marked), blobId: BLOB_SHA });
    const discoverArtifact = vi.fn().mockResolvedValue({ resolved: false, code: "no-canonical-design" });
    const unmarked = await readCurrentDesignArtifact({ ...snapshot(), selection: "Source-only repair with no declared design path" }, { discoverArtifact, readBlob });
    const parsed = await readCurrentDesignArtifact({ ...snapshot(), selection: "Source-only repair with no declared design path" }, { discoverArtifact, readBlob });
    expect(unmarked).toMatchObject({ state: "verified", scopeManifestError: "The artifact has no marked objective statements." });
    expect(parsed).toMatchObject({ state: "verified" });
    expect(parsed).not.toHaveProperty("scopeManifestError");
  });
  it("uses normal canonical discovery before falling back to an unchanged baseline path", async () => {
    const binding = { ...snapshot(), selection: "Source-only repair with no declared design path" };
    const discoverArtifact = vi.fn().mockResolvedValue({ resolved: false, code: "no-canonical-design" });
    const readBlob = vi.fn().mockResolvedValue({ ok: true, data: new TextEncoder().encode("verified bytes"), blobId: BLOB_SHA });
    const result = await readCurrentDesignArtifact(binding, { discoverArtifact, readBlob });
    expect(discoverArtifact).toHaveBeenCalledWith(expect.objectContaining({ backlogBody: binding.selection }));
    expect(readBlob).toHaveBeenCalledWith(expect.objectContaining({ path: binding.artifactRef.path,
      commitSha: HEAD_SHA, expectedBlobId: null }));
    expect(result).toMatchObject({ state: "verified", digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) });
  });
  it.each([false, true])("withholds current verification on a capped comparison (visible design: %s)", async visibleDesign => {
    const files = Array.from({ length: 300 }, (_, index) => ({
      filename: visibleDesign && index === 0 ? "docs/superpowers/specs/visible.md" : `apps/web/lib/file-${index}.ts`,
      sha: BLOB_SHA, status: "modified",
    }));
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse(files));
    const readBlob = vi.fn().mockResolvedValue({ ok: true, data: new TextEncoder().encode("old baseline"), blobId: BLOB_SHA });
    const evidence = await readCurrentDesignArtifact({ ...snapshot(), selection: "No explicit design selection" }, {
      discoverArtifact: async input => discoverCanonicalDesignArtifact({ ...args(fetchImpl as typeof fetch), backlogBody: input.backlogBody }),
      readBlob,
    });
    expect(evidence).toEqual({ state: "unavailable" });
    expect(readBlob).not.toHaveBeenCalled();
  });
  it.each(["ambiguous-canonical-design", "provider-unavailable", "no-canonical-design"])("never substitutes the baseline after unresolved explicit selection (%s)", async code => {
    const readBlob = vi.fn();
    const result = await readCurrentDesignArtifact(snapshot(), {
      discoverArtifact: vi.fn().mockResolvedValue({ resolved: false, code }), readBlob,
    });
    expect(result).toEqual({ state: "unavailable" });
    expect(readBlob).not.toHaveBeenCalled();
  });
  it.each(["missing-artifact", "ambiguous-room", "foreign-baseline", "provider-error"])("keeps %s unavailable through the real snapshot reader", async scenario => {
    const { store, baselineRow } = stored();
    const readCurrentArtifact = vi.fn().mockResolvedValue({ state: "verified", digest: "sha256:new" });
    if (scenario === "missing-artifact") baselineRow.payload.artifactRef = null as never;
    if (scenario === "ambiguous-room") store.workroom.findMany.mockResolvedValue([snapshot().room, snapshot().room]);
    if (scenario === "foreign-baseline") baselineRow.payload.subject.id = "BI-OTHER";
    if (scenario === "provider-error") readCurrentArtifact.mockRejectedValue(new Error("provider unavailable"));
    const prepared = await prepareCurrentDesignObservation({ itemId: "BI-X", db: store as never, ports: { readCurrentArtifact } });
    expect(prepared.evidence).toEqual({ state: "unavailable" });
    expect(await prepared.admissionGuard(store as never)).toEqual({ state: "unavailable" });
  });
});

const db = {
  credentialEntry: { findUnique: vi.fn().mockResolvedValue(null) },
  platformDevConfig: { findUnique: vi.fn().mockResolvedValue({ upstreamRemoteUrl: null }) },
} as unknown as Parameters<typeof discoverCanonicalDesignArtifact>[0]["db"];

function compareResponse(files: unknown) {
  return {
    ok: true,
    json: async () => ({ files }),
  } as unknown as Response;
}

/** BI-46E344FE: a multi-file repair binds the whole compared range, digest included. */
function wholeRange() {
  return { resolved: true, artifact: { kind: "repo-commit-range", ranges: [{ baseSha: BASE_SHA, headSha: HEAD_SHA }],
    digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) } };
}

function args(fetchImpl: typeof fetch) {
  return {
    repositoryFullName: "OpenDigitalProductFactory/opendigitalproductfactory",
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
    db,
    fetchImpl,
  };
}

describe("canonical design artifact discovery", () => {
  it.each([
    [".github/workflows/stuck-auto-merge-alarm.yml"],
    [".github/workflows/ci.yml", "scripts/ci-evidence-plan.test.mjs", "docs/architecture/build-gate-runbook.md"],
    ["apps/web/lib/repair.test.ts"],
  ])("binds a source-only PIR to its unique repair artifact (%j)", async (...paths) => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse(paths.map((filename) => ({ filename, sha: BLOB_SHA, status: "modified" }))));
    const result = await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" });
    expect(result).toEqual({ resolved: true, artifact: { path: paths[0], providerBlobId: BLOB_SHA } });
  });

  it("does not turn a source-only repair into a design approval artifact", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([{ filename: ".github/workflows/ci.yml", sha: BLOB_SHA, status: "modified" }]));
    expect(await discoverCanonicalDesignArtifact(args(fetchImpl as unknown as typeof fetch)))
      .toMatchObject({ resolved: false, code: "no-canonical-design" });
  });

  it("retains a unique changed design as the PIR artifact for a multi-file repair", async () => {
    const path = "docs/superpowers/specs/repair.md";
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([path, "apps/web/lib/a.ts", "apps/web/lib/b.ts"].map((filename) => ({ filename, sha: BLOB_SHA, status: "modified" }))));
    expect(await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" }))
      .toEqual({ resolved: true, artifact: { path, providerBlobId: BLOB_SHA } });
  });

  it("binds several implementation files as the whole range instead of choosing one (BI-46E344FE)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse(["apps/web/lib/a.ts", "apps/web/lib/b.ts"].map((filename) => ({ filename, sha: BLOB_SHA, status: "modified" }))));
    expect(await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" }))
      .toEqual(wholeRange());
  });

  // BI-09399355: a break-fix that bumps the plugin manifests alongside its one
  // code change (#5660) was unroutable — four one-line version bumps counted as
  // competing implementation artifacts.
  const versionBump = (filename: string) => ({
    filename, sha: OTHER_BLOB_SHA, status: "modified",
    patch: '@@ -1,6 +1,6 @@\n {\n   "name": "dpf-platform",\n-  "version": "0.2.5",\n+  "version": "0.2.6",\n   "author": {}',
  });

  it("binds the code change when the other files only bump a manifest version", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([
      versionBump("packages/dpf-skill-pack/.claude-plugin/plugin.json"),
      versionBump("packages/dpf-skill-pack/.codex-plugin/plugin.json"),
      { filename: "packages/dpf-skill-pack/hooks/uncommitted-work-guard.mjs", sha: BLOB_SHA, status: "modified", patch: "@@ -1 +1 @@\n-a\n+b" },
      { filename: "packages/dpf-skill-pack/hooks/uncommitted-work-guard.test.mjs", sha: BLOB_SHA, status: "modified" },
    ]));
    expect(await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" }))
      .toEqual({ resolved: true, artifact: { path: "packages/dpf-skill-pack/hooks/uncommitted-work-guard.mjs", providerBlobId: BLOB_SHA } });
  });

  it.each([
    ["changes more than the version", '@@ -1,3 +1,3 @@\n-  "version": "0.2.5",\n+  "version": "0.2.6",\n-  "hooks": "a"\n+  "hooks": "b"'],
    ["arrives without a patch", undefined],
  ])("keeps a manifest in the reviewed range when it %s", async (_label, patch) => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([
      { filename: "packages/dpf-skill-pack/.claude-plugin/plugin.json", sha: OTHER_BLOB_SHA, status: "modified", ...(patch ? { patch } : {}) },
      { filename: "apps/web/lib/a.ts", sha: BLOB_SHA, status: "modified" },
    ]));
    expect(await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" }))
      .toEqual(wholeRange());
  });

  it("binds a version bump that is the whole repair", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([versionBump("packages/dpf-skill-pack/.claude-plugin/plugin.json")]));
    expect(await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" }))
      .toEqual({ resolved: true, artifact: { path: "packages/dpf-skill-pack/.claude-plugin/plugin.json", providerBlobId: OTHER_BLOB_SHA } });
  });

  it("keeps a deleted implementation file in the reviewed range", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([
      { filename: "apps/web/lib/a.ts", sha: BLOB_SHA, status: "modified" },
      { filename: "apps/web/lib/b.ts", sha: OTHER_BLOB_SHA, status: "removed" },
    ]));
    expect(await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" }))
      .toEqual(wholeRange());
  });

  it("does not infer uniqueness after silently dropping malformed provider entries", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([
      { filename: "apps/web/lib/a.ts", sha: BLOB_SHA, status: "modified" }, null,
    ]));
    expect(await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" }))
      .toMatchObject({ resolved: false, code: "provider-unavailable" });
  });

  it("does not infer unique repair scope from a provider-capped comparison", async () => {
    const files = Array.from({ length: 300 }, (_, index) => ({ filename: index === 0 ? "apps/web/lib/a.ts" : `docs/${index}.md`, sha: BLOB_SHA, status: "modified" }));
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse(files));
    expect(await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" }))
      .toMatchObject({ resolved: false, code: "provider-unavailable" });
  });

  it.each([
    { filename: ".github/workflows/ci.yml", sha: BLOB_SHA, status: "removed" },
    { filename: "../outside.ts", sha: BLOB_SHA, status: "modified" },
    { filename: "apps/web/lib/a.ts", sha: "invalid", status: "modified" },
  ])("refuses absent or invalid repair bytes (%j)", async (file) => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([file]));
    expect(await discoverCanonicalReviewArtifact({ ...args(fetchImpl as unknown as typeof fetch), purpose: "post-implementation-review" }))
      .toMatchObject({ resolved: false, code: "no-repair-artifact" });
  });

  it("reuses the explicitly referenced unchanged design at the immutable head", async () => {
    const path = "docs/superpowers/specs/2026-09-03-coordinated-workrooms-design.md";
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true,
      json: async () => ({ type: "file", path, sha: BLOB_SHA }),
    } as Response);
    const result = await discoverCanonicalDesignArtifact({
      ...args(fetchImpl as unknown as typeof fetch),
      backlogBody: `## Design\n\`${path}\` and Phase D of the existing plan.`,
    });
    expect(result).toEqual({ resolved: true, artifact: { path, providerBlobId: BLOB_SHA } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain(`/contents/${path}?ref=${HEAD_SHA}`);
  });

  it("refuses multiple explicitly referenced designs without selecting a changed file", async () => {
    const fetchImpl = vi.fn();
    const result = await discoverCanonicalDesignArtifact({
      ...args(fetchImpl as unknown as typeof fetch),
      backlogBody: "`docs/superpowers/specs/a.md` and `docs/superpowers/specs/b.md`",
    });
    expect(result).toMatchObject({ resolved: false, code: "ambiguous-canonical-design" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses traversal in an explicit design reference before provider access", async () => {
    const fetchImpl = vi.fn();
    const result = await discoverCanonicalDesignArtifact({
      ...args(fetchImpl as unknown as typeof fetch),
      backlogBody: "`docs/superpowers/specs/../../private.md`",
    });
    expect(result).toMatchObject({ resolved: false, code: "no-canonical-design" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("deduplicates Markdown links and section references to the same design", async () => {
    const path = "docs/superpowers/specs/a.md";
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true,
      json: async () => ({ type: "file", path, sha: BLOB_SHA }),
    } as Response);
    const result = await discoverCanonicalDesignArtifact({
      ...args(fetchImpl as unknown as typeof fetch),
      backlogBody: `[Design](${path}#scope) and \`${path}\``,
    });
    expect(result).toMatchObject({ resolved: true, artifact: { path } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does not replace a missing explicit design with an unrelated changed spec", async () => {
    const cancel = vi.fn();
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 404, body: { cancel } } as unknown as Response);
    const result = await discoverCanonicalDesignArtifact({
      ...args(fetchImpl as unknown as typeof fetch), backlogBody: "`docs/superpowers/specs/missing.md`",
    });
    expect(result).toMatchObject({ resolved: false, code: "provider-unavailable" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    { type: "dir", path: "docs/superpowers/specs/a.md", sha: BLOB_SHA },
    { type: "file", path: "docs/superpowers/specs/other.md", sha: BLOB_SHA },
    { type: "file", path: "docs/superpowers/specs/a.md", sha: "invalid" },
  ])("refuses unverifiable explicit content without falling back to compare (%j)", async (content) => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => content } as Response);
    const result = await discoverCanonicalDesignArtifact({
      ...args(fetchImpl as unknown as typeof fetch), backlogBody: "`docs/superpowers/specs/a.md`",
    });
    expect(result).toMatchObject({ resolved: false, code: "provider-unavailable" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("uses and closes the isolated production transport when no fetch is injected", async () => {
    const frameworkFetch = vi.fn().mockRejectedValue(new Error("framework context unavailable"));
    vi.stubGlobal("fetch", frameworkFetch);
    const isolatedFetch = vi.fn().mockResolvedValue(compareResponse([
      { filename: "docs/superpowers/specs/2026-08-25-a-design.md", sha: BLOB_SHA, status: "added" },
    ]));
    const close = vi.fn().mockResolvedValue(undefined);

    try {
      const result = await discoverCanonicalDesignArtifact({
        repositoryFullName: "OpenDigitalProductFactory/opendigitalproductfactory",
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        db,
        transportFactory: () => ({ fetch: isolatedFetch as unknown as typeof fetch, close }),
      } as never);

      expect(result).toMatchObject({ resolved: true, artifact: { providerBlobId: BLOB_SHA } });
      expect(isolatedFetch).toHaveBeenCalledTimes(1);
      expect(frameworkFetch).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("maps production transport construction failure to provider-unavailable", async () => {
    const result = await discoverCanonicalDesignArtifact({
      repositoryFullName: "OpenDigitalProductFactory/opendigitalproductfactory",
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      db,
      transportFactory: () => {
        throw new Error("dispatcher unavailable");
      },
    });

    expect(result).toMatchObject({ resolved: false, code: "provider-unavailable" });
  });

  it("binds the single spec changed across the branch range, taking the blob id from the provider", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([
      { filename: "apps/web/lib/thing.ts", sha: OTHER_BLOB_SHA, status: "modified" },
      { filename: "docs/superpowers/specs/2026-08-25-a-design.md", sha: BLOB_SHA, status: "added" },
    ]));

    const result = await discoverCanonicalDesignArtifact(args(fetchImpl as unknown as typeof fetch));

    expect(result).toEqual({
      resolved: true,
      artifact: { path: "docs/superpowers/specs/2026-08-25-a-design.md", providerBlobId: BLOB_SHA },
    });
    // The compare RANGE, not the head commit: a design authored across several
    // commits would be invisible to `GET /commits/{sha}`.
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain(`compare/${BASE_SHA}...${HEAD_SHA}`);
  });

  it("reports no canonical design when the branch changed no spec", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([
      { filename: "apps/web/lib/thing.ts", sha: OTHER_BLOB_SHA, status: "modified" },
    ]));

    const result = await discoverCanonicalDesignArtifact(args(fetchImpl as unknown as typeof fetch));

    expect(result).toMatchObject({ resolved: false, code: "no-canonical-design" });
    expect(result.resolved === false && result.nextAction).toContain("docs/superpowers/specs/");
  });

  it("refuses to choose when more than one spec changed, and names the candidates", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([
      { filename: "docs/superpowers/specs/2026-08-25-a-design.md", sha: BLOB_SHA, status: "added" },
      { filename: "docs/superpowers/specs/2026-08-25-b-design.md", sha: OTHER_BLOB_SHA, status: "added" },
    ]));

    const result = await discoverCanonicalDesignArtifact(args(fetchImpl as unknown as typeof fetch));

    expect(result).toMatchObject({ resolved: false, code: "ambiguous-canonical-design" });
    expect(result.resolved === false && result.nextAction).toContain("2026-08-25-b-design.md");
  });

  it("ignores a spec the branch deleted", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(compareResponse([
      { filename: "docs/superpowers/specs/2026-08-25-a-design.md", sha: BLOB_SHA, status: "added" },
      { filename: "docs/superpowers/specs/2026-01-01-old-design.md", sha: OTHER_BLOB_SHA, status: "removed" },
    ]));

    const result = await discoverCanonicalDesignArtifact(args(fetchImpl as unknown as typeof fetch));

    expect(result).toMatchObject({ resolved: true, artifact: { providerBlobId: BLOB_SHA } });
  });

  it.each(["baseSha", "headSha"] as const)("names %s and supplies both identity fields in adoption repair", async (field) => {
    const fetchImpl = vi.fn();

    const result = await discoverCanonicalDesignArtifact({
      ...args(fetchImpl as unknown as typeof fetch),
      [field]: "",
    });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result).toMatchObject({ resolved: false, code: "provider-unavailable" });
    expect(result.resolved === false && result.nextAction).toContain("adopt_worktree");
    expect(result.resolved === false && result.nextAction).toContain(field);
    expect(result.resolved === false && result.nextAction).toContain("adopt_worktree(headBranch, baseSha, headSha)");
  });

  it("reports provider unavailability rather than guessing when the compare fails", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      body: { cancel },
    } as unknown as Response);

    const result = await discoverCanonicalDesignArtifact(args(fetchImpl as unknown as typeof fetch));

    expect(result).toMatchObject({ resolved: false, code: "provider-unavailable" });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
