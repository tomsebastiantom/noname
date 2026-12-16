import type { CommsProviderName } from "@noname/contracts";
import {
  type CommsIntegrationState,
  type LlmIntegrationState,
  loadCommsIntegration,
  loadLlmIntegration,
  loadOAuthConnections,
  type OAuthConnectionsState,
  saveCommsIntegration,
  saveLlmIntegration,
  startOAuthConnect,
} from "../../auth/integrations-settings";
import {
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
} from "../../auth/webhooks-settings";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler, CatalogSetState } from "./types";

export type IntegrationsLlmLoaded = LlmIntegrationState & { loadedAt: number };
export type IntegrationsCommsLoaded = CommsIntegrationState & { loadedAt: number };
export type IntegrationsOAuthLoaded = OAuthConnectionsState & { loadedAt: number };

async function loadWebhookSubscriptionsInto(
  setState: CatalogSetState,
  cursor: string | null = null,
  cursors: Array<string | null> = [null],
): Promise<void> {
  setState(ADMIN_STATE.integrations.webhooks.loading, true);
  setState(ADMIN_STATE.integrations.webhooks.error, null);
  try {
    const page = await loadWebhookSubscriptions({ cursor });
    setState(ADMIN_STATE.integrations.webhooks.loaded, page.items);
    setState(ADMIN_STATE.integrations.webhooks.nextCursor, page.nextCursor);
    setState(ADMIN_STATE.integrations.webhooks.cursors, cursors);
  } catch (err) {
    setState(
      ADMIN_STATE.integrations.webhooks.error,
      err instanceof Error ? err.message : String(err),
    );
    setState(ADMIN_STATE.integrations.webhooks.loaded, null);
    setState(ADMIN_STATE.integrations.webhooks.nextCursor, null);
    setState(ADMIN_STATE.integrations.webhooks.cursors, [null]);
  } finally {
    setState(ADMIN_STATE.integrations.webhooks.loading, false);
  }
}

async function loadWebhookDeliveriesInto(
  setState: CatalogSetState,
  cursor: string | null = null,
  cursors: Array<string | null> = [null],
): Promise<void> {
  setState(ADMIN_STATE.integrations.webhookDeliveries.loading, true);
  setState(ADMIN_STATE.integrations.webhookDeliveries.error, null);
  try {
    const page = await loadWebhookOutboundDeliveries({ cursor, limit: 50 });
    setState(ADMIN_STATE.integrations.webhookDeliveries.loaded, page.items);
    setState(ADMIN_STATE.integrations.webhookDeliveries.nextCursor, page.nextCursor);
    setState(ADMIN_STATE.integrations.webhookDeliveries.cursors, cursors);
  } catch (err) {
    setState(
      ADMIN_STATE.integrations.webhookDeliveries.error,
      err instanceof Error ? err.message : String(err),
    );
    setState(ADMIN_STATE.integrations.webhookDeliveries.loaded, null);
    setState(ADMIN_STATE.integrations.webhookDeliveries.nextCursor, null);
    setState(ADMIN_STATE.integrations.webhookDeliveries.cursors, [null]);
  } finally {
    setState(ADMIN_STATE.integrations.webhookDeliveries.loading, false);
  }
}

