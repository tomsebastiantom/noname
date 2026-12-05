import { PERMISSIONS } from "@noname/auth";
import { contentTypeRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";

export function registerContentTypeRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { contentTypes } = deps.service;

  routes.post("/content-types", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.AUTH_MANAGE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const { name, schema } = await c.req.json<{ name: string; schema: Record<string, unknown> }>();
    const createdType = await contentTypes.create(orgId, name, schema as never);
    return created(
      c,
      parseWire(contentTypeRouteTable.create.response, createdType, "content type"),
    );
  });

  routes.get("/content-types", async (c) => {
    const orgId = getOrgId(c);
    return ok(
      c,
      parseWire(
        contentTypeRouteTable.list.response,
        await contentTypes.list(orgId),
        "content types",
      ),
    );
  });

  routes.get("/content-types/:name", async (c) => {
    const orgId = getOrgId(c);
    const found = await contentTypes.get(orgId, c.req.param("name"));
    return found
      ? ok(c, parseWire(contentTypeRouteTable.get.response, found, "content type"))
      : notFound(c);
  });

  routes.put("/content-types/:name", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.AUTH_MANAGE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const { schema } = await c.req.json<{ schema: Record<string, unknown> }>();
    const updated = await contentTypes.update(orgId, c.req.param("name"), schema as never);
    return ok(c, parseWire(contentTypeRouteTable.update.response, updated, "content type"));
  });
}
