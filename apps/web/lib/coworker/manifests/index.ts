// Pseudo-User Contract (spec §6.1) — registry of all ScreenManifests in
// the platform. Pages that want their surface to be coworker-drivable
// import + re-export their manifest here. The CI lint
// (`screen-manifest.test.ts`) iterates ALL_MANIFESTS to enforce the
// invariants.
//
// BI-D9487754 / EP-COWORKER-INTERACTIVITY.

import { matchesRoute } from "../screen-manifest-registry";
import type { ScreenManifest } from "../screen-manifest-types";

import { getWorkCaseAction } from "@/lib/work-management/action-registry";
import { PERSON_WAIT_ACTIONS, PERSON_WAIT_SCREEN } from "@/lib/work-management/person-wait";

export const ALL_MANIFESTS: ScreenManifest[] = [{
  surfaceId: PERSON_WAIT_SCREEN,
  routePattern: "/workspace/cases/:caseKey",
  label: "Workroom",
  selections: [], navigations: [], panels: [], forms: [],
  domainActions: PERSON_WAIT_ACTIONS.map(actionId => ({
    actionId,
    tool: "screen_dispatch_action",
    label: getWorkCaseAction(actionId)!.displayLabel,
    invoke: async () => { throw new Error("Workroom person waits require approved screen dispatch."); },
  })),
  destructiveActions: [...PERSON_WAIT_ACTIONS],
}];

/** Server-side resolution: find the manifest whose routePattern matches
 *  the given actualRoute. Reuses the registry's matchesRoute so the
 *  client runtime and server dispatch path can never disagree about
 *  which manifest is active.
 *
 *  Returns undefined when no manifest matches. Used by the
 *  screen_dispatch_action handler (BI-0F9C291C part 4) to resolve an
 *  envelope's manifestActionId back to the underlying MCP tool. */
export function findManifestForRoute(actualRoute: string): ScreenManifest | undefined {
  for (const m of ALL_MANIFESTS) {
    if (matchesRoute(actualRoute, m.routePattern)) return m;
  }
  return undefined;
}
