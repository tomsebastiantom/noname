import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { NotFoundError } from "../../../kernel/errors/domain-error";
import { getOrgId } from "../../../platform/org";
import { denyUnless } from "../../auth/http/middleware";
import { renderRecordBundle } from "../bundle";
import type { ReleaseAttestationService } from "../ports";

/**
 * `GET /api/releases/:id/record` — the export a tenant hands to their auditor.
 *
 * Scoped to the caller's org: a tenant may export its own release record and nothing else. A platform
 * release carries its own record in the platform org's chain, which is deliberately not reachable here.
 *
 * `releases:read` is the guard rather than a new permission: anyone who can already see the release list
 * can export the record of a release they can see, and inventing a permission that no role holds yet
 * would make the endpoint unreachable in practice.
 */
export function createAttestationRoutes(service: ReleaseAttestationService) {
  const routes = new Hono();

  routes.get("/:id/record", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_READ);
    if (denied) return denied;

    const orgId = getOrgId(c);
    const releaseId = c.req.param("id");
    const records = await service.list(orgId, releaseId);
    if (records.length === 0) {
      throw new NotFoundError("ReleaseRecord", releaseId);
    }

    return c.body(renderRecordBundle(records, { orgId }), 200, {
      "content-type": "application/jsonl; charset=utf-8",
      "content-disposition": `attachment; filename="release-${releaseId}.jsonl"`,
    });
  });

  return routes;
}
