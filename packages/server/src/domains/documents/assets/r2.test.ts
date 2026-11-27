import type { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { probeR2, type R2Config } from "./r2";

const config: R2Config = {
  bucket: "noname-assets",
  endpoint: "http://127.0.0.1:30900",
  accessKeyId: "S3RVER",
  secretAccessKey: "S3RVER",
  region: "us-east-1",
};

const fakeClient = (send: () => Promise<unknown>) =>
  ({ send }) as unknown as Pick<S3Client, "send">;

describe("probeR2", () => {
  it("reports unconfigured without touching the network", async () => {
    const send = vi.fn();
    const result = await probeR2({ config: null, client: fakeClient(send) });

    expect(result).toEqual({ status: "unconfigured" });
    expect(send).not.toHaveBeenCalled();
  });

  it("reports ok with the endpoint and bucket when the bucket answers", async () => {
    const result = await probeR2({ config, client: fakeClient(async () => ({})) });

    expect(result).toEqual({ status: "ok", endpoint: config.endpoint, bucket: config.bucket });
  });

  it("reports unreachable with the endpoint and cause, so the boot message can name both", async () => {
    const result = await probeR2({
      config,
      client: fakeClient(async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:19000");
      }),
    });

    expect(result).toMatchObject({
      status: "unreachable",
      endpoint: config.endpoint,
      bucket: config.bucket,
    });
    if (result.status !== "unreachable") throw new Error("expected unreachable");
    expect(result.error).toContain("ECONNREFUSED");
  });
});
