import { createHash } from "node:crypto";
import type { WriteAudit } from "@noname/auth";
import type { AdminPanelDraft, AdminRouteDraft } from "@noname/contracts";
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

/**
 * Deterministic document id for one seed key in one organization (UUID v5-compatible shape via
 * SHA-1). The documents primary key then makes a concurrent second seed fail instead of inserting a
 * duplicate; the row's `key` column also carries the seed key and is unique per org/type.
 */
export function adminSeedUuid(orgId: string, seedKey: string): string {
  const bytes = createHash("sha1")
    .update(`noname:admin-registry:${orgId}:${seedKey}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] as number) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
    ...(seed.requiredExtension ? { requiredExtension: seed.requiredExtension } : {}),
    nav: seed.nav,
  };
}

/**
 * Apply the canonical admin registry to one platform organization **non-destructively**.
 *
 * Every write goes through the registry service's transaction/CAS/validation/publication path.
 * Records are identified by a deterministic document id/key derived from their seed key, so a
 * re-run (and even a concurrent run, via the primary/unique key) never duplicates a record. An
 * existing **published** seed record is left alone: operator edits, renames, moves, reorderings and
 * publication state are never overwritten. A never-published draft left by a failed create/publish
 * pair is retried and published; missing seed records are created (drafts) and published.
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

  const panelIds = new Map<string, string>();
  for (const seed of ADMIN_PANEL_SEEDS) {
    const id = adminSeedUuid(orgId, seed.seedKey);
    panelIds.set(seed.key, id);
    let current = await service.getPanel(orgId, id);
    let created = false;
    if (!current) {
      try {
        current = await service.createPanel(orgId, panelDraft(seed), actor, {
          key: seed.seedKey,
          id,
        });
        created = true;
      } catch (error) {
        // A concurrent seed may have won the deterministic id/key insert. Re-read and treat the
        // existing record normally; only rethrow when nothing is there.
        current = await service.getPanel(orgId, id);
        if (!current) throw error;
      }
    }
    const key = await service.getPanelSeedKey(orgId, id);
    if (key !== seed.seedKey) {
      throw new Error(
        `admin registry seed: document '${id}' is not seed record '${seed.seedKey}' (key '${key ?? "null"}')`,
      );
    }
    if (created) {
      summary.panels.created += 1;
      log(`panel ${seed.key}: created as draft`);
    }
    if (current.status === "archived") {
      summary.panels.unchanged += 1;
      continue;
    }
    // A never-published draft is an incomplete seed publication (create and publish are separate
    // transactions). Retry its publication. A published row with a newer draft (publishedRevision
    // < revision, or status published with edits) is operator work and is left untouched.
    const needsPublish =
      created || current.status !== "published" || current.publishedRevision === null;
    if (!needsPublish) {
      summary.panels.unchanged += 1;
      continue;
    }
    try {
      current = await service.publishPanel(orgId, id, current.revision, actor);
    } catch (error) {
      // A concurrent seed may have published the same revision first; that is success for us.
      const latest = await service.getPanel(orgId, id);
      if (latest && latest.status === "published" && latest.publishedRevision === latest.revision) {
        current = latest;
      } else {
        throw error;
      }
    }
    summary.panels.published += 1;
    log(`panel ${seed.key}: published revision ${current.revision}`);
  }

  for (const seed of ADMIN_ROUTE_SEEDS) {
    const id = adminSeedUuid(orgId, seed.seedKey);
    const panelRef = panelIds.get(seed.panelKey);
    if (!panelRef) {
      throw new Error(
        `admin registry seed: route ${seed.key} references missing panel ${seed.panelKey}`,
      );
    }
    let current = await service.getRoute(orgId, id);
    let created = false;
    if (!current) {
      const draft = routeDraft(seed, panelRef);
      try {
        current = seed.system
          ? await service.createSystemRoute(orgId, draft, actor, { key: seed.seedKey, id })
          : await service.createRoute(orgId, draft, actor, { key: seed.seedKey, id });
        created = true;
      } catch (error) {
        current = await service.getRoute(orgId, id);
        if (!current) throw error;
      }
    }
    const key = await service.getRouteSeedKey(orgId, id);
    if (key !== seed.seedKey) {
      throw new Error(
        `admin registry seed: document '${id}' is not seed record '${seed.seedKey}' (key '${key ?? "null"}')`,
      );
    }
    if (created) {
      summary.routes.created += 1;
      log(`route ${seed.key} (${seed.path}): created as draft`);
    }
    if (current.status === "archived") {
      summary.routes.unchanged += 1;
      continue;
    }
    const needsPublish =
      created || current.status !== "published" || current.publishedRevision === null;
    if (!needsPublish) {
      summary.routes.unchanged += 1;
      continue;
    }
    try {
      current = await service.publishRoute(orgId, id, current.revision, actor);
    } catch (error) {
      const latest = await service.getRoute(orgId, id);
      if (latest && latest.status === "published" && latest.publishedRevision === latest.revision) {
        current = latest;
      } else {
        throw error;
      }
    }
    summary.routes.published += 1;
    log(`route ${seed.key} (${seed.path}): published revision ${current.revision}`);
  }

  return summary;
}
