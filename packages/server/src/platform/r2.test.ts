import { afterEach, describe, expect, it, vi } from "vitest";
import { createS3Client, r2ConfigFromEnv } from "./r2";

function stub(env: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) vi.stubEnv(key, "");
    else vi.stubEnv(key, value);
  }
}

afterEach(() => vi.unstubAllEnvs());

describe("r2ConfigFromEnv", () => {
  it("is null without a bucket", () => {
    stub({ R2_BUCKET: undefined, R2_ENDPOINT: undefined, R2_ACCOUNT_ID: undefined });
    expect(r2ConfigFromEnv()).toBeNull();
  });

  it("derives the endpoint from the account id", () => {
    stub({
      R2_BUCKET: "b",
      R2_ACCOUNT_ID: "acc",
      R2_ENDPOINT: undefined,
      R2_ACCESS_KEY_ID: "k",
      R2_SECRET_ACCESS_KEY: "s",
    });
    expect(r2ConfigFromEnv()?.endpoint).toBe("https://acc.r2.cloudflarestorage.com");
  });

  it("is null without credentials", () => {
    stub({ R2_BUCKET: "b", R2_ENDPOINT: "http://localhost:9000", R2_ACCESS_KEY_ID: undefined });
    expect(r2ConfigFromEnv()).toBeNull();
  });
});

describe("createS3Client", () => {
  it("uses path-style addressing for a k8s service name endpoint", () => {
    // The regression this policy exists for: `http://s3:9000` is not `localhost`, and the old rule
    // switched to virtual-hosted style, so uploads failed with ENOTFOUND.
    stub({ R2_FORCE_PATH_STYLE: undefined });
    const client = createS3Client({
      bucket: "b",
      endpoint: "http://s3:9000",
      accessKeyId: "k",
      secretAccessKey: "s",
    });
    expect(client.config.forcePathStyle).toBe(true);
    client.destroy();
  });

  it("uses virtual-hosted style for Cloudflare R2", () => {
    stub({ R2_FORCE_PATH_STYLE: undefined });
    const client = createS3Client({
      bucket: "b",
      endpoint: "https://acc.r2.cloudflarestorage.com",
      accessKeyId: "k",
      secretAccessKey: "s",
    });
    expect(client.config.forcePathStyle).toBe(false);
    client.destroy();
  });

  it("honours the explicit override", () => {
    stub({ R2_FORCE_PATH_STYLE: "true" });
    const client = createS3Client({
      bucket: "b",
      endpoint: "https://acc.r2.cloudflarestorage.com",
      accessKeyId: "k",
      secretAccessKey: "s",
    });
    expect(client.config.forcePathStyle).toBe(true);
    client.destroy();
  });
});
