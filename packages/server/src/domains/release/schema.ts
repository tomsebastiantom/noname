import {
  boolean,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const releaseState = pgEnum("release_state", ["building", "ready", "retired"]);

export const releaseArtifactKind = pgEnum("release_artifact_kind", [
  "client_bundle",
  "server_image",
  "worker_image",
  "migration_set",
  "config",
]);

/**
 * A release is the immutable binding of every artifact that ships together (D14).
 *
 * It is deliberately *not* a deployment: the server selector and the tenant pointer are separate
 * switches. A release record only says “these exact artifacts were built and verified together”.
 */
export const releases = pgTable(
  "releases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    platformVersion: text("platform_version").notNull(),
    checksVersion: text("checks_version").notNull(),
    state: releaseState("state").notNull().default("building"),
    /**
     * D16: the explicit contract step that may carry destructive DDL. Additive migrations are
     * promotable without it; a destructive migration set is refused unless this is true.
     */
    contractRelease: boolean("contract_release").notNull().default(false),
    createdBy: text("created_by").notNull(),
    created_at: timestamp("created_at").notNull().defaultNow(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgState: index("releases_org_state").on(t.orgId, t.state),
    orgCreated: index("releases_org_created").on(t.orgId, t.created_at),
    // Release list keyset: newest first with the id tie-breaker.
    orgCreatedId: index("releases_org_created_id_idx").on(
      t.orgId,
      t.created_at.desc(),
      t.id.desc(),
    ),
  }),
);

export const releaseArtifacts = pgTable(
  "release_artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    releaseId: uuid("release_id")
      .notNull()
      .references(() => releases.id, { onDelete: "cascade" }),
    kind: releaseArtifactKind("kind").notNull(),
    /** Immutable locator, e.g. an R2 key, an image reference, or a migration set id. */
    ref: text("ref").notNull(),
    /** Content digest, so the same release can be proven from storage rather than trusted from the ref. */
    digest: text("digest").notNull(),
    created_at: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    releaseKind: uniqueIndex("release_artifacts_release_kind").on(t.releaseId, t.kind),
  }),
);

/**
 * D15 — which release each environment serves.
 *
 * `activeReleaseId` is the blue/green selector; `previousReleaseId` is what rollback returns to. The row is the
 * only state a deployment needs to read; the release domain never touches pods or ingress.
 */
export const releaseEnvironments = pgTable(
  "release_environments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    name: text("name").notNull(),
    activeReleaseId: uuid("active_release_id").references(() => releases.id),
    previousReleaseId: uuid("previous_release_id").references(() => releases.id),
    updatedBy: text("updated_by").notNull(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgName: uniqueIndex("release_environments_org_name").on(t.orgId, t.name),
  }),
);

/**
 * D3 — tenant channels (rings).
 *
 * One row per `(org, channel)`: moving a ring to another release is one write, and every tenant whose pointer
 * names that channel follows on the next catalog read. A channel is assignment, so it lives in the release
 * context with the pointer, not on the tenant settings document.
 */
export const releaseChannels = pgTable(
  "release_channels",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    channel: text("channel").notNull(),
    releaseId: uuid("release_id")
      .notNull()
      .references(() => releases.id),
    previousReleaseId: uuid("previous_release_id").references(() => releases.id),
    updatedBy: text("updated_by").notNull(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgChannel: uniqueIndex("release_channels_org_channel").on(t.orgId, t.channel),
  }),
);

/**
 * D1 - which client bundle an org loads.
 *
 * `previousReleaseId` makes rollback a single write. The row is a pointer, not a copy: the bundle itself lives at
 * the release artifact's URL. `channel` (D3) is nullable and wins over `releaseId` when set, so a ring move does
 * not need to touch each tenant.
 */
export const tenantReleasePointers = pgTable("tenant_release_pointers", {
  orgId: text("org_id").primaryKey(),
  releaseId: uuid("release_id")
    .notNull()
    .references(() => releases.id),
  /**
   * Owning org of `release_id`. A wave release is owned by the platform org while many tenants point at
   * it, so the pointer cannot assume owner == org.
   *
   * NOT NULL since the contract migration: every writer sets it, and the expand migration backfilled
   * the rows that predated it (D16: expand → backfill → contract).
   */
  releaseOrgId: text("release_org_id").notNull(),
  previousReleaseId: uuid("previous_release_id").references(() => releases.id),
  /** Owner of `previous_release_id`; null when there is no previous release (or row predates backfill). */
  previousReleaseOrgId: text("previous_release_org_id"),
  channel: text("channel"),
  updatedBy: text("updated_by").notNull(),
  updated_at: timestamp("updated_at").notNull().defaultNow(),
});
