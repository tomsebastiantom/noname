import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { ConflictError, DomainError } from "../../kernel/errors/domain-error";
import { deriveEffectiveCapabilities } from "../run-tree/authority";
import { type RunRefRow, runRefs } from "../run-tree/schema";
import { createRunRefTx, getRunRef } from "../run-tree/service";
import type { CreateRunRefInput } from "../run-tree/types";
import { externalConnectionGrants, externalConnections } from "./schema";
import type {
  ExternalConnectionRecord,
  ExternalConnectionRevokeResult,
  ExternalConnectionStatus,
  ExternalConnectionWithGrants,
} from "./types";

/**
 * Persistence for external connections, their explicit grants and their stable `external_call` run row (AR-B3).
 *
 * The connection, its grant rows and the run-tree row are written in one transaction: a connection without a run
 * row, or a run row without its connection, would be an authority record with no attribution or a credential with
 * no snapshot. Grant replacement and the run snapshot update are likewise one transaction, so a stale-wide snapshot
 * is never committed alongside a removed grant.
 */
export interface ExternalConnectionStore {
  create(input: {
    connection: ExternalConnectionRecord;
    tokenHash: string;
    grants: readonly string[];
    run: CreateRunRefInput;
  }): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<ExternalConnectionWithGrants | null>;
  findById(orgId: string, id: string): Promise<ExternalConnectionWithGrants | null>;
  listByUser(orgId: string, userId: string): Promise<ExternalConnectionWithGrants[]>;
  revoke(
    orgId: string,
    id: string,
    userId: string,
    at: Date,
  ): Promise<ExternalConnectionRevokeResult | null>;
  replaceGrants(input: {
    orgId: string;
    connectionId: string;
    userId: string;
    grants: readonly string[];
    effectiveCaps: readonly string[];
  }): Promise<ExternalConnectionRecord | null>;
  getRun(orgId: string, runId: string): Promise<RunRefRow | null>;
}

type ConnectionRow = typeof externalConnections.$inferSelect;

function recordOf(row: ConnectionRow): ExternalConnectionRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    label: row.label,
    status: row.status,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
  };
}

function revokedGrantsError(connectionId: string): DomainError {
  return new DomainError(
    "A revoked connection cannot have its grants changed",
    "EXTERNAL_CONNECTION_REVOKED",
    409,
    { connectionId },
  );
}

export function createPostgresExternalConnectionStore(db: Database): ExternalConnectionStore {
  async function grantsByConnection(
    orgId: string,
    ids: readonly string[],
  ): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (ids.length === 0) return result;
    const rows = await db
      .select({
        connectionId: externalConnectionGrants.connectionId,
        capability: externalConnectionGrants.capability,
      })
      .from(externalConnectionGrants)
      .where(
        and(
          eq(externalConnectionGrants.orgId, orgId),
          inArray(externalConnectionGrants.connectionId, ids),
        ),
      );
    for (const row of rows) {
      const current = result.get(row.connectionId) ?? [];
      current.push(row.capability);
      result.set(row.connectionId, current);
    }
    for (const grants of result.values()) grants.sort();
    return result;
  }

  return {
    async create(input) {
      await db.transaction(async (tx) => {
        const connection = input.connection;
        await tx.insert(externalConnections).values({
          id: connection.id,
          orgId: connection.orgId,
          userId: connection.userId,
          label: connection.label,
          tokenHash: input.tokenHash,
          status: connection.status,
          createdBy: connection.createdBy,
          createdAt: connection.createdAt,
          expiresAt: connection.expiresAt,
          revokedAt: connection.revokedAt,
        });
        if (input.grants.length > 0) {
          await tx.insert(externalConnectionGrants).values(
            [...input.grants].sort().map((capability) => ({
              orgId: connection.orgId,
              connectionId: connection.id,
              capability,
            })),
          );
        }
        await createRunRefTx(tx, input.run);
      });
    },

    async findByTokenHash(tokenHash) {
      const [row] = await db
        .select()
        .from(externalConnections)
        .where(eq(externalConnections.tokenHash, tokenHash))
        .limit(1);
      if (!row) return null;
      const grants = await grantsByConnection(row.orgId, [row.id]);
      return { ...recordOf(row), grants: grants.get(row.id) ?? [] };
    },

    async findById(orgId, id) {
      const [row] = await db
        .select()
        .from(externalConnections)
        .where(and(eq(externalConnections.orgId, orgId), eq(externalConnections.id, id)))
        .limit(1);
      if (!row) return null;
      const grants = await grantsByConnection(orgId, [row.id]);
      return { ...recordOf(row), grants: grants.get(row.id) ?? [] };
    },

    async listByUser(orgId, userId) {
      const rows = await db
        .select()
        .from(externalConnections)
        .where(and(eq(externalConnections.orgId, orgId), eq(externalConnections.userId, userId)))
        .orderBy(sql`${externalConnections.createdAt} DESC`, sql`${externalConnections.id} DESC`);
      if (rows.length === 0) return [];
      const grants = await grantsByConnection(
        orgId,
        rows.map((row) => row.id),
      );
      return rows.map((row) => ({ ...recordOf(row), grants: grants.get(row.id) ?? [] }));
    },

    async revoke(orgId, id, userId, at) {
      const [existing] = await db
        .select()
        .from(externalConnections)
        .where(
          and(
            eq(externalConnections.orgId, orgId),
            eq(externalConnections.id, id),
            eq(externalConnections.userId, userId),
          ),
        )
        .limit(1);
      if (!existing) return null;
      if (existing.revokedAt) return { record: recordOf(existing), won: false };
      const [row] = await db
        .update(externalConnections)
        .set({ status: "revoked" satisfies ExternalConnectionStatus, revokedAt: at })
        .where(
          and(
            eq(externalConnections.orgId, orgId),
            eq(externalConnections.id, id),
            eq(externalConnections.userId, userId),
            isNull(externalConnections.revokedAt),
          ),
        )
        .returning();
      if (row) return { record: recordOf(row), won: true };
      // A concurrent revoke won the update; return its first instant rather than a second answer.
      const [latest] = await db
        .select()
        .from(externalConnections)
        .where(
          and(
            eq(externalConnections.orgId, orgId),
            eq(externalConnections.id, id),
            eq(externalConnections.userId, userId),
          ),
        )
        .limit(1);
      return latest ? { record: recordOf(latest), won: false } : null;
    },

    async replaceGrants(input) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(externalConnections)
          .where(
            and(
              eq(externalConnections.orgId, input.orgId),
              eq(externalConnections.id, input.connectionId),
              eq(externalConnections.userId, input.userId),
            ),
          )
          .for("update")
          .limit(1);
        if (!row) return null;
        // The lock serializes against revoke; re-read the locked row rather than trusting the service's earlier
        // check, which may have happened before the connection was revoked.
        if (row.status !== "active" || row.revokedAt !== null) {
          throw revokedGrantsError(input.connectionId);
        }
        await tx
          .delete(externalConnectionGrants)
          .where(
            and(
              eq(externalConnectionGrants.orgId, input.orgId),
              eq(externalConnectionGrants.connectionId, input.connectionId),
            ),
          );
        if (input.grants.length > 0) {
          await tx.insert(externalConnectionGrants).values(
            [...input.grants].sort().map((capability) => ({
              orgId: input.orgId,
              connectionId: input.connectionId,
              capability,
            })),
          );
        }
        await tx
          .update(runRefs)
          .set({ effectiveCaps: [...input.effectiveCaps] })
          .where(
            and(
              eq(runRefs.orgId, input.orgId),
              eq(runRefs.id, input.connectionId),
              eq(runRefs.kind, "external_call"),
            ),
          );
        return recordOf(row);
      });
    },

    async getRun(orgId, runId) {
      return getRunRef(db, orgId, runId);
    },
  };
}

