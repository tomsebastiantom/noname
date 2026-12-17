import type { Spec } from "@json-render/core";
import {
  adminPanelSpecForRender,
  getAdminManifestState,
  resolveAdminRoute,
} from "./admin-manifest";
import { isAdminCandidatePath } from "../platform-routes";

const panelCache = new Map<string, Spec>();
let generation = 0;

/** Named after the manifest panel id (the old "template" argument was a static layout key). */
export function getCachedAdminPanel(panelId: string): Spec | undefined {
  return panelCache.get(panelId);
}

export function setCachedAdminPanel(panelId: string, spec: Spec): void {
  panelCache.set(panelId, spec);
}

export function clearAdminPanelCache(): void {
  generation += 1;
  panelCache.clear();
}

/**
 * Prefetch a manifest panel spec on sidebar hover. The manifest already holds the panel
 * definition, so this is a local lookup — no per-template edge schema request and no static
 * route table. A failure here never blocks the click; navigation loads/report errors explicitly.
 */
export function prefetchAdminPanel(_storeSlug: string, href: string): void {
  const path = href.split("?")[0]?.split("#")[0]?.trim();
  if (!path || !isAdminCandidatePath(path)) return;
  const manifest = getAdminManifestState().manifest;
  if (!manifest) return;
  try {
    const match = resolveAdminRoute(manifest, path);
    if (panelCache.has(match.panel.id)) return;
    const spec = adminPanelSpecForRender(match.panel, {
      route: match.route,
      grantedPermissions: manifest.permissions ?? [],
    });
    const requestedGeneration = generation;
    if (requestedGeneration === generation) panelCache.set(match.panel.id, spec);
  } catch {
    // Unresolvable hover targets are reported by the actual navigation; prefetch stays silent.
  }
}
