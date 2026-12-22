import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import { translatePostgresError } from "../../../kernel/errors/postgres-errors";
import type {
  ChannelStore,
  EnvironmentStore,
  PointerStore,
  ReleaseArtifact,
  ReleaseChannelDTO,
  ReleaseDTO,
  ReleaseEnvironmentDTO,
  ReleasePageRow,
  ReleaseState,
  ReleaseStore,
  TenantReleasePointerDTO,
} from "../ports";
import {
  releaseArtifacts,
  releaseChannels,
  releaseEnvironments,
  releases,
  tenantReleasePointers,
} from "../schema";

type ReleaseRow = typeof releases.$inferSelect;
type ArtifactRow = typeof releaseArtifacts.$inferSelect;
type EnvironmentRow = typeof releaseEnvironments.$inferSelect;
type PointerRow = typeof tenantReleasePointers.$inferSelect;
type ChannelRow = typeof releaseChannels.$inferSelect;

function mapArtifact(row: ArtifactRow): ReleaseArtifact {
  return {
    id: row.id,
    releaseId: row.releaseId,
    kind: row.kind,
    ref: row.ref,
    digest: row.digest,
    createdAt: row.created_at,
  };
}

function mapRelease(row: ReleaseRow, artifacts: ArtifactRow[]): ReleaseDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    platformVersion: row.platformVersion,
    checksVersion: row.checksVersion,
    state: row.state,
    contractRelease: row.contractRelease,
    createdBy: row.createdBy,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    artifacts: artifacts.map(mapArtifact),
  };
}

function mapEnvironment(row: EnvironmentRow): ReleaseEnvironmentDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    activeReleaseId: row.activeReleaseId,
    previousReleaseId: row.previousReleaseId,
    updatedBy: row.updatedBy,
    updatedAt: row.updated_at,
  };
}

function mapPointer(row: PointerRow): TenantReleasePointerDTO {
  return {
    orgId: row.orgId,
    releaseId: row.releaseId,
    releaseOrgId: row.releaseOrgId,
    previousReleaseId: row.previousReleaseId,
    previousReleaseOrgId: row.previousReleaseOrgId,
    channel: row.channel ?? null,
    updatedBy: row.updatedBy,
    updatedAt: row.updated_at,
  };
}

function mapChannel(row: ChannelRow): ReleaseChannelDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    channel: row.channel,
    releaseId: row.releaseId,
    previousReleaseId: row.previousReleaseId,
    updatedBy: row.updatedBy,
    updatedAt: row.updated_at,
  };
}

