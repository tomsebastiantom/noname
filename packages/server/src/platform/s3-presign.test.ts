import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { R2Config } from "../kernel/runtime/r2";
import {
  DEFAULT_ASSET_URL_TTL_SECONDS,
  MAX_ASSET_URL_TTL_SECONDS,
  presignS3Get,
  presignS3Put,
  signedUrlTtlSeconds,
} from "./s3-presign";

const CONFIG: R2Config = {
  bucket: "noname-assets",
  endpoint: "http://127.0.0.1:30900",
  accessKeyId: "S3RVER",
  secretAccessKey: "S3RVER",
};

/**
 * An **independent** verifier: it rebuilds the canonical request from the URL alone, the way S3 does, and
 * compares the signature. If the presigner encodes, sorts or scopes anything differently from the request a
 * browser would make, this disagrees - which is the failure mode that matters (a signature mismatch on every
 * download).
 */
function verifyPresignedUrl(
  url: string,
  now = new Date(),
  options: { method?: "GET" | "PUT"; headers?: Record<string, string> } = {},
): { ok: boolean; reason?: "unsigned" | "expired" | "bad-signature" } {
  const parsed = new URL(url);
  const signature = parsed.searchParams.get("X-Amz-Signature");
  if (!signature) return { ok: false, reason: "unsigned" };

  const force = (value: string) =>
    encodeURIComponent(value).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  const query = [...parsed.searchParams.entries()]
    .filter(([name]) => name !== "X-Amz-Signature")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${force(name)}=${force(value)}`)
    .join("&");

  // The client must send exactly the signed headers; the verifier rebuilds the canonical request from the header
  // set the presigner said it signed (`X-Amz-SignedHeaders`) plus the values the caller would send.
  const signedHeaders = (parsed.searchParams.get("X-Amz-SignedHeaders") ?? "host").split(";");
  const values: Record<string, string> = { host: parsed.host, ...(options.headers ?? {}) };
  const canonicalHeaders = signedHeaders
    .map((name) => `${name}:${(values[name] ?? "").trim().replace(/\s+/g, " ")}\n`)
    .join("");

  const canonicalRequest = [
    options.method ?? "GET",
    parsed.pathname,
    query,
    canonicalHeaders,
    signedHeaders.join(";"),
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const amzDate = parsed.searchParams.get("X-Amz-Date") ?? "";
  const credential = parsed.searchParams.get("X-Amz-Credential") ?? "";
  const scope = credential.split("/").slice(1).join("/");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest, "utf8").digest("hex"),
  ].join("\n");

  const dateStamp = scope.slice(0, 8);
  const region = scope.split("/")[1] ?? "us-east-1";
  const hmac = (key: Buffer | string, data: string) =>
    createHmac("sha256", key).update(data, "utf8").digest();
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${CONFIG.secretAccessKey}`, dateStamp), region), "s3"),
    "aws4_request",
  );
  const expected = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  const issuedAt = Date.parse(
    `${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T` +
      `${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`,
  );
  const expiresAt = issuedAt + Number(parsed.searchParams.get("X-Amz-Expires") ?? "0") * 1000;
  if (now.getTime() > expiresAt) return { ok: false, reason: "expired" };

  return expected === signature ? { ok: true } : { ok: false, reason: "bad-signature" };
}

describe("asset signed URL TTL policy", () => {
  it("is short by default and capped well below a public URL", () => {
    expect(DEFAULT_ASSET_URL_TTL_SECONDS).toBe(300);
    expect(MAX_ASSET_URL_TTL_SECONDS).toBe(900);
    expect(signedUrlTtlSeconds(undefined)).toBe(300);
    expect(signedUrlTtlSeconds("")).toBe(300);
  });

  it("honours a configured value and clamps it to the ceiling", () => {
    expect(signedUrlTtlSeconds("60")).toBe(60);
    expect(signedUrlTtlSeconds("99999")).toBe(MAX_ASSET_URL_TTL_SECONDS);
    // A malformed or non-positive value is a configuration mistake, not a long-lived capability.
    expect(signedUrlTtlSeconds("soon")).toBe(DEFAULT_ASSET_URL_TTL_SECONDS);
    expect(signedUrlTtlSeconds("0")).toBe(DEFAULT_ASSET_URL_TTL_SECONDS);
    expect(signedUrlTtlSeconds("-30")).toBe(DEFAULT_ASSET_URL_TTL_SECONDS);
  });
});

