import type { WriteAudit } from "@noname/auth";
import type {
  AdminPanelDraft,
  AdminRouteDraft,
  AdminRouteDto,
} from "@noname/contracts";
import type { PlatformAdminService } from "../../../../server/src/domains/platform-admin/index";
import {
  ADMIN_PANEL_SEEDS,
  ADMIN_ROUTE_SEEDS,
  type AdminPanelSeed,
  type AdminRouteSeed,
} from "./admin-registry-seed-data";

export interface AdminRegistrySeedSummary {
  panels: { created: number; updated: number; published: number; unchanged: number };
  routes: { created: number; updated: number; published: number; unchanged: number };
}

export interface AdminRegistrySeedOptions {
  actor?: WriteAudit;
  log?: (line: string) => void;
}

const SEED_ACTOR: WriteAudit = { actorType: "service", actorId: "seed:admin-registry" };
const PAGE_LIMIT = 200;

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function panelDraft(seed: AdminPanelSeed): AdminPanelDraft {
  return {
    title: seed.title,
    description: seed.description,
    renderMode: seed.renderMode,
    ...(seed.renderMode === "spec" ? { spec: seed.spec } : { panelKey: seed.panelKey }),
    contentRefs: seed.contentRefs,
  };
}

function routeDraft(seed: AdminRouteSeed, panelRef: string): AdminRouteDraft {
  return {
    path: seed.path,
    panelRef,
    title: seed.title,
    section: seed.section,
    order: seed.order,
    icon: seed.icon,
    surface: seed.surface,
    requiredPermissions: seed.requiredPermissions,
    ...(seed.requiredAnyPermissions ? { requiredAnyPermissions: seed.requiredAnyPermissions } : {}),
    nav: seed.nav,
  };
}

function expectedPanelData(seed: AdminPanelSeed): Record<string, unknown> {
  const draft = panelDraft(seed);
  return {
    title: draft.title,
    description: draft.description ?? null,
    renderMode: draft.renderMode,
    ...(draft.renderMode === "spec" ? { spec: draft.spec } : { panelKey: draft.panelKey }),
    contentRefs: draft.contentRefs ?? [],
    seedKey: seed.seedKey,
  };
}

function expectedRouteData(seed: AdminRouteSeed, panelRef: string): Record<string, unknown> {
  return {
    path: seed.path,
    panelRef,
    title: seed.title,
    section: seed.section,
    order: seed.order,
    icon: seed.icon,
    surface: seed.surface,
    requiredPermissions: seed.requiredPermissions,
    ...(seed.requiredAnyPermissions ? { requiredAnyPermissions: seed.requiredAnyPermissions } : {}),
    ...(seed.nav === false ? { nav: false } : {}),
    system: seed.system,
    seedKey: seed.seedKey,
  };
}

async function listAllPanels(service: PlatformAdminService, orgId: string) {
  return (
    await service.listPanels(orgId, { status: null, q: null, surface: null }, { limit: PAGE_LIMIT, position: null })
  ).items;
}

async function listAllRoutes(service: PlatformAdminService, orgId: string) {
  return (
    await service.listRoutes(orgId, { status: null, q: null, surface: null }, { limit: PAGE_LIMIT, position: null })
  ).items;
}

/**
 * Apply the canonical admin registry to one platform organization.
 *
 * Every write goes through the registry service's transaction/CAS/validation/publication path.
 * Records are identified by their server-only `seedKey`; re-running with unchanged data is a no-op
 * (no revision bump, no new snapshot). Presentation edits made through the manager survive until a
 * seed changes the canonical definition, and a system route's reserved fields stay locked by the
 * service exactly as for any other caller.
 */