export const integrationsActions = {
  loadIntegrationsLlm: (async (_params, setState) => {
    setState(ADMIN_STATE.integrations.llm.loading, true);
    setState(ADMIN_STATE.integrations.llm.error, null);
    try {
      const loaded = await loadLlmIntegration();
      setState(ADMIN_STATE.integrations.llm.loaded, { ...loaded, loadedAt: Date.now() });
    } catch (err) {
      setState(
        ADMIN_STATE.integrations.llm.error,
        err instanceof Error ? err.message : String(err),
      );
      setState(ADMIN_STATE.integrations.llm.loaded, null);
    } finally {
      setState(ADMIN_STATE.integrations.llm.loading, false);
    }
  }) satisfies CatalogActionHandler,

  saveIntegrationsLlm: (async (params, setState) => {
    const { provider, apiKey, allowPlatformFallback } = params as {
      provider: "openai" | "anthropic";
      apiKey?: string;
      allowPlatformFallback: boolean;
    };
    const loaded = await saveLlmIntegration({ provider, apiKey, allowPlatformFallback });
    setState(ADMIN_STATE.integrations.llm.loaded, { ...loaded, loadedAt: Date.now() });
  }) satisfies CatalogActionHandler,

  loadIntegrationsComms: (async (_params, setState) => {
    setState(ADMIN_STATE.integrations.comms.loading, true);
    setState(ADMIN_STATE.integrations.comms.error, null);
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
    setState(ADMIN_STATE.integrations.commsDeliveries.loading, true);
    setState(ADMIN_STATE.integrations.commsDeliveries.error, null);
    try {
      const query = (params ?? {}) as { status?: string; cursor?: string; limit?: number };
      const status = typeof query.status === "string" ? query.status : undefined;
      const page = await loadCommsDeliveries({
        status,
        ...(typeof query.cursor === "string" ? { cursor: query.cursor } : {}),
        limit: typeof query.limit === "number" ? query.limit : 50,
        includeEvents: true,
      });
      setState(ADMIN_STATE.integrations.commsDeliveries.loaded, page);
    } catch (err) {
      setState(
        ADMIN_STATE.integrations.commsDeliveries.error,
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setState(ADMIN_STATE.integrations.commsDeliveries.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadCommsContacts: (async (params, setState) => {
    setState(ADMIN_STATE.integrations.commsContacts.loading, true);
    setState(ADMIN_STATE.integrations.commsContacts.error, null);
    try {
      const query = (params ?? {}) as { cursor?: string; limit?: number };
      const page = await loadCommsContacts({
        ...(typeof query.cursor === "string" ? { cursor: query.cursor } : {}),
        limit: typeof query.limit === "number" ? query.limit : 50,
      });
      setState(ADMIN_STATE.integrations.commsContacts.loaded, page);
    } catch (err) {
      setState(
        ADMIN_STATE.integrations.commsContacts.error,
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setState(ADMIN_STATE.integrations.commsContacts.loading, false);
    }
  }) satisfies CatalogActionHandler,

  withdrawCommsConsent: (async (params, setState) => {
    const { contactId, cursor, limit } = params as {
      contactId: string;
      cursor?: string;
      limit?: number;
    };
    await withdrawCommsConsent(contactId);
    // Reload so the row shows the new consent state without a manual refresh.
    const page = await loadCommsContacts({
      ...(typeof cursor === "string" ? { cursor } : {}),
      limit: typeof limit === "number" ? limit : 50,
    });
    setState(ADMIN_STATE.integrations.commsContacts.loaded, page);
  }) satisfies CatalogActionHandler,

  deleteCommsContact: (async (params, setState) => {
    const { contactId, cursor, limit } = params as {
      contactId: string;
      cursor?: string;
      limit?: number;
    };
    await deleteCommsContact(contactId);
    const page = await loadCommsContacts({
      ...(typeof cursor === "string" ? { cursor } : {}),
      limit: typeof limit === "number" ? limit : 50,
    });
    setState(ADMIN_STATE.integrations.commsContacts.loaded, page);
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
    setState(ADMIN_STATE.integrations.commsInbox.loading, true);
    setState(ADMIN_STATE.integrations.commsInbox.error, null);
    try {
      const query = (params ?? {}) as {
        unreadOnly?: boolean;
        cursor?: string;
        limit?: number;
      };
      const unreadOnly = query.unreadOnly === true;
      const page = await loadCommsInbox({
        unreadOnly,
        ...(typeof query.cursor === "string" ? { cursor: query.cursor } : {}),
        limit: typeof query.limit === "number" ? query.limit : 50,
      });
      setState(ADMIN_STATE.integrations.commsInbox.loaded, page);
    } catch (err) {
      setState(
        ADMIN_STATE.integrations.commsInbox.error,
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setState(ADMIN_STATE.integrations.commsInbox.loading, false);
    }
  }) satisfies CatalogActionHandler,

  markCommsInboxRead: (async (params, setState) => {
    const input = (params ?? {}) as {
      itemId?: unknown;
      unreadOnly?: boolean;
      cursor?: string;
      limit?: number;
    };
    const itemId = typeof input.itemId === "string" ? input.itemId : "";
    if (!itemId) return;
    await markCommsInboxRead(itemId);
    const page = await loadCommsInbox({
      unreadOnly: input.unreadOnly === true,
      ...(typeof input.cursor === "string" ? { cursor: input.cursor } : {}),
      limit: typeof input.limit === "number" ? input.limit : 50,
    });
    setState(ADMIN_STATE.integrations.commsInbox.loaded, page);
  }) satisfies CatalogActionHandler,

  loadWebhookSubscriptions: (async (params, setState) => {
    const { cursor, cursors } = (params ?? {}) as {
      cursor?: string | null;
      cursors?: Array<string | null>;
    };
    await loadWebhookSubscriptionsInto(
      setState,
      cursor ?? null,
      Array.isArray(cursors) && cursors.length > 0 ? cursors : [null],
    );
  }) satisfies CatalogActionHandler,

  loadWebhookOutboundDeliveries: (async (params, setState) => {
    const { cursor, cursors } = (params ?? {}) as {
      cursor?: string | null;
      cursors?: Array<string | null>;
    };
    await loadWebhookDeliveriesInto(
      setState,
      cursor ?? null,
      Array.isArray(cursors) && cursors.length > 0 ? cursors : [null],
    );
  }) satisfies CatalogActionHandler,

  createWebhookSubscription: (async (params, setState) => {
    const { url, eventTypes, description } = params as {
      url: string;
      eventTypes: string[];
      description?: string;
    };
    await createWebhookSubscription({ url, eventTypes, description });
    await Promise.all([
      loadWebhookSubscriptionsInto(setState),
      loadWebhookDeliveriesInto(setState),
    ]);
  }) satisfies CatalogActionHandler,

  deleteWebhookSubscription: (async (params, setState) => {
    const { subscriptionId } = params as { subscriptionId: string };
    await deleteWebhookSubscription(subscriptionId);
    await Promise.all([
      loadWebhookSubscriptionsInto(setState),
      loadWebhookDeliveriesInto(setState),
    ]);
  }) satisfies CatalogActionHandler,

  retryWebhookOutboundDelivery: (async (params, setState) => {
    const { deliveryId } = params as { deliveryId: string };
    await retryWebhookOutboundDelivery(deliveryId);
    await loadWebhookDeliveriesInto(setState);
  }) satisfies CatalogActionHandler,
};
