import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildFcmJwt, createFcmPushSender } from "./fcm";
import { isSafeDeepLink, truncatePushText } from "./ports";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = {
  project_id: "proj-1",
  client_email: "svc@proj.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

function decode(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

describe("buildFcmJwt", () => {
  it("produces a verifiable RS256 assertion with the right claims", () => {
    const jwt = buildFcmJwt(account, 1_700_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(decode(header!)).toMatchObject({ alg: "RS256", typ: "JWT" });
    expect(decode(claims!)).toMatchObject({
      iss: account.client_email,
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    });
    const valid = verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${claims}`),
      publicKey,
      Buffer.from(signature!, "base64url"),
    );
    expect(valid).toBe(true);
  });
});

describe("FCM sender", () => {
  it("posts the notification with a deep link in data, truncated to the push limits", async () => {
    const send = vi.fn(async () => ({ ok: true, json: async () => ({ name: "msg-1" }) }));
    const sender = createFcmPushSender({
      getAccessToken: async () => "token",
      send: send as unknown as typeof fetch,
      projectId: () => "proj-1",
    });

    const result = await sender.send({
      token: "device-1",
      title: "t".repeat(200),
      body: "b".repeat(400),
      deepLink: "/orders/42",
    });

    expect(result).toEqual({ provider: "fcm", messageId: "msg-1", unregistered: false });
    const [url, init] = send.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://fcm.googleapis.com/v1/projects/proj-1/messages:send");
    const body = JSON.parse(String(init.body));
    expect(body.message.token).toBe("device-1");
    expect(body.message.notification.title.length).toBeLessThanOrEqual(120);
    expect(body.message.notification.body.length).toBeLessThanOrEqual(240);
    expect(body.message.data.deepLink).toBe("/orders/42");
  });

  it("reports an unregistered token instead of throwing", async () => {
    const sender = createFcmPushSender({
      getAccessToken: async () => "token",
      send: (async () => ({
        ok: false,
        status: 404,
        text: async () => '{"error":{"status":"UNREGISTERED"}}',
      })) as unknown as typeof fetch,
      projectId: () => "proj-1",
    });

    await expect(sender.send({ token: "dead", title: "t", body: "b" })).resolves.toMatchObject({
      unregistered: true,
    });
  });

  it("throws a typed provider error on a retryable failure", async () => {
    const sender = createFcmPushSender({
      getAccessToken: async () => "token",
      send: (async () => ({
        ok: false,
        status: 503,
        text: async () => "unavailable",
      })) as unknown as typeof fetch,
      projectId: () => "proj-1",
    });

    await expect(sender.send({ token: "d", title: "t", body: "b" })).rejects.toMatchObject({
      name: "ProviderSendError",
      provider: "fcm",
      status: 503,
    });
  });
});

describe("push payload helpers", () => {
  it("truncates at the character limit without leaving a broken word", () => {
    const value = truncatePushText("word ".repeat(100), 20);
    expect(value.length).toBeLessThanOrEqual(20);
    expect(value.endsWith("…")).toBe(true);
    expect(truncatePushText("short", 20)).toBe("short");
  });

  it("only accepts path deep links", () => {
    expect(isSafeDeepLink("/orders/42")).toBe(true);
    expect(isSafeDeepLink("//evil.example")).toBe(false);
    expect(isSafeDeepLink("https://evil.example")).toBe(false);
    expect(isSafeDeepLink("orders/42")).toBe(false);
  });
});