export function createPostgresReleaseStore(db: Database): ReleaseStore {
  const findById = async (orgId: string, id: string): Promise<ReleaseDTO | null> => {
    const [row] = await db
      .select()
      .from(releases)
      .where(and(eq(releases.orgId, orgId), eq(releases.id, id)));
    if (!row) return null;
    const artifacts = await db
      .select()
      .from(releaseArtifacts)
      .where(eq(releaseArtifacts.releaseId, id))
      .orderBy(releaseArtifacts.kind);
    return mapRelease(row, artifacts);
  };

  return {
    async create(orgId, input, createdBy) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(releases)
          .values({
            orgId,
            platformVersion: input.platformVersion,
            checksVersion: input.checksVersion,
            contractRelease: input.contractRelease,
            createdBy,
          })
          .returning();
        if (!row) throw new StorageError("Failed to create release");

        const artifacts = await tx
          .insert(releaseArtifacts)
          .values(input.artifacts.map((artifact) => ({ releaseId: row.id, ...artifact })))
          .returning()
          // (releaseId, kind) is unique; a duplicate kind in one request is a conflict.
          .catch((error: unknown) => {
            throw translatePostgresError(error, { orgId, releaseId: row.id });
          });

        return mapRelease(row, artifacts);
      });
    },

    findById,

    async findByIdAnyOrg(id) {
      const [row] = await db.select().from(releases).where(eq(releases.id, id));
      if (!row) return null;
      const artifacts = await db
        .select()
        .from(releaseArtifacts)
        .where(eq(releaseArtifacts.releaseId, id))
        .orderBy(releaseArtifacts.kind);
      return mapRelease(row, artifacts);
    },

    async list(orgId) {
      const rows = await db
        .select()
        .from(releases)
        .where(eq(releases.orgId, orgId))
        .orderBy(desc(releases.created_at));
      if (rows.length === 0) return [];

      const artifactRows = await db
        .select()
        .from(releaseArtifacts)
        .where(
          inArray(
            releaseArtifacts.releaseId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(releaseArtifacts.kind);

      const byRelease = new Map<string, ArtifactRow[]>();
      for (const artifact of artifactRows) {
        const list = byRelease.get(artifact.releaseId) ?? [];
        list.push(artifact);
        byRelease.set(artifact.releaseId, list);
      }

      return rows.map((row) => mapRelease(row, byRelease.get(row.id) ?? []));
    },

    async listPage(orgId, page) {
      const conditions = [eq(releases.orgId, orgId)];
      if (page.position) {
        conditions.push(
          sql`(${releases.created_at}, ${releases.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(releases),
          cursorCreatedAt: sql<string>`to_char(${releases.created_at}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(releases)
        .where(and(...conditions))
        .orderBy(desc(releases.created_at), desc(releases.id))
        .limit(page.limit + 1);
      if (rows.length === 0) return [];
      const artifactRows = await db
        .select()
        .from(releaseArtifacts)
        .where(
          inArray(
            releaseArtifacts.releaseId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(releaseArtifacts.kind);
      const byRelease = new Map<string, ArtifactRow[]>();
      for (const artifact of artifactRows) {
        const list = byRelease.get(artifact.releaseId) ?? [];
        list.push(artifact);
        byRelease.set(artifact.releaseId, list);
      }
      return rows.map(
        (row): ReleasePageRow => ({
          ...mapRelease(row, byRelease.get(row.id) ?? []),
          cursorCreatedAt: row.cursorCreatedAt,
        }),
      );
    },

    async updateState(orgId, id, state: ReleaseState) {
      const [row] = await db
        .update(releases)
        .set({ state, updated_at: new Date() })
        .where(and(eq(releases.orgId, orgId), eq(releases.id, id)))
        .returning();
      if (!row) throw new StorageError(`Failed to update release ${id}`);
      const updated = await findById(orgId, id);
      if (!updated) throw new StorageError(`Failed to reload release ${id}`);
      return updated;
    },

    async delete(orgId, ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .delete(releases)
        .where(and(eq(releases.orgId, orgId), inArray(releases.id, ids)))
        .returning({ id: releases.id });
      return rows.map((row) => row.id);
    },
  };
}

export function createPostgresEnvironmentStore(db: Database): EnvironmentStore {
  return {
    async get(orgId, name) {
      const [row] = await db
        .select()
        .from(releaseEnvironments)
        .where(and(eq(releaseEnvironments.orgId, orgId), eq(releaseEnvironments.name, name)));
      return row ? mapEnvironment(row) : null;
    },

    async list(orgId) {
      const rows = await db
        .select()
        .from(releaseEnvironments)
        .where(eq(releaseEnvironments.orgId, orgId))
        .orderBy(releaseEnvironments.name);
      return rows.map(mapEnvironment);
    },

    async listPage(orgId, page) {
      const conditions = [eq(releaseEnvironments.orgId, orgId)];
      if (page.position) {
        conditions.push(
          sql`(${releaseEnvironments.name}, ${releaseEnvironments.id}) > (${page.position[0]}::text, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select()
        .from(releaseEnvironments)
        .where(and(...conditions))
        .orderBy(releaseEnvironments.name, releaseEnvironments.id)
        .limit(page.limit + 1);
      return rows.map(mapEnvironment);
    },

    async setActive(orgId, name, activeReleaseId, previousReleaseId, updatedBy) {
      const [row] = await db
        .insert(releaseEnvironments)
        .values({ orgId, name, activeReleaseId, previousReleaseId, updatedBy })
        .onConflictDoUpdate({
          target: [releaseEnvironments.orgId, releaseEnvironments.name],
          set: {
            activeReleaseId,
            previousReleaseId,
            updatedBy,
            updated_at: new Date(),
          },
        })
        .returning();
      if (!row) throw new StorageError(`Failed to set active release for ${name}`);
      return mapEnvironment(row);
    },
  };
}

export function createPostgresPointerStore(db: Database): PointerStore {
  return {
    async get(orgId) {
      const [row] = await db
        .select()
        .from(tenantReleasePointers)
        .where(eq(tenantReleasePointers.orgId, orgId));
      return row ? mapPointer(row) : null;
    },

    async set(input) {
      const values = {
        orgId: input.orgId,
        releaseId: input.releaseId,
        releaseOrgId: input.releaseOrgId,
        previousReleaseId: input.previousReleaseId,
        previousReleaseOrgId: input.previousReleaseOrgId,
        updatedBy: input.updatedBy,
        channel: input.channel ?? null,
      };
      const [row] = await db
        .insert(tenantReleasePointers)
        .values(values)
        .onConflictDoUpdate({
          target: tenantReleasePointers.orgId,
          set: {
            releaseId: values.releaseId,
            releaseOrgId: values.releaseOrgId,
            previousReleaseId: values.previousReleaseId,
            previousReleaseOrgId: values.previousReleaseOrgId,
            updatedBy: values.updatedBy,
            channel: values.channel,
            updated_at: new Date(),
          },
        })
        .returning();
      if (!row) throw new StorageError(`Failed to set release pointer for ${input.orgId}`);
      return mapPointer(row);
    },
  };
}

export function createPostgresChannelStore(db: Database): ChannelStore {
  return {
    async get(orgId, channel) {
      const [row] = await db
        .select()
        .from(releaseChannels)
        .where(and(eq(releaseChannels.orgId, orgId), eq(releaseChannels.channel, channel)));
      return row ? mapChannel(row) : null;
    },

    async list(orgId) {
      const rows = await db
        .select()
        .from(releaseChannels)
        .where(eq(releaseChannels.orgId, orgId))
        .limit(100);
      return rows.map(mapChannel);
    },

    async listPage(orgId, page) {
      const conditions = [eq(releaseChannels.orgId, orgId)];
      if (page.position) {
        conditions.push(
          sql`(${releaseChannels.channel}, ${releaseChannels.id}) > (${page.position[0]}::text, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select()
        .from(releaseChannels)
        .where(and(...conditions))
        .orderBy(releaseChannels.channel, releaseChannels.id)
        .limit(page.limit + 1);
      return rows.map(mapChannel);
    },

    async set(orgId, channel, releaseId, previousReleaseId, updatedBy) {
      const [row] = await db
        .insert(releaseChannels)
        .values({ orgId, channel, releaseId, previousReleaseId, updatedBy })
        .onConflictDoUpdate({
          target: [releaseChannels.orgId, releaseChannels.channel],
          set: { releaseId, previousReleaseId, updatedBy, updated_at: new Date() },
        })
        .returning();
      if (!row) throw new StorageError(`Failed to set release channel ${channel} for ${orgId}`);
      return mapChannel(row);
    },
  };
}
