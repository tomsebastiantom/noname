import { isDeepStrictEqual } from "node:util";
import type { WriteAudit } from "@noname/auth";
import {
  ADMIN_NAVIGATION_CONTENT_TYPE,
  NAVIGATION_MENU_FIELD_CONSTRAINTS,
  validateNavigationMenus,
} from "@noname/contracts";
import type { ContentTypeSchema } from "@noname/documents";
import { InvalidNavigationError } from "../../../../server/src/kernel/errors/domain-error";
import type { DocumentService } from "../../../../server/src/kernel/documents/ports";
import type { PlatformAdminNavigationReader } from "../../../../server/src/domains/platform-admin/ports";
import { schemaDrifted } from "../../schema-digest";
import {
  navigationMenuSeedDefinitions,
  materializeAdminNavigationMenus,
  type NavigationMenuSeedDefinition,
} from "./navigation-menu-seed-data";

/**
 * Platform-org `navigation_menu` seed (RFC — Admin navigation menus as content, 2026-12-28, L140).
 *
 * The content type is an ordinary content type (`title`, `menu`, `nodes`; all non-localizable) and
 * the two entries are ordinary content entries written, validated and published through the normal
 * content-type/content services — never raw inserts. The `nodes` field carries the shared
 * `navigationMenu` capability marker, so the content write/publish pipeline validates its tree.
 *
 * Phase-1 overwrite policy: these two entries are product-owned navigation seed data, not operator
 * content. The seed matches entries by the `menu` field, replaces canonical `title`/`menu`/`nodes`
 * on them and publishes the shared slice; it never creates a duplicate entry. Operator navigation
 * editing starts with the guarded Phase-2 editor, which will change this policy explicitly.
 */

export const ADMIN_NAVIGATION_MENU_SEED_ACTOR: WriteAudit = {
  actorType: "service",
  actorId: "seed:admin-registry",
};

/**
 * The ordinary platform-org navigation content type. `nodes` is a root `MenuNode[]` stored in a
 * non-localizable json field with the shared navigation capability marker; admin labels come from
 * the admin label packs, never from content locale maps.
 */
export const ADMIN_NAVIGATION_MENU_CONTENT_TYPE_SCHEMA: ContentTypeSchema = {
  fields: [
    {
      key: "title",
      type: "text",
      required: true,
      isLocalizable: false,
      label: "Operator-facing menu name",
    },
    {
      key: "menu",
      type: "text",
      required: true,
      isLocalizable: false,
      label: "Stable menu id",
    },
    {
      key: "nodes",
      type: "json",
      required: true,
      isLocalizable: false,
      label: "Typed menu tree",
      constraints: { ...NAVIGATION_MENU_FIELD_CONSTRAINTS },
    },
  ],
};

/** The subset of the normal content services the navigation seed uses. */
export interface NavigationMenuSeedServices {
  contentTypes: Pick<DocumentService["contentTypes"], "get" | "create" | "update">;
  content: Pick<DocumentService["content"], "findByType" | "create" | "updateById" | "publish">;
  /**
   * The published-shared read authority (the same reader the manifest projects). The seed uses it to
   * locate existing entry documents and to verify the published shared slices; the draft row list
   * alone is not navigation authority (a draft-only `menu` edit must not create a second document).
   */
  navigation: PlatformAdminNavigationReader;
}

export interface NavigationMenuSeedSummary {
  contentType: "created" | "updated" | "unchanged";
  menus: Array<{ menu: string; outcome: "created" | "updated" | "unchanged" }>;
}

export interface NavigationMenuSeedOptions {
  actor?: WriteAudit;
  log?: (line: string) => void;
  /** Test seam: replace the canonical definitions (the seed still validates before writing). */
  definitions?: readonly NavigationMenuSeedDefinition[];
}

/**
 * Ensure the `navigation_menu` content type and the two published platform-org entries.
 *
 * Re-running is idempotent: a draft that drifted from canonical is restored, and the published shared
 * slice is written when it is missing or differs from canonical — a draft-only change is never
 * treated as a publication, and a canonical draft over a stale published slice is repaired. Existing
 * documents are claimed from the union of the published shared `menu` and the live, non-archived
 * draft `menu`; more than one claim fails closed (no second document is ever created for one menu
 * id). Preview and archived rows are excluded from matching and success counts. The full
 * materialized menu list is validated with `validateNavigationMenus` (cross-menu node-id and
 * menu-id uniqueness, admin-only targets) BEFORE any write; a malformed seed set fails closed with
 * the shared `INVALID_NAVIGATION` error. After the run the seed re-reads the published shared
 * entries and requires exactly one per canonical menu whose shared data deep-equals canonical.
 */
