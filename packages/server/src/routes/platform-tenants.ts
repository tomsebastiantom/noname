import type { Hono } from "hono";

/**
 * Mounts the platform administration surfaces that belong to the tenant registry and directory: provisioning operators, the schedule console and two tenant
 * routes. Extracted from `bootstrap.ts` (SRV-C-01) so the platform surface is mounted in one place.
 */
export function mountPlatformTenantRoutes(
  app: Hono,
  routes: {
    provisioner: { operatorRoutes: Hono; routes: Hono };
    directory: { routes: Hono };
    schedules: { routes: Hono };
  },
): void {
  app.route("/api/platform/operators", routes.provisioner.operatorRoutes);
  app.route("/api/platform/schedules", routes.schedules.routes);
  app.route("/api/platform/tenants", routes.provisioner.routes);
  app.route("/api/platform/tenants", routes.directory.routes);
}
