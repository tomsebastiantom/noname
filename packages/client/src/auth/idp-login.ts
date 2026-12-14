import { authAccountPath, authAccountRouteTable } from "@noname/contracts";
import { authFlowLabels } from "@noname/layout-defaults";
import { apiFetchDataParsed } from "../lib/api";
import { loadOidcConfig } from "./config";
import {
  clearOAuthState,
  createCodeChallenge,
  createCodeVerifier,
  oauthRedirectUri,
  readOAuthState,
  saveOAuthState,
} from "./oauth";
import { setSessionIdentity, setSessionToken } from "./session";

export async function startIdpLogin(
  storeSlug: string,
  provider: string,
  redirectPath: string,
): Promise<void> {
  const oidc = await loadOidcConfig();
  if (!oidc) {
    throw new Error(authFlowLabels.signInNotConfiguredError);
  }

  const codeVerifier = await createCodeVerifier();
  const codeChallenge = await createCodeChallenge(codeVerifier);
  const returnUrl = new URL(redirectPath, window.location.origin).toString();
  saveOAuthState({ storeSlug, returnUrl }, codeVerifier);

  const params = new URLSearchParams({
    clientId: oidc.clientId,
    redirectUri: oauthRedirectUri(),
    codeChallenge,
  });

  const data = await apiFetchDataParsed(
    `${authAccountPath(authAccountRouteTable.idpStart, storeSlug).replace(":provider", encodeURIComponent(provider))}?${params.toString()}`,
    authAccountRouteTable.idpStart.response,
  ).catch((err: unknown) => {
    throw new Error(
      err instanceof Error && !err.message.startsWith("HTTP")
        ? err.message
        : authFlowLabels.signInStartFailedTemplate.replace("{provider}", provider),
    );
  });
  // The schema guarantees the field; there is nothing to check after the parse.

  window.location.href = data.authorizeUrl;
}

export async function completeOAuthCallback(code: string): Promise<string> {
  const saved = readOAuthState();
  if (!saved) {
    throw new Error(authFlowLabels.oauthSessionExpiredError);
  }

  const oidc = await loadOidcConfig();
  if (!oidc) {
    throw new Error(authFlowLabels.signInNotConfiguredError);
  }

  const data = await apiFetchDataParsed(
    authAccountPath(authAccountRouteTable.callback, saved.state.storeSlug),
    authAccountRouteTable.callback.response,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        codeVerifier: saved.codeVerifier,
        clientId: oidc.clientId,
        redirectUri: oauthRedirectUri(),
      }),
    },
  ).catch((err: unknown) => {
    throw new Error(
      err instanceof Error && !err.message.startsWith("HTTP")
        ? err.message
        : authFlowLabels.signInFailedError,
    );
  });
  if (!data?.accessToken) {
    throw new Error(authFlowLabels.noAccessTokenError);
  }

  setSessionToken(data.accessToken, data.expiresIn ?? 3600);
  setSessionIdentity({
    email: data.email ?? null,
    displayName: data.displayName ?? null,
  });
  clearOAuthState();
  return saved.state.returnUrl;
}
