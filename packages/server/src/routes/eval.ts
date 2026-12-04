import { expandPermissionsFromKeys, isPlatformRole } from "@noname/auth";
import type { Hono } from "hono";
import { createEvalDomain } from "../domains/eval";
import { createEvalResultStore } from "../domains/eval/adapters/redis-results";
import { listProjectAuthorizations } from "../kernel/auth/zitadel/authorizations";
import { zitadelProjectIdOrNull } from "../platform/zitadel-project-id";

type EvalDeps = Parameters<typeof createEvalDomain>[0];

/**
 * Composes and mounts the eval domain, returning it because the eval HTTP surface and the job sweep both read the domain.
 *
 * Roles come from ZITADEL through the server's own credentials: eval never receives an admin credential, it only sees the role→permissions projection, and only
 * for its own org. The results store is built here rather than by the domain (audit F5 — the composition root owns the sweep cache adapter).
 */
export function mountEvalRoutes(
  app: Hono,
  options: {
    capabilities: EvalDeps["capabilities"];
    tenants: EvalDeps["tenants"];
    evidence: EvalDeps["evidence"];
    /** From the composition root's manifest (VER-04): the evaluator runs the vertical's own state machines. */
    machineDefinitions: EvalDeps["machineDefinitions"];
  },
): ReturnType<typeof createEvalDomain> {
  // Machine-only context for the eval service: capability descriptors + installed extensions. It is a
  // read-only projection of the registry, not a second source of truth.
  const listEvalRoles = async (orgId: string) => {
    const projectId = zitadelProjectIdOrNull();
    if (!projectId) return null;

    const rows = await listProjectAuthorizations(orgId, projectId);
    const roleKeys = new Set<string>();
    for (const row of rows) {
      for (const role of row.roles ?? []) {
        const key = role.key?.trim();
        if (key && isPlatformRole(key)) roleKeys.add(key);
      }
    }

    const roles: Record<string, string[]> = {};
    for (const key of roleKeys) roles[key] = expandPermissionsFromKeys([key]);
    return { roles };
  };

  const evalDomain = createEvalDomain({
    capabilities: options.capabilities,
    tenants: options.tenants,
    evidence: options.evidence,
    listRoles: listEvalRoles,
    results: createEvalResultStore(),
    machineDefinitions: options.machineDefinitions,
  });
  app.route("/api/eval", evalDomain.routes);
  return evalDomain;
}
