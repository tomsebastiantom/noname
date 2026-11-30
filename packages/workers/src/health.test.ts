import { describe, expect, it } from "vitest";
import worker from "./index";
import type { Env } from "./types";

/**
 * WRK-10: /health returned a constant, so it could not answer "which identity lane is live?" or "which build?".
 */
describe("GET /health", () => {
  const base = { API_ORIGIN: "https://api.test", WORKER_SERVER_SECRET: "secret" } as unknown as Env;

  it("reports the HMAC lane and the build id", async () => {
    const response = await worker.fetch(
      new Request("https://yogastore.localhost/health"),
      { ...base, EDGE_BUILD_ID: "build-42" } as Env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );

    expect(await response.json()).toMatchObject({
      status: "ok",
      identityLane: "hmac",
      buildId: "build-42",
    });
  });

  it("reports the assertion lane when the signing key is configured", async () => {
    const response = await worker.fetch(
      new Request("https://yogastore.localhost/health"),
      { ...base, EDGE_ASSERTION_PRIVATE_KEY: "pk" } as Env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );

    expect(await response.json()).toMatchObject({ identityLane: "assertion", buildId: "dev" });
  });

  it("echoes the request id it logged", async () => {
    const response = await worker.fetch(new Request("https://yogastore.localhost/health"), base, {
      waitUntil() {},
      passThroughOnException() {},
    } as unknown as ExecutionContext);

    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });
});
