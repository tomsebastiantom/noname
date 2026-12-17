import {
  type CommsProviderName,
  commsIntegrationSchema,
  integrationsPath,
  integrationsRouteTable,
  llmIntegrationSchema,
  oauthConnectionsSchema,
  oauthConnectSessionSchema,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";
import { requireStoreSlug } from "./org";

export type LlmProviderName = "openai" | "anthropic";

export interface OAuthConnectionState {
  integrationId: string;
  displayName?: string;
  provider?: string;
  logo?: string;
  connected: boolean;
  connectionId?: string;
}

export interface OAuthConnectionsState {
  oauthConfigured: boolean;
  connections: OAuthConnectionState[];
}

export interface OAuthConnectSession {
  token: string;
  connectLink: string;
  expiresAt: string;
}

export interface LlmIntegrationState {
  provider: LlmProviderName;
  hasOrgKey: boolean;
  allowPlatformFallback: boolean;
}

export interface CommsIntegrationState {
  emailProvider: CommsProviderName;
  hasOrgKey: boolean;
  fromEmail?: string;
  fromName?: string;
  mailgunDomain?: string;
}

export async function loadLlmIntegration(): Promise<LlmIntegrationState> {
  const storeSlug = requireStoreSlug();
  // Parsed through the contract: the payload is guaranteed, so there is no default to fall back to (CON-01).
  return apiFetchDataParsed(
    integrationsPath(integrationsRouteTable.llm, storeSlug),
    llmIntegrationSchema,
  );
}

export async function loadCommsIntegration(): Promise<CommsIntegrationState> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    integrationsPath(integrationsRouteTable.comms, storeSlug),
    commsIntegrationSchema,
  );
}

export async function saveCommsIntegration(input: {
  emailProvider: CommsProviderName;
  apiKey?: string;
  fromEmail?: string;
  fromName?: string;
  mailgunDomain?: string;
}): Promise<CommsIntegrationState> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    integrationsPath(integrationsRouteTable.updateComms, storeSlug),
    commsIntegrationSchema,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        emailProvider: input.emailProvider,
        apiKey: input.apiKey?.trim() || undefined,
        fromEmail: input.fromEmail?.trim() || undefined,
        fromName: input.fromName?.trim() || undefined,
        mailgunDomain: input.mailgunDomain?.trim() || undefined,
      }),
    },
  );
}

export async function saveLlmIntegration(input: {
  provider: LlmProviderName;
  apiKey?: string;
  allowPlatformFallback: boolean;
}): Promise<LlmIntegrationState> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    integrationsPath(integrationsRouteTable.updateLlm, storeSlug),
    llmIntegrationSchema,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: input.provider,
        apiKey: input.apiKey?.trim() || undefined,
        allowPlatformFallback: input.allowPlatformFallback,
      }),
    },
  );
}

export async function loadOAuthConnections(): Promise<OAuthConnectionsState> {
  const storeSlug = requireStoreSlug();
  const baseUrl = integrationsPath(integrationsRouteTable.oauthConnections, storeSlug);
  const connections: OAuthConnectionState[] = [];
  let oauthConfigured = false;
  let cursor: string | null = null;
  do {
    const page: {
      oauthConfigured: boolean;
      items: OAuthConnectionState[];
      nextCursor: string | null;
    } = await apiFetchDataParsed(
      buildPageUrl(baseUrl, { limit: 200, cursor }),
      oauthConnectionsSchema,
    );
    oauthConfigured = page.oauthConfigured;
    connections.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return { oauthConfigured, connections };
}

export async function startOAuthConnect(integrationId: string): Promise<OAuthConnectSession> {
  const storeSlug = requireStoreSlug();
  // Parsed through the contract: a session without a link or token is now a contract failure, not a check after the fact.
  return apiFetchDataParsed(
    integrationsPath(integrationsRouteTable.oauthSession, storeSlug),
    oauthConnectSessionSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ integrationId }),
    },
  );
}
