import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evalOptionsFromFlags } from "./eval-options";

/**
 * CLI2-01: commander declared sixteen options and a second parser knew fifteen names — `--token` was advertised
 * and ignored, `--sample` was parsed but the two lists had already drifted. One parser now, and these guards keep
 * it that way.
 */
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("eval options", () => {
  it("applies the documented defaults", () => {
    const options = evalOptionsFromFlags({});

    expect(options).toMatchObject({
      tenant: "yogastore",
      apiBase: "http://localhost:3000",
      maxRoutes: 20,
      mode: "dev",
      drafts: false,
      noCache: false,
      sampleLimit: 0,
      platformVersion: "unknown",
      browserFleetVersion: "unknown",
      json: false,
    });
    expect(options.aggregateTypesDir).toMatch(/commerce[\\/]aggregate-types$/);
  });

  it("reads the environment fallbacks", () => {
    vi.stubEnv("DEMO_STORE_SLUG", "env-store");
    vi.stubEnv("API_BASE", "http://api.test");
    vi.stubEnv("EVAL_CDP_ENDPOINT", "ws://cdp.test");
    vi.stubEnv("EVAL_RELEASE_ID", "rel-1");

    const options = evalOptionsFromFlags({});

    expect(options).toMatchObject({
      tenant: "env-store",
      apiBase: "http://api.test",
      browserEndpoint: "ws://cdp.test",
      releaseId: "rel-1",
    });
  });

  it("lets explicit flags win and parses numbers", () => {
    const options = evalOptionsFromFlags({
      tenant: "other",
      maxRoutes: "5",
      sample: "3",
      mode: "gate",
      json: true,
      cache: false,
    });

    expect(options).toMatchObject({
      tenant: "other",
      maxRoutes: 5,
      sampleLimit: 3,
      mode: "gate",
      json: true,
      noCache: true,
    });
  });

  it("falls back rather than producing NaN for a bad number", () => {
    expect(evalOptionsFromFlags({ maxRoutes: "many" }).maxRoutes).toBe(20);
    expect(evalOptionsFromFlags({ sample: "-2" }).sampleLimit).toBe(0);
  });
});

describe("one parser", () => {
  const index = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  const evalCommand = readFileSync(new URL("./eval.ts", import.meta.url), "utf8");

  it("does not advertise a --token flag nothing reads", () => {
    expect(index).not.toMatch(/"--token/);
  });

  it("declares --sample, which the command consumes", () => {
    expect(index).toMatch(/"--sample <n>"/);
    expect(evalCommand).toMatch(/sampleLimit/);
  });

  it("has no second argv parser", () => {
    expect(evalCommand).not.toMatch(/function parseArgs/);
    expect(evalCommand).not.toMatch(/process\.argv/);
  });
});