export async function seedAdminRegistry(
  service: PlatformAdminService,
  orgId: string,
  options: AdminRegistrySeedOptions = {},
): Promise<AdminRegistrySeedSummary> {
  const actor = options.actor ?? SEED_ACTOR;
  const log = options.log ?? (() => undefined);
  const summary: AdminRegistrySeedSummary = {
    panels: { created: 0, updated: 0, published: 0, unchanged: 0 },
    routes: { created: 0, updated: 0, published: 0, unchanged: 0 },
  };

  const existingPanels = await listAllPanels(service, orgId);
  const panelsByKey = new Map(
    existingPanels
      .filter((panel) => typeof panel.data.seedKey === "string")
      .map((panel) => [panel.data.seedKey as string, panel]),
  );
  const panelIds = new Map<string, string>();

  for (const seed of ADMIN_PANEL_SEEDS) {
    const existing = panelsByKey.get(seed.seedKey);
    let current = existing;
    let changed = false;
    if (!current) {
      current = await service.createPanel(orgId, panelDraft(seed), actor, { seedKey: seed.seedKey });
      summary.panels.created += 1;
      changed = true;
      log(`panel ${seed.key}: created as draft`);
    } else {
      if (current.status === "archived") {
        throw new Error(
          `admin registry seed: panel seed '${seed.seedKey}' is archived; restore or reset the registry before re-seeding`,
        );
      }
      const expected = expectedPanelData(seed);
      if (stable(current.data) !== stable(expected)) {
        current = await service.savePanel({
          orgId,
          id: current.id,
          actor,
          input: { ...panelDraft(seed), expectedRevision: current.revision },
        });
        summary.panels.updated += 1;
        changed = true;
        log(`panel ${seed.key}: draft updated`);
      }
    }

    if (changed || current.status !== "published" || current.publishedRevision !== current.revision) {
      current = await service.publishPanel(orgId, current.id, current.revision, actor);
      summary.panels.published += 1;
      log(`panel ${seed.key}: published revision ${current.revision}`);
    } else {
      summary.panels.unchanged += 1;
    }
    panelIds.set(seed.key, current.id);
  }

  const existingRoutes = await listAllRoutes(service, orgId);
  const routesByKey = new Map(
    existingRoutes
      .filter((route) => typeof route.data.seedKey === "string")
      .map((route) => [route.data.seedKey as string, route]),
  );

  for (const seed of ADMIN_ROUTE_SEEDS) {
    const panelRef = panelIds.get(seed.panelKey);
    if (!panelRef) {
      throw new Error(`admin registry seed: route ${seed.key} references missing panel ${seed.panelKey}`);
    }
    const existing = routesByKey.get(seed.seedKey);
    let current: AdminRouteDto | undefined = existing;
    let changed = false;
    if (!current) {
      const draft = routeDraft(seed, panelRef);
      current = seed.system
        ? await service.createSystemRoute(orgId, draft, actor, { seedKey: seed.seedKey })
        : await service.createRoute(orgId, draft, actor, { seedKey: seed.seedKey });
      summary.routes.created += 1;
      changed = true;
      log(`route ${seed.key} (${seed.path}): created as draft`);
    } else {
      if (current.status === "archived") {
        throw new Error(
          `admin registry seed: route seed '${seed.seedKey}' is archived; restore or reset the registry before re-seeding`,
        );
      }
      const expected = expectedRouteData(seed, panelRef);
      if (stable(current.data) !== stable(expected)) {
        current = await service.saveRoute({
          orgId,
          id: current.id,
          actor,
          input: {
            ...routeDraft(seed, panelRef),
            // Explicit values clear fields an operator may have added; the service keeps existing
            // optional route facts only when the caller omitted them.
            nav: seed.nav,
            requiredAnyPermissions: seed.requiredAnyPermissions ?? [],
            expectedRevision: current.revision,
          },
        });
        summary.routes.updated += 1;
        changed = true;
        log(`route ${seed.key} (${seed.path}): draft updated`);
      }
    }

    if (changed || current.status !== "published" || current.publishedRevision !== current.revision) {
      current = await service.publishRoute(orgId, current.id, current.revision, actor);
      summary.routes.published += 1;
      log(`route ${seed.key} (${seed.path}): published revision ${current.revision}`);
    } else {
      summary.routes.unchanged += 1;
    }
  }

  return summary;
}
