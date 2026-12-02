import { PERMISSIONS } from "@noname/auth";
import {
  audienceRouteTable,
  audienceVersionValidationInputSchema,
  createAudienceDefinitionInputSchema,
  createAudienceVersionInputSchema,
  experienceBindingInputSchema,
} from "@noname/contracts";
import { Hono } from "hono";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, error, ok } from "../../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../../platform/org";
import { parseBody } from "../../../../platform/parse-body";
import { denyUnless } from "../../../auth/http/middleware";
import type { AudienceRuleService } from "../../activity-rules";
import type { AudienceExperienceBindingService } from "../../experience-attribution";

type AudienceDefinitionRoutesService = AudienceRuleService & AudienceExperienceBindingService;

export function createAudienceDefinitionRoutes(service: AudienceDefinitionRoutesService): Hono {
  const routes = new Hono();
  const protect = async (c: Parameters<typeof denyUnless>[0]) =>
    denyUnless(c, PERMISSIONS.TENANT_MANAGE);
  const badRequest = (c: Parameters<typeof error>[0], e: unknown) => {
    // A coded error keeps its status and code (the envelope exposes both); only unclassified failures become a bare 400.
    if (e instanceof DomainError) throw e;
    return error(c, e instanceof Error ? e.message : "Invalid request", 400);
  };

  routes.get("/activity-types", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        audienceRouteTable.activityTypes.response,
        service.activityTypes.list(),
        "audience activity types",
      ),
    );
  });
  routes.get("/definitions", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        audienceRouteTable.list.response,
        await service.listDefinitions(getOrgId(c)),
        "audience definitions",
      ),
    );
  });
  routes.post("/definitions", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    try {
      const body = parseBody(
        createAudienceDefinitionInputSchema.safeParse(await c.req.json<unknown>()),
        "audience definition",
      );
      const created_ = await service.createDefinition(getOrgId(c), body.key, getUserId(c));
      return created(
        c,
        parseWire(audienceRouteTable.create.response, created_, "audience definition"),
      );
    } catch (e) {
      return badRequest(c, e);
    }
  });
  routes.get("/definitions/:key", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    const value = await service.getDefinition(getOrgId(c), c.req.param("key"));
    return value
      ? ok(c, parseWire(audienceRouteTable.byKey.response, value, "audience definition"))
      : error(c, "Audience definition not found", 404);
  });
  routes.post("/definitions/:key/versions", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    try {
      const body = await c.req.json<unknown>();
      const input = {
        ...parseBody(createAudienceVersionInputSchema.safeParse(body), "audience version"),
        createdBy: getUserId(c),
      };
      const version = await service.createVersion(getOrgId(c), c.req.param("key"), input);
      return created(
        c,
        parseWire(audienceRouteTable.createVersion.response, version, "audience version"),
      );
    } catch (e) {
      return badRequest(c, e);
    }
  });
  routes.post("/definitions/:key/versions/:version/validate", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    try {
      const raw = await c.req.json<unknown>().catch(() => ({}));
      const body = parseBody(
        audienceVersionValidationInputSchema.safeParse(raw),
        "audience version validation",
      );
      // The schema's output is the domain shape (occurredAt coerced to a Date), so nothing is asserted here.
      const sample = body.sample ? { ...body.sample, orgId: getOrgId(c) } : undefined;
      const report = await service.validateVersion(
        getOrgId(c),
        c.req.param("key"),
        Number(c.req.param("version")),
        sample,
      );
      return ok(
        c,
        parseWire(
          audienceRouteTable.validateVersion.response,
          report,
          "audience version validation",
        ),
      );
    } catch (e) {
      return badRequest(c, e);
    }
  });
  routes.post("/definitions/:key/versions/:version/activate", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    try {
      const version = await service.activateVersion(
        getOrgId(c),
        c.req.param("key"),
        Number(c.req.param("version")),
        getUserId(c),
      );
      return ok(
        c,
        parseWire(audienceRouteTable.activateVersion.response, version, "audience version"),
      );
    } catch (e) {
      return badRequest(c, e);
    }
  });
  routes.post("/definitions/:key/disable", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    const value = await service.setStatus(
      getOrgId(c),
      c.req.param("key"),
      "disabled",
      getUserId(c),
    );
    return value
      ? ok(c, parseWire(audienceRouteTable.disable.response, value, "audience definition"))
      : error(c, "Audience definition not found", 404);
  });
  routes.delete("/definitions/:key", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    const value = await service.setStatus(
      getOrgId(c),
      c.req.param("key"),
      "archived",
      getUserId(c),
    );
    return value
      ? ok(c, parseWire(audienceRouteTable.archive.response, value, "audience definition"))
      : error(c, "Audience definition not found", 404);
  });
  routes.get("/definitions/:key/experience-bindings", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    const bindings = await service.listBindings(getOrgId(c), c.req.param("key"));
    return ok(
      c,
      parseWire(
        audienceRouteTable.listExperienceBindings.response,
        bindings,
        "experience bindings",
      ),
    );
  });
  routes.post("/definitions/:key/experience-bindings", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    try {
      const body = await c.req.json<unknown>();
      const input = parseBody(experienceBindingInputSchema.safeParse(body), "experience binding");
      const binding = await service.createBinding(
        getOrgId(c),
        c.req.param("key"),
        getUserId(c),
        input,
      );
      return created(
        c,
        parseWire(
          audienceRouteTable.createExperienceBinding.response,
          binding,
          "experience binding",
        ),
      );
    } catch (e) {
      return badRequest(c, e);
    }
  });
  routes.post("/definitions/:key/experience-bindings/:version/activate", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    try {
      const binding = await service.activateBinding(
        getOrgId(c),
        c.req.param("key"),
        Number(c.req.param("version")),
        getUserId(c),
      );
      return ok(
        c,
        parseWire(
          audienceRouteTable.activateExperienceBinding.response,
          binding,
          "experience binding",
        ),
      );
    } catch (e) {
      return badRequest(c, e);
    }
  });
  return routes;
}
