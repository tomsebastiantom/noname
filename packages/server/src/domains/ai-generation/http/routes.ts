import { PERMISSIONS } from "@noname/auth";
import {
  aiGenerationRouteTable,
  generateFormRequestSchema,
  generateWorkflowRequestSchema,
} from "@noname/contracts/ai";
import { Hono } from "hono";
import { parseWire } from "../../../kernel/http/parsed-response";
import { ok } from "../../../kernel/http/respond";
import { requireHeaderOrgId } from "../../../platform/org";
import { parseBody } from "../../../platform/parse-body";
import { requireHumanPermission } from "../../auth/http/middleware";
import type { AIPipeline, WorkflowDraftContext } from "../ports";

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
export function createAIGenerationRoutes(
  pipeline: Pick<AIPipeline, "generateForm" | "generateWorkflow">,
  options: { workflow?: WorkflowDraftContext } = {},
): Hono {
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

  /**
   * A workflow-document proposal (DECISION-WORKFLOW-AUTHORING-UX D7). Same permission grain as an authoring write
   * (`runtime:define`), same rule as the form target: a proposal is never a stored workflow. Composition supplies the
   * validator, which is `validateWorkflowDocument` — the publish gate itself, not a second validator.
   */
  routes.post("/generate-workflow", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.RUNTIME_DEFINE);
    if (auth instanceof Response) return auth;
    const orgId = requireHeaderOrgId(c);
    if (orgId instanceof Response) return orgId;
    if (!options.workflow) {
      return c.json(
        {
          error: "Workflow generation is not configured on this deployment",
          code: "SERVICE_UNAVAILABLE",
        },
        503,
      );
    }
    const body = parseBody(
      generateWorkflowRequestSchema.safeParse(await c.req.json().catch(() => null)),
      "workflow generation request",
    );
    const result = await pipeline.generateWorkflow(orgId, {
      prompt: body.prompt,
      ...(body.base ? { base: body.base } : {}),
      context: options.workflow,
    });
    return ok(
      c,
      parseWire(aiGenerationRouteTable.generateWorkflow.response, result, "generated workflow"),
    );
  });

  return routes;
}
