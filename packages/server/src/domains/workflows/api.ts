import { Hono } from "hono";
import { z } from "zod";
import { ok } from "../../shared/respond";
import { requireAuthenticatedUser } from "../auth/guards";
import { workflowCapabilities } from "./capabilities";
import { validateWorkflowDocument, WORKFLOW_DRIVERS } from "./document";

/**
 * `/api/workflows` — P0 is the published contract, not execution:
 *
 * - `GET /capabilities` is what the builder and the agent both read. One endpoint, one answer, so the
 *   palette cannot offer a step the validator rejects.
 * - `POST /validate` is the publish gate's engine, available while editing. It returns **200 with a
 *   verdict**, because it is a query: a builder asks, an agent retries on the issue list. The publish
 *   route (P1, with the definitions table) turns `valid: false` into a 422 with the same issues.
 *
 * Both require an authenticated caller. No tenant data is read or written — a definition is data the
 * caller already holds — so the permission that will guard *publishing* (`machines:define`, until
 * RFC-005 names one) is deliberately not required here: an agent drafts and validates, a human
 * publishes.
 */
export function createWorkflowsRoutes() {
  const routes = new Hono();

  routes.get("/capabilities", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    return ok(c, workflowCapabilities());
  });

  routes.post("/validate", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    const body = await c.req.json().catch(() => null);
    const parsed = z
      .strictObject({
        document: z.unknown(),
        driver: z.enum(WORKFLOW_DRIVERS).optional(),
      })
      .safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid validation request", details: parsed.error.flatten() }, 400);
    }

    const result = validateWorkflowDocument(parsed.data.document, {
      driver: parsed.data.driver,
    });
    return ok(c, {
      valid: result.valid,
      issues: result.issues,
      document: result.valid ? result.document : null,
    });
  });

  return routes;
}
