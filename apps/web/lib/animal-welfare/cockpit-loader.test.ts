import { describe, expect, it, vi } from "vitest";

import {
  observeRescueSource,
  loadRescueQueue,
  rescueDayWindow,
  resolveRescueOrganizationScope,
  type RescueScopeDb,
  type RescueQueueDb,
} from "./cockpit-loader";

function scopeDb(input: {
  activeOrganizationId?: string | null;
  organizations?: Array<{ id: string }>;
  configs?: Record<string, {
    organizationId: string;
    timezone: string;
    archetype: { archetypeId: string };
  }>;
}): RescueScopeDb {
  return {
    platformSetupProgress: {
      findUnique: vi.fn(async () => ({
        organizationId: input.activeOrganizationId ?? null,
      })),
    },
    organization: {
      findMany: vi.fn(async () => input.organizations ?? []),
    },
    storefrontConfig: {
      findUnique: vi.fn(async (args: unknown) => {
        const organizationId = (args as { where: { organizationId: string } }).where.organizationId;
        return input.configs?.[organizationId] ?? null;
      }),
    },
  };
}

describe("Pet Rescue organization scope", () => {
  it("uses the signed-in user's active organization when it is Pet Rescue", async () => {
    const db = scopeDb({
      activeOrganizationId: "org-active",
      configs: {
        "org-active": {
          organizationId: "org-active",
          timezone: "America/Chicago",
          archetype: { archetypeId: "pet-rescue" },
        },
      },
    });

    await expect(resolveRescueOrganizationScope("user-1", db)).resolves.toEqual({
      organizationId: "org-active",
      timeZone: "America/Chicago",
    });
  });

  it("uses the storefront timezone for the care-due calendar day", () => {
    const window = rescueDayWindow(
      new Date("2026-09-04T04:30:00.000Z"),
      "America/Chicago",
    );

    expect(window.start.toISOString()).toBe("2026-09-03T05:00:00.000Z");
    expect(window.end.toISOString()).toBe("2026-09-04T05:00:00.000Z");
  });

  it("fails closed when an unmapped user has two organizations and only the later one is Pet Rescue", async () => {
    const db = scopeDb({
      organizations: [{ id: "org-canonical" }, { id: "org-later" }],
      configs: {
        "org-later": {
          organizationId: "org-later",
          timezone: "UTC",
          archetype: { archetypeId: "pet-rescue" },
        },
      },
    });

    await expect(resolveRescueOrganizationScope("user-unmapped", db)).resolves.toBeNull();
    expect(db.storefrontConfig.findUnique).not.toHaveBeenCalled();
  });

  it("does not cross into a later Pet Rescue organization when the active organization uses another archetype", async () => {
    const db = scopeDb({
      activeOrganizationId: "org-active",
      organizations: [{ id: "org-active" }, { id: "org-later" }],
      configs: {
        "org-active": {
          organizationId: "org-active",
          timezone: "America/New_York",
          archetype: { archetypeId: "restaurant" },
        },
        "org-later": {
          organizationId: "org-later",
          timezone: "America/Los_Angeles",
          archetype: { archetypeId: "pet-rescue" },
        },
      },
    });

    await expect(resolveRescueOrganizationScope("user-1", db)).resolves.toBeNull();
    expect(db.storefrontConfig.findUnique).toHaveBeenCalledTimes(1);
  });

  it("does not expose database errors through source status", async () => {
    const result = await observeRescueSource({
      load: async () => { throw new Error("postgres://secret-host/private-table"); },
      isEmpty: () => false,
      unavailableReason: "Animal records could not be read.",
      asOf: "2026-09-04T12:00:00.000Z",
    });

    expect(result).toEqual({
      state: "unavailable",
      data: null,
      reason: "Animal records could not be read.",
      asOf: "2026-09-04T12:00:00.000Z",
    });
    expect(result.reason).not.toContain("secret-host");
  });

  it("bounds and organization-scopes missed-care drill-in rows", async () => {
    const findMany = vi.fn(async () => []);
    const db = { workEngagement: { findMany } } as unknown as RescueQueueDb;
    const now = new Date("2026-09-04T12:00:00.000Z");

    await loadRescueQueue("org-active", "care", "missed", now, db);

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 25,
      where: expect.objectContaining({
        organizationId: "org-active",
        subjectKindSlug: "animal-profile",
        dueAt: { lt: now },
      }),
    }));
  });
});

describe("staff readiness handoff", () => {
  const now = new Date("2026-09-04T12:00:00.000Z");
  const event = {
    occurredAt: new Date("2026-09-03T19:40:00.000Z"),
    actorPrincipalRef: "actor-1",
    reason: "Readiness verified: vaccination, housing",
  };

  function fixture() {
    const findMany = vi.fn(async () => [
      { id: "animal-1", animalRef: "AN-1", name: "Fern", species: "dog", lifecycleStatus: "in_care", updatedAt: now, custodyEvents: [event] },
      { id: "animal-2", animalRef: "AN-2", name: "Moss", species: "cat", lifecycleStatus: "placement_ready", updatedAt: now, custodyEvents: [] },
      { id: "animal-3", animalRef: "AN-3", name: "Clover", species: "cat", lifecycleStatus: "in_care", updatedAt: now, custodyEvents: [] },
      { id: "animal-4", animalRef: "AN-4", name: "Ivy", species: "dog", lifecycleStatus: "placement_ready", updatedAt: now, custodyEvents: [
        { ...event, actorPrincipalRef: "missing-actor", reason: "Readiness verified: housing, private medical note" },
      ] },
    ]);
    const principals = vi.fn(async () => [{ id: "actor-1", displayName: "Jordan Reed" }]);
    return { db: { animalProfile: { findMany }, principal: { findMany: principals } } as unknown as RescueQueueDb, findMany, principals };
  }

  it("projects only the latest organization-scoped decision and safe display values", async () => {
    const { db, findMany, principals } = fixture();
    const queue = await loadRescueQueue("org-active", "animals", "all", now, db, { canViewReadiness: true });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: "org-active" }),
      select: expect.objectContaining({
        custodyEvents: expect.objectContaining({
          where: expect.objectContaining({ organizationId: "org-active", kind: "stage_transition", toStage: "placement_ready" }),
          orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
          take: 1,
          select: { occurredAt: true, actorPrincipalRef: true, reason: true },
        }),
      }),
    }));
    expect(principals).toHaveBeenCalledWith({
      where: { id: { in: ["actor-1", "missing-actor"] } },
      select: { id: true, displayName: true },
    });
    expect(queue.rows.map((row) => row.readinessDecision)).toEqual([
      { state: "recorded", verifiedAt: event.occurredAt.toISOString(), verifierName: "Jordan Reed", checkKeys: ["vaccination", "housing"] },
      { state: "not-recorded" },
      undefined,
      { state: "recorded", verifiedAt: event.occurredAt.toISOString(), verifierName: null, checkKeys: null },
    ]);
    expect(queue.rows[0]?.status).toBe("in_care");
    expect(JSON.stringify(queue)).not.toMatch(/actor-1|missing-actor|private medical note|Readiness verified:/);
  });

  it("neither reads nor exposes readiness history without authorization", async () => {
    const { db, findMany, principals } = fixture();
    const queue = await loadRescueQueue("org-active", "animals", "all", now, db);
    expect(findMany).not.toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ custodyEvents: expect.anything() }) }));
    expect(principals).not.toHaveBeenCalled();
    expect(queue.rows.every((row) => !("readinessDecision" in row))).toBe(true);
  });
});
