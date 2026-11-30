import { PERMISSIONS } from "@noname/auth";
import type { Hono } from "hono";
import { getOrgId } from "../../../../platform/org";
import { created, ok } from "../../../../platform/respond";
import { denyUnless } from "../../../auth/http/middleware";
import type { CreateFlagInput, FlagFilters, UpdateFlagInput } from "../../ports";
import type { FlagRouteDeps } from "./deps";

export function registerFlagCrudRoutes(routes: Hono, deps: FlagRouteDeps): void {
  const { service } = deps;

  routes.post("/", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const body = await c.req.json<CreateFlagInput>();
    const flag = await service.create(orgId, body);
    return created(c, flag);
  });

  /**
   * Public storefront metadata for any visitor — every ACTIVE flag with safe
   * fields only (no targeting rules, defaults, or descriptions; those remain
   * behind FLAGS_WRITE below). Values themselves come from /evaluate and SSE.
   * Must be registered before "/:id".
   */
  routes.get("/public", async (c) => {
    const orgId = getOrgId(c);
    const flags = await service.list(orgId, { status: "active" });
    return ok(
      c,
      flags.map((flag) => ({
        key: flag.key,
        type: flag.type,
        status: flag.status,
        schemaId: flag.schemaId,
        variantId: flag.variantId,
      })),
    );
  });

  routes.get("/", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const status = c.req.query("status");
    const type = c.req.query("type");
    const schemaId = c.req.query("schemaId");
    const flags = await service.list(orgId, {
      status: status as FlagFilters["status"],
      type: type as FlagFilters["type"],
      schemaId: schemaId === "" ? null : (schemaId ?? undefined),
    });
    return ok(c, flags);
  });

  routes.get("/:id", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const flag = await service.get(orgId, c.req.param("id"));
    return ok(c, flag);
  });

  routes.put("/:id", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const body = await c.req.json<UpdateFlagInput>();
    const flag = await service.update(orgId, c.req.param("id"), body);
    return ok(c, flag);
  });

  routes.delete("/:id", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const flag = await service.archive(orgId, c.req.param("id"));
    return ok(c, flag);
  });

  routes.get("/:id/evaluations", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const from = c.req.query("from");
    const to = c.req.query("to");
    const subjectKind = c.req.query("subjectKind");
    const evaluationRecords = await service.listEvaluations(orgId, c.req.param("id"), {
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
      subjectKind: subjectKind as "account" | "session" | "global" | undefined,
    });
    return ok(c, evaluationRecords);
  });
}
