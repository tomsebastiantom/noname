import type { CommsProviderName } from "@noname/contracts";
import {
  type CommsIntegrationState,
  type CommsTestEmailResult,
  loadCommsIntegration,
  loadOAuthConnections,
  type OAuthConnectionsState,
  saveCommsIntegration,
  sendCommsTestEmail,
  startOAuthConnect,
} from "../../auth/integrations-settings";
import {
  type CommsContactRow,
  type CommsDeliveryRow,
  type CommsInboxItem,
  deleteCommsContact,
  explainCommsContact,
  loadCommsContacts,
  loadCommsDeliveries,
  loadCommsInbox,
  loadCommsObserveReport,
  markCommsInboxRead,
  withdrawCommsConsent,
} from "../../auth/notifications-settings";
import {
  createWebhookSubscription,
  deleteWebhookSubscription,
  loadWebhookOutboundDeliveries,
  loadWebhookSubscriptions,
  retryWebhookOutboundDelivery,
  type WebhookOutboundDeliveryRow,
  type WebhookSubscriptionRow,
} from "../../auth/webhooks-settings";
import { ApiFailureError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import {
  ActionPager,
  applyPagerQuery,
  nextPagerPage,
  pageCursors,
  pageState,
  previousPagerPage,
  reloadOrFirst,
} from "./action-pager";
import type { CatalogActionHandler } from "./types";

export type IntegrationsCommsLoaded = CommsIntegrationState & { loadedAt: number };
export type IntegrationsOAuthLoaded = OAuthConnectionsState & { loadedAt: number };

const INTEGRATIONS = ADMIN_STATE.integrations;

type CommsDeliveriesQuery = { status?: string; limit?: number };
type CommsContactsQuery = { limit?: number };
type CommsInboxQuery = { unreadOnly?: boolean; limit?: number };
type WebhooksQuery = Record<string, never>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function deliveriesQuery(params: unknown): CommsDeliveriesQuery {
  const { status, limit } = (params ?? {}) as { status?: unknown; limit?: unknown };
  return {
    ...(typeof status === "string" && status ? { status } : {}),
    ...(typeof limit === "number" ? { limit } : {}),
  };
}

function contactsQuery(params: unknown): CommsContactsQuery {
  const { limit } = (params ?? {}) as { limit?: unknown };
  return typeof limit === "number" ? { limit } : {};
}

function inboxQuery(params: unknown): CommsInboxQuery {
  const { unreadOnly, limit } = (params ?? {}) as { unreadOnly?: unknown; limit?: unknown };
  return {
    ...(unreadOnly === true ? { unreadOnly: true } : {}),
    ...(typeof limit === "number" ? { limit } : {}),
  };
}

/**
 * Shared-pager owners for the comms + webhook screens. Components read only the mirrored state; Next/Previous
 * history, filter resets, abort/generation discard and preserve-on-failure belong to `CursorPager`.
 */
const commsDeliveriesPager = new ActionPager<CommsDeliveryRow, CommsDeliveriesQuery>(
  async ({ query, cursor, limit, signal }) => {
    const page = await loadCommsDeliveries({
      ...query,
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== null ? { cursor } : {}),
      includeEvents: true,
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(INTEGRATIONS.commsDeliveries.loaded, pageState(state));
    setState(INTEGRATIONS.commsDeliveries.cursors, pageCursors(state));
    setState(INTEGRATIONS.commsDeliveries.loading, state.loading);
    setState(INTEGRATIONS.commsDeliveries.error, state.error ? messageOf(state.error) : null);
  },
);

const commsContactsPager = new ActionPager<CommsContactRow, CommsContactsQuery>(
  async ({ query, cursor, limit, signal }) => {
    const page = await loadCommsContacts({
      ...query,
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== null ? { cursor } : {}),
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(INTEGRATIONS.commsContacts.loaded, pageState(state));
    setState(INTEGRATIONS.commsContacts.cursors, pageCursors(state));
    setState(INTEGRATIONS.commsContacts.loading, state.loading);
    setState(INTEGRATIONS.commsContacts.error, state.error ? messageOf(state.error) : null);
  },
);

const commsInboxPager = new ActionPager<CommsInboxItem, CommsInboxQuery>(
  async ({ query, cursor, limit, signal }) => {
    const page = await loadCommsInbox({
      ...query,
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== null ? { cursor } : {}),
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(INTEGRATIONS.commsInbox.loaded, pageState(state));
    setState(INTEGRATIONS.commsInbox.cursors, pageCursors(state));
    setState(INTEGRATIONS.commsInbox.loading, state.loading);
    setState(INTEGRATIONS.commsInbox.error, state.error ? messageOf(state.error) : null);
  },
);

const webhooksPager = new ActionPager<WebhookSubscriptionRow, WebhooksQuery>(
  async ({ cursor, limit, signal }) => {
    const page = await loadWebhookSubscriptions({
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== null ? { cursor } : {}),
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(INTEGRATIONS.webhooks.loaded, [...state.items]);
    setState(INTEGRATIONS.webhooks.nextCursor, state.nextCursor);
    setState(INTEGRATIONS.webhooks.cursors, pageCursors(state));
    setState(INTEGRATIONS.webhooks.loading, state.loading);
    setState(INTEGRATIONS.webhooks.error, state.error ? messageOf(state.error) : null);
  },
);

const webhookDeliveriesPager = new ActionPager<WebhookOutboundDeliveryRow, WebhooksQuery>(
  async ({ cursor, signal }) => {
    const page = await loadWebhookOutboundDeliveries({
      cursor,
      limit: 50,
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(INTEGRATIONS.webhookDeliveries.loaded, [...state.items]);
    setState(INTEGRATIONS.webhookDeliveries.nextCursor, state.nextCursor);
    setState(INTEGRATIONS.webhookDeliveries.cursors, pageCursors(state));
    setState(INTEGRATIONS.webhookDeliveries.loading, state.loading);
    setState(INTEGRATIONS.webhookDeliveries.error, state.error ? messageOf(state.error) : null);
  },
);

/** Test-only reset of the module-scoped pagers between action tests. */
export function resetIntegrationsPagersForTests(): void {
  commsDeliveriesPager.reset();
  commsContactsPager.reset();
  commsInboxPager.reset();
  webhooksPager.reset();
  webhookDeliveriesPager.reset();
}

export const integrationsActions = {
  loadIntegrationsComms: (async (_params, setState) => {
    setState(ADMIN_STATE.integrations.comms.loading, true);
    setState(ADMIN_STATE.integrations.comms.error, null);
    setState(ADMIN_STATE.integrations.comms.testSending, false);
    setState(ADMIN_STATE.integrations.comms.testResult, null);
    try {
      const loaded = await loadCommsIntegration();
      setState(ADMIN_STATE.integrations.comms.loaded, { ...loaded, loadedAt: Date.now() });
    } catch (err) {
      setState(
        ADMIN_STATE.integrations.comms.error,
        err instanceof Error ? err.message : String(err),
      );
      setState(ADMIN_STATE.integrations.comms.loaded, null);
    } finally {
      setState(ADMIN_STATE.integrations.comms.loading, false);
    }
  }) satisfies CatalogActionHandler,

  saveIntegrationsComms: (async (params, setState) => {
    const { emailProvider, apiKey, fromEmail, fromName, mailgunDomain } = params as {
      emailProvider: CommsProviderName;
      apiKey?: string;
      fromEmail?: string;
      fromName?: string;
      mailgunDomain?: string;
    };
    const loaded = await saveCommsIntegration({
      emailProvider,
      apiKey,
      fromEmail,
      fromName,
      mailgunDomain,
    });
    setState(ADMIN_STATE.integrations.comms.loaded, { ...loaded, loadedAt: Date.now() });
    // A saved provider has not been tested; do not leave the previous configuration's result on screen.
    setState(ADMIN_STATE.integrations.comms.testResult, null);
  }) satisfies CatalogActionHandler,

  sendCommsTestEmail: (async (params, setState, state) => {
    const input = (params ?? {}) as { recipient?: unknown; subject?: unknown; body?: unknown };
    const to = typeof input.recipient === "string" ? input.recipient.trim() : "";
    if (!to) {
      setState(ADMIN_STATE.integrations.comms.testResult, {
        status: "failed",
        reason: "recipient_required",
      } satisfies CommsTestEmailResult);
      return;
    }
    const subject = typeof input.subject === "string" ? input.subject.trim() : "";
    const body = typeof input.body === "string" ? input.body.trim() : "";
    if (!subject || !body) {
      setState(ADMIN_STATE.integrations.comms.testResult, {
        status: "failed",
        reason: "request_rejected",
      } satisfies CommsTestEmailResult);
      return;
    }
    setState(ADMIN_STATE.integrations.comms.testSending, true);
    setState(ADMIN_STATE.integrations.comms.testResult, null);
    try {
      const result = await sendCommsTestEmail({ recipient: to, subject, body });
      setState(ADMIN_STATE.integrations.comms.testResult, result);
      if (result.lastVerifiedAt) {
        const current = state[ADMIN_STATE.integrations.comms.loaded] as
          IntegrationsCommsLoaded | null | undefined;
        if (current) {
          setState(ADMIN_STATE.integrations.comms.loaded, {
            ...current,
            lastVerifiedAt: result.lastVerifiedAt,
            lastVerifiedResult: result.lastVerifiedResult ?? "sent",
            verificationState: "verified",
          });
        }
      }
    } catch (error) {
      const status = error instanceof ApiFailureError ? error.status : null;
      const rejectedBeforeSend = status !== null && status >= 400 && status < 500;
      setState(ADMIN_STATE.integrations.comms.testResult, {
        ...(rejectedBeforeSend
          ? { status: "failed", reason: "request_rejected" }
          : { status: "unconfirmed", reason: "transport" }),
      } satisfies CommsTestEmailResult);
    } finally {
      setState(ADMIN_STATE.integrations.comms.testSending, false);
    }
  }) satisfies CatalogActionHandler,

  loadIntegrationsOAuth: (async (_params, setState) => {
    setState(ADMIN_STATE.integrations.oauth.loading, true);
    setState(ADMIN_STATE.integrations.oauth.error, null);
    try {
      const loaded = await loadOAuthConnections();
      setState(ADMIN_STATE.integrations.oauth.loaded, { ...loaded, loadedAt: Date.now() });
    } catch (err) {
      setState(
        ADMIN_STATE.integrations.oauth.error,
        err instanceof Error ? err.message : String(err),
      );
      setState(ADMIN_STATE.integrations.oauth.loaded, null);
    } finally {
      setState(ADMIN_STATE.integrations.oauth.loading, false);
    }
  }) satisfies CatalogActionHandler,

  startIntegrationsOAuthConnect: (async (params, setState) => {
    const { integrationId } = params as { integrationId: string };
    const session = await startOAuthConnect(integrationId);
    if (typeof window !== "undefined" && session.connectLink) {
      window.open(session.connectLink, "_blank", "noopener,noreferrer");
    }
    const loaded = await loadOAuthConnections();
    setState(ADMIN_STATE.integrations.oauth.loaded, { ...loaded, loadedAt: Date.now() });
  }) satisfies CatalogActionHandler,

  loadCommsDeliveries: (async (params, setState) => {
    const query = deliveriesQuery(params);
    const pager = commsDeliveriesPager.attach(setState, query);
    await applyPagerQuery(pager, query);
  }) satisfies CatalogActionHandler,

  nextCommsDeliveriesPage: (async (_params, setState) => {
    await nextPagerPage(commsDeliveriesPager, setState);
  }) satisfies CatalogActionHandler,

  previousCommsDeliveriesPage: (async (_params, setState) => {
    await previousPagerPage(commsDeliveriesPager, setState);
  }) satisfies CatalogActionHandler,

  reloadCommsDeliveries: (async (params, setState) => {
    await reloadOrFirst(commsDeliveriesPager, setState, deliveriesQuery(params));
  }) satisfies CatalogActionHandler,

  loadCommsContacts: (async (params, setState) => {
    const query = contactsQuery(params);
    const pager = commsContactsPager.attach(setState, query);
    await applyPagerQuery(pager, query);
  }) satisfies CatalogActionHandler,

  nextCommsContactsPage: (async (_params, setState) => {
    await nextPagerPage(commsContactsPager, setState);
  }) satisfies CatalogActionHandler,

  previousCommsContactsPage: (async (_params, setState) => {
    await previousPagerPage(commsContactsPager, setState);
  }) satisfies CatalogActionHandler,

  reloadCommsContacts: (async (params, setState) => {
    await reloadOrFirst(commsContactsPager, setState, contactsQuery(params));
  }) satisfies CatalogActionHandler,

  withdrawCommsConsent: (async (params, setState) => {
    const { contactId } = params as { contactId: string };
    await withdrawCommsConsent(contactId);
    // Reload so the row shows the new consent state without a manual refresh.
    await reloadOrFirst(commsContactsPager, setState, {});
  }) satisfies CatalogActionHandler,

  deleteCommsContact: (async (params, setState) => {
    const { contactId } = params as { contactId: string };
    await deleteCommsContact(contactId);
    await reloadOrFirst(commsContactsPager, setState, {});
  }) satisfies CatalogActionHandler,

  loadCommsObserveReport: (async (_params, setState) => {
    try {
      const report = await loadCommsObserveReport();
      setState(ADMIN_STATE.integrations.commsContacts.observe, report);
    } catch {
      // The report is advisory; a failed load must not hide the People table.
      setState(ADMIN_STATE.integrations.commsContacts.observe, null);
    }
  }) satisfies CatalogActionHandler,

  explainCommsContact: (async (params, setState) => {
    const { contactId, channel, purpose } = params as {
      contactId: string;
      channel: string;
      purpose: string;
    };
    setState(ADMIN_STATE.integrations.commsContacts.decisionLoading, true);
    try {
      const decision = await explainCommsContact({ contactId, channel, purpose });
      // `contactId` is kept so the panel can show the answer on the row it belongs to.
      setState(ADMIN_STATE.integrations.commsContacts.decision, {
        ...decision,
        contactId,
        checkedAt: Date.now(),
      });
    } catch (err) {
      setState(ADMIN_STATE.integrations.commsContacts.decision, {
        contactId,
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
        channel,
        purpose,
        checkedAt: Date.now(),
      });
    } finally {
      setState(ADMIN_STATE.integrations.commsContacts.decisionLoading, false);
    }
  }) satisfies CatalogActionHandler,

  loadCommsInbox: (async (params, setState) => {
    const query = inboxQuery(params);
    const pager = commsInboxPager.attach(setState, query);
    await applyPagerQuery(pager, query);
  }) satisfies CatalogActionHandler,

  nextCommsInboxPage: (async (_params, setState) => {
    await nextPagerPage(commsInboxPager, setState);
  }) satisfies CatalogActionHandler,

  previousCommsInboxPage: (async (_params, setState) => {
    await previousPagerPage(commsInboxPager, setState);
  }) satisfies CatalogActionHandler,

  reloadCommsInbox: (async (params, setState) => {
    await reloadOrFirst(commsInboxPager, setState, inboxQuery(params));
  }) satisfies CatalogActionHandler,

  markCommsInboxRead: (async (params, setState) => {
    const input = (params ?? {}) as {
      itemId?: unknown;
      unreadOnly?: boolean;
      limit?: number;
    };
    const itemId = typeof input.itemId === "string" ? input.itemId : "";
    if (!itemId) return;
    await markCommsInboxRead(itemId);
    await reloadOrFirst(commsInboxPager, setState, inboxQuery(input));
  }) satisfies CatalogActionHandler,

  loadWebhookSubscriptions: (async (_params, setState) => {
    const pager = webhooksPager.attach(setState, {});
    await applyPagerQuery(pager, {});
  }) satisfies CatalogActionHandler,

  nextWebhookSubscriptionsPage: (async (_params, setState) => {
    await nextPagerPage(webhooksPager, setState);
  }) satisfies CatalogActionHandler,

  previousWebhookSubscriptionsPage: (async (_params, setState) => {
    await previousPagerPage(webhooksPager, setState);
  }) satisfies CatalogActionHandler,

  reloadWebhookSubscriptions: (async (_params, setState) => {
    await reloadOrFirst(webhooksPager, setState, {});
  }) satisfies CatalogActionHandler,

  loadWebhookOutboundDeliveries: (async (_params, setState) => {
    const pager = webhookDeliveriesPager.attach(setState, {});
    await applyPagerQuery(pager, {});
  }) satisfies CatalogActionHandler,

  nextWebhookDeliveriesPage: (async (_params, setState) => {
    await nextPagerPage(webhookDeliveriesPager, setState);
  }) satisfies CatalogActionHandler,

  previousWebhookDeliveriesPage: (async (_params, setState) => {
    await previousPagerPage(webhookDeliveriesPager, setState);
  }) satisfies CatalogActionHandler,

  reloadWebhookOutboundDeliveries: (async (_params, setState) => {
    await reloadOrFirst(webhookDeliveriesPager, setState, {});
  }) satisfies CatalogActionHandler,

  createWebhookSubscription: (async (params, setState) => {
    const { url, eventTypes, description } = params as {
      url: string;
      eventTypes: string[];
      description?: string;
    };
    await createWebhookSubscription({ url, eventTypes, description });
    await Promise.all([
      reloadOrFirst(webhooksPager, setState, {}),
      reloadOrFirst(webhookDeliveriesPager, setState, {}),
    ]);
  }) satisfies CatalogActionHandler,

  deleteWebhookSubscription: (async (params, setState) => {
    const { subscriptionId } = params as { subscriptionId: string };
    await deleteWebhookSubscription(subscriptionId);
    await Promise.all([
      reloadOrFirst(webhooksPager, setState, {}),
      reloadOrFirst(webhookDeliveriesPager, setState, {}),
    ]);
  }) satisfies CatalogActionHandler,

  retryWebhookOutboundDelivery: (async (params, setState) => {
    const { deliveryId } = params as { deliveryId: string };
    await retryWebhookOutboundDelivery(deliveryId);
    await reloadOrFirst(webhookDeliveriesPager, setState, {});
  }) satisfies CatalogActionHandler,
};
