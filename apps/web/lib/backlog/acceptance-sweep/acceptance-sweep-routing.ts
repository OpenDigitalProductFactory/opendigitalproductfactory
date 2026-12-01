import type { AcceptanceSweepPageItem } from "./acceptance-sweep-page";
import type { OwedAcceptance } from "./owed-acceptance";
import type { RouteOutcome } from "./route-aged-item";

// The routing step of one acceptance sweep run (BI-C1781121, design §3.3 step 4
// and §3.4): which page items are candidates, and how their outcomes read in
// the run summary. The rooms themselves are route-aged-item.ts.
//
// Composition with closing (BI-45D3BBF4): an item whose completion verdict is
// already `allowed` is closable. Nothing is owed on it, so there is nothing for
// a coworker to verify; under the operator pre-authorisation the close step
// settles it, and without one the summary reports it closable. Either way it
// is never a routing candidate, so no item gets both a closure and a room.

/** One aged, evaluated, non-closable page item the run may route. */
export type AgedSweepCandidate = {
  item: AcceptanceSweepPageItem;
  ageDays: number;
  projection: OwedAcceptance;
};

export type AcceptanceSweepRouting = {
  enabled: boolean;
  /** Steward rooms this run may create; existing rooms do not count against it. */
  routeLimit: number;
  /** Aged, evaluated, not closable: the items routing considered. */
  candidates: number;
  routed: number;
  alreadyRouted: number;
  routedUnresolved: number;
  unroutable: number;
  /** Aged and routable, but past this run's route limit: a later run takes them. */
  deferred: number;
  unroutableByReason: Record<string, number>;
  /**
   * BI-099A0BA3: objective-mapping packets the run issued to steward rooms
   * (issue-objective-mapping-packet.ts), so the room's own coworker records
   * the mapping. `current` rooms already held this packet.
   */
  objectiveMapping: {
    issued: number;
    current: number;
    /** A packet withdrawn because its coworker delivered the item (security review M1). */
    withdrawn: number;
    /** Rooms still pinned to acceptance-verification 1.0.0, whose stage cannot write the mapping until rebound. */
    shapeOutdated: number;
    noLiveRoom: number;
    notIssuable: number;
    failed: number;
  };
  rooms: Array<Pick<RouteOutcome, "itemId" | "outcome" | "capsuleId" | "ownerAgentId" | "ageDays" | "reason" | "objectiveMapping">>;
  /** Set when the routing step itself failed; the rest of the run still recorded. */
  error: string | null;
};

export function emptyRouting(enabled: boolean, routeLimit: number): AcceptanceSweepRouting {
  return {
    enabled,
    routeLimit: enabled ? Math.max(0, routeLimit) : 0,
    candidates: 0,
    routed: 0,
    alreadyRouted: 0,
    routedUnresolved: 0,
    unroutable: 0,
    deferred: 0,
    unroutableByReason: {},
    objectiveMapping: { issued: 0, current: 0, withdrawn: 0, shapeOutdated: 0, noLiveRoom: 0, notIssuable: 0, failed: 0 },
    rooms: [],
    error: null,
  };
}

/** A page item routing considers: aged by the run's threshold, evaluated, and not closable. */
export function isRoutingCandidate(ageDays: number | undefined, agedDays: number, projection: OwedAcceptance): ageDays is number {
  return ageDays !== undefined && ageDays >= agedDays && !projection.closable;
}

/**
 * BI-1D5FCEBE (WWMD DI-29DB4468BA05): days before a failure-held item routes.
 * Its newest same-kind evidence is a recorded failure, which only a fresh
 * passing check clears, and the projection names the coworker that records
 * it, so the aged wait adds nothing. One day lets the nightly deploy ship the
 * fix before the check runs on the live install.
 */
export const FAILED_CHECK_ROUTE_DAYS = 1;

const EXECUTION_CHECK_CODES: readonly string[] = ["DELIVERY_EVIDENCE_REQUIRED", "ACCEPTANCE_EVIDENCE_REQUIRED"];

/** The owner owes a fresh check for a delivery-coordinator requirement whose newest evidence failed. */
export function ownsFailedCheck(projection: OwedAcceptance): boolean {
  const owned = new Set<string>(projection.owner?.codes ?? []);
  return projection.owed.some((entry) => entry.state === "fail" && entry.accountableRole === "delivery-coordinator"
    && EXECUTION_CHECK_CODES.includes(entry.code) && owned.has(entry.code));
}

const COUNTER = {
  routed: "routed",
  rebound: "routed",
  "already-routed": "alreadyRouted",
  "routed-unresolved": "routedUnresolved",
  unroutable: "unroutable",
  deferred: "deferred",
} as const;

const PACKET_COUNTER = {
  issued: "issued",
  current: "current",
  withdrawn: "withdrawn",
  "shape-outdated": "shapeOutdated",
  "no-live-room": "noLiveRoom",
  "not-issuable": "notIssuable",
  failed: "failed",
} as const;

export function foldRouteOutcomes(routing: AcceptanceSweepRouting, outcomes: readonly RouteOutcome[]): void {
  for (const outcome of outcomes) {
    routing[COUNTER[outcome.outcome]] += 1;
    if (outcome.objectiveMapping) routing.objectiveMapping[PACKET_COUNTER[outcome.objectiveMapping]] += 1;
    if (outcome.outcome === "unroutable" && outcome.reason) {
      for (const reason of outcome.reason.split(",").map((part) => part.trim()).filter(Boolean)) {
        routing.unroutableByReason[reason] = (routing.unroutableByReason[reason] ?? 0) + 1;
      }
    }
    routing.rooms.push({
      itemId: outcome.itemId,
      outcome: outcome.outcome,
      capsuleId: outcome.capsuleId,
      ownerAgentId: outcome.ownerAgentId,
      ageDays: outcome.ageDays,
      reason: outcome.reason,
      objectiveMapping: outcome.objectiveMapping ?? null,
    });
  }
}

export function routingHeadline(routing: AcceptanceSweepRouting): string {
  if (!routing.enabled) return "routing off";
  if (routing.error) return `routing failed (${routing.error.slice(0, 80)})`;
  return `routing: ${routing.routed} routed, ${routing.alreadyRouted} already routed, `
    + `${routing.routedUnresolved} routed-unresolved, ${routing.unroutable} unroutable, `
    + `${routing.deferred} deferred past the limit of ${routing.routeLimit}, `
    + `${routing.objectiveMapping.issued} objective-mapping packet${routing.objectiveMapping.issued === 1 ? "" : "s"} issued`;
}
