import { createSign } from "node:crypto";
import { ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../../platform/swallowed";
import { providerCall } from "../provider-call";
import { ProviderSendError } from "../../../../kernel/errors/provider-send-error";
import {
  PUSH_MAX_BODY_CHARS,
  PUSH_MAX_TITLE_CHARS,
  type PushMessage,
  type PushSenderPort,
  type PushSendResult,
  truncatePushText,
} from "./ports";

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

function readServiceAccount(): ServiceAccount {
  const raw = process.env.FCM_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) {
    throw new ServiceUnavailableError("FCM is not configured (FCM_SERVICE_ACCOUNT_JSON)");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    noteSwallowed("notifications.fcm-account-json", cause);
    throw new ServiceUnavailableError("FCM_SERVICE_ACCOUNT_JSON is not valid JSON");
  }
  const account = parsed as Partial<ServiceAccount>;
  if (!account.project_id || !account.client_email || !account.private_key) {
    throw new ServiceUnavailableError(
      "FCM_SERVICE_ACCOUNT_JSON needs project_id, client_email and private_key",
    );
  }
  return {
    project_id: account.project_id,
    client_email: account.client_email,
    // Env vars often carry escaped newlines; the key must be a real PEM.
    private_key: account.private_key.replaceAll("\\n", "\n"),
  };
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/** Exported for tests: the JWT is the part that is easy to get subtly wrong. */
export function buildFcmJwt(account: ServiceAccount, issuedAtSeconds: number): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: issuedAtSeconds,
      exp: issuedAtSeconds + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(account.private_key, "base64url");
  return `${header}.${claims}.${signature}`;
}

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { cached: { token: string; expiresAt: number } | null } = { cached: null };

async function accessToken(): Promise<string> {
  if (moduleState.cached && moduleState.cached.expiresAt > Date.now() + 60_000)
    return moduleState.cached.token;
  const account = readServiceAccount();
  const assertion = buildFcmJwt(account, Math.floor(Date.now() / 1000));
  const response = await providerCall("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!response.ok) {
    throw new ProviderSendError(
      "fcm",
      response.status,
      `FCM token exchange failed (${response.status})`,
    );
  }
  const body = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) {
    throw new ProviderSendError("fcm", response.status, "FCM token exchange returned no token");
  }
  moduleState.cached = {
    token: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
  };
  return moduleState.cached.token;
}

export function createFcmPushSender(deps?: {
  getAccessToken?: () => Promise<string>;
  send?: typeof fetch;
  projectId?: () => string;
}): PushSenderPort {
  const getToken = deps?.getAccessToken ?? accessToken;
  const sendFetch = deps?.send ?? fetch;
  const projectId = deps?.projectId ?? (() => readServiceAccount().project_id);

  return {
    async send(message: PushMessage): Promise<PushSendResult> {
      const token = await getToken();
      const payload = {
        message: {
          token: message.token,
          notification: {
            title: truncatePushText(message.title, PUSH_MAX_TITLE_CHARS),
            body: truncatePushText(message.body, PUSH_MAX_BODY_CHARS),
          },
          data: {
            ...(message.deepLink ? { deepLink: message.deepLink } : {}),
            ...(message.data ?? {}),
          },
        },
      };

      const response = await sendFetch(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId())}/messages:send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
      );

      if (response.ok) {
        const body = (await response.json().catch(() => ({}))) as { name?: string };
        return { provider: "fcm", messageId: body.name ?? "", unregistered: false };
      }

      const detail = await response.text().catch(() => "");
      // FCM reports a dead token as 404 with status UNREGISTERED (or NOT_FOUND).
      if (response.status === 404 || /UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(detail)) {
        return { provider: "fcm", messageId: "", unregistered: true };
      }
      throw new ProviderSendError(
        "fcm",
        response.status,
        `FCM send failed (${response.status}): ${detail}`,
      );
    },
  };
}
