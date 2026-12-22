import { PERMISSIONS } from "@noname/auth";
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  notificationRouteTable,
  pageQueryFields,
} from "@noname/contracts";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { requirePublicActor } from "../../../kernel/auth/public-actor";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import { DomainError, ValidationError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../kernel/http/pagination";
import { parseWire } from "../../../kernel/http/parsed-response";
import { ok } from "../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../platform/org";
import { parseBody } from "../../../platform/parse-body";
import { requireAuthenticatedUser, requireHumanPermission } from "../../auth/http/middleware";
import {
  assertNotificationCursorPosition,
  NOTIFICATION_CONTACTS_CURSOR_KIND,
  NOTIFICATION_DELIVERIES_CURSOR_KIND,
  NOTIFICATION_INBOX_CURSOR_KIND,
  NOTIFICATION_SCHEDULED_CURSOR_KIND,
  type NotificationListPageRequest,
  notificationContactsFingerprint,
  notificationCursorCodec,
  notificationDeliveriesFingerprint,
  notificationInboxFingerprint,
  notificationScheduledFingerprint,
} from "../pagination";
import type { NotificationsService } from "../ports";
import { notificationPreferencesUpdateSchema } from "../preferences";
import { verifyUnsubscribeToken } from "../unsubscribe-token";
import { registerNotificationsStreamRoutes } from "./routes/stream";
import { registerCommsWebhookRoutes } from "./routes/webhooks";
import { renderUnsubscribePage } from "./unsubscribe-page";

const listDeliveriesSchema = z.strictObject({
  status: z.string().optional(),
  includeEvents: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
  ...pageQueryFields({ defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT }),
});

const listInboxSchema = z.strictObject({
  unreadOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
  ...pageQueryFields({ defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT }),
});

const listContactsSchema = z.strictObject(
  pageQueryFields({ defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT }),
);

const listScheduledSchema = z.strictObject(
  pageQueryFields({ defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT }),
);

const contactDecisionSchema = z.object({
  channel: z.enum(["email", "sms", "push", "in_app"]),
  purpose: z.enum(["transactional", "service", "marketing"]),
});

const registerDeviceSchema = z.object({
  platform: z.enum(["ios", "android", "web"]),
  token: z.string().trim().min(16).max(4096),
});

const broadcastSchema = z.object({
  audienceKey: z.string().trim().min(1).max(64),
  trigger: z.string().trim().min(1).max(100),
  variables: z.record(z.string(), z.string()).optional(),
  limit: z.number().int().min(1).max(5000).optional(),
});

const contactTimezoneSchema = z.object({
  email: z.email(),
  timezone: z.string().trim().min(1).max(64),
});

export function createNotificationsRoutes(
  service: NotificationsService,
  deps: {
    tenantSettings?: Pick<TenantSettingsService, "get">;
    /** Shared opaque cursor codec; tests inject a fixed key, absent resolves env lazily. */
    cursorCodec?: CursorCodec;
  } = {},
) {
  const routes = new Hono();
  const resolveCursorCodec = () => deps.cursorCodec ?? notificationCursorCodec();
  const pageOptions = { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT };

  /**
   * Parse a strict list query (filters + standard page fields). Invalid `limit`/`cursor` keep the
   * shared named 400 codes; legacy/unknown fields such as `offset` and invalid filters are a 400.
   */
  function parseListQuery<T extends z.ZodType>(c: Context, schema: T): z.infer<T> {
    const parsed = schema.safeParse(c.req.query());
    if (parsed.success) return parsed.data;
    if (
      parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
    ) {
      parsePageQuery(c, pageOptions);
    }
    const issue = parsed.error.issues[0];
    throw new ValidationError(
      issue?.path.join(".") || "query",
      issue?.message ?? "Invalid notification list query",
    );
  }

  /**
   * Resolve the page request, decoding the cursor only when one was supplied: a first/final page
   * must work without provisioning cursor keys.
   */
  function pageForRoute(
    c: Context,
    binding: { kind: string; fingerprint: string },
  ): NotificationListPageRequest {
    const query = parsePageQuery(c, pageOptions);
    if (query.cursor === null) {
      return { limit: query.limit, position: null };
    }
    const request = parsePageRequest<CursorPosition>(c, {
      codec: resolveCursorCodec(),
      kind: binding.kind,
      fingerprint: binding.fingerprint,
      ...pageOptions,
    });
    return {
      limit: request.limit,
      position:
        request.position === null ? null : assertNotificationCursorPosition(request.position),
    };
  }

  routes.get("/preferences", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const userId = getUserId(c) || auth.userId;
    if (!orgId || !userId) {
      return c.json({ error: "org and user required" }, 400);
    }
    const preferences = await service.getPreferences(orgId, userId);
    return ok(
      c,
      parseWire(
        notificationRouteTable.getPreferences.response,
        preferences,
        "notification preferences",
      ),
    );
  });

  routes.put("/preferences", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const userId = getUserId(c) || auth.userId;
    if (!orgId || !userId) {
      return c.json({ error: "org and user required" }, 400);
    }
    const body = parseBody(
      notificationPreferencesUpdateSchema.safeParse(await c.req.json()),
      "notification preferences",
    );
    const updated = await service.updatePreferences(orgId, userId, body);
    return ok(
      c,
      parseWire(
        notificationRouteTable.updatePreferences.response,
        updated,
        "notification preferences",
      ),
    );
  });

  routes.get("/deliveries", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }

    const query = parseListQuery(c, listDeliveriesSchema);
    const filter = {
      ...(query.status ? { status: query.status } : {}),
      includeEvents: query.includeEvents,
    };
    const page = pageForRoute(c, {
      kind: NOTIFICATION_DELIVERIES_CURSOR_KIND,
      fingerprint: notificationDeliveriesFingerprint(filter),
    });
    const deliveries = await service.listDeliveries(orgId, filter, page);
    return ok(
      c,
      parseWire(notificationRouteTable.deliveries.response, deliveries, "notification deliveries"),
    );
  });

  routes.post("/deliveries/:deliveryId/retry", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }

    let retried: Awaited<ReturnType<typeof service.retryDelivery>>;
    try {
      retried = await service.retryDelivery(orgId, c.req.param("deliveryId"));
    } catch (err) {
      // A domain error keeps its code; only an unclassified failure becomes a bare 400.
      if (err instanceof DomainError) throw err;
      const message = err instanceof Error ? err.message : "retry failed";
      return c.json({ error: message }, 400);
    }
    return ok(
      c,
      parseWire(
        notificationRouteTable.retryDelivery.response,
        retried,
        "notification delivery retry",
      ),
    );
  });

  routes.get("/contacts", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }

    parseListQuery(c, listContactsSchema);
    const page = pageForRoute(c, {
      kind: NOTIFICATION_CONTACTS_CURSOR_KIND,
      fingerprint: notificationContactsFingerprint(),
    });
    const contacts = await service.listContacts(orgId, page);
    return ok(
      c,
      parseWire(notificationRouteTable.contacts.response, contacts, "notification contacts"),
    );
  });

  routes.get("/contacts/observe-report", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }
    return ok(
      c,
      parseWire(
        notificationRouteTable.observeReport.response,
        await service.observeReport(orgId),
        "notification observe report",
      ),
    );
  });

  routes.get("/contacts/:contactId/decision", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }

    const query = contactDecisionSchema.safeParse({
      channel: c.req.query("channel"),
      purpose: c.req.query("purpose"),
    });
    if (!query.success) {
      return c.json({ error: "Invalid query" }, 400);
    }

    const decision = await service.explainContact(orgId, c.req.param("contactId"), query.data);
    return ok(
      c,
      parseWire(
        notificationRouteTable.contactDecision.response,
        decision,
        "notification contact decision",
      ),
    );
  });

  routes.post("/contacts/:contactId/withdraw-marketing", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }
    return ok(
      c,
      parseWire(
        notificationRouteTable.withdrawMarketingConsent.response,
        await service.withdrawMarketingConsent(orgId, c.req.param("contactId")),
        "notification consent withdrawal",
      ),
    );
  });

  routes.delete("/contacts/:contactId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }
    return ok(
      c,
      parseWire(
        notificationRouteTable.deleteContact.response,
        await service.deleteContact(orgId, c.req.param("contactId")),
        "notification contact deletion",
      ),
    );
  });

  routes.post("/devices", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const userId = getUserId(c) || auth.userId;
    if (!orgId || !userId) {
      return c.json({ error: "org and user required" }, 400);
    }
    const body = parseBody(registerDeviceSchema.safeParse(await c.req.json()), "device");
    const device = await service.registerDevice(orgId, userId, body);
    return ok(
      c,
      parseWire(notificationRouteTable.registerDevice.response, device, "notification device"),
    );
  });

  routes.delete("/devices/:deviceId", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const userId = getUserId(c) || auth.userId;
    if (!orgId || !userId) {
      return c.json({ error: "org and user required" }, 400);
    }
    const removed = await service.removeDevice(orgId, userId, c.req.param("deviceId"));
    return removed
      ? ok(
          c,
          parseWire(
            notificationRouteTable.removeDevice.response,
            { removed: true },
            "device removal",
          ),
        )
      : c.json({ error: "Not found" }, 404);
  });

  // Guest timezone capture at checkout (RFC-COMMS-003). Public with a publishable key: the whole
  // point is a person who has no account and no session.
  routes.post("/contact/timezone", async (c) => {
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }
    if (!deps.tenantSettings) {
      return c.json({ error: "public contact capture is not configured" }, 503);
    }
    const actor = await requirePublicActor(c, orgId, deps.tenantSettings);
    if (!actor) {
      return c.json({ error: "Valid publishable key required" }, 401);
    }
    const body = parseBody(contactTimezoneSchema.safeParse(await c.req.json()), "contact timezone");
    return ok(
      c,
      parseWire(
        notificationRouteTable.rememberContactTimeZone.response,
        await service.rememberContactTimeZone(actor.orgId, body),
        "contact time zone",
      ),
    );
  });

  // RFC 8058. Public on purpose: an email client must reach these without a session. GET asks
  // (link scanners prefetch), POST acts (that is the whole point of the two-method design).
  routes.get("/unsubscribe/:token", async (c) => {
    const token = c.req.param("token");
    const valid = verifyUnsubscribeToken(token) !== null;
    return c.html(
      renderUnsubscribePage({ outcome: valid ? "confirm" : "invalid", token }),
      valid ? 200 : 400,
    );
  });

  routes.post("/unsubscribe/:token", async (c) => {
    const token = c.req.param("token");
    const result = await service.unsubscribeByToken(token);
    const status = result.outcome === "done" ? 200 : 400;
    return c.html(
      renderUnsubscribePage({ outcome: result.outcome, token, email: result.email }),
      status,
    );
  });

  routes.get("/scheduled", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }
    parseListQuery(c, listScheduledSchema);
    const page = pageForRoute(c, {
      kind: NOTIFICATION_SCHEDULED_CURSOR_KIND,
      fingerprint: notificationScheduledFingerprint(),
    });
    const scheduled = await service.listScheduled(orgId, page);
    return ok(
      c,
      parseWire(notificationRouteTable.scheduled.response, scheduled, "scheduled sends"),
    );
  });

  routes.post("/scheduled/:key/cancel", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }
    const cancelled = await service.cancelScheduled(orgId, c.req.param("key"));
    return ok(
      c,
      parseWire(
        notificationRouteTable.cancelScheduled.response,
        { cancelled },
        "scheduled cancellation",
      ),
    );
  });

  routes.post("/broadcast", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }
    const body = parseBody(broadcastSchema.safeParse(await c.req.json()), "broadcast");
    const broadcast = await service.broadcast(orgId, body);
    return ok(
      c,
      parseWire(notificationRouteTable.broadcast.response, broadcast, "notification broadcast"),
    );
  });

  routes.get("/broadcasts/:id", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) {
      return c.json({ error: "org required" }, 400);
    }
    const status = await service.getBroadcastStatus(orgId, c.req.param("id"));
    return status
      ? ok(
          c,
          parseWire(notificationRouteTable.broadcastStatus.response, status, "broadcast status"),
        )
      : c.json({ error: "Not found" }, 404);
  });

  routes.get("/inbox/unread-count", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const userId = getUserId(c) || auth.userId;
    if (!orgId || !userId) {
      return c.json({ error: "org and user required" }, 400);
    }
    return ok(
      c,
      parseWire(
        notificationRouteTable.unreadCount.response,
        { unread: await service.countUnreadInbox(orgId, userId) },
        "notification unread count",
      ),
    );
  });

  routes.post("/inbox/read-all", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const userId = getUserId(c) || auth.userId;
    if (!orgId || !userId) {
      return c.json({ error: "org and user required" }, 400);
    }
    return ok(
      c,
      parseWire(
        notificationRouteTable.markAllRead.response,
        { marked: await service.markAllInboxRead(orgId, userId) },
        "notification inbox mark all",
      ),
    );
  });

  routes.get("/inbox", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const userId = getUserId(c) || auth.userId;
    if (!orgId || !userId) {
      return c.json({ error: "org and user required" }, 400);
    }

    const query = parseListQuery(c, listInboxSchema);
    const filter = { unreadOnly: query.unreadOnly };
    const page = pageForRoute(c, {
      kind: NOTIFICATION_INBOX_CURSOR_KIND,
      fingerprint: notificationInboxFingerprint(filter),
    });
    const inbox = await service.listInbox(orgId, userId, filter, page);
    return ok(c, parseWire(notificationRouteTable.inbox.response, inbox, "notification inbox"));
  });

  routes.post("/inbox/:itemId/read", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const userId = getUserId(c) || auth.userId;
    if (!orgId || !userId) {
      return c.json({ error: "org and user required" }, 400);
    }

    const item = await service.markInboxRead(orgId, userId, c.req.param("itemId"));
    if (!item) {
      return c.json({ error: "Not found" }, 404);
    }
    return ok(
      c,
      parseWire(notificationRouteTable.markInboxRead.response, item, "notification inbox item"),
    );
  });

  registerNotificationsStreamRoutes(routes);
  registerCommsWebhookRoutes(routes, service);

  return routes;
}
