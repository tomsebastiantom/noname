import { createSign } from "node:crypto";
import { connect } from "node:http2";
import { ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { ProviderSendError } from "../../../../kernel/errors/provider-send-error";
import {
  PUSH_MAX_BODY_CHARS,
  PUSH_MAX_TITLE_CHARS,
  type PushMessage,
  type PushSenderPort,
  type PushSendResult,
  truncatePushText,
} from "./ports";

interface ApnsConfig {
  keyP8: string;
  keyId: string;
  teamId: string;
  bundleId: string;
  host: string;
}

function readConfig(): ApnsConfig {
  const keyP8 = process.env.APNS_KEY_P8?.trim();
  const keyId = process.env.APNS_KEY_ID?.trim();
  const teamId = process.env.APNS_TEAM_ID?.trim();
  const bundleId = process.env.APNS_BUNDLE_ID?.trim();
  if (!keyP8 || !keyId || !teamId || !bundleId) {
    throw new ServiceUnavailableError(
      "APNs is not configured (APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID)",
    );
  }
  return {
    keyP8: keyP8.replaceAll("\\n", "\n"),
    keyId,
    teamId,
    bundleId,
    host:
      process.env.APNS_ENV?.trim() === "sandbox"
        ? "api.sandbox.push.apple.com"
        : "api.push.apple.com",
  };
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/**
 * ES256 (P-256 + SHA-256). The signature must be raw `r||s`, not DER — `dsaEncoding: "ieee-p1363"`.
 * APNs rejects a DER signature with a 403 that says nothing about the encoding, which is a classic
 * afternoon lost.
 */
export function buildApnsJwt(
  config: Pick<ApnsConfig, "keyP8" | "keyId" | "teamId">,
  issuedAtSeconds: number,
): string {
  const header = base64url(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const claims = base64url(JSON.stringify({ iss: config.teamId, iat: issuedAtSeconds }));
  const signer = createSign("SHA256");
  signer.update(`${header}.${claims}`);
  const signature = signer.sign({ key: config.keyP8, dsaEncoding: "ieee-p1363" }, "base64url");
  return `${header}.${claims}.${signature}`;
}

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { cached: { token: string; expiresAt: number } | null } = { cached: null };

/** APNs wants a token no older than an hour; refresh early and reuse. */
function getJwt(config: ApnsConfig): string {
  if (moduleState.cached && moduleState.cached.expiresAt > Date.now())
    return moduleState.cached.token;
  const token = buildApnsJwt(config, Math.floor(Date.now() / 1000));
  moduleState.cached = { token, expiresAt: Date.now() + 50 * 60 * 1000 };
  return token;
}

export interface ApnsTransportResult {
  status: number;
  apnsId: string | null;
  body: string;
}

export type ApnsTransport = (input: {
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}) => Promise<ApnsTransportResult>;

/** HTTP/2 is mandatory; Node's global fetch is HTTP/1.1, so this uses `node:http2` directly. */
const defaultTransport: ApnsTransport = ({ host, path, headers, body }) =>
  new Promise((resolve, reject) => {
    const client = connect(`https://${host}`);
    let status = 0;
    let apnsId: string | null = null;
    let payload = "";

    const request = client.request({
      ":method": "POST",
      ":path": path,
      ...headers,
      "content-length": String(Buffer.byteLength(body)),
    });

    request.on("response", (responseHeaders) => {
      status = Number(responseHeaders[":status"] ?? 0);
      const id = responseHeaders["apns-id"];
      apnsId = typeof id === "string" ? id : null;
    });
    request.on("data", (chunk) => {
      payload += chunk;
    });
    request.on("end", () => {
      client.close();
      resolve({ status, apnsId, body: payload });
    });
    request.on("error", (err) => {
      client.close();
      reject(err);
    });
    request.end(body);
  });

export function createApnsPushSender(deps?: {
  transport?: ApnsTransport;
  config?: () => ApnsConfig;
  jwt?: (config: ApnsConfig) => string;
}): PushSenderPort {
  const transport = deps?.transport ?? defaultTransport;
  const config = deps?.config ?? readConfig;
  const jwt = deps?.jwt ?? getJwt;

  return {
    async send(message: PushMessage): Promise<PushSendResult> {
      const settings = config();
      const payload = {
        aps: {
          alert: {
            title: truncatePushText(message.title, PUSH_MAX_TITLE_CHARS),
            body: truncatePushText(message.body, PUSH_MAX_BODY_CHARS),
          },
          sound: "default",
        },
        ...(message.deepLink ? { deepLink: message.deepLink } : {}),
        ...(message.data ?? {}),
      };

      const response = await transport({
        host: settings.host,
        path: `/3/device/${encodeURIComponent(message.token)}`,
        headers: {
          authorization: `bearer ${jwt(settings)}`,
          "apns-topic": settings.bundleId,
          "apns-push-type": "alert",
          "apns-priority": "10",
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      if (response.status === 200) {
        return { provider: "apns", messageId: response.apnsId ?? "", unregistered: false };
      }

      // 410 Gone is the documented "device token no longer valid"; BadDeviceToken means the same
      // operationally, and retrying it forever only fills the log.
      if (
        response.status === 410 ||
        /Unregistered|BadDeviceToken|DeviceTokenNotForTopic/.test(response.body)
      ) {
        return { provider: "apns", messageId: "", unregistered: true };
      }

      throw new ProviderSendError(
        "apns",
        response.status,
        `APNs send failed (${response.status}): ${response.body}`,
      );
    },
  };
}
