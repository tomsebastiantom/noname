import { PERMISSIONS } from "@noname/auth";
import { aiGenerationRouteTable, generateFormRequestSchema } from "@noname/contracts/ai";
import { Hono } from "hono";
import { parseWire } from "../../../kernel/http/parsed-response";
import { ok } from "../../../kernel/http/respond";
import { requireHeaderOrgId } from "../../../platform/org";
import { parseBody } from "../../../platform/parse-body";
import { requireHumanPermission } from "../../auth/http/middleware";
import type { AIPipeline } from "../ports";

/**
 * The AI generation surface: one route, because RFC-FORM-004 is one target with one verb.
 *
 * `CONTENT_DRAFT_WRITE` is the permission, not a new AI key: a generated form is a draft edit, and the
 * people who may author a form by hand are exactly the people who may author one from a sentence.
 * The route cannot publish, create or update a form even if asked — there is no such handler here, and
 * `generateForm` returns a proposal. The write is the ordinary forms route, with its ordinary gate.
 *
 * Mounting is the integrator's hot-file step (`bootstrap.ts`); see the L14 handoff.
 */
export function createAIGenerationRoutes(pipeline: Pick<AIPipeline, "generateForm">): Hono {
  const routes = new Hono();

  routes.post("/generate-form", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = requireHeaderOrgId(c);
    if (orgId instanceof Response) return orgId;

    // Parsed at the wire (CON-01): an oversized description, a malformed draft or an unknown context
    // key is a 400 here, not a prompt the model has to cope with.
    const body = parseBody(
      generateFormRequestSchema.safeParse(await c.req.json()),
      "form generation request",
    );

    const result = await pipeline.generateForm(orgId, {
      prompt: body.prompt,
      ...(body.base ? { base: body.base } : {}),
      ...(body.context ? { context: body.context } : {}),
    });

    return ok(c, parseWire(aiGenerationRouteTable.generateForm.response, result, "generated form"));
  });

  return routes;
}
