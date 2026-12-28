import {
  commsIntegrationSchema,
  commsTestEmailResultSchema,
  type CommsTestEmailReason,
  type CommsProviderName,
  integrationsPath,
  integrationsRouteTable,
  oauthConnectionsSchema,
  oauthConnectSessionSchema,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";
import { requireStoreSlug } from "./org";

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

export interface CommsIntegrationState {
  emailProvider: CommsProviderName;
  hasOrgKey: boolean;
  fromEmail?: string;
  fromName?: string;
  mailgunDomain?: string;
  lastVerifiedAt?: string;
  lastVerifiedResult?: "sent" | "queued";
  verificationState?: "none" | "verified" | "stale";
}

export interface CommsTestEmailResult {
  status: "sent" | "queued" | "failed" | "unconfirmed";
  provider?: CommsProviderName;
  messageId?: string;
  error?: string;
  reason?: CommsTestEmailReason;
  lastVerifiedAt?: string;
  lastVerifiedResult?: "sent" | "queued";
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

export interface CommsTestEmailInput {
  recipient: string;
  subject: string;
  body: string;
}

export async function sendCommsTestEmail(
  input: CommsTestEmailInput,
): Promise<CommsTestEmailResult> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    integrationsPath(integrationsRouteTable.testCommsEmail, storeSlug),
    commsTestEmailResultSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export async function loadOAuthConnections(): Promise<OAuthConnectionsState> {
  const storeSlug = requireStoreSlug();
  const baseUrl = integrationsPath(integrationsRouteTable.oauthConnections, storeSlug);
  const connections: OAuthConnectionState[] = [];
  let cursor: string | null = null;
  while (true) {
    const page: {
      oauthConfigured: boolean;
      items: OAuthConnectionState[];
      nextCursor: string | null;
    } = await apiFetchDataParsed(
      buildPageUrl(baseUrl, { limit: 200, cursor }),
      oauthConnectionsSchema,
    );
    connections.push(...page.items);
    if (!page.nextCursor) return { oauthConfigured: page.oauthConfigured, connections };
    cursor = page.nextCursor;
  }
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
