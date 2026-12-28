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

function outcomeOfPublished(entry: {
  status: string;
  publication?: { shared?: { published?: boolean } };
}): boolean {
  return entry.status === "published" && entry.publication?.shared?.published === true;
}

/**
 * Ensure the `navigation_menu` content type and the two published platform-org entries.
 *
 * Re-running is idempotent: an unchanged entry is left untouched, a drifted entry is replaced and
 * republished, and an unpublished/never-published seed entry is published. The full materialized
 * menu list is validated with `validateNavigationMenus` (cross-menu node-id and menu-id
 * uniqueness, admin-only targets) BEFORE any write; a malformed seed set fails closed with the
 * shared `INVALID_NAVIGATION` error.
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

  const existingEntries = await services.content.findByType(orgId, ADMIN_NAVIGATION_CONTENT_TYPE);
  for (const menu of materialized) {
    const matches = existingEntries.filter((entry) => entry.data.menu === menu.menu);
    if (matches.length > 1) {
      throw new Error(
        `navigation menu seed: '${menu.menu}' matches ${matches.length} existing entries; the seed cannot choose one`,
      );
    }
    const existing = matches[0];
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
    if (!isDeepStrictEqual(existing.data, desired)) {
      const saved = await services.content.updateById(
        orgId,
        ADMIN_NAVIGATION_CONTENT_TYPE,
        existing.id,
        desired,
        { audit: actor },
      );
      await services.content.publish(orgId, ADMIN_NAVIGATION_CONTENT_TYPE, saved.id, {
        shared: true,
        expectedRevision: saved.revision ?? 1,
        audit: actor,
      });
      summary.menus.push({ menu: menu.menu, outcome: "updated" });
      log(`navigation menu ${menu.menu}: replaced and published`);
      continue;
    }
    if (!outcomeOfPublished(existing)) {
      await services.content.publish(orgId, ADMIN_NAVIGATION_CONTENT_TYPE, existing.id, {
        shared: true,
        expectedRevision: existing.revision ?? 1,
        audit: actor,
      });
      summary.menus.push({ menu: menu.menu, outcome: "updated" });
      log(`navigation menu ${menu.menu}: published`);
      continue;
    }
    summary.menus.push({ menu: menu.menu, outcome: "unchanged" });
  }

  // Seed success means exactly one published entry per menu id on the shared (live) slice.
  const written = await services.content.findByType(orgId, ADMIN_NAVIGATION_CONTENT_TYPE);
  for (const menu of materialized) {
    const matches = written.filter((entry) => entry.data.menu === menu.menu);
    if (matches.length !== 1 || !outcomeOfPublished(matches[0]!)) {
      throw new Error(
        `navigation menu seed: expected exactly one published '${menu.menu}' entry, found ${matches.length}`,
      );
    }
  }
  return summary;
}
