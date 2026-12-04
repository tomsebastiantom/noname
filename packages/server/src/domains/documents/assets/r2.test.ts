import type { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { R2Config } from "../../../kernel/runtime/r2";
import { DEFAULT_ASSET_URL_TTL_SECONDS } from "../../../platform/s3-presign";
import { grantAssetRead, isAssetReadGrant } from "./access";
import { assetObjectKey, sha256 } from "./binary";
import { createR2AssetStorage } from "./r2";

const CONFIG: R2Config = {
  bucket: "noname-assets",
  endpoint: "http://127.0.0.1:30900",
  accessKeyId: "S3RVER",
  secretAccessKey: "S3RVER",
};
const PRIVATE = "noname-assets";
const PUBLIC = "noname-assets-public";

interface StoredObject {
  body: Buffer;
  contentType?: string;
  cacheControl?: string;
}

/**
 * A transport double that models the **production bucket policy**: the private bucket has no anonymous read,
 * the public delivery bucket does. (The dev s3rver accepts anonymous GETs for every bucket — it is a mock, not
 * a policy engine — so the policy assertion lives here, where the policy is stated, and the live check that a
 * signature is required when one is present is a separate, real-infra check.)
 */
class FakeS3 {
  readonly objects = new Map<string, StoredObject>();
  readonly commands: string[] = [];

  private id(bucket: string, key: string): string {
    return `${bucket}/${key}`;
  }

  async send(command: PutObjectCommand | GetObjectCommand | { constructor: { name: string } }) {
    const name = command.constructor.name;
    this.commands.push(name);
    if (name === "PutObjectCommand") {
      const input = (command as PutObjectCommand).input;
      this.objects.set(this.id(String(input.Bucket), String(input.Key)), {
        body: Buffer.from(input.Body as Buffer),
        contentType: input.ContentType,
        cacheControl: input.CacheControl,
      });
      return {};
    }
    if (name === "GetObjectCommand") {
      const input = (command as GetObjectCommand).input;
      const found = this.objects.get(this.id(String(input.Bucket), String(input.Key)));
      if (!found) {
        throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      }
      return {
        Body: { transformToByteArray: async () => new Uint8Array(found.body) },
        ContentType: found.contentType,
      };
    }
    throw new Error(`unexpected command ${name}`);
  }

  /** An anonymous, unsigned fetch — what a visitor without a capability URL would attempt. */
  anonymousGet(bucket: string, key: string): { status: number } {
    if (bucket !== PUBLIC) return { status: 403 };
    return this.objects.has(this.id(bucket, key)) ? { status: 200 } : { status: 404 };
  }

  client(): S3Client {
    return this as unknown as S3Client;
  }
}

function storageWith(fake: FakeS3) {
  return createR2AssetStorage(CONFIG, { client: fake.client(), publicBucket: PUBLIC });
}

const BYTES = Buffer.from("pretend-png-bytes");
const ORG = "org-1";
const GRANT = grantAssetRead({ orgId: ORG, actorId: "user-editor-1" });

describe("asset storage: digest-addressed writes", () => {
  beforeEach(() => {
    vi.stubEnv("ASSET_PUBLIC_BASE_URL", "https://cdn.test");
  });

  it("writes to the private bucket under the content digest and answers with an address, never a URL", async () => {
    const fake = new FakeS3();
    const storage = storageWith(fake);
    const stored = await storage.put({
      orgId: ORG,
      variant: "original",
      bytes: BYTES,
      contentType: "image/png",
    });

    const expectedDigest = sha256(BYTES);
    expect(stored.digest).toBe(expectedDigest);
    expect(stored.key).toBe(assetObjectKey(ORG, expectedDigest, "original"));
    expect(stored.key).toBe(`assets/v1/${ORG}/${expectedDigest}/original`);
    // The write result is a key and a digest — nothing that could be fetched.
    expect(JSON.stringify(stored)).not.toContain("http");

    const written = fake.objects.get(`${PRIVATE}/${stored.key}`);
    expect(written?.contentType).toBe("image/png");
    // Presigned reads are per-viewer capabilities; a shared cache must not keep one.
    expect(written?.cacheControl).toBe("private, max-age=300");
  });

  it("is stable across a re-upload of the same bytes under a different file name", async () => {
    const fake = new FakeS3();
    const storage = storageWith(fake);
    const first = await storage.put({
      orgId: ORG,
      variant: "original",
      bytes: BYTES,
      contentType: "image/png",
    });
    const again = await storage.put({
      orgId: ORG,
      variant: "original",
      bytes: BYTES,
      contentType: "image/png",
    });
    expect(again.key).toBe(first.key);
  });

  it("cannot be overlapped by different bytes: a new digest is a new key", async () => {
    const fake = new FakeS3();
    const storage = storageWith(fake);
    const first = await storage.put({
      orgId: ORG,
      variant: "original",
      bytes: BYTES,
      contentType: "image/png",
    });
    const second = await storage.put({
      orgId: ORG,
      variant: "original",
      bytes: Buffer.from("different-bytes"),
      contentType: "image/png",
    });
    expect(second.key).not.toBe(first.key);
    expect(fake.objects.size).toBe(2);
  });

  it("rejects an invented key segment instead of writing outside the namespace", async () => {
    const storage = storageWith(new FakeS3());
    await expect(
      storage.put({
        orgId: "../escape",
        variant: "original",
        bytes: BYTES,
        contentType: "image/png",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("asset storage: private reads require a grant", () => {
  beforeEach(() => {
    vi.stubEnv("ASSET_PUBLIC_BASE_URL", "https://cdn.test");
  });

  it("refuses to mint without a grant minted by an authorisation check", async () => {
    const storage = storageWith(new FakeS3());
    const key = assetObjectKey(ORG, sha256(BYTES), "original");
    // A structurally correct object is not a grant: only `grantAssetRead` registers one.
    const forged = { orgId: ORG, actorId: "someone", source: "asset.read" } as never;
    expect(isAssetReadGrant(forged)).toBe(false);
    expect(() => storage.signedUrl(key, forged)).toThrowError(/authorisation grant/);
    try {
      storage.signedUrl(key, forged);
    } catch (cause) {
      expect(cause).toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });
    }
  });

  it("mints a short-TTL signed URL when it does hold one", async () => {
    const storage = storageWith(new FakeS3());
    const key = assetObjectKey(ORG, sha256(BYTES), "original");
    const url = new URL(storage.signedUrl(key, GRANT));
    expect(url.pathname).toBe(`/${PRIVATE}/${key}`);
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("X-Amz-Expires")).toBe(String(DEFAULT_ASSET_URL_TTL_SECONDS));

    const shortTtl = new URL(storage.signedUrl(key, GRANT, 60));
    expect(shortTtl.searchParams.get("X-Amz-Expires")).toBe("60");
  });

  it("every URL it can produce for a private key is signed", async () => {
    const storage = storageWith(new FakeS3());
    const key = assetObjectKey(ORG, sha256(BYTES), "original");
    const produced = [storage.signedUrl(key, GRANT)];
    for (const url of produced) {
      expect(new URL(url).searchParams.get("X-Amz-Signature")).toBeTruthy();
    }
  });

  it("a private object is unreachable unsigned (production bucket policy)", async () => {
    const fake = new FakeS3();
    const storage = storageWith(fake);
    const stored = await storage.put({
      orgId: ORG,
      variant: "original",
      bytes: BYTES,
      contentType: "image/png",
    });
    // The bytes are there…
    expect(fake.objects.has(`${PRIVATE}/${stored.key}`)).toBe(true);
    // …and an unsigned GET against the private bucket is denied by policy.
    expect(fake.anonymousGet(PRIVATE, stored.key)).toEqual({ status: 403 });
    // The only address the adapter hands out for those bytes is a signed one.
    const signed = new URL(storage.signedUrl(stored.key, GRANT));
    expect(signed.searchParams.get("X-Amz-Signature")).toBeTruthy();
  });
});

describe("asset storage: publication copies into the public delivery bucket", () => {
  beforeEach(() => {
    vi.stubEnv("ASSET_PUBLIC_BASE_URL", "https://cdn.test");
  });

  it("promotes exactly the same digest keys from private to public", async () => {
    const fake = new FakeS3();
    const storage = storageWith(fake);
    const stored = await storage.put({
      orgId: ORG,
      variant: "original",
      bytes: BYTES,
      contentType: "image/svg+xml",
    });

    await storage.promote([stored.key]);

    expect(fake.objects.has(`${PRIVATE}/${stored.key}`)).toBe(true);
    const publicCopy = fake.objects.get(`${PUBLIC}/${stored.key}`);
    expect(publicCopy?.contentType).toBe("image/svg+xml");
    expect(publicCopy?.cacheControl).toBe("public, max-age=31536000, immutable");
    // Published bytes are anonymously readable from the public bucket, and only from there.
    expect(fake.anonymousGet(PUBLIC, stored.key)).toEqual({ status: 200 });
    expect(fake.anonymousGet(PRIVATE, stored.key)).toEqual({ status: 403 });
    expect(storage.deliveryUrl(stored.key)).toBe(`https://cdn.test/${stored.key}`);
  });

  it("is idempotent and tolerates an asset whose bytes are already gone", async () => {
    const fake = new FakeS3();
    const storage = storageWith(fake);
    const stored = await storage.put({
      orgId: ORG,
      variant: "original",
      bytes: BYTES,
      contentType: "image/png",
    });
    await storage.promote([stored.key]);
    await storage.promote([stored.key]);
    // A row whose object was never written does not fail publication (the metadata still describes it).
    await expect(
      storage.promote([`assets/v1/${ORG}/${"0".repeat(64)}/original`]),
    ).resolves.toBeUndefined();
    expect(fake.objects.has(`${PUBLIC}/assets/v1/${ORG}/${"0".repeat(64)}/original`)).toBe(false);
  });
});
