import { PERMISSIONS } from "@noname/auth";
import { runtimeRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { z } from "zod";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { error, ok } from "../../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../../platform/org";
import { parseBody } from "../../../../platform/parse-body";
import { denyUnless } from "../../../auth/http/middleware";
import type { GuardTranslation } from "../../../workflows/compile";
import { applyCompilation, gateRefusal } from "../../../workflows/compile-apply";
import {
  type CompilationPlanResult,
  type CompilationSource,
  planVersionCompilation,
} from "../../../workflows/compile-plan";
import type { WorkflowRunStore } from "../../../workflows/ports";
import type { WorkflowService } from "../../../workflows/service";
import type { StateMachineVersionLifecycle } from "../../ports";

/**
 * **Publish a state machine version** (RFC-WORKFLOW-008 §4, D1/D2/D3/D4).
 *
 * A state machine version is data; the engine only runs published workflow documents. So publishing is not a flag flip:
 * inside one request the server compiles **this version's** documents and publishes them through RFC-005's lifecycle,
 * attributed to the caller, and only then records the version row's lifecycle. That is why the route owns a compile
 * step instead of setting a column.
 *
 * The order is the guarantee:
 *
 * 1. the actor is the authenticated user (`getUserId`, the same accessor the instance routes use) and the permission is
 *    `define`'s — a machine publish is a runtime definition write, not a new capability;
 * 2. the requested version row is loaded (head when the body omits `version`) — a version that does not exist is a 404,
 *    never a fallback to the current definition;
 * 3. the plan is built over **exactly that source** and the tenant's existing documents, and `gateRefusal` runs before
 *    anything is written: a refused definition, a document-name collision or a parity failure is a 409 and leaves both
 *    `workflow_documents` and the version row untouched (D3 — no half-live machine);
 * 4. `applyCompilation` writes through the workflow service (`createWorkflowService`), so the RFC-005 lifecycle is
 *    honoured — author → publish, human-only — and no bypass exists;
 * 5. the version row is marked `published` with the caller and the time. A **re-publish** is idempotent: the plan reuses
 *    every document, so no document is written and an already-published row is not rewritten (the first publisher and
 *    the first publish time stay the audit truth).
 *
 * The response reports the counts (D4) so a caller can tell "published 13" from "reused 13"; `refused` is always empty on
 * a 200 because a refusal is the 409 above.
 */
export interface RuntimePublishDeps {
  /** The `state_machine_versions` lifecycle: `createStateMachineVersionLifecycle(db)` in production. */
  versions: StateMachineVersionLifecycle;
  /** The tenant's existing workflow documents, read for the plan: the same store the runtime's document map uses. */
  documents: Pick<WorkflowRunStore, "listDocuments">;
  /** The RFC-005 lifecycle. `createWorkflowService({ store, ports: {} })` — the normal service, not a writer beside it. */
  service: Pick<WorkflowService, "publish" | "createGeneratedWorkflow" | "saveGeneratedDraft">;
  /** The declared guard equivalences the translation needs (the cart's, from `verticals/commerce`). */
  guards?: readonly GuardTranslation[];
}

export function createRuntimePublishRoutes(deps: RuntimePublishDeps): Hono {
  const publishBodySchema = z.object({ version: z.number().int().positive().optional() }).strict();

  const routes = new Hono();

  routes.post("/definitions/:name/publish", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RUNTIME_DEFINE);
    if (denied) return denied;

    // The caller is the attribution: no default identity, no "system" publisher. An unauthenticated request is a 401
    // rather than a document authored under an empty id.
    const actor = getUserId(c)?.trim();
    if (!actor) return error(c, "Authentication required", 401);

    const orgId = getOrgId(c);
    const name = c.req.param("name");

    // `parseBody` throws the repo's coded 400 for a malformed or invalid body instead of silently publishing the head.
    const body = parseBody(publishBodySchema.safeParse(await c.req.json()), "publish payload");
    const requested = body.version;

    const row = await deps.versions.findVersion(
      orgId,
      name,
      requested === undefined ? undefined : requested,
    );
    if (!row) {
      return error(c, `state machine version ${requested ?? "(head)"} of "${name}" not found`, 404);
    }

    const source: CompilationSource = {
      orgId: row.orgId,
      name: row.name,
      version: row.version,
      definition: row.definition,
    };
    const result = await planVersionCompilation(
      { targets: deps.documents, ...(deps.guards ? { guards: deps.guards } : {}) },
      source,
    );

    // The gates run **before** the write: a machine whose events cannot all run is not published, and neither its
    // documents nor its version row move.
    const gate = gateRefusal(result);
    if (gate) return error(c, refusalMessage(result, gate), 409, "PUBLISH_REFUSED");

    const applied = await applyCompilation({
      result,
      service: deps.service,
      actor: { kind: "human", id: actor },
    });
    if (!applied.ok) return error(c, applied.reason, 409, "PUBLISH_REFUSED");

    // Publish is one-way: an already-published row keeps its first publisher and first publish time. Re-publishing
    // therefore writes nothing (the plan reused every document), which is what makes a re-seed and a retry idempotent.
    const persisted =
      row.status === "published"
        ? row
        : await deps.versions.markVersionPublished(
            row.orgId,
            row.name,
            row.version,
            actor,
            new Date(),
          );

    return ok(
      c,
      parseWire(
        runtimeRouteTable.publish.response,
        {
          stateMachine: persisted.name,
          version: persisted.version,
          published: applied.counts.published,
          // A re-publish writes nothing: every document is `reuse`, so nothing is `published`.
          reused: result.plan.counts.reuse,
          // On success nothing was refused ? a refusal is a 409 with the reasons, never a 200 with a partial list.
          refused: [],
        },
        "state machine publish",
      ),
    );
  });

  return routes;
}

/**
 * The 409 sentence: the gate's summary plus **which construct** failed (RFC-WORKFLOW-008 §4 D3 names the refused
 * construct). The plan already carries the typed detail, so the route assembles it rather than re-deriving it.
 */
function refusalMessage(result: CompilationPlanResult, gate: string): string {
  const details = [
    ...result.plan.refused.map(
      (refused) =>
        `${refused.stateMachine} v${refused.stateMachineVersion}: ${refused.code}${
          refused.constructs.length > 0 ? ` (${refused.constructs.join("; ")})` : ""
        }`,
    ),
    ...result.plan.collisions.map(
      (collision) => `${collision.documentName} claimed by ${collision.identities.join(", ")}`,
    ),
    ...result.parity
      .filter((row) => !row.ok)
      .flatMap((row) =>
        row.differences.map(
          (difference) => `${row.stateMachine} v${row.stateMachineVersion} parity ${difference}`,
        ),
      ),
  ];
  return details.length > 0 ? `${gate}: ${details.join("; ")}` : gate;
}
