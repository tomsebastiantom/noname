import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildApnsJwt, createApnsPushSender } from "./apns";

const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});
const config = {
  keyP8: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  keyId: "KEYID12345",
  teamId: "TEAM123456",
  bundleId: "app.example",
  host: "api.push.apple.com",
};

function decode(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

describe("buildApnsJwt", () => {
  it("produces an ES256 assertion APNs can verify (raw r||s, not DER)", () => {
    const jwt = buildApnsJwt(config, 1_700_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(decode(header!)).toEqual({ alg: "ES256", kid: config.keyId });
    expect(decode(claims!)).toEqual({ iss: config.teamId, iat: 1_700_000_000 });

    const valid = verify(
      "SHA256",
      Buffer.from(`${header}.${claims}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature!, "base64url"),
    );
    expect(valid).toBe(true);
  });
});

describe("APNs sender", () => {
  it("sends to the device path with the bundle topic and a deep link outside aps", async () => {
    const transport = vi.fn(async () => ({ status: 200, apnsId: "apns-1", body: "" }));
    const sender = createApnsPushSender({
      transport,
      config: () => config,
      jwt: () => "jwt",
    });

    const result = await sender.send({
      token: "device/with:chars",
      title: "Order shipped",
      body: "Track it",
      deepLink: "/orders/42",
    });

    expect(result).toEqual({ provider: "apns", messageId: "apns-1", unregistered: false });
    const [request] = transport.mock.calls[0] as [Parameters<typeof transport>[0]];
    expect(request.path).toBe("/3/device/device%2Fwith%3Achars");
    expect(request.headers["apns-topic"]).toBe("app.example");
    expect(request.headers.authorization).toBe("bearer jwt");
    const body = JSON.parse(request.body);
    expect(body.aps.alert.title).toBe("Order shipped");
    expect(body.deepLink).toBe("/orders/42");
  });

  it("reports an unregistered device instead of throwing", async () => {
    const sender = createApnsPushSender({
      transport: async () => ({ status: 410, apnsId: null, body: "" }),
      config: () => config,
      jwt: () => "jwt",
    });
    await expect(sender.send({ token: "d", title: "t", body: "b" })).resolves.toMatchObject({
      unregistered: true,
    });
  });

  it("treats BadDeviceToken as unregistered", async () => {
    const sender = createApnsPushSender({
      transport: async () => ({
        status: 400,
        apnsId: null,
        body: '{"reason":"BadDeviceToken"}',
      }),
      config: () => config,
      jwt: () => "jwt",
    });
    await expect(sender.send({ token: "d", title: "t", body: "b" })).resolves.toMatchObject({
      unregistered: true,
    });
  });

  it("throws a typed provider error for an expired key", async () => {
    const sender = createApnsPushSender({
      transport: async () => ({
        status: 403,
        apnsId: null,
        body: '{"reason":"ExpiredProviderToken"}',
      }),
      config: () => config,
      jwt: () => "jwt",
    });
    await expect(sender.send({ token: "d", title: "t", body: "b" })).rejects.toMatchObject({
      name: "ProviderSendError",
      provider: "apns",
      status: 403,
    });
  });
});
