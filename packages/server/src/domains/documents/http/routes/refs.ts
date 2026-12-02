import { documentRefRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { parseRefIdsParam } from "../../../../kernel/documents/refs/resolve";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import type { DocumentsRouteDeps } from "./deps";

export function registerRefRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { resolveRefs, findInboundRefs } = deps.service;

  routes.get("/ref-backrefs", async (c) => {
    const orgId = getOrgId(c);
    const documentId = c.req.query("documentId")?.trim();
    if (!documentId) {
      return c.json({ error: "missing ?documentId= document row id" }, 400);
    }
    const hits = await findInboundRefs(orgId, documentId);
    return ok(c, parseWire(documentRefRouteTable.backrefs.response, hits, "inbound refs"));
  });

  routes.get("/resolve-refs", async (c) => {
    const orgId = getOrgId(c);
    const ids = parseRefIdsParam(c.req.query("ids"));
    if (ids.length === 0) {
      return c.json({ error: "missing ?ids= comma-separated document row ids" }, 400);
    }
    const locale = c.req.query("locale") || undefined;
    const environment = c.req.query("environment") === "preview" ? "preview" : "live";
    const snapshotId = c.req.query("snapshot")?.trim() || null;
    if (environment === "preview" && !snapshotId) {
      return c.json({ error: "preview refs require ?snapshot=<id>" }, 400);
    }
    const resolved = await resolveRefs(orgId, ids, locale, { environment, snapshotId });
    return ok(c, parseWire(documentRefRouteTable.resolveRefs.response, resolved, "resolved refs"));
  });
}