describe("presignS3Get", () => {
  const key = "assets/v1/org-1/abc123/thumbnail";

  it("signs a GET for the private bucket with the configured expiry", () => {
    const now = new Date("2026-12-04T12:00:00.000Z");
    const presigned = presignS3Get({
      config: CONFIG,
      bucket: CONFIG.bucket,
      key,
      ttlSeconds: 120,
      now,
    });
    const parsed = new URL(presigned.url);

    expect(parsed.pathname).toBe(`/noname-assets/${key}`);
    expect(parsed.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(parsed.searchParams.get("X-Amz-Expires")).toBe("120");
    expect(parsed.searchParams.get("X-Amz-Date")).toBe("20261204T120000Z");
    expect(parsed.searchParams.get("X-Amz-Credential")).toContain("/us-east-1/s3/aws4_request");
    expect(parsed.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(presigned.expiresAt).toBe("2026-12-04T12:02:00.000Z");
  });

  it("produces a signature an independent SigV4 verifier accepts", () => {
    const now = new Date("2026-12-04T12:00:00.000Z");
    const presigned = presignS3Get({
      config: CONFIG,
      bucket: CONFIG.bucket,
      key,
      ttlSeconds: 120,
      now,
    });
    expect(verifyPresignedUrl(presigned.url, now)).toEqual({ ok: true });
  });

  it("expires: a URL minted an hour ago with a 60s TTL no longer verifies", () => {
    const mintedAt = new Date("2026-12-04T11:00:00.000Z");
    const presigned = presignS3Get({
      config: CONFIG,
      bucket: CONFIG.bucket,
      key,
      ttlSeconds: 60,
      now: mintedAt,
    });
    // Still valid inside the window...
    expect(verifyPresignedUrl(presigned.url, new Date("2026-12-04T11:00:59.000Z")).ok).toBe(true);
    // ...and rejected one second after it, without any revocation call.
    expect(verifyPresignedUrl(presigned.url, new Date("2026-12-04T11:01:01.000Z"))).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("an unsigned URL is not a usable URL: the verifier has no signature to check", () => {
    const unsigned = `${CONFIG.endpoint}/${CONFIG.bucket}/${key}`;
    expect(verifyPresignedUrl(unsigned)).toEqual({ ok: false, reason: "unsigned" });
    // A different signature (the "public URL with a wrong signature" case) is rejected too.
    const tampered = `${unsigned}?X-Amz-Signature=${"0".repeat(64)}`;
    expect(verifyPresignedUrl(tampered).ok).toBe(false);
  });

  it("signs the virtual-hosted form for a Cloudflare R2 endpoint", () => {
    const r2: R2Config = {
      ...CONFIG,
      endpoint: "https://account.r2.cloudflarestorage.com",
      region: "auto",
    };
    const presigned = presignS3Get({ config: r2, bucket: r2.bucket, key, ttlSeconds: 60 });
    const parsed = new URL(presigned.url);
    expect(parsed.host).toBe("noname-assets.account.r2.cloudflarestorage.com");
    expect(parsed.pathname).toBe(`/${key}`);
  });

  it("signs for the bucket it is told to, not the configured default", () => {
    const presigned = presignS3Get({
      config: CONFIG,
      bucket: "noname-assets-public",
      key,
      ttlSeconds: 60,
    });
    expect(new URL(presigned.url).pathname).toBe(`/noname-assets-public/${key}`);
  });
});

describe("presignS3Put — the upload ticket's one-shot write", () => {
  const key = "forms/org-1/form-1/cv/ticket-1";
  const headers = {
    "content-length": "2048",
    "content-type": "image/png",
    "x-amz-meta-sha256": "a".repeat(64),
    // base64 of the 0xaa byte repeated 32 times: the header the bucket verifies the body against.
    "x-amz-checksum-sha256": Buffer.alloc(32, 0xaa).toString("base64"),
  };

  it("signs the size, the type and the declared digest into the URL", () => {
    const now = new Date("2026-12-05T12:00:00.000Z");
    const presigned = presignS3Put({
      config: CONFIG,
      bucket: CONFIG.bucket,
      key,
      contentType: headers["content-type"],
      contentLength: 2048,
      declaredSha256: headers["x-amz-meta-sha256"],
      ttlSeconds: 300,
      now,
    });
    const parsed = new URL(presigned.url);
    // Every header the browser must send is named as signed, sorted the way SigV4 requires.
    expect(parsed.searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;content-type;host;x-amz-checksum-sha256;x-amz-meta-sha256",
    );
    expect(verifyPresignedUrl(presigned.url, now, { method: "PUT", headers }).ok).toBe(true);
    expect(presigned.expiresAt).toBe("2026-12-05T12:05:00.000Z");
  });

  it("is a different signature for a different declared length — a body of another size cannot reuse it", () => {
    const base = {
      config: CONFIG,
      bucket: CONFIG.bucket,
      key,
      contentType: headers["content-type"],
      declaredSha256: headers["x-amz-meta-sha256"],
      ttlSeconds: 300,
      now: new Date("2026-12-05T12:00:00.000Z"),
    };
    const small = presignS3Put({ ...base, contentLength: 100 });
    const large = presignS3Put({ ...base, contentLength: 2048 });
    expect(small.url).not.toBe(large.url);
    // And the URL signed for 100 bytes fails when the request carries the 2048-byte header.
    expect(verifyPresignedUrl(small.url, base.now, { method: "PUT", headers }).ok).toBe(false);
  });

  it("does not verify as a GET: the method is part of the signature", () => {
    const presigned = presignS3Put({
      config: CONFIG,
      bucket: CONFIG.bucket,
      key,
      contentType: "image/png",
      contentLength: 10,
      declaredSha256: "b".repeat(64),
      ttlSeconds: 60,
      now: new Date("2026-12-05T12:00:00.000Z"),
    });
    expect(verifyPresignedUrl(presigned.url, new Date("2026-12-05T12:00:01.000Z")).ok).toBe(false);
  });
});
