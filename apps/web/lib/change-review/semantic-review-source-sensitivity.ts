// Semantic review routing sensitivity comes from the reviewed Workroom
// (BI-9F620FE1, DI-AF686F829ADE).
//
// Founder direction, 2026-11-05: "The workroom dictates the type of work." and
// "Dev work is 100% public." The room's own sensitivity is already resolved
// by resolveRoomSensitivityCeiling: a declared boundary ceiling, otherwise the
// backlog item's effective sensitivity, where platform work reads public
// (DI-5E19848444FC), otherwise the fail-closed `internal`.
//
// A public room is trusted public-source provenance only when the room's own
// repository is public on GitHub: scanning code cannot establish visibility
// (#6196), and a platform room on a private fork is not public source. Then
// the review routes as "development" (code clearance), exactly as Build
// Studio's code turns do. Any other ceiling passes through; anything unproven
// is `internal`. Payload screening still runs on every review, so a secret,
// personal record or financial identifier outside an attested public span is
// screened and must fit the room boundary before dispatch.

import type { RepositoryVisibility } from "@/lib/forge/managed-repository-access";
import type { InferencePayloadSensitivity, SourceCodeProvenance } from "@/lib/inference/data-screening/types";
import type { RehydrationRouteBinding } from "@/lib/govern/data/rehydration-token-vault";
import { workroomProjectionBinding, type ProjectionRoomRecord } from "@/lib/inference/server-bound-projection";

export type SemanticReviewRouteSensitivity = "development" | "internal" | "confidential" | "restricted";

/** Map a room's sensitivity ceiling and repository visibility to the sensitivity a review declares. */
export function semanticReviewRouteSensitivity(
  roomCeiling: string | null | undefined,
  repositoryVisibility: RepositoryVisibility,
): SemanticReviewRouteSensitivity {
  switch (roomCeiling) {
    case "public": return repositoryVisibility === "public" ? "development" : "internal";
    case "confidential":
    case "restricted": return roomCeiling;
    default: return "internal";
  }
}

type RoomRow = { scopeClaims: unknown; backlogItemId: string | null; repositoryFullName: string | null } & ProjectionRoomRecord;
export type SemanticReviewRoomDeps = {
  readRoom?: (capsuleId: string) => Promise<RoomRow | null>;
  ceiling?: (room: RoomRow) => Promise<string>;
  visibility?: (repositoryFullName: string | null) => Promise<RepositoryVisibility>;
  /** The tree of a commit the public forge serves to anyone, or null. */
  servedTree?: (repositoryFullName: string, sha: string) => Promise<string | null>;
};

/**
 * A reviewed diff the server read from its own source for exact base and head
 * commits (BI-FC2AF393). It becomes published text only when the public forge
 * serves both commits with these trees (BI-3D5AC133).
 */
export type ServerReadReviewArtifact = {
  artifact: string;
  baseSha: string;
  headSha: string;
  baseTreeHash: string;
  headTreeHash: string;
};

/**
 * How a review routes: the sensitivity it declares, plus the reviewed room's
 * repository record when one was read (BI-FC94F754). The payload screen uses
 * that record to classify the diff by its repository instead of treating any
 * code as confidential.
 */
export type SemanticReviewRoute = {
  sensitivity: SemanticReviewRouteSensitivity;
  workroomPayloadCeiling: InferencePayloadSensitivity;
  sourceCodeProvenance?: SourceCodeProvenance;
  /**
   * Server-derived binding that lets the screen tokenize protected values in
   * the review request (BI-D95E97B1). Present only for a readable, unarchived,
   * owned room with a public ceiling; never derived from request text.
   */
  projection?: RehydrationRouteBinding;
};

/** Internal review scaffolding is allowed even in a public room, but private evidence cannot promote its review. */
export const INTERNAL_SEMANTIC_REVIEW_ROUTE: SemanticReviewRoute = {
  sensitivity: "internal", workroomPayloadCeiling: "internal",
};

/** The reviewed room's route; anything unreadable is internal with no provenance. */
export async function resolveSemanticReviewRoute(
  capsuleId: string | undefined,
  deps: SemanticReviewRoomDeps = {},
  serverRead?: ServerReadReviewArtifact,
): Promise<SemanticReviewRoute> {
  if (!capsuleId) return INTERNAL_SEMANTIC_REVIEW_ROUTE;
  try {
    const room = await (deps.readRoom ?? readRoom)(capsuleId);
    if (!room) return INTERNAL_SEMANTIC_REVIEW_ROUTE;
    const ceiling = await (deps.ceiling ?? roomCeiling)(room);
    // Visibility is asked only for a public room; it never lowers any other ceiling.
    if (ceiling === "confidential" || ceiling === "restricted") {
      return { sensitivity: ceiling, workroomPayloadCeiling: ceiling };
    }
    if (ceiling !== "public") return INTERNAL_SEMANTIC_REVIEW_ROUTE;
    // A room that names no repository has no visibility to prove.
    const repository = room.repositoryFullName?.trim();
    if (!repository) return INTERNAL_SEMANTIC_REVIEW_ROUTE;
    const metadataVisibility = await (deps.visibility ?? repositoryVisibility)(repository).catch(() => "unknown" as const);
    const published = metadataVisibility !== "private" && serverRead
      && await forgeServesReviewedTrees(repository, serverRead, deps.servedTree ?? publicCommitTree);
    // Anonymous exact-tree proof establishes public content even when the
    // credentialed visibility lookup is unavailable. A private room or a
    // repository explicitly reported private never takes this branch.
    const visibility = published ? "public" : metadataVisibility;
    const projection = workroomProjectionBinding({ ...room, capsuleId: room.capsuleId ?? capsuleId });
    return {
      sensitivity: semanticReviewRouteSensitivity(ceiling, visibility),
      workroomPayloadCeiling: "internal",
      sourceCodeProvenance: { repository, visibility, ...(published ? { publishedText: [serverRead.artifact] } : {}) },
      ...(projection ? { projection } : {}),
    };
  } catch {
    return INTERNAL_SEMANTIC_REVIEW_ROUTE;
  }
}

