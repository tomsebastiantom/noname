import { PERMISSIONS } from "@noname/auth";
import {
  type FlagEvaluationInput,
  flagEvaluationInputSchema,
  flagsRouteTable,
} from "@noname/contracts";
import type { Hono } from "hono";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId, getUserId, requireHeaderOrgId } from "../../../../platform/org";
import { parseBody } from "../../../../platform/parse-body";
import { denyUnless } from "../../../auth/http/middleware";
import type { EvaluationSubject, FlagEvaluationContext } from "../../ports";
import type { FlagRouteDeps } from "./deps";

export function registerFlagEvaluateRoutes(routes: Hono, deps: FlagRouteDeps): void {
  const { service } = deps;

  routes.post("/evaluate", async (c) => {
    const raw: unknown = await c.req.json();
    if (hasLegacyEvaluationAliases(raw)) {
      return c.json(
        { error: "Legacy hash and segment fields are not supported for evaluation." },
        400,
      );
    }
    const orgId = requireHeaderOrgId(c);
    if (orgId instanceof Response) return orgId;
    const body = parseBody(flagEvaluationInputSchema.safeParse(raw), "flag evaluation");
    const context = routeContext(orgId, getUserId(c), body);
    const flagKeys = body.flagKeys ?? body.keys;
    const evaluations = await service.evaluate(orgId, context, flagKeys);
    return ok(c, parseWire(flagsRouteTable.evaluate.response, { evaluations }, "flag evaluation"));
  });

  routes.post("/evaluate-batch", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.STOREFRONT_VIEW);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const raw: unknown = await c.req.json();
    if (hasLegacyEvaluationAliases(raw)) {
      return c.json(
        { error: "Legacy hash and segment fields are not supported for evaluation." },
        400,
      );
    }
    const body = parseBody(flagEvaluationInputSchema.safeParse(raw), "flag evaluation batch");
    const contexts = (body.contexts ?? []).map((input) => routeContext(orgId, getUserId(c), input));
    const flagKeys = body.flagKeys ?? body.keys;
    const results = await service.evaluateBatch(orgId, contexts, flagKeys);
    return ok(
      c,
      parseWire(flagsRouteTable.evaluateBatch.response, { results }, "flag evaluation batch"),
    );
  });
}

/** Route boundary deliberately drops all client audience, properties and scope metadata. */
function routeContext(
  orgId: string,
  userId: string | undefined,
  input: Pick<FlagEvaluationInput, "subject" | "context" | "sessionKey">,
): Partial<FlagEvaluationContext> {
  const subject = trustedSubject(userId, input);
  return {
    orgId,
    subject,
    audienceKeys: [],
    contextProperties: {},
    schemaId: null,
    variantId: null,
  };
}

function trustedSubject(
  userId: string | undefined,
  input: Pick<FlagEvaluationInput, "subject" | "context" | "sessionKey">,
): EvaluationSubject {
  if (userId?.trim()) return { kind: "account", key: userId.trim() };

  const suppliedSubject = input.subject ?? input.context?.subject;
  const sessionKey =
    (suppliedSubject?.kind === "session" ? suppliedSubject.key : undefined) ?? input.sessionKey;
  if (typeof sessionKey === "string" && sessionKey.trim()) {
    return { kind: "session", key: sessionKey.trim() };
  }
  return { kind: "global", key: "global" };
}

function hasLegacyHashAlias(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return ["contextHash", "context_hash", "segment", "segmentHash", "hash"].some(
    (key) => key in value,
  );
}

/** The route reads both `context.subject` and the top-level subject; either may carry an alias. */
function hasLegacyContextAliases(context: unknown): boolean {
  if (hasLegacyHashAlias(context)) return true;
  if (!context || typeof context !== "object") return false;
  return hasLegacyHashAlias((context as { subject?: unknown }).subject);
}

/**
 * Refuse the legacy hash/segment aliases anywhere they could be supplied: the top level, a single
 * context (including `context.subject`), or a batch envelope plus its nested subject/context. Checked
 * before schema parsing so a schema that strips unknown subject keys cannot make an alias look absent.
 */
function hasLegacyEvaluationAliases(value: unknown): boolean {
  if (hasLegacyHashAlias(value)) return true;
  if (!value || typeof value !== "object") return false;
  const body = value as { subject?: unknown; context?: unknown; contexts?: unknown };
  if (hasLegacyHashAlias(body.subject) || hasLegacyContextAliases(body.context)) return true;
  if (!Array.isArray(body.contexts)) return false;
  return body.contexts.some((entry) => {
    if (hasLegacyHashAlias(entry)) return true;
    if (!entry || typeof entry !== "object") return false;
    const envelope = entry as { subject?: unknown; context?: unknown };
    return hasLegacyHashAlias(envelope.subject) || hasLegacyContextAliases(envelope.context);
  });
}
