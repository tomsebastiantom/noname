import { jsonRequestBody } from "../../../../kernel/auth/zitadel/json-body";
import { v2Request } from "../../../../kernel/auth/zitadel/management";
import { ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { zitadelIssuer } from "../../../../kernel/runtime/zitadel-issuer";
import { noteSwallowed } from "../../../../platform/swallowed";

export interface TotpRegistrationStart {
  uri: string;
  secret: string;
}

async function userV2Request<T>(
  userToken: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${zitadelIssuer()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${userToken}`,
      "Content-Type": "application/json",
    },
    body: jsonRequestBody(body),
  });

  const text = await res.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (cause) {
      noteSwallowed("auth.mfa-error-parse", cause);
      parsed = { message: text };
    }
  }

  const err = parsed as { message?: string };
  if (!res.ok) {
    throw new ServiceUnavailableError(err.message ?? `ZITADEL ${path} failed (${res.status})`);
  }

  return parsed as T;
}

/** Start TOTP enrollment — requires the end-user access token. */
export async function startTotpRegistration(
  userToken: string,
  userId: string,
): Promise<TotpRegistrationStart> {
  const body = await userV2Request<{ uri?: string; secret?: string }>(
    userToken,
    "POST",
    `/v2/users/${encodeURIComponent(userId)}/totp`,
    {},
  );

  const uri = body.uri?.trim();
  const secret = body.secret?.trim();
  if (!uri || !secret) {
    throw new ServiceUnavailableError("ZITADEL did not return TOTP registration details");
  }

  return { uri, secret };
}

/** Confirm TOTP enrollment with a code from the authenticator app. */
export async function verifyTotpRegistration(
  userToken: string,
  userId: string,
  code: string,
): Promise<void> {
  await userV2Request(userToken, "POST", `/v2/users/${encodeURIComponent(userId)}/totp/verify`, {
    code: code.trim(),
  });
}

/**
 * Whether the user has TOTP enrolled (management/service token).
 *
 * `null` is "the provider did not answer", not `false`: a failed factors read must render as unknown and must never
 * be recorded as evidence that the user had no factor (D-021 residual 4). Only a successful empty/irrelevant response
 * is `false`.
 */
export async function userHasTotpFactor(orgId: string, userId: string): Promise<boolean | null> {
  try {
    const body = await v2Request<{ result?: Array<{ type?: string; state?: string }> }>(
      orgId,
      "POST",
      `/users/${encodeURIComponent(userId)}/authentication_factors/_search`,
      { query: { offset: "0", limit: "20" } },
    );
    return (body.result ?? []).some((factor) => {
      const record = factor as { type?: string; state?: string; otp?: unknown };
      const type = (record.type ?? "").toUpperCase();
      const state = (record.state ?? "").toUpperCase();
      const isTotp = Boolean(record.otp) || type.includes("TOTP") || type.includes("OTP");
      const ready = !state || state.includes("READY") || state.includes("ACTIVE");
      return isTotp && ready;
    });
  } catch (cause) {
    noteSwallowed("auth.mfa-status", cause);
    return null;
  }
}
