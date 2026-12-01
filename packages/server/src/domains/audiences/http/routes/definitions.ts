import { PERMISSIONS } from "@noname/auth";
import { audienceRouteTable, createAudienceVersionInputSchema } from "@noname/contracts";
import { Hono } from "hono";
import { DomainError } from "../../../../platform/domain-error";
import { getOrgId, getUserId } from "../../../../platform/org";
import { parseBody } from "../../../../platform/parse-body";
import { parseWire } from "../../../../platform/parsed-response";
import { created, error, ok } from "../../../../platform/respond";
import { denyUnless } from "../../../auth/http/middleware";
import type { AudienceRuleService, DomainActivity } from "../../activity-rules";
import type {
  AudienceExperienceBindingService,
  ExperienceBindingInput,
} from "../../experience-attribution";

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
      const body = await c.req.json<{ key: string }>();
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
      const body = await c.req
        .json<{ sample?: Omit<DomainActivity, "orgId"> }>()
        .catch((): { sample?: Omit<DomainActivity, "orgId"> } => ({}));
      const sample = body.sample
        ? ({ ...body.sample, orgId: getOrgId(c) } as DomainActivity)
        : undefined;
      return ok(
        c,
        await service.validateVersion(
          getOrgId(c),
          c.req.param("key"),
          Number(c.req.param("version")),
          sample,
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
      return ok(
        c,
        await service.activateVersion(
          getOrgId(c),
          c.req.param("key"),
          Number(c.req.param("version")),
          getUserId(c),
        ),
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
    return ok(c, await service.listBindings(getOrgId(c), c.req.param("key")));
  });
  routes.post("/definitions/:key/experience-bindings", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    try {
      const body = await c.req.json<ExperienceBindingInput>();
      const input: ExperienceBindingInput = {
        pageKey: body.pageKey,
        locale: body.locale,
        schemaId: body.schemaId,
        variantId: body.variantId,
        goalEvent: body.goalEvent,
        attributionWindowDays: body.attributionWindowDays,
      };
      return created(
        c,
        await service.createBinding(getOrgId(c), c.req.param("key"), getUserId(c), input),
      );
    } catch (e) {
      return badRequest(c, e);
    }
  });
  routes.post("/definitions/:key/experience-bindings/:version/activate", async (c) => {
    const denied = await protect(c);
    if (denied) return denied;
    try {
      return ok(
        c,
        await service.activateBinding(
          getOrgId(c),
          c.req.param("key"),
          Number(c.req.param("version")),
          getUserId(c),
        ),
      );
    } catch (e) {
      return badRequest(c, e);
    }
  });
  return routes;
}