/**
 * Is the reviewed diff already published (BI-3D5AC133)? Only when the public
 * forge, read without credentials, serves both its base and head commits with
 * the reviewed trees: then every line of the diff is fetchable by anyone, and
 * sending it to a reviewer discloses nothing new. Any failure is "no".
 */
async function forgeServesReviewedTrees(
  repository: string,
  serverRead: ServerReadReviewArtifact,
  servedTree: (repositoryFullName: string, sha: string) => Promise<string | null>,
): Promise<boolean> {
  try {
    const [baseTree, headTree] = await Promise.all([
      servedTree(repository, serverRead.baseSha), servedTree(repository, serverRead.headSha),
    ]);
    return baseTree === serverRead.baseTreeHash && headTree === serverRead.headTreeHash;
  } catch {
    return false;
  }
}

const COMMIT_SHA = /^[a-f0-9]{40}$/;
type CommitFetch = (url: string, init: { headers: Record<string, string> }) =>
  Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * The tree of `sha` as the public forge serves it to an anonymous reader, or
 * null. Deliberately unauthenticated: a credentialed read would also succeed
 * for a private repository, and only what anyone can fetch is published.
 */
export async function publicCommitTree(
  repositoryFullName: string,
  sha: string,
  fetchImpl: CommitFetch = fetch as unknown as CommitFetch,
): Promise<string | null> {
  const { parseManagedRepositoryInput } = await import("@/lib/forge/managed-repository-access");
  const repository = parseManagedRepositoryInput(repositoryFullName);
  if (!repository || !COMMIT_SHA.test(sha)) return null;
  try {
    const response = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/git/commits/${sha}`,
      { headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } },
    );
    if (!response.ok) return null;
    const tree = (await response.json() as { tree?: { sha?: unknown } } | null)?.tree?.sha;
    return typeof tree === "string" && COMMIT_SHA.test(tree) ? tree : null;
  } catch {
    return null;
  }
}

/** The reviewed room's routing sensitivity; anything unreadable is `internal`. */
export async function resolveSemanticReviewRoomSensitivity(
  capsuleId: string | undefined,
  deps: SemanticReviewRoomDeps = {},
): Promise<SemanticReviewRouteSensitivity> {
  return (await resolveSemanticReviewRoute(capsuleId, deps)).sensitivity;
}

/** A public answer is reused this long; anything else is asked again next time. */
export const REPOSITORY_VISIBILITY_TTL_MS = 5 * 60 * 1000;
const publicRepositories = new Map<string, number>();

export function resetSemanticReviewVisibilityCache(): void {
  publicRepositories.clear();
}

export async function repositoryVisibility(
  repositoryFullName: string | null,
  read?: (repo: { owner: string; repo: string }) => Promise<RepositoryVisibility>,
  now: () => number = Date.now,
): Promise<RepositoryVisibility> {
  const { parseManagedRepositoryInput, readRepositoryVisibility } = await import("@/lib/forge/managed-repository-access");
  const repository = parseManagedRepositoryInput(repositoryFullName);
  if (!repository) return "unknown";
  const cachedAt = publicRepositories.get(repository.fullName);
  if (cachedAt !== undefined && now() - cachedAt < REPOSITORY_VISIBILITY_TTL_MS) return "public";
  const visibility = await (read ?? readRepositoryVisibility)(repository);
  // Only a public answer is cached: a failed or rate-limited read is never trusted.
  if (visibility === "public") publicRepositories.set(repository.fullName, now());
  else publicRepositories.delete(repository.fullName);
  return visibility;
}

// Imported lazily so importing the dispatcher does not construct the database client.
async function readRoom(capsuleId: string): Promise<RoomRow | null> {
  const { prisma } = await import("@dpf/db");
  return prisma.workroom.findUnique({ where: { capsuleId }, select: { scopeClaims: true, backlogItemId: true, repositoryFullName: true,
    capsuleId: true, archivedAt: true, requestedByPrincipalId: true, createdByPrincipalId: true } });
}

async function roomCeiling(room: RoomRow): Promise<string> {
  const { resolveRoomSensitivityCeiling } = await import("@/lib/work-management/room-sensitivity-ceiling.server");
  return resolveRoomSensitivityCeiling(room);
}
