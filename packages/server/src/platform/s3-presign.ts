import { createHash, createHmac } from "node:crypto";
import { type R2Config, s3Addressing } from "../kernel/runtime/r2";

/**
 * Short-TTL signed reads of a **private** asset object (`EXT-02`).
 *
 * Asset bytes live in a bucket with no public base URL. The only URL the server can produce for them is a
 * presigned GET, minted after an authorisation check (see `access.ts`). The SDK's `s3-request-presigner`
 * package is not a dependency of this workspace, so the SigV4 query signature is computed here — one
 * owner of the signing rule, `s3Addressing` being the other half (the presigned URL must be signed for the
 * same host/path the client will request, or every download is a signature mismatch).
 *
 * The TTL is deliberately short: it is the revocation latency for "this asset is no longer readable"
 * (a 5-minute default, a 15-minute ceiling). Anything longer is a public URL with extra steps.
 */
export const DEFAULT_ASSET_URL_TTL_SECONDS = 300;
export const MAX_ASSET_URL_TTL_SECONDS = 900;
export const SIGNED_URL_TTL_ENV = "SIGNED_URL_TTL_SECONDS";

/** The configured TTL, clamped to the ceiling. A malformed value falls back to the default rather than throwing at boot. */
export function signedUrlTtlSeconds(raw = process.env[SIGNED_URL_TTL_ENV]): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_ASSET_URL_TTL_SECONDS;
  return Math.min(parsed, MAX_ASSET_URL_TTL_SECONDS);
}

export interface PresignedS3Url {
  url: string;
  /** The instant the signature stops being accepted, ISO-8601 — persisted only in logs/tests, never on the wire. */
  expiresAt: string;
  ttlSeconds: number;
  bucket: string;
  key: string;
}

export interface PresignS3GetInput {
  config: R2Config;
  /** The bucket to sign for: the private bucket for drafts, the public delivery bucket for published bytes. */
  bucket: string;
  key: string;
  ttlSeconds: number;
  /** Injectable clock: a test can mint in the past without waiting. */
  now?: Date;
}

/**
 * A presigned **PUT** (RFC-FORM-003 §3.2): the one-shot write a visitor's browser performs against the private
 * bucket after the server authorized the upload.
 *
 * `content-length`, `content-type` and `x-amz-meta-sha256` are **signed**, not merely sent. That is the edge
 * enforcement of the ticket's byte ceiling and type: a browser cannot send a body of a different length (the
 * signature covers the header the body produces), cannot upgrade the type after the ticket was minted, and leaves
 * the declared digest on the object where `finalize` reads it back.
 */
export interface PresignS3PutInput {
  config: R2Config;
  bucket: string;
  key: string;
  contentType: string;
  contentLength: number;
  /** Declared sha256 of the body (hex). Signed twice: as object metadata and as the bucket's checksum header. */
  declaredSha256: string;
  ttlSeconds: number;
  now?: Date;
}

/** Shared signing context, so GET and PUT cannot drift apart. */
interface PresignBase {
  config: R2Config;
  bucket: string;
  key: string;
  ttlSeconds: number;
  now?: Date;
}

/**
 * AWS SigV4 presign for `GET /bucket/key`. Pure and synchronous, so callers that already project a DTO do
 * not have to become async for a URL.
 */
export function presignS3Get(input: PresignS3GetInput): PresignedS3Url {
  return presign(input, "GET", {});
}

/** AWS SigV4 presign for `PUT /bucket/key` with the upload's size, type and digest signed into it. */
export function presignS3Put(input: PresignS3PutInput): PresignedS3Url {
  return presign(input, "PUT", {
    "content-length": String(input.contentLength),
    "content-type": input.contentType,
    // The bucket verifies this against the body it receives and refuses a mismatch — the one check that makes the
    // declared digest more than a comment. It must be base64, not hex.
    "x-amz-checksum-sha256": Buffer.from(input.declaredSha256, "hex").toString("base64"),
    "x-amz-meta-sha256": input.declaredSha256,
  });
}

function presign(
  input: PresignBase,
  method: "GET" | "PUT",
  extraHeaders: Record<string, string>,
): PresignedS3Url {
  // Addressing is derived from the *bucket being signed for*: a presigned public-bucket read must carry that
  // bucket in the path/host, or the signature is for a different object than the one requested.
  const addressing = s3Addressing({ ...input.config, bucket: input.bucket });
  const endpoint = new URL(input.config.endpoint);
  const now = input.now ?? new Date();
  const amzDate = `${now.toISOString().replace(/[-:]/g, "").split(".")[0]}Z`;
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${addressing.region}/s3/aws4_request`;
  const ttlSeconds = Math.max(1, Math.floor(input.ttlSeconds));

  // The path the client will request: path-style keeps `/bucket/` in the URL, virtual-hosted does not.
  const canonicalUri = `${addressing.basePath}${encodePath(input.key)}`;

  // Every signed header must be sent by the client with exactly this value, `host` included.
  const headers: Record<string, string> = { host: addressing.host, ...extraHeaders };
  const headerNames = Object.keys(headers).sort();
  const canonicalHeaders = headerNames
    .map((name) => `${name}:${canonicalHeaderValue(headers[name] as string)}\n`)
    .join("");
  const signedHeaders = headerNames.join(";");

  const query = sortEncodedQuery([
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${input.config.accessKeyId}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(ttlSeconds)],
    ["X-Amz-SignedHeaders", signedHeaders],
  ]);

  const canonicalRequest = [
    method,
    canonicalUri,
    query,
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest, "utf8").digest("hex"),
  ].join("\n");

  const signature = hmacHex(
    signingKey(input.config.secretAccessKey, dateStamp, addressing.region),
    stringToSign,
  );

  // The scheme follows the endpoint: s3rver/minio are plain HTTP, R2/AWS are HTTPS.
  const url = `${endpoint.protocol}//${addressing.host}${canonicalUri}?${query}&X-Amz-Signature=${signature}`;

  return {
    url,
    expiresAt: new Date(now.getTime() + ttlSeconds * 1000).toISOString(),
    ttlSeconds,
    bucket: input.bucket,
    key: input.key,
  };
}

/** SigV4 canonicalizes a header value by trimming and collapsing internal whitespace. */
function canonicalHeaderValue(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/**
 * RFC 3986 encoding for a key, keeping the path separators. `encodeURIComponent` leaves `!'()*` alone;
 * SigV4 requires them encoded or the canonical request differs from the request the browser sends.
 */
function encodePath(key: string): string {
  return key
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
}

function sortEncodedQuery(pairs: Array<[string, string]>): string {
  return pairs
    .map(([name, value]) => [encodeRfc3986(name), encodeRfc3986(value)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function hmacHex(key: Buffer, data: string): string {
  return createHmac("sha256", key).update(data, "utf8").digest("hex");
}

/** `AWS4<secret>` → date → region → service → `aws4_request`. */
function signingKey(secretAccessKey: string, dateStamp: string, region: string): Buffer {
  const dateKey = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, "s3");
  return hmac(serviceKey, "aws4_request");
}
