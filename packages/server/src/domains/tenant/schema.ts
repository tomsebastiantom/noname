import { sql } from "drizzle-orm";
import { boolean, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Installed extensions — an aggregate, not a field on the settings document.
 *
 * "Which extensions are installed" used to be a string array inside the tenant settings blob: whole-document
 * replacement from more than one writer, no per-install record, no revision, no audit. `enable → (a build
 * completes) → disable` could end up enabled, and a stale writer could drop the array entirely, turning every
 * commerce capability into a 403 silently (EXT-04).
 *
 * One row per (org, extension): the name is the identity, `revision` makes a write state what it expects, and the
 * manifest is a read projection of `enabled = true`.
 */
export const extensionInstalls = pgTable(
  "extension_installs",
  {
    orgId: text("org_id").notNull(),
    name: text("name").notNull(),
    /** Installed bundle version; bumped when the extension is upgraded. */
    version: text("version").notNull().default("1"),
    enabled: boolean("enabled").notNull().default(false),
    /** Extension-owned configuration; the host stores it opaquely. */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** Optimistic concurrency: every write states the revision it was computed from. */
    revision: integer("revision").notNull().default(0),
    installedAt: timestamp("installed_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Actor who last changed the install (for the audit trail). */
    updatedBy: text("updated_by"),
  },
  (table) => [primaryKey({ columns: [table.orgId, table.name] })],
);

/** A row as the domain sees it. */
export type ExtensionInstall = {
  orgId: string;
  name: string;
  version: string;
  enabled: boolean;
  config: Record<string, unknown>;
  revision: number;
  installedAt: Date;
  updatedAt: Date;
  updatedBy: string | null;
};

/** The `{}` default in SQL, so a config-less install does not need a literal every time. */
export const emptyConfig = sql`'{}'::jsonb`;
