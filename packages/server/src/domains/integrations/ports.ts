export type LlmProviderName = "openai" | "anthropic";

import type { CommsProviderName } from "@noname/contracts";

/** External integration unique key — any id enabled in the platform OAuth catalog. */
export type IntegrationId = string;

export interface IntegrationCatalogEntry {
  integrationId: string;
  displayName?: string;
  provider?: string;
  logo?: string;
}

export interface OAuthConnectionPublic extends IntegrationCatalogEntry {
  connected: boolean;
  connectionId?: string;
}

export interface ConnectSessionResult {
  token: string;
  connectLink: string;
  expiresAt: string;
}

export interface IntegrationOAuthPort {
  isConfigured(): boolean;
  listIntegrations(): Promise<IntegrationCatalogEntry[]>;
  createConnectSession(input: {
    orgId: string;
    endUserId: string;
    endUserEmail?: string;
    integrationId: string;
  }): Promise<ConnectSessionResult>;
  verifyWebhook(body: string, headers: Record<string, string | undefined>): boolean;
  triggerAction(
    integrationId: string,
    connectionId: string,
    actionName: string,
    input?: Record<string, unknown>,
  ): Promise<unknown>;
  /**
   * Provider API call with the store's own OAuth credentials (Nango proxy).
   * This is THE path for provider REST calls (e.g. Stripe Checkout Sessions
   * with the merchant's Stripe account) — never raw SDKs, never platform keys.
   */
  proxy<T = unknown>(input: {
    integrationId: string;
    connectionId: string;
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    endpoint: string;
    data?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  }): Promise<T>;
}

export interface CommsIntegrationPublic {
  emailProvider: CommsProviderName;
  hasOrgKey: boolean;
  fromEmail?: string;
  fromName?: string;
  mailgunDomain?: string;
}

export interface CommsIntegrationUpdate {
  emailProvider: CommsProviderName;
  apiKey?: string;
  fromEmail?: string;
  fromName?: string;
  mailgunDomain?: string;
}

export interface LlmIntegrationPublic {
  provider: LlmProviderName;
  hasOrgKey: boolean;
  allowPlatformFallback: boolean;
}

export interface LlmIntegrationUpdate {
  provider: LlmProviderName;
  apiKey?: string;
  allowPlatformFallback?: boolean;
}

import type { CursorPage } from "@noname/contracts";
import type { OAuthConnectionsCursorPosition } from "./pagination";

export interface OAuthConnectionsPublic
  extends CursorPage<OAuthConnectionPublic> {
  oauthConfigured: boolean;
}

export interface IntegrationsService {
  getLlmConfig(orgId: string): Promise<LlmIntegrationPublic>;
  updateLlmConfig(
    orgId: string,
    actorId: string,
    patch: LlmIntegrationUpdate,
  ): Promise<LlmIntegrationPublic>;
  getCommsConfig(orgId: string): Promise<CommsIntegrationPublic>;
  updateCommsConfig(
    orgId: string,
    actorId: string,
    patch: CommsIntegrationUpdate,
  ): Promise<CommsIntegrationPublic>;
  getOAuthConnections(
    orgId: string,
    page: { limit: number; position: OAuthConnectionsCursorPosition | null },
  ): Promise<OAuthConnectionsPublic>;
  /** Internal targeted check: whether one integration id is connected for the tenant. */
  hasOAuthConnection(orgId: string, integrationId: string): Promise<boolean>;
  createOAuthConnectSession(
    orgId: string,
    actorId: string,
    actorEmail: string | undefined,
    integrationId: string,
  ): Promise<ConnectSessionResult>;
  handleOAuthWebhook(payload: unknown): Promise<void>;
  /** Nango-forwarded provider event → attributed canonical event (or drop). */
  handleProviderWebhook(payload: unknown): Promise<void>;
  triggerOAuthAction(
    orgId: string,
    integrationId: string,
    actionName: string,
    input?: Record<string, unknown>,
  ): Promise<unknown>;
  /**
   * Call a canonical operation (SRV-CM-12): the caller names what it wants, never a provider path.
   *
   * The raw proxy that used to sit here is gone: the commerce adapters name operations now, and a provider path exists only inside a binding.
   */
  call(orgId: string, operationId: string, input: unknown): Promise<unknown>;
}
