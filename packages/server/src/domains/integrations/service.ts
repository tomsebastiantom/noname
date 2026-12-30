import {
  commsEmailProviderSchema,
  type CommsProviderName,
  isCommsProviderName,
} from "@noname/contracts";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import {
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { type CursorCodec, cursorCodecFromEnv, pageFromRows } from "../../kernel/http/pagination";
import { injectTraceCarrier } from "../../kernel/runtime/bullmq-trace";
import { countSwallowed, noteSwallowed } from "../../platform/swallowed";
import { canonicalizeJson, sha256Hex } from "../../platform/utils/canonical-json";
import { isProviderSendError } from "../../kernel/errors/provider-send-error";
import type { CommsCredentials, SecretsService } from "../secrets/ports";
import { parseIntegrationId } from "./integration-id";
import { mergeOAuthConnections, readOAuthConnectionMap } from "./oauth-connections";
import { callOperation } from "./operations/call";
import { OAUTH_CONNECTIONS_CURSOR_KIND, oauthConnectionsFingerprint } from "./pagination";
import type {
  CommsIntegrationPublic,
  CommsIntegrationUpdate,
  CommsTestEmailSender,
  CommsTestEmailResult,
  ConnectSessionResult,
  IntegrationOAuthPort,
  IntegrationsService,
  OAuthConnectionPublic,
  OAuthConnectionsPublic,
} from "./ports";
import { getProviderEventQueue } from "./provider-event-queue";
import type { ProviderEventReceiptStore } from "./provider-event-receipts";
import { readProviderEventTime } from "./provider-event-time";
import type { ProviderEventMapping, ProviderForwardedEvent } from "./provider-events";
import { proxyEndpointPath } from "./proxy-guard";

function normalizeCommsProvider(value: string | undefined): CommsProviderName {
  if (typeof value === "string" && isCommsProviderName(value)) {
    return value;
  }
  return "resend";
}

/**
 * Bind a verification record to the effective sending configuration without storing a secret.
 *
 * Provider/from fields plus one-way hashes of the effective keys: any rotation or sender change
 * makes the old verification stale until a new test succeeds.
 */
function commsTestEmailFingerprint(credentials: CommsCredentials): string {
  return sha256Hex(
    canonicalizeJson({
      provider: credentials.provider,
      fromEmail: credentials.fromEmail ?? null,
      fromName: credentials.fromName ?? null,
      mailgunDomain: credentials.domain ?? null,
      region: credentials.region ?? null,
      apiKeyHash: sha256Hex(credentials.apiKey),
      secretKeyHash: credentials.secretKey ? sha256Hex(credentials.secretKey) : null,
    }),
  );
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

/** A provider error can echo its request body; never let the configured credential leave it. */
function safeTestEmailError(
  error: unknown,
  credentials: { apiKey: string; secretKey?: string },
): string {
  let message = error instanceof Error ? error.message : String(error ?? "");
  message = message.trim();
  if (!message) return "";
  for (const secret of [credentials.apiKey, credentials.secretKey]) {
    if (secret) message = message.split(secret).join("[redacted]");
  }
  return message.length > 300 ? `${message.slice(0, 297)}…` : message;
}

interface OAuthConnectionRow {
  sortName: string;
  row: {
    integrationId: string;
    displayName?: string;
    provider?: string;
    logo?: string;
    connected: boolean;
    connectionId?: string;
  };
}

function buildOAuthConnectionsPage(
  orgId: string,
  rows: OAuthConnectionRow["row"][],
  page: { limit: number; position: readonly [string, string] | null },
  resolveCodec: () => CursorCodec,
) {
  const ordered: OAuthConnectionRow[] = rows
    .map((row) => ({ sortName: row.displayName ?? row.integrationId, row }))
    .sort((left, right) => {
      if (left.sortName !== right.sortName) return left.sortName < right.sortName ? -1 : 1;
      if (left.row.integrationId === right.row.integrationId) return 0;
      return left.row.integrationId < right.row.integrationId ? -1 : 1;
    })
    .filter((entry) => {
      if (!page.position) return true;
      if (entry.sortName !== page.position[0]) return entry.sortName > page.position[0];
      return entry.row.integrationId > page.position[1];
    });
  const built = pageFromRows(
    ordered.slice(0, page.limit + 1),
    page.limit,
    (entry) => [entry.sortName, entry.row.integrationId] as const,
    {
      // Only encode when a next page actually exists: a first/final page needs no key material.
      codec: {
        encode: (input) => resolveCodec().encode(input),
        decode: (token, binding) => resolveCodec().decode(token, binding),
      },
      kind: OAUTH_CONNECTIONS_CURSOR_KIND,
      fingerprint: oauthConnectionsFingerprint(orgId),
    },
  );
  return { items: built.items.map((entry) => entry.row), nextCursor: built.nextCursor };
}

export function createIntegrationsService(deps: {
  secrets: SecretsService;
  tenantSettings: TenantSettingsService;
  /** The existing email adapter path; absent only in unit tests that never send a test message. */
  emailSender?: CommsTestEmailSender;
  oauth?: IntegrationOAuthPort | null;
  providerEventMappings?: ProviderEventMapping[];
  enqueueProviderEvent?: (event: ProviderForwardedEvent, jobId: string) => Promise<void>;
  providerEventReceipts?: ProviderEventReceiptStore;
  cursorCodec?: CursorCodec;
}): IntegrationsService {
  const { secrets, tenantSettings, oauth = null } = deps;
  let processCodec: CursorCodec | null = deps.cursorCodec ?? null;
  const resolveCodec = (): CursorCodec => {
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };
  const enqueueProviderEvent =
    deps.enqueueProviderEvent ??
    (async (event, jobId) => {
      await getProviderEventQueue().add(
        "process",
        { orgId: event.orgId, event, ...injectTraceCarrier() },
        { jobId },
      );
    });

  async function loadMergedOAuthConnections(
    orgId: string,
  ): Promise<{ oauthConfigured: boolean; rows: OAuthConnectionPublic[] }> {
    const settings = await tenantSettings.get(orgId);
    const stored = readOAuthConnectionMap(settings.integrations);
    if (!oauth?.isConfigured()) {
      return { oauthConfigured: false, rows: mergeOAuthConnections([], stored) };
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
    return { oauthConfigured: true, rows: mergeOAuthConnections(catalog, stored) };
  }

  async function getCommsConfig(orgId: string): Promise<CommsIntegrationPublic> {
    const settings = await tenantSettings.get(orgId);
    const comms = settings.integrations.comms;
    const emailProvider = normalizeCommsProvider(comms?.emailProvider);
    const hasOrgKey = await secrets.hasOrgSecret(orgId, "comms", emailProvider);
    const verification = settings.commsVerification;
    let verificationState: "none" | "verified" | "stale" = "none";
    let lastVerifiedAt: string | undefined;
    let lastVerifiedResult: "sent" | "queued" | undefined;

    if (verification) {
      const credentials = await secrets.resolveCommsCredentials(orgId);
      const matches = Boolean(
        credentials &&
        verification.fingerprint &&
        verification.fingerprint === commsTestEmailFingerprint(credentials),
      );
      if (matches) {
        verificationState = "verified";
        lastVerifiedAt = verification.verifiedAt;
        lastVerifiedResult = verification.result;
      } else {
        verificationState = "stale";
      }
    }

    return {
      emailProvider,
      hasOrgKey,
      fromEmail: comms?.fromEmail,
      fromName: comms?.fromName,
      mailgunDomain: comms?.mailgunDomain,
      verificationState,
      ...(lastVerifiedAt
        ? {
            lastVerifiedAt,
            ...(lastVerifiedResult ? { lastVerifiedResult } : {}),
          }
        : {}),
    };
  }

  return {
    getCommsConfig,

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
      const currentComms = current.integrations.comms;
      await tenantSettings.upsert(orgId, {
        // Locale fields are owned by the locale service; omitted, the store preserves the stored values.
        seo: current.seo,
        auth: current.auth,
        integrations: {
          ...current.integrations,
          comms: {
            ...currentComms,
            emailProvider,
            fromEmail: patch.fromEmail ?? currentComms?.fromEmail,
            fromName: patch.fromName ?? currentComms?.fromName,
            mailgunDomain: patch.mailgunDomain ?? currentComms?.mailgunDomain,
          },
        },
      });
      // Sender/from fields are part of the cached credential resolution too; a save without a new
      // API key must not leave the old effective config in the cache for verification checks.
      secrets.invalidateCommsCache(orgId);

      return getCommsConfig(orgId);
    },

    async sendTestEmail(orgId, input): Promise<CommsTestEmailResult> {
      let credentials: CommsCredentials | null;
      try {
        credentials = await secrets.resolveCommsCredentials(orgId);
      } catch {
        countSwallowed("integrations.test-email.credentials");
        return { status: "failed", reason: "credentials_unavailable" };
      }
      if (!credentials) {
        return { status: "failed", reason: "no_credentials" };
      }
      if (!commsEmailProviderSchema.safeParse(credentials.provider).success) {
        return { status: "failed", provider: credentials.provider, reason: "sms_provider" };
      }
      const emailSender = deps.emailSender;
      if (!emailSender) {
        return {
          status: "failed",
          provider: credentials.provider,
          reason: "test_sender_unavailable",
        };
      }
      if (!credentials.fromEmail) {
        return { status: "failed", provider: credentials.provider, reason: "missing_from_address" };
      }

      let sent: { provider: string; messageId: string };
      try {
        // The same resolved credentials and adapter send real delivery email; this is a direct,
        // unthrottled diagnostic, not a campaign, so no contact/consent record is involved.
        sent = await emailSender.send(credentials, {
          to: input.recipient,
          subject: input.subject,
          html: `<p>${escapeHtml(input.body)}</p>`,
          text: input.body,
        });
      } catch (error) {
        if (isProviderSendError(error)) {
          if (error.status === null) {
            return {
              status: "unconfirmed",
              provider: credentials.provider,
              reason: "provider_no_response",
            };
          }
          const safe = safeTestEmailError(error, credentials);
          return safe
            ? {
                status: "failed",
                provider: credentials.provider,
                error: safe,
              }
            : {
                status: "failed",
                provider: credentials.provider,
                reason: "provider_rejected",
              };
        }
        if (error instanceof ValidationError) {
          if (error.details?.field === "from") {
            return {
              status: "failed",
              provider: credentials.provider,
              reason: "missing_from_address",
            };
          }
          if (error.details?.field === "secretKey") {
            return {
              status: "failed",
              provider: credentials.provider,
              reason: "sender_secret_missing",
            };
          }
          return {
            status: "failed",
            provider: credentials.provider,
            reason: "sender_validation",
          };
        }
        if (error instanceof ServiceUnavailableError) {
          return {
            status: "failed",
            provider: credentials.provider,
            reason: "provider_unavailable",
          };
        }
        // Unknown failures may have happened after the provider accepted the request; do not
        // claim a rejection the operator cannot rely on.
        return {
          status: "unconfirmed",
          provider: credentials.provider,
          reason: "provider_no_response",
        };
      }

      // The verification write is targeted (only `commsVerification`), so it cannot carry a stale
      // `integrations` object over a concurrent save. If the write still fails, the provider's
      // acceptance is not reported as a provider failure.
      const verifiedAt = new Date().toISOString();
      try {
        await tenantSettings.upsert(orgId, {
          commsVerification: {
            verifiedAt,
            result: "sent",
            fingerprint: commsTestEmailFingerprint(credentials),
          },
        });
      } catch {
        countSwallowed("integrations.test-email.verification");
        return {
          status: "unconfirmed",
          provider: credentials.provider,
          messageId: sent.messageId,
          reason: "verification_not_saved",
        };
      }
      return {
        status: "sent",
        provider: credentials.provider,
        messageId: sent.messageId,
        lastVerifiedAt: verifiedAt,
        lastVerifiedResult: "sent",
      };
    },

    async getOAuthConnections(orgId, page): Promise<OAuthConnectionsPublic> {
      const loaded = await loadMergedOAuthConnections(orgId);
      return {
        oauthConfigured: loaded.oauthConfigured,
        ...buildOAuthConnectionsPage(orgId, loaded.rows, page, resolveCodec),
      };
    },

    async hasOAuthConnection(orgId, integrationId): Promise<boolean> {
      const loaded = await loadMergedOAuthConnections(orgId);
      return loaded.rows.some((entry) => entry.integrationId === integrationId && entry.connected);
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
        // Locale fields are owned by the locale service; omitted, the store preserves the stored values.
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
      // `proxy` below does — one lookup, one credential path.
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
                proxy: async (request) => {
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
  };
}
