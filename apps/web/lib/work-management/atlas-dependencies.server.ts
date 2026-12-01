import type { WorkCaseBlockingActorKind } from "./case-types";
import type { RoomWorkforceDb } from "./room-workforce.server";

const EDGE_LIMIT = 4_000;
const ROW_LINK_LIMIT = 8;
const TERMINAL = ["complete", "abandoned", "archived", "superseded"];
const ACTIVE = { archivedAt: null, status: { notIn: TERMINAL } };

export type AtlasBlocker = {
  capsuleId: string;
  holdKind: WorkCaseBlockingActorKind;
  resolverRef: string;
  wakeCondition: string;
};

export type AtlasRoomDependencies = {
  blockedBy: AtlasBlocker[];
  activeRoots: string[];
  dependencyCycle: boolean;
  dependencyLinksTruncated?: true;
};

type DependencyRow = {
  relation: "depends_on" | "blocks";
  fromWorkroom: { capsuleId: string };
  toWorkroom: { capsuleId: string };
  holdKind: WorkCaseBlockingActorKind;
  resolverRef: string;
  wakeCondition: string;
};

/** Covers the installation, so a filtered portfolio can still resolve a shared cross-portfolio root. */
export async function loadAtlasDependencies(db: Pick<RoomWorkforceDb, "workroomRelation">, ownerScope?: Record<string, unknown>) {
  const byRoom = new Map<string, AtlasRoomDependencies>();
  const unavailable = { complete: false, byRoom, countActiveRoots: () => null };
  if (!db.workroomRelation) return unavailable;
  const endpoints = { ...ownerScope, ...ACTIVE };
  const rows = await db.workroomRelation.findMany({
    where: {
      relation: { in: ["depends_on", "blocks"] },
      holdKind: { not: null }, resolverRef: { not: null }, wakeCondition: { not: null },
      fromWorkroom: endpoints, toWorkroom: endpoints,
    },
    select: {
      relation: true,
      fromWorkroom: { select: { capsuleId: true } }, toWorkroom: { select: { capsuleId: true } },
      holdKind: true, resolverRef: true, wakeCondition: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: EDGE_LIMIT + 1,
  }).catch(() => null);
  // A partial traversal can turn a missing edge into a false root or hide a
  // cycle. Don't park work on the strength of a partial read.
  if (!rows || rows.length > EDGE_LIMIT) return unavailable;
  const outgoing = new Map<string, Map<string, AtlasBlocker>>();
  const incoming = new Map<string, Set<string>>();
  for (const row of rows as unknown as DependencyRow[]) {
    const [dependent, blocker] = row.relation === "blocks"
      ? [row.toWorkroom.capsuleId, row.fromWorkroom.capsuleId]
      : [row.fromWorkroom.capsuleId, row.toWorkroom.capsuleId];
    const edges = outgoing.get(dependent) ?? new Map<string, AtlasBlocker>();
    // Inverse encodings of the same endpoint pair are one blocker. Rows
    // arrive newest first, with an id tie break for metadata conflicts.
    if (!edges.has(blocker)) edges.set(blocker, { capsuleId: blocker, holdKind: row.holdKind, resolverRef: row.resolverRef, wakeCondition: row.wakeCondition });
    outgoing.set(dependent, edges);
    const dependents = incoming.get(blocker) ?? new Set<string>();
    dependents.add(dependent);
    incoming.set(blocker, dependents);
  }

  // Resolve from leaves back toward dependents. A node left over has a
  // reachable cycle, including upstream rooms that aren't in the cycle.
  const remaining = new Map([...outgoing].map(([id, edges]) => [id, edges.size]));
  const truncatedRoots = new Set<string>();
  const queue = [...incoming.keys()].filter(id => !outgoing.has(id));
  const roots = new Map(queue.map(id => [id, new Set([id])]));
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const leafward = queue[cursor]!;
    for (const dependent of incoming.get(leafward) ?? []) {
      const next = remaining.get(dependent)! - 1;
      remaining.set(dependent, next);
      const leaves = roots.get(dependent) ?? new Set<string>();
      if (truncatedRoots.has(leafward)) truncatedRoots.add(dependent);
      for (const root of roots.get(leafward)!) {
        if (leaves.has(root)) continue;
        if (leaves.size === ROW_LINK_LIMIT) { truncatedRoots.add(dependent); break; }
        leaves.add(root);
      }
      roots.set(dependent, leaves);
      if (next === 0) queue.push(dependent);
    }
  }

  for (const [id, edges] of outgoing) {
    const dependencyCycle = remaining.get(id) !== 0;
    byRoom.set(id, {
      blockedBy: [...edges.values()].sort((a, b) => a.capsuleId.localeCompare(b.capsuleId)).slice(0, ROW_LINK_LIMIT),
      activeRoots: dependencyCycle ? [] : [...roots.get(id)!].sort(),
      dependencyCycle,
      ...(edges.size > ROW_LINK_LIMIT || truncatedRoots.has(id) ? { dependencyLinksTruncated: true } : {}),
    });
  }
  return {
    complete: true,
    byRoom,
    // Count from the full graph, not the per-row response budget. A root
    // reached from several visible dependents is visited and counted once.
    countActiveRoots(ids: readonly string[]) {
      const pending = ids.filter(id => byRoom.has(id) && !byRoom.get(id)!.dependencyCycle);
      const seen = new Set<string>();
      let count = 0;
      while (pending.length) {
        const id = pending.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const blockers = outgoing.get(id);
        if (blockers) pending.push(...blockers.keys());
        else count++;
      }
      return count;
    },
  };
}
