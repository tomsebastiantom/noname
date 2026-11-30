import { PERMISSIONS } from "@noname/auth";
import type { Hono } from "hono";
import { getOrgId } from "../../../../platform/org";
import { parseLimitOffset } from "../../../../platform/pagination";
import { created, ok } from "../../../../platform/respond";
import { denyUnless } from "../../../auth/http/middleware";
import type { MachineDefinition } from "../../ports";
import type { MachineRouteDeps } from "./deps";

export function registerMachineDefinitionRoutes(routes: Hono, deps: MachineRouteDeps): void {
  const { engine } = deps;

  routes.get("/definitions", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.MACHINES_READ);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const { limit = 50, offset = 0 } = parseLimitOffset(c, { defaultLimit: 50, maxLimit: 200 });
    const all = await engine.listDefinitions(orgId);
    return ok(c, all.slice(offset, offset + limit));
  });

  routes.post("/definitions", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.MACHINES_DEFINE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const body = await c.req.json<MachineDefinition>();
    const saved = await engine.define(orgId, body);
    return created(c, saved);
  });

  routes.get("/definitions/:name", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.MACHINES_READ);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const definition = await engine.load(orgId, c.req.param("name"));
    return ok(c, definition);
  });
}