/**
 * In-memory store for service/route tests. It mirrors the transaction's observable state (connection + grants + run
 * row with the A1-derived snapshot) without needing a database; the DB-gated integration test covers the SQL store.
 */
export function createMemoryExternalConnectionStore(): ExternalConnectionStore {
  const connections = new Map<string, ExternalConnectionWithGrants>();
  const hashes = new Map<string, string>();
  const runs = new Map<string, RunRefRow>();

  return {
    async create(input) {
      if (connections.has(input.connection.id)) {
        throw new ConflictError(`External connection already exists: ${input.connection.id}`);
      }
      if (hashes.has(input.tokenHash)) {
        throw new ConflictError("External connection credential already exists");
      }
      const runId = input.run.id ?? input.connection.id;
      if (runs.has(runId)) throw new ConflictError(`Run ref already exists: ${runId}`);
      const derived = deriveEffectiveCapabilities({
        grantCapabilities: input.run.authority.grantCapabilities,
        catalogueCapabilities: input.run.authority.catalogueCapabilities,
        userPermissions: input.run.authority.userPermissions,
        channelCapabilities: input.run.authority.channelCapabilities,
        permissionOf: input.run.authority.permissionOf,
      });
      if (!derived.ok)
        throw new ConflictError("External connection run authority could not be derived");
      const actor = input.run.actor;
      runs.set(runId, {
        id: runId,
        orgId: input.run.orgId,
        kind: "external_call",
        rootRunId: runId,
        parentRunId: null,
        depth: 0,
        agentType: null,
        registeredAgentId: null,
        actorUserId: actor.userId ?? null,
        actorAgentKind: actor.agent?.kind ?? null,
        actorAgentId: actor.agent?.id ?? null,
        grantId: actor.grantId ?? null,
        channel: actor.channel,
        effectiveCaps: derived.capabilities,
        createdAt: new Date(),
      });
      connections.set(input.connection.id, {
        ...input.connection,
        grants: [...input.grants].sort(),
      });
      hashes.set(input.tokenHash, input.connection.id);
    },

    async findByTokenHash(tokenHash) {
      const id = hashes.get(tokenHash);
      const connection = id ? connections.get(id) : undefined;
      return connection ? { ...connection, grants: [...connection.grants] } : null;
    },

    async findById(orgId, id) {
      const connection = connections.get(id);
      if (!connection || connection.orgId !== orgId) return null;
      return { ...connection, grants: [...connection.grants] };
    },

    async listByUser(orgId, userId) {
      return [...connections.values()]
        .filter((connection) => connection.orgId === orgId && connection.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
        .map((connection) => ({ ...connection, grants: [...connection.grants] }));
    },

    async revoke(orgId, id, userId, at) {
      const connection = connections.get(id);
      if (!connection || connection.orgId !== orgId || connection.userId !== userId) return null;
      if (connection.revokedAt) return { record: { ...connection }, won: false };
      connection.status = "revoked";
      connection.revokedAt = at;
      return { record: { ...connection }, won: true };
    },

    async replaceGrants(input) {
      const connection = connections.get(input.connectionId);
      if (!connection || connection.orgId !== input.orgId || connection.userId !== input.userId) {
        return null;
      }
      if (connection.status !== "active" || connection.revokedAt !== null) {
        throw revokedGrantsError(input.connectionId);
      }
      connection.grants = [...input.grants].sort();
      const run = runs.get(input.connectionId);
      if (run) run.effectiveCaps = [...input.effectiveCaps];
      return { ...connection };
    },

    async getRun(orgId, runId) {
      const run = runs.get(runId);
      return run && run.orgId === orgId ? run : null;
    },
  };
}
