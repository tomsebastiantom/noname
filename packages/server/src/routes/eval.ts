import {
  expandPermissionsFromKeys,
  isPlatformRole,
  verticalPermissionsForRoleKeys,
} from "@noname/auth";
import type { Hono } from "hono";
import { createEvalDomain } from "../domains/eval";
import { createEvalResultStore } from "../domains/eval/adapters/redis-results";
import { listProjectAuthorizations } from "../kernel/auth/zitadel/authorizations";
import type { ErrorObservationSink } from "../kernel/errors/error-observation";
import { zitadelProjectIdOrNull } from "../kernel/runtime/zitadel-project-id";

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
    /** From the composition root's manifest (VER-04): the evaluator runs the vertical's own aggregate runtimes. */
    stateMachines: EvalDeps["stateMachines"];
    workerErrorSink?: ErrorObservationSink | null;
  },
): ReturnType<typeof createEvalDomain> {
  // Runtime-only context for the eval service: capability descriptors + installed extensions. It is a
  // read-only projection of the registry, not a second source of truth.
  const listEvalRoles = async (orgId: string) => {
    const projectId = zitadelProjectIdOrNull();
    if (!projectId) return null;

    const rows = await listProjectAuthorizations(orgId, projectId);
    const roles: Record<string, string[]> = {};
    // Per role holder, not per role *name*: the effective set is the platform bundle plus the vertical
    // bundles the same person was assigned (`commerce:viewer` travelled with `analyst`, VER-03 item 7).
    // Attribution to a platform role key then means "a holder of this role can do X in this org", which is
    // what the audience check asks.
    for (const row of rows) {
      const keys = (row.roles ?? [])
        .map((role) => role.key?.trim())
        .filter((key): key is string => Boolean(key));
      const permissions = [
        ...expandPermissionsFromKeys(keys),
        ...verticalPermissionsForRoleKeys(keys),
      ];
      for (const key of keys) {
        if (!isPlatformRole(key)) continue;
        roles[key] = [...new Set([...(roles[key] ?? []), ...permissions])];
      }
    }
    return { roles };
  };

  const evalDomain = createEvalDomain({
    capabilities: options.capabilities,
    tenants: options.tenants,
    evidence: options.evidence,
    listRoles: listEvalRoles,
    results: createEvalResultStore(),
    stateMachines: options.stateMachines,
    workerErrorSink: options.workerErrorSink ?? null,
  });
  app.route("/api/eval", evalDomain.routes);
  return evalDomain;
}
