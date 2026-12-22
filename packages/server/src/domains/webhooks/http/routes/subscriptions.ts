import { PERMISSIONS } from "@noname/auth";
import {
  webhookOutboundDeliveriesPageSchema,
  webhookOutboundDeliveryListQuerySchema,
  webhookSubscriptionListQuerySchema,
  webhookSubscriptionsPageSchema,
} from "@noname/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { parseBody } from "../../../../platform/parse-body";
import { requireHumanPermission } from "../../../auth/http/middleware";
import {
  assertWebhookCursorPosition,
  WEBHOOK_DELIVERIES_CURSOR_KIND,
  WEBHOOK_SUBSCRIPTIONS_CURSOR_KIND,
  type WebhookListPageRequest,
  webhookCursorCodec,
  webhookListFingerprint,
} from "../../pagination";
import type { WebhooksService } from "../../ports";

const upsertSubscriptionSchema = z.object({
  url: z.string().url().max(2048),
  eventTypes: z.array(z.string().trim().min(1).max(128)).min(1).max(50),
  enabled: z.boolean().optional(),
  description: z.string().max(500).optional(),
  signingSecret: z.string().min(16).max(256).optional(),
});

const deliverOutboundSchema = z.object({
  eventType: z.string().trim().min(1).max(128),
  payload: z.record(z.string(), z.unknown()),
  eventId: z.string().trim().min(1).max(128).optional(),
});

export function registerWebhookSubscriptionRoutes(
  routes: Hono,
  service: WebhooksService,
  options: { cursorCodec?: CursorCodec } = {},
): void {
  routes.get("/subscriptions", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const parsed = webhookSubscriptionListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "webhook subscriptions query",
        issue?.message ?? "Invalid webhook subscriptions query",
      );
    }
    let pageRequest: WebhookListPageRequest = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      // Decode only when a cursor is supplied: first/final pages need no cursor keys.
      const request = parsePageRequest<CursorPosition>(c, {
        codec: options.cursorCodec ?? webhookCursorCodec(),
        kind: WEBHOOK_SUBSCRIPTIONS_CURSOR_KIND,
        fingerprint: webhookListFingerprint(),
        defaultLimit: 50,
        maxLimit: 200,
      });
      pageRequest = {
        limit: request.limit,
        position: request.position === null ? null : assertWebhookCursorPosition(request.position),
      };
    }
    const page = await service.listSubscriptions(orgId, pageRequest);
    return ok(c, parseWire(webhookSubscriptionsPageSchema, page, "webhook subscriptions"));
  });

  routes.post("/subscriptions", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);

    const body = parseBody(
      upsertSubscriptionSchema.safeParse(await c.req.json()),
      "webhook subscription",
    );

    try {
      return created(c, await service.upsertSubscription(orgId, null, body, auth.userId));
    } catch (err) {
      const message = err instanceof Error ? err.message : "create failed";
      return c.json({ error: message }, 400);
    }
  });

  routes.put("/subscriptions/:subscriptionId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);

    const body = parseBody(
      upsertSubscriptionSchema.safeParse(await c.req.json()),
      "webhook subscription",
    );

    try {
      return ok(
        c,
        await service.upsertSubscription(orgId, c.req.param("subscriptionId"), body, auth.userId),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "update failed";
      return c.json({ error: message }, 400);
    }
  });

  routes.delete("/subscriptions/:subscriptionId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);

    try {
      await service.deleteSubscription(orgId, c.req.param("subscriptionId"));
      return ok(c, { deleted: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "delete failed";
      return c.json({ error: message }, 400);
    }
  });

  routes.get("/outbound/deliveries", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);

    const parsed = webhookOutboundDeliveryListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "webhook outbound deliveries query",
        issue?.message ?? "Invalid webhook outbound deliveries query",
      );
    }
    let pageRequest: WebhookListPageRequest = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: options.cursorCodec ?? webhookCursorCodec(),
        kind: WEBHOOK_DELIVERIES_CURSOR_KIND,
        fingerprint: webhookListFingerprint(),
        defaultLimit: 50,
        maxLimit: 200,
      });
      pageRequest = {
        limit: request.limit,
        position: request.position === null ? null : assertWebhookCursorPosition(request.position),
      };
    }
    const page = await service.listOutboundDeliveries(orgId, pageRequest);
    return ok(
      c,
      parseWire(webhookOutboundDeliveriesPageSchema, page, "webhook outbound deliveries"),
    );
  });

  routes.post("/outbound/deliveries", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);

    const body = parseBody(
      deliverOutboundSchema.safeParse(await c.req.json()),
      "webhook outbound delivery",
    );

    try {
      return ok(
        c,
        await service.deliverOutbound(orgId, body.eventType, body.payload, body.eventId),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "deliver failed";
      return c.json({ error: message }, 400);
    }
  });

  routes.post("/outbound/deliveries/:deliveryId/retry", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);

    try {
      return ok(c, await service.retryOutboundDelivery(orgId, c.req.param("deliveryId")));
    } catch (err) {
      const message = err instanceof Error ? err.message : "retry failed";
      return c.json({ error: message }, 400);
    }
  });
}
