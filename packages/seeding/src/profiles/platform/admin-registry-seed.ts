import { createHash } from "node:crypto";
import type { WriteAudit } from "@noname/auth";
import type { AdminPanelDraft, AdminRouteDraft } from "@noname/contracts";
import type { PlatformAdminService } from "../../../../server/src/domains/platform-admin/index";
import {
  ADMIN_PANEL_SEEDS,
  ADMIN_ROUTE_SEEDS,
  RETIRED_ADMIN_PANEL_SEED_KEYS,
  RETIRED_ADMIN_ROUTE_SEED_KEYS,
  type AdminLabelMigration,
  type AdminPanelSeed,
  type AdminRouteSeed,
} from "./admin-registry-seed-data";

export interface AdminRegistrySeedSummary {
  panels: {
    created: number;
    updated: number;
    published: number;
    unchanged: number;
    /** Seeded panels with a newer unpublished draft; live label migration waits for a publish + rerun. */
    pendingDrafts: string[];
  };
  routes: { created: number; published: number; unchanged: number };
  /** Explicit retirements applied to old seed records (Replay/Traces → Sessions/Requests). */
  retired: { panels: number; routes: number };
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
    surface: seed.surface,
    requiredPermissions: seed.requiredPermissions,
    ...(seed.requiredAnyPermissions ? { requiredAnyPermissions: seed.requiredAnyPermissions } : {}),
    ...(seed.requiredExtension ? { requiredExtension: seed.requiredExtension } : {}),
  };
}

type PanelSpec = NonNullable<AdminPanelDraft["spec"]>;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Add label strings introduced by a newer seed to an already-published panel.
 *
 * Published panels are operator-editable, so existing values are never replaced and missing elements
 * are never synthesized. A component that gained a flat label prop would otherwise receive
 * `undefined` on an older panel (and can crash); fresh installs and panel recreation already have
 * the value from the seed.
 */
export function mergeMissingPanelStringProps(
  current: PanelSpec,
  seed: PanelSpec,
  migrations: readonly AdminLabelMigration[] = [],
): { spec: PanelSpec; changed: boolean } {
  const seedElements = record(seed.elements) ?? {};
  const migrationsByElement = new Map<string, AdminLabelMigration[]>();
  for (const migration of migrations) {
    const list = migrationsByElement.get(migration.elementId) ?? [];
    list.push(migration);
    migrationsByElement.set(migration.elementId, list);
  }
  const mergedElements: Record<string, unknown> = { ...(record(current.elements) ?? {}) };
  let changed = false;
  for (const [id, rawSeedElement] of Object.entries(seedElements)) {
    const seedElement = record(rawSeedElement);
    const currentElement = record(mergedElements[id]);
    if (
      !seedElement ||
      !currentElement ||
      seedElement.type === undefined ||
      seedElement.type !== currentElement.type
    ) {
      continue;
    }
    const seedProps = record(seedElement.props);
    if (!seedProps) continue;
    const currentProps = record(currentElement.props) ?? {};
    const missing: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(seedProps)) {
      if (typeof value !== "string" || key in currentProps) continue;
      missing[key] = value;
    }
    const replacements: Record<string, unknown> = {};
    for (const migration of migrationsByElement.get(id) ?? []) {
      const seedValue = seedProps[migration.prop];
      const currentValue = currentProps[migration.prop];
      if (
        typeof seedValue === "string" &&
        currentValue === migration.from &&
        currentValue !== seedValue
      ) {
        replacements[migration.prop] = seedValue;
      }
    }
    if (Object.keys(missing).length === 0 && Object.keys(replacements).length === 0) continue;
    mergedElements[id] = {
      ...currentElement,
      props: { ...currentProps, ...missing, ...replacements },
    };
    changed = true;
  }
  return changed
    ? { spec: { ...current, elements: mergedElements }, changed }
    : { spec: current, changed };
}

/**
 * Apply the canonical admin registry to one platform organization **non-destructively**.
 *
 * Every write goes through the registry service's transaction/CAS/validation/publication path.
 * Records are identified by a deterministic document id/key derived from their seed key, so a
 * re-run (and even a concurrent run, via the primary/unique key) never duplicates a record. An
 * existing **published** seed record keeps operator edits, renames, moves, reorderings and
 * publication state; only missing string props (new labels introduced by this seed revision) are
 * merged into the same element, then published as a new revision. A never-published draft left by a
 * failed create/publish pair is retried and published; missing seed records are created (drafts) and
 * published.
 */
