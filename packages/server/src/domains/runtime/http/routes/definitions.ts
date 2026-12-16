import { PERMISSIONS } from "@noname/auth";
import { runtimeRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { type CursorPosition, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import {
  assertStateMachineDefinitionCursorPosition,
  RUNTIME_DEFINITIONS_LIST_CURSOR_KIND,
  RUNTIME_LIST_PAGE_LIMIT,
  runtimeCursorCodec,
  runtimeDefinitionsListFingerprint,
} from "../../pagination";
import type { StateMachineDefinition } from "../../ports";
import { rejectUnknownPageQuery, runtimePageError } from "../page-errors";
import type { RuntimeRouteDeps } from "./deps";

export function registerStateMachineTypeRoutes(routes: Hono, deps: RuntimeRouteDeps): void {
  const { engine } = deps;

  routes.get("/definitions", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RUNTIME_READ);
    if (denied) return denied;
    const rejected = rejectUnknownPageQuery(c);
    if (rejected) return rejected;
    const orgId = getOrgId(c);
    try {
      const request = parsePageRequest<CursorPosition>(c, {
        ...RUNTIME_LIST_PAGE_LIMIT,
        codec: deps.cursorCodec ?? runtimeCursorCodec(),
        kind: RUNTIME_DEFINITIONS_LIST_CURSOR_KIND,
        fingerprint: runtimeDefinitionsListFingerprint(),
      });
      const position =
        request.position === null
          ? null
          : assertStateMachineDefinitionCursorPosition(request.position);
      const page = await engine.listDefinitions(orgId, { limit: request.limit, position });
      return ok(
        c,
        parseWire(runtimeRouteTable.definitions.response, page, "stateMachine definitions"),
      );
    } catch (cause) {
      return runtimePageError(c, cause);
    }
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
