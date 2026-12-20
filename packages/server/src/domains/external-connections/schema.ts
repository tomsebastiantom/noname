import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { ExternalConnectionStatus } from "./types";

/**
 * One external agent connection for one org and one user (AR-B3).
 *
 * The credential hash is unique and is the lookup key; the plaintext token is never stored. Revocation is a durable
 * row state (status + revokedAt), so the next MCP request sees it. The connection id is also the id of its stable
 * `external_call` run row, which is what idempotency and audit are bound to.
 */
export const externalConnections = pgTable(
  "external_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id").notNull(),
    label: text("label").notNull(),
    tokenHash: text("token_hash").notNull(),
    status: text("status").$type<ExternalConnectionStatus>().notNull().default("active"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("external_connections_token_hash_unique").on(table.tokenHash),
    index("external_connections_org_user_idx").on(table.orgId, table.userId),
    check("external_connections_status_check", sql`${table.status} IN ('active', 'revoked')`),
    check("external_connections_label_check", sql`length(btrim(${table.label})) > 0`),
    check(
      "external_connections_revoked_status_check",
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * Explicit per-connection capability grants. No wildcard, no inherit-all: every row names one capability. Absence of
 * a row is the default-deny state. Validation against the registry, exposure and the user's current permissions
 * happens at write time in the service; the CHECKs keep the stored vocabulary honest.
 */
export const externalConnectionGrants = pgTable(
  "external_connection_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => externalConnections.id, { onDelete: "cascade" }),
    capability: text("capability").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("external_connection_grants_connection_capability_unique").on(
      table.connectionId,
      table.capability,
    ),
    index("external_connection_grants_org_connection_idx").on(table.orgId, table.connectionId),
    check(
      "external_connection_grants_capability_check",
      sql`${table.capability} <> '' AND ${table.capability} NOT LIKE '%*%'`,
    ),
  ],
);
