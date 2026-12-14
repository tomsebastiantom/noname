import {
  authAccountPath,
  authAccountRouteTable,
  loginResultSchema,
  sessionTokensSchema,
  totpEnrollmentSchema,
} from "@noname/contracts";
import { authFlowLabels } from "@noname/layout-defaults";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { loadOidcConfig } from "./config";
import { createCodeVerifier } from "./oauth";
import { requireStoreSlug } from "./org";
import { setSessionIdentity, setSessionToken } from "./session";

async function loadOidcOrThrow() {
  const oidc = await loadOidcConfig();
  if (!oidc) {
    throw new Error(authFlowLabels.signInNotConfiguredError);
  }
  return oidc;
}

export async function requestPasswordReset(storeSlug: string, email: string): Promise<void> {
  await apiFetchVoid(authAccountPath(authAccountRouteTable.passwordResetRequest, storeSlug), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
}

export async function confirmPasswordReset(
  storeSlug: string,
  input: { userId: string; verificationCode: string; newPassword: string },
): Promise<void> {
  await apiFetchVoid(authAccountPath(authAccountRouteTable.passwordResetConfirm, storeSlug), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function registerAccount(
  storeSlug: string,
  input: { email: string; password: string; givenName?: string; familyName?: string },
): Promise<void> {
  await apiFetchVoid(authAccountPath(authAccountRouteTable.register, storeSlug), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export interface MfaLoginState {
  sessionId: string;
  sessionToken: string;
  authRequestId: string;
  codeVerifier: string;
}

export async function loginWithPassword(
  storeSlug: string,
  email: string,
  password: string,
): Promise<MfaLoginState | null> {
  const oidc = await loadOidcOrThrow();
  const codeVerifier = await createCodeVerifier();

  const data = await apiFetchDataParsed(
    authAccountPath(authAccountRouteTable.login, storeSlug),
    loginResultSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        codeVerifier,
        clientId: oidc.clientId,
        redirectUri: oidc.redirectUri,
      }),
    },
  );

  if (data.mfaRequired && data.sessionId && data.sessionToken && data.authRequestId) {
    return {
      sessionId: data.sessionId,
      sessionToken: data.sessionToken,
      authRequestId: data.authRequestId,
      codeVerifier,
    };
  }

  if (!data.accessToken) {
    throw new Error(authFlowLabels.noAccessTokenError);
  }

  setSessionToken(data.accessToken, data.expiresIn ?? 3600);
  setSessionIdentity({ email: data.email ?? null, displayName: data.displayName ?? null });
  return null;
}

export async function verifyMfaAndLogin(
  storeSlug: string,
  state: MfaLoginState,
  totpCode: string,
): Promise<void> {
  const oidc = await loadOidcOrThrow();

  const data = await apiFetchDataParsed(
    authAccountPath(authAccountRouteTable.mfaVerify, storeSlug),
    sessionTokensSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: state.sessionId,
        sessionToken: state.sessionToken,
        authRequestId: state.authRequestId,
        totpCode,
        codeVerifier: state.codeVerifier,
        clientId: oidc.clientId,
        redirectUri: oidc.redirectUri,
      }),
    },
  );

  // The schema guarantees the token; there is nothing left to check after the fact.
  setSessionToken(data.accessToken, data.expiresIn);
  setSessionIdentity({ email: data.email ?? null, displayName: data.displayName ?? null });
}

export async function startTotpEnrollment(): Promise<{ uri: string; secret: string }> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    authAccountPath(authAccountRouteTable.totpRegister, storeSlug),
    totpEnrollmentSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
  );
}

export async function confirmTotpEnrollment(code: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(authAccountPath(authAccountRouteTable.totpConfirm, storeSlug), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
}