export async function seedAdminNavigationMenus(
  services: NavigationMenuSeedServices,
  orgId: string,
  options: NavigationMenuSeedOptions = {},
): Promise<NavigationMenuSeedSummary> {
  const actor = options.actor ?? ADMIN_NAVIGATION_MENU_SEED_ACTOR;
  const log = options.log ?? (() => undefined);
  const definitions = options.definitions ?? navigationMenuSeedDefinitions();
  const materialized = materializeAdminNavigationMenus(orgId, definitions);
  const validated = validateNavigationMenus({
    menus: materialized.map((menu) => ({ id: menu.menu, nodes: menu.nodes })),
  });
  if (!validated.valid) {
    throw new InvalidNavigationError("navigation_menu", validated.errors);
  }

  const summary: NavigationMenuSeedSummary = { contentType: "unchanged", menus: [] };
  const existingType = await services.contentTypes.get(orgId, ADMIN_NAVIGATION_CONTENT_TYPE);
  if (!existingType) {
    await services.contentTypes.create(
      orgId,
      ADMIN_NAVIGATION_CONTENT_TYPE,
      ADMIN_NAVIGATION_MENU_CONTENT_TYPE_SCHEMA,
    );
    summary.contentType = "created";
    log(`navigation content type ${ADMIN_NAVIGATION_CONTENT_TYPE}: created`);
  } else if (schemaDrifted(existingType.schema, ADMIN_NAVIGATION_MENU_CONTENT_TYPE_SCHEMA)) {
    await services.contentTypes.update(
      orgId,
      ADMIN_NAVIGATION_CONTENT_TYPE,
      ADMIN_NAVIGATION_MENU_CONTENT_TYPE_SCHEMA,
    );
    summary.contentType = "updated";
    log(`navigation content type ${ADMIN_NAVIGATION_CONTENT_TYPE}: schema updated`);
  }

  const liveEntries = await services.content.findByType(orgId, ADMIN_NAVIGATION_CONTENT_TYPE, {
    environment: "live",
  });
  const liveById = new Map(liveEntries.map((entry) => [entry.id, entry]));
  const publishedEntries = await services.navigation.listPublishedNavigationMenus(orgId);
  const publishedByDocumentId = new Map(publishedEntries.map((entry) => [entry.documentId, entry]));
  for (const published of publishedEntries) {
    if (!liveById.has(published.documentId)) {
      throw new Error(
        `navigation menu seed: published navigation document '${published.documentId}' has no live draft row`,
      );
    }
  }
  const matchableDrafts = liveEntries.filter((entry) => entry.status !== "archived");
  for (const menu of materialized) {
    const claimed = new Set<string>();
    for (const entry of matchableDrafts) {
      if (entry.data.menu === menu.menu) claimed.add(entry.id);
    }
    for (const published of publishedEntries) {
      if (published.data.menu === menu.menu) claimed.add(published.documentId);
    }
    if (claimed.size > 1) {
      throw new Error(
        `navigation menu seed: '${menu.menu}' matches ${claimed.size} existing entries; the seed cannot choose one`,
      );
    }
    const existingId = [...claimed][0];
    const existing = existingId === undefined ? undefined : liveById.get(existingId);
    if (existingId !== undefined && !existing) {
      throw new Error(
        `navigation menu seed: '${menu.menu}' is published by '${existingId}', which has no live draft row`,
      );
    }
    const published = existingId === undefined ? undefined : publishedByDocumentId.get(existingId);
    const desired = { title: menu.title, menu: menu.menu, nodes: menu.nodes };
    if (!existing) {
      const created = await services.content.create(orgId, ADMIN_NAVIGATION_CONTENT_TYPE, desired, {
        audit: actor,
      });
      await services.content.publish(orgId, ADMIN_NAVIGATION_CONTENT_TYPE, created.id, {
        shared: true,
        expectedRevision: created.revision ?? 1,
        audit: actor,
      });
      summary.menus.push({ menu: menu.menu, outcome: "created" });
      log(`navigation menu ${menu.menu}: created and published`);
      continue;
    }
    let outcome: "updated" | "unchanged" = "unchanged";
    let row = existing;
    const draftDiffers = !isDeepStrictEqual(existing.data, desired);
    const publicationMarksDraftChanges = existing.publication?.shared.hasDraftChanges === true;
    if (draftDiffers) {
      row = await services.content.updateById(
        orgId,
        ADMIN_NAVIGATION_CONTENT_TYPE,
        existing.id,
        desired,
        { audit: actor },
      );
      outcome = "updated";
      log(`navigation menu ${menu.menu}: draft restored to canonical`);
    }
    if (!published || !isDeepStrictEqual(published.data, desired) || publicationMarksDraftChanges) {
      await services.content.publish(orgId, ADMIN_NAVIGATION_CONTENT_TYPE, row.id, {
        shared: true,
        expectedRevision: row.revision ?? 1,
        audit: actor,
      });
      outcome = "updated";
      log(`navigation menu ${menu.menu}: published shared slice from canonical data`);
    }
    summary.menus.push({ menu: menu.menu, outcome });
  }

  // Seed success is asserted from the same published-shared authority the manifest projects.
  const publishedAfter = await services.navigation.listPublishedNavigationMenus(orgId);
  const liveAfter = await services.content.findByType(orgId, ADMIN_NAVIGATION_CONTENT_TYPE, {
    environment: "live",
  });
  const liveAfterById = new Map(liveAfter.map((entry) => [entry.id, entry]));
  for (const menu of materialized) {
    const desired = { title: menu.title, menu: menu.menu, nodes: menu.nodes };
    const matches = publishedAfter.filter((entry) => entry.data.menu === menu.menu);
    if (matches.length !== 1) {
      throw new Error(
        `navigation menu seed: expected exactly one published '${menu.menu}' entry, found ${matches.length}`,
      );
    }
    if (!isDeepStrictEqual(matches[0]!.data, desired)) {
      throw new Error(
        `navigation menu seed: published shared data for '${menu.menu}' does not match canonical data`,
      );
    }
    const live = liveAfterById.get(matches[0]!.documentId);
    if (
      !live ||
      live.status !== "published" ||
      !isDeepStrictEqual(live.data, desired) ||
      live.publication?.shared.published !== true
    ) {
      throw new Error(
        `navigation menu seed: live entry for '${menu.menu}' is not the published canonical draft`,
      );
    }
    if (live.publication?.shared.hasDraftChanges === true) {
      throw new Error(
        `navigation menu seed: live entry for '${menu.menu}' still has unpublished draft changes`,
      );
    }
  }
  return summary;
}
