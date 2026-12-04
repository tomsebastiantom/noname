import { type CommsProviderName, isCommsProviderName } from "@noname/contracts";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { NotFoundError, ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { injectTraceCarrier } from "../../platform/bullmq-trace";
import { noteSwallowed } from "../../platform/swallowed";
import type { SecretsService } from "../secrets/ports";
import { parseIntegrationId } from "./integration-id";
import { mergeOAuthConnections, readOAuthConnectionMap } from "./oauth-connections";
import { callOperation } from "./operations/call";
import type {
  CommsIntegrationPublic,
  CommsIntegrationUpdate,
  ConnectSessionResult,
  IntegrationOAuthPort,
  IntegrationsService,
  LlmIntegrationPublic,
  LlmIntegrationUpdate,
  LlmProviderName,
  OAuthConnectionsPublic,
} from "./ports";
import { getProviderEventQueue } from "./provider-event-queue";
import type { ProviderEventReceiptStore } from "./provider-event-receipts";
import { readProviderEventTime } from "./provider-event-time";
import type { ProviderEventMapping, ProviderForwardedEvent } from "./provider-events";
import { proxyEndpointPath, proxyHeaders } from "./proxy-guard";

function normalizeProvider(value: string | undefined): LlmProviderName {
  return value === "anthropic" ? "anthropic" : "openai";
}

function normalizeCommsProvider(value: string | undefined): CommsProviderName {
  if (typeof value === "string" && isCommsProviderName(value)) {
    return value;
  }
  return "resend";
}

export function createIntegrationsService(deps: {
  secrets: SecretsService;
  tenantSettings: TenantSettingsService;
  oauth?: IntegrationOAuthPort | null;
  providerEventMappings?: ProviderEventMapping[];
  enqueueProviderEvent?: (event: ProviderForwardedEvent, jobId: string) => Promise<void>;
  providerEventReceipts?: ProviderEventReceiptStore;
}): IntegrationsService {
  const { secrets, tenantSettings, oauth = null } = deps;
  const enqueueProviderEvent =
    deps.enqueueProviderEvent ??
    (async (event, jobId) => {
      await getProviderEventQueue().add("process", { event, ...injectTraceCarrier() }, { jobId });
    });

  async function getLlmConfig(orgId: string): Promise<LlmIntegrationPublic> {
    const settings = await tenantSettings.get(orgId);
    const llm = settings.integrations.llm;
    const provider = normalizeProvider(llm?.provider);
    const hasOrgKey = await secrets.hasOrgSecret(orgId, "llm", provider);

    return {
      provider,
      hasOrgKey,
      allowPlatformFallback: llm?.allowPlatformFallback !== false,
    };
  }

  async function getCommsConfig(orgId: string): Promise<CommsIntegrationPublic> {
    const settings = await tenantSettings.get(orgId);
    const comms = settings.integrations.comms;
    const emailProvider = normalizeCommsProvider(comms?.emailProvider);
    const hasOrgKey = await secrets.hasOrgSecret(orgId, "comms", emailProvider);

    return {
      emailProvider,
      hasOrgKey,
      fromEmail: comms?.fromEmail,
      fromName: comms?.fromName,
      mailgunDomain: comms?.mailgunDomain,
    };
  }

  return {
    getLlmConfig,
    getCommsConfig,

    async updateLlmConfig(
      orgId: string,
      actorId: string,
      patch: LlmIntegrationUpdate,
    ): Promise<LlmIntegrationPublic> {
      const provider = normalizeProvider(patch.provider);
      const apiKey = patch.apiKey?.trim();

      if (apiKey) {
        await secrets.putOrgSecret({
          orgId,
          kind: "llm",
          provider,
          payload: {
            apiKey,
            updatedAt: new Date().toISOString(),
            updatedBy: actorId,
          },
          updatedBy: actorId,
        });
      }

      const current = await tenantSettings.get(orgId);
      await tenantSettings.upsert(orgId, {
        slug: current.slug,
        locales: current.locales,
        defaultLocale: current.defaultLocale,
        seo: current.seo,
        auth: current.auth,
        integrations: {
          ...current.integrations,
          llm: {
            provider,
            allowPlatformFallback:
              patch.allowPlatformFallback ??
              current.integrations.llm?.allowPlatformFallback ??
              true,
          },
        },
      });

      return getLlmConfig(orgId);
    },

    async updateCommsConfig(
      orgId: string,
      actorId: string,
      patch: CommsIntegrationUpdate,
    ): Promise<CommsIntegrationPublic> {
      const emailProvider = normalizeCommsProvider(patch.emailProvider);
      const apiKey = patch.apiKey?.trim();

      if (apiKey) {
        await secrets.putOrgSecret({
          orgId,
          kind: "comms",
          provider: emailProvider,
          payload: {
            apiKey,
            updatedAt: new Date().toISOString(),
            updatedBy: actorId,
          },
          updatedBy: actorId,
        });
      }

      const current = await tenantSettings.get(orgId);
      await tenantSettings.upsert(orgId, {
        slug: current.slug,
        locales: current.locales,
        defaultLocale: current.defaultLocale,
        seo: current.seo,
        auth: current.auth,
        integrations: {
          ...current.integrations,
          comms: {
            emailProvider,
            fromEmail: patch.fromEmail ?? current.integrations.comms?.fromEmail,
            fromName: patch.fromName ?? current.integrations.comms?.fromName,
            mailgunDomain: patch.mailgunDomain ?? current.integrations.comms?.mailgunDomain,
          },
        },
      });

      return getCommsConfig(orgId);
    },

    async getOAuthConnections(orgId: string): Promise<OAuthConnectionsPublic> {
      const settings = await tenantSettings.get(orgId);
      const stored = readOAuthConnectionMap(settings.integrations);

      if (!oauth?.isConfigured()) {
        return {
          oauthConfigured: false,
          connections: mergeOAuthConnections([], stored),
        };
      }

      let catalog: Awaited<ReturnType<typeof oauth.listIntegrations>>;
      try {
        catalog = await oauth.listIntegrations();
      } catch (cause) {
        // Distinguish "Nango is configured but we cannot reach it" from "no Nango here". The first is an outage an operator must see; a
        // 500 with an axios stack is not that message. The stored connection map still renders, so the page degrades instead of breaking.
        throw new ServiceUnavailableError(
          `Nango is unreachable: ${cause instanceof Error ? cause.message : String(cause)}`,
          { oauthConfigured: true },
        );
      }
      return {
        oauthConfigured: true,
        connections: mergeOAuthConnections(catalog, stored),
      };
    },

    async createOAuthConnectSession(
      orgId: string,
      actorId: string,
      actorEmail: string | undefined,
      integrationId: string,
    ): Promise<ConnectSessionResult> {
      if (!oauth?.isConfigured()) {
        throw new ServiceUnavailableError("OAuth integrations are not configured on this server");
      }
      const id = parseIntegrationId(integrationId);
      return oauth.createConnectSession({
        orgId,
        endUserId: actorId,
        endUserEmail: actorEmail,
        integrationId: id,
      });
    },

    async handleOAuthWebhook(payload: unknown): Promise<void> {
      if (!payload || typeof payload !== "object") return;

      const body = payload as Record<string, unknown>;
      if (body.type !== "auth" || body.success !== true) return;
      const operation = body.operation;
      if (operation !== "creation" && operation !== "override") return;

      const connectionId = typeof body.connectionId === "string" ? body.connectionId.trim() : "";
      if (!connectionId) return;

      const tags =
        body.tags && typeof body.tags === "object" ? (body.tags as Record<string, unknown>) : {};
      const orgId = typeof tags.organization_id === "string" ? tags.organization_id.trim() : "";
      if (!orgId) return;

      const integrationIdRaw =
        typeof body.providerConfigKey === "string"
          ? body.providerConfigKey.trim()
          : typeof tags.integration_id === "string"
            ? tags.integration_id.trim()
            : "";
      if (!integrationIdRaw) return;

      let integrationId: string;
      try {
        integrationId = parseIntegrationId(integrationIdRaw);
      } catch (cause) {
        noteSwallowed("integrations.service#2", cause);
        return;
      }

      const current = await tenantSettings.get(orgId);
      const connections = readOAuthConnectionMap(current.integrations);
      connections[integrationId] = { connectionId };

      await tenantSettings.upsert(orgId, {
        slug: current.slug,
        locales: current.locales,
        defaultLocale: current.defaultLocale,
        seo: current.seo,
        auth: current.auth,
        integrations: {
          ...current.integrations,
          nango: connections,
        },
      });
    },

    /**
     * Nango-forwarded provider event → attributed internal event. Resolves the
     * org from the connection (never trusts payload org claims) and emits for
     * pipeline subscribers. Unknown connections/shapes are dropped silently.
     */
    async handleProviderWebhook(payload: unknown): Promise<void> {
      if (!payload || typeof payload !== "object") return;
      const body = payload as Record<string, unknown>;
      const connectionId = typeof body.connectionId === "string" ? body.connectionId.trim() : "";
      if (!connectionId) return;
      const integrationRaw =
        typeof body.providerConfigKey === "string"
          ? body.providerConfigKey
          : typeof body.integrationId === "string"
            ? body.integrationId
            : "";
      let integrationId: string;
      try {
        integrationId = parseIntegrationId(String(integrationRaw));
      } catch (cause) {
        noteSwallowed("integrations.service", cause);
        return;
      }
      const orgId = await tenantSettings.findOrgIdByOAuthConnectionId(connectionId);
      if (!orgId) return;
      const providerPayload =
        body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : body.data && typeof body.data === "object" && !Array.isArray(body.data)
            ? (body.data as Record<string, unknown>)
            : null;
      if (!providerPayload) return;
      const nangoForward = body.type === "forward";
      const eventType =
        (nangoForward && typeof providerPayload.type === "string"
          ? providerPayload.type
          : undefined) ??
        (typeof body.type === "string" && !nangoForward ? body.type : undefined) ??
        (typeof body.eventType === "string" ? body.eventType : "");
      if (!eventType) return;
      const eventData =
        providerPayload.data &&
        typeof providerPayload.data === "object" &&
        !Array.isArray(providerPayload.data)
          ? (providerPayload.data as Record<string, unknown>)
          : null;
      const eventObject =
        eventData?.object &&
        typeof eventData.object === "object" &&
        !Array.isArray(eventData.object)
          ? (eventData.object as Record<string, unknown>)
          : null;
      const eventPayload = nangoForward && eventObject ? eventObject : providerPayload;
      const providerEventId =
        typeof body.providerEventId === "string"
          ? body.providerEventId
          : typeof body.eventId === "string"
            ? body.eventId
            : nangoForward && typeof providerPayload.id === "string"
              ? providerPayload.id
              : undefined;
      const deliveryId = typeof body.deliveryId === "string" ? body.deliveryId : undefined;
      const forwarded = {
        orgId,
        integrationId,
        connectionId,
        providerEventId,
        deliveryId,
        eventType,
        // The provider's event object carries the time; a non-forward body may carry it on the envelope.
        occurredAt: readProviderEventTime(providerPayload, body),
        payload: eventPayload,
      } satisfies ProviderForwardedEvent;
      if (deps.providerEventReceipts) {
        const claim = await deps.providerEventReceipts.claim(forwarded);
        if (claim === "duplicate") return;
      }
      // BullMQ custom IDs cannot contain `:`; keep the semantic identity while
      // encoding provider-supplied IDs that may contain punctuation.
      const jobId = encodeURIComponent(
        `${connectionId}:${providerEventId ?? deliveryId ?? eventType}`,
      );
      try {
        await enqueueProviderEvent(forwarded, jobId);
      } catch (cause) {
        if (deps.providerEventReceipts) {
          await deps.providerEventReceipts.fail(
            forwarded,
            cause instanceof Error ? cause.message : "Provider event enqueue failed",
          );
        }
        throw cause;
      }
    },

    async triggerOAuthAction(
      orgId: string,
      integrationId: string,
      actionName: string,
      input?: Record<string, unknown>,
    ): Promise<unknown> {
      if (!oauth?.isConfigured()) {
        throw new ServiceUnavailableError("OAuth integrations are not configured");
      }

      const id = parseIntegrationId(integrationId);
      const settings = await tenantSettings.get(orgId);
      const connectionId = readOAuthConnectionMap(settings.integrations)[id]?.connectionId;
      if (!connectionId) {
        throw new NotFoundError("Connection", id);
      }

      return oauth.triggerAction(id, connectionId, actionName, input);
    },

    /**
     * Provider REST via the store's own OAuth connection (Nango proxy).
     * Resolves connectionId from tenant settings — callers never handle it.
     */
    async call(orgId, operationId, input) {
      // The operation module owns validation, provider selection and request building. This wrapper supplies the connection the tenant has, resolved the same way
      // `proxyProvider` below does — one lookup, one credential path.
      const settings = await tenantSettings.get(orgId);
      const connections = readOAuthConnectionMap(settings.integrations);
      return callOperation(
        {
          oauth: oauth
            ? {
                isConfigured: () => Boolean(oauth?.isConfigured()),
                listIntegrations: () =>
                  Promise.resolve(
                    Object.entries(connections).map(([integrationId, entry]) => ({
                      integrationId,
                      connected: Boolean(entry?.connectionId),
                    })),
                  ),
                proxyProvider: async (request) => {
                  const connectionId = connections[request.integrationId]?.connectionId;
                  if (!connectionId) throw new NotFoundError("Connection", request.integrationId);
                  return oauth!.proxy({
                    integrationId: request.integrationId,
                    connectionId,
                    method: request.method,
                    endpoint: proxyEndpointPath(request.endpoint),
                    data: request.data,
                    params: request.params,
                    headers: request.headers,
                  });
                },
              }
            : null,
          // Enabled providers are the ones the tenant has a connection for: a provider it never connected cannot serve a call either way.
          enabledProviders: async () => new Set(Object.keys(connections)),
        },
        orgId,
        operationId,
        input,
      );
    },

    async proxyProvider<T = unknown>(input: {
      orgId: string;
      integrationId: string;
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      endpoint: string;
      data?: unknown;
      params?: Record<string, string>;
      headers?: Record<string, string>;
    }): Promise<T> {
      if (!oauth?.isConfigured()) {
        throw new ServiceUnavailableError("OAuth integrations are not configured");
      }

      const id = parseIntegrationId(input.integrationId);
      const settings = await tenantSettings.get(input.orgId);
      const connectionId = readOAuthConnectionMap(settings.integrations)[id]?.connectionId;
      if (!connectionId) {
        throw new NotFoundError("Connection", id);
      }

      // The endpoint is a path on the provider; headers that retarget the transport are dropped.
      return oauth.proxy<T>({
        integrationId: id,
        connectionId,
        method: input.method,
        endpoint: proxyEndpointPath(input.endpoint),
        data: input.data,
        params: input.params,
        headers: proxyHeaders(input.headers),
      });
    },
  };
}
