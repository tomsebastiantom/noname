import type { Hono } from "hono";
import { createPostgresAudienceStorage } from "../domains/audiences/adapters/postgres";
import { createFlagDomain } from "../domains/flags";
import { createPostgresFlagStorage } from "../domains/flags/adapters/postgres";

/**
 * Composes and mounts the flags domain, returning it because the edge schema composition reads `flags.service`. Extracted from `bootstrap.ts` (SRV-C-01):
 * the block owns its storage, its domain and its mount, and nothing else in composition constructs it.
 */
export function mountFlagRoutes(
  app: Hono,
  db: Parameters<typeof createPostgresFlagStorage>[0],
): ReturnType<typeof createFlagDomain> {
  const audiences = createPostgresAudienceStorage(db);
  const flags = createFlagDomain({
    storage: createPostgresFlagStorage(db),
    resolvePreviewAudienceKeys: async (orgId, accountId) =>
      (await audiences.getActiveMemberships(orgId, accountId, new Date())).map(
        (membership) => membership.audienceKey,
      ),
  });
  app.route("/api/flags", flags.routes);
  return flags;
}
