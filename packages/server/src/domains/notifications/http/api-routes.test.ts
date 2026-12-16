import { notificationRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../kernel/errors/domain-error";
import { createNotificationsRoutes } from "./api";

/**
 * Route-level contract tests for the notification surface (CON-01): preferences, inbox and delivery retry.
 *
 * Two cases fail on the parent commit: the inbox item without its title, and the drifted retry (both answered 200 unvalidated; they
 * are now a coded 500). The timestamp case and the retry-ids case are regression guards, and the skip-flag case pins the schema
 * rather than a route — named here so the evidence is not over- or under-claimed.
 */
// Partial mock: the module exports several guards, and replacing the whole module breaks the ones this router imports indirectly.
vi.mock("../../auth/http/middleware", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/http/middleware")>();
  return {
    ...actual,
    requirePermission: vi.fn(async () => ({ userId: "user-1", permissions: [] })),
    requireHumanPermission: vi.fn(async () => ({ userId: "user-1", permissions: [] })),
    requireAuthenticatedUser: vi.fn(async () => ({ userId: "user-1", permissions: [] })),
  };
});

const PREFS = {
  channels: { email: true, sms: false, push: true, in_app: true },
  categories: { marketing: false, operational: true },
};

function app(service: Record<string, unknown>) {
  const routes = createNotificationsRoutes(service as never);
  const instance = new Hono();
  instance.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  instance.route("/notifications", routes);
  instance.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return instance;
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

describe("notification preference routes satisfy their descriptors", () => {
  it("answers GET with the preferences shape", async () => {
    const routes = app({ getPreferences: vi.fn(async () => PREFS) });

    const response = await routes.request("/notifications/preferences");

    expect(response.status).toBe(200);
    expect(
      notificationRouteTable.getPreferences.response.safeParse(await data(response)).success,
    ).toBe(true);
  });

  it("rejects a preferences object missing a channel", async () => {
    // The parent returned this unvalidated; the client treated the missing channel as disabled.
    const routes = app({
      getPreferences: vi.fn(async () => ({
        ...PREFS,
        channels: { email: true, push: true, in_app: true },
      })),
    });

    const response = await routes.request("/notifications/preferences");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});

describe("inbox and retry routes satisfy their descriptors", () => {
  const ITEM = {
    id: "item-1",
    orgId: "org-1",
    userId: "user-1",
    title: "Order shipped",
    body: "Your order is on its way",
    trigger: "commerce.order.shipped",
    metadata: {},
    readAt: null,
    createdAt: new Date("2026-11-30T10:00:00.000Z"),
  };

  it("serializes an inbox item's timestamps before validating", async () => {
    const routes = app({
      listInbox: vi.fn(async () => ({ items: [ITEM], nextCursor: null })),
    });

    const response = await routes.request("/notifications/inbox");
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(notificationRouteTable.inbox.response.safeParse(payload).success).toBe(true);
    expect((payload as { items: Array<Record<string, unknown>> }).items[0]?.createdAt).toBe(
      "2026-11-30T10:00:00.000Z",
    );
  });

  it("rejects an inbox item without its title", async () => {
    // The parent returned this unvalidated and the panel rendered an empty row.
    const { title: _dropped, ...withoutTitle } = ITEM;
    const routes = app({
      listInbox: vi.fn(async () => ({ items: [withoutTitle], nextCursor: null })),
    });

    const response = await routes.request("/notifications/inbox");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });

  it("answers a retry with its delivery and job ids", async () => {
    const routes = app({ retryDelivery: vi.fn(async () => ({ deliveryId: "d-1", jobId: "j-1" })) });

    const response = await routes.request("/notifications/deliveries/d-1/retry", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(await data(response)).toEqual({ deliveryId: "d-1", jobId: "j-1" });
  });
});

describe("retry responses that decline to send", () => {
  it("keeps the skip flags instead of stripping them", () => {
    // Zod strips undeclared keys, so a declared-but-omitted field would turn "nothing to do" into "queued".
    const parsed = notificationRouteTable.retryDelivery.response.parse({
      deliveryId: "d-1",
      jobId: "j-1",
      skipped: true,
    });

    expect(parsed).toHaveProperty("skipped", true);
  });

  it("fails a drifted retry with a coded error, not an uncoded 400", async () => {
    // The parse used to sit inside the handler's catch, which answered `{ error }` with status 400 and no code.
    const routes = app({ retryDelivery: vi.fn(async () => ({ deliveryId: "d-1" })) });

    const response = await routes.request("/notifications/deliveries/d-1/retry", {
      method: "POST",
    });
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});

describe("deliveries, contacts and the observe report", () => {
  const DELIVERY = {
    id: "d-1",
    orgId: "org-1",
    userId: "user-1",
    channel: "email",
    provider: "smtp",
    toAddress: "person@example.com",
    subject: "Order shipped",
    status: "sent",
    providerMessageId: "msg-1",
    error: null,
    trigger: "commerce.order.shipped",
    templateId: "tpl-1",
    idempotencyKey: null,
    attemptCount: 1,
    contactId: "c-1",
    purpose: "operational",
    sandbox: false,
    createdAt: new Date("2026-11-30T10:00:00.000Z"),
    sentAt: new Date("2026-11-30T10:00:01.000Z"),
  };

  it("serializes a delivery's timestamps and keeps its attempt count", async () => {
    const routes = app({
      listDeliveries: vi.fn(async () => ({ items: [DELIVERY], nextCursor: null })),
    });

    const response = await routes.request("/notifications/deliveries");
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(notificationRouteTable.deliveries.response.safeParse(payload).success).toBe(true);
    expect((payload as { items: Array<Record<string, unknown>> }).items[0]?.createdAt).toBe(
      "2026-11-30T10:00:00.000Z",
    );
  });

  it("rejects a contact whose consent state the contract does not declare", async () => {
    // The parent returned this unvalidated; the People page rendered an unstyled row.
    const routes = app({
      listContacts: vi.fn(async () => ({
        items: [
          {
            id: "c-1",
            userId: null,
            email: "person@example.com",
            phone: null,
            locale: "en",
            marketingConsent: "maybe",
            emailSuppressed: false,
            phoneSuppressed: false,
            createdAt: new Date("2026-11-30T10:00:00.000Z"),
          },
        ],
        nextCursor: null,
      })),
    });

    const response = await routes.request("/notifications/contacts");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });

  it("answers the observe report with its mode and counts", async () => {
    const routes = app({
      observeReport: vi.fn(async () => ({
        mode: "observe",
        since: "2026-11-01T00:00:00.000Z",
        wouldSkip: [{ reason: "marketing_withdrawn", count: 3 }],
      })),
    });

    const response = await routes.request("/notifications/contacts/observe-report");

    expect(response.status).toBe(200);
    expect(
      notificationRouteTable.observeReport.response.safeParse(await data(response)).success,
    ).toBe(true);
  });

  it("refuses legacy offset and names an invalid limit", async () => {
    const listDeliveries = vi.fn(async () => ({ items: [], nextCursor: null }));
    const routes = app({ listDeliveries });
    const legacy = await routes.request("/notifications/deliveries?offset=10");
    expect(legacy.status).toBe(400);
    const invalid = await routes.request("/notifications/deliveries?limit=0");
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { code: string }).code).toBe("INVALID_PAGE_LIMIT");
    expect(listDeliveries).not.toHaveBeenCalled();
  });
});

describe("the rest of the notification surface", () => {
  it("answers a contact decision with its reason", async () => {
    const routes = app({
      explainContact: vi.fn(async () => ({
        ok: false,
        reason: "marketing_withdrawn",
        channel: "email",
        purpose: "marketing",
      })),
    });

    const response = await routes.request(
      "/notifications/contacts/c-1/decision?channel=email&purpose=marketing",
    );

    expect(response.status).toBe(200);
    expect(
      notificationRouteTable.contactDecision.response.safeParse(await data(response)).success,
    ).toBe(true);
  });

  it("answers a broadcast with counted recipients and its status", async () => {
    const routes = app({
      broadcast: vi.fn(async () => ({
        broadcastId: "b-1",
        recipients: 10,
        sent: 8,
        skipped: 1,
        failed: 1,
        status: "queued",
      })),
    });

    const response = await routes.request("/notifications/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audienceKey: "recent_buyer", trigger: "campaign" }),
    });

    expect(response.status).toBe(200);
    expect(notificationRouteTable.broadcast.response.safeParse(await data(response)).success).toBe(
      true,
    );
  });

  it("rejects a broadcast status with an unknown completion value", async () => {
    // `status` here is job vocabulary, so it stays a string — this pins the counters instead.
    const routes = app({
      getBroadcastStatus: vi.fn(async () => ({
        id: "b-1",
        status: "running",
        total: -1,
        sent: 0,
        skipped: 0,
        failed: 0,
      })),
    });

    const response = await routes.request("/notifications/broadcasts/b-1");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});
