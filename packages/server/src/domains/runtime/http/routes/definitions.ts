import { PERMISSIONS } from "@noname/auth";
import { runtimeRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { parseLimitOffset } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import type { StateMachineDefinition } from "../../ports";
import type { RuntimeRouteDeps } from "./deps";

export function registerStateMachineTypeRoutes(routes: Hono, deps: RuntimeRouteDeps): void {
  const { engine } = deps;

  routes.get("/definitions", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RUNTIME_READ);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const { limit = 50, offset = 0 } = parseLimitOffset(c, { defaultLimit: 50, maxLimit: 200 });
    const all = await engine.listDefinitions(orgId);
    return ok(
      c,
      parseWire(
        runtimeRouteTable.definitions.response,
        all.slice(offset, offset + limit),
        "stateMachine definitions",
      ),
    );
  });

  routes.post("/definitions", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RUNTIME_DEFINE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const body = await c.req.json<StateMachineDefinition>();
    const saved = await engine.define(orgId, body);
    return created(
      c,
      parseWire(runtimeRouteTable.define.response, saved, "stateMachine definition"),
    );
  });

  routes.get("/definitions/:name", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RUNTIME_READ);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const definition = await engine.load(orgId, c.req.param("name"));
    return ok(
      c,
      parseWire(runtimeRouteTable.definition.response, definition, "stateMachine definition"),
    );
  });
}