export async function seedAdminRegistry(
  service: PlatformAdminService,
  orgId: string,
  options: AdminRegistrySeedOptions = {},
): Promise<AdminRegistrySeedSummary> {
  const actor = options.actor ?? SEED_ACTOR;
  const log = options.log ?? (() => undefined);
  const summary: AdminRegistrySeedSummary = {
    panels: { created: 0, updated: 0, published: 0, unchanged: 0, pendingDrafts: [] },
    routes: { created: 0, published: 0, unchanged: 0 },
    retired: { panels: 0, routes: 0 },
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
    if (
      current.status === "published" &&
      current.publishedRevision !== null &&
      current.publishedRevision !== current.revision
    ) {
      summary.panels.pendingDrafts.push(seed.key);
      summary.panels.unchanged += 1;
      log(
        `panel ${seed.key}: unpublished draft (revision ${current.revision}, live ${current.publishedRevision}); label migration skipped until the draft is published and the seed is re-run`,
      );
      continue;
    }
    if (
      !created &&
      current.status === "published" &&
      current.publishedRevision === current.revision &&
      current.data.renderMode === "spec" &&
      current.data.spec &&
      seed.renderMode === "spec" &&
      seed.spec
    ) {
      const merged = mergeMissingPanelStringProps(
        current.data.spec,
        seed.spec,
        seed.labelMigrations,
      );
      if (merged.changed) {
        try {
          const saved = await service.savePanel({
            orgId,
            id,
            actor,
            input: {
              title: current.data.title,
              description: current.data.description,
              renderMode: current.data.renderMode,
              spec: merged.spec,
              contentRefs: current.data.contentRefs,
              expectedRevision: current.revision,
            },
          });
          current =
            saved.publishedRevision === saved.revision
              ? saved
              : await service.publishPanel(orgId, id, saved.revision, actor);
          summary.panels.updated += 1;
          summary.panels.published += 1;
          log(
            `panel ${seed.key}: added missing label props; published revision ${current.revision}`,
          );
          continue;
        } catch (error) {
          // A concurrent seed may have merged and published the same labels first.
          const latest = await service.getPanel(orgId, id);
          if (
            latest &&
            latest.publishedRevision === latest.revision &&
            latest.data.renderMode === "spec" &&
            latest.data.spec &&
            !mergeMissingPanelStringProps(latest.data.spec, seed.spec, seed.labelMigrations).changed
          ) {
            current = latest;
          } else {
            throw error;
          }
        }
      }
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

  // Retirement is explicit and idempotent: the old Replay/Traces seed records are archived after
  // the replacement Sessions/Requests routes are published (so operator access is preserved).
  // Routes go first because a live route blocks archiving its panel.
  for (const seedKey of RETIRED_ADMIN_ROUTE_SEED_KEYS) {
    const id = adminSeedUuid(orgId, seedKey);
    const current = await service.getRoute(orgId, id);
    if (!current || current.status === "archived") continue;
    const key = await service.getRouteSeedKey(orgId, id);
    if (key !== seedKey) {
      throw new Error(
        `admin registry seed: document '${id}' is not retired seed route '${seedKey}' (key '${key ?? "null"}')`,
      );
    }
    await service.archiveRoute(orgId, id, current.revision, actor);
    summary.retired.routes += 1;
    log(`route ${seedKey}: archived retired seed record`);
  }
  for (const seedKey of RETIRED_ADMIN_PANEL_SEED_KEYS) {
    const id = adminSeedUuid(orgId, seedKey);
    const current = await service.getPanel(orgId, id);
    if (!current || current.status === "archived") continue;
    const key = await service.getPanelSeedKey(orgId, id);
    if (key !== seedKey) {
      throw new Error(
        `admin registry seed: document '${id}' is not retired seed panel '${seedKey}' (key '${key ?? "null"}')`,
      );
    }
    try {
      await service.archivePanel(orgId, id, current.revision, actor);
      summary.retired.panels += 1;
      log(`panel ${seedKey}: archived retired seed record`);
    } catch (error) {
      // An operator-created route still points at the old panel: keep the panel reachable rather
      // than deleting content the operator built, and report what was skipped.
      if ((error as { code?: string }).code === "ADMIN_PANEL_IN_USE") {
        log(
          `panel ${seedKey}: kept because an operator route still references it; retired seed routes were archived`,
        );
        continue;
      }
      throw error;
    }
  }

  return summary;
}
