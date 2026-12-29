import {
  createCommerceActivityProjector,
  registerCommerceActivityTypes,
} from "@noname/verticals/commerce";
import type { Hono } from "hono";
import { createAudienceDomain } from "../domains/audiences";
import { createPostgresAudienceStorage } from "../domains/audiences/adapters/postgres";
import type { AudienceEnabledLocalesReader } from "../domains/audiences/ports";

/**
 * Composes and mounts the audiences domain, returning it and its activity projector because composition still reads `audiences.service` for the edge schema,
 * experience performance, goal attribution, workflow membership and the decision cleanup sweep, and the projector for commerce activity.
 *
 * Extracted from `bootstrap.ts` (SRV-C-01): the block owns its storage, domain, activity registration and mount; its consumers receive the values instead of
 * constructing them.
 */
export function mountAudienceRoutes(
  app: Hono,
  db: Parameters<typeof createPostgresAudienceStorage>[0],
  options: { readEnabledLocales: AudienceEnabledLocalesReader },
) {
  const audiences = createAudienceDomain({
    storage: createPostgresAudienceStorage(db),
    readEnabledLocales: options.readEnabledLocales,
  });
  registerCommerceActivityTypes(audiences.service.activityTypes);
  const commerceAudienceActivityProjector = createCommerceActivityProjector(audiences.service);
  app.route("/api/audiences", audiences.routes);
  return { audiences, commerceAudienceActivityProjector };
}
