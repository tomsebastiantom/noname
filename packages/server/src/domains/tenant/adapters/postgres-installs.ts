import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { ConflictError, StorageError } from "../../../kernel/errors/domain-error";
import { type ExtensionInstall, extensionInstalls } from "../schema";

/**
 * Install rows, with the revision check done in SQL.
 *
 * `UPDATE … WHERE revision = $expected` is the whole concurrency control: a writer that computed its change from an
 * older revision matches nothing and is told so, instead of overwriting a concurrent enable/disable (EXT-04).
 */
export interface ExtensionInstallStore {
  /** Keyset page ordered by the unique extension `name`; returns at most `limit + 1` rows. */
  list(
    orgId: string,
    page: { limit: number; position: readonly [name: string] | null },
  ): Promise<ExtensionInstall[]>;
  enabledNames(orgId: string): Promise<string[]>;
  /** Create the row disabled at revision 0, or return it unchanged. */
  ensure(orgId: string, name: string, actor: string | null): Promise<ExtensionInstall>;
  /**
   * Set the enabled flag if the row is still at `expectedRevision`.
   * A stale revision throws ConflictError; a missing row is created when `expectedRevision === null`.
   */
  setEnabled(input: {
    orgId: string;
    name: string;
    enabled: boolean;
    expectedRevision: number | null;
    actor: string | null;
  }): Promise<ExtensionInstall>;
}

function mapRow(row: typeof extensionInstalls.$inferSelect): ExtensionInstall {
  return {
    orgId: row.orgId,
    name: row.name,
    version: row.version,
    enabled: row.enabled,
    config: row.config ?? {},
    revision: row.revision,
    installedAt: row.installedAt,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy ?? null,
  };
}

export function createExtensionInstallStore(db: Database): ExtensionInstallStore {
  return {
    async list(orgId, page) {
      const conditions = [eq(extensionInstalls.orgId, orgId)];
      if (page.position) {
        conditions.push(gt(extensionInstalls.name, page.position[0]));
      }
      const rows = await db
        .select()
        .from(extensionInstalls)
        .where(and(...conditions))
        .orderBy(asc(extensionInstalls.name))
        .limit(page.limit + 1);
      return rows.map(mapRow);
    },

    async enabledNames(orgId) {
      const rows = await db
        .select({ name: extensionInstalls.name })
        .from(extensionInstalls)
        .where(and(eq(extensionInstalls.orgId, orgId), eq(extensionInstalls.enabled, true)));
      return rows.map((row) => row.name).sort();
    },

    async ensure(orgId, name, actor) {
      const [inserted] = await db
        .insert(extensionInstalls)
        .values({ orgId, name, enabled: false, revision: 0, updatedBy: actor })
        .onConflictDoNothing()
        .returning();
      if (inserted) return mapRow(inserted);

      const [existing] = await db
        .select()
        .from(extensionInstalls)
        .where(and(eq(extensionInstalls.orgId, orgId), eq(extensionInstalls.name, name)))
        .limit(1);
      if (!existing)
        throw new StorageError(`extension_installs(${orgId}, ${name}) disappeared`, {
          table: "extension_installs",
        });
      return mapRow(existing);
    },

    async setEnabled(input) {
      if (input.expectedRevision === null) {
        const [inserted] = await db
          .insert(extensionInstalls)
          .values({
            orgId: input.orgId,
            name: input.name,
            enabled: input.enabled,
            revision: 1,
            updatedBy: input.actor,
          })
          .onConflictDoUpdate({
            target: [extensionInstalls.orgId, extensionInstalls.name],
            set: {
              enabled: input.enabled,
              revision: 1,
              updatedBy: input.actor,
              updatedAt: new Date(),
            },
          })
          .returning();
        if (!inserted)
          throw new StorageError("extension install upsert returned no row", {
            table: "extension_installs",
          });
        return mapRow(inserted);
      }

      const [updated] = await db
        .update(extensionInstalls)
        .set({
          enabled: input.enabled,
          revision: input.expectedRevision + 1,
          updatedBy: input.actor,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(extensionInstalls.orgId, input.orgId),
            eq(extensionInstalls.name, input.name),
            eq(extensionInstalls.revision, input.expectedRevision),
          ),
        )
        .returning();

      if (!updated) {
        const [current] = await db
          .select({ revision: extensionInstalls.revision })
          .from(extensionInstalls)
          .where(
            and(eq(extensionInstalls.orgId, input.orgId), eq(extensionInstalls.name, input.name)),
          )
          .limit(1);
        throw new ConflictError(
          `extension "${input.name}" is at revision ${current?.revision ?? "unknown"}, expected ${input.expectedRevision}`,
          { orgId: input.orgId, name: input.name },
        );
      }

      return mapRow(updated);
    },
  };
}

/** Names that are installed for any of these orgs (used by the manifest projection tests). */
export async function namesForOrgs(
  store: ExtensionInstallStore,
  orgIds: string[],
): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const orgId of orgIds) out[orgId] = await store.enabledNames(orgId);
  return out;
}

export { inArray };
