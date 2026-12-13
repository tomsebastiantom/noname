import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  assertEnvContract,
  PRODUCTION_REQUIRED_ENV,
  type ProductionEnvKey,
  readEnvContract,
} from "./env-contract";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

const fullProductionEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  for (const key of Object.keys(PRODUCTION_REQUIRED_ENV)) env[key] = `value-for-${key}`;
  return env;
};

describe("the production environment contract", () => {
  /**
   * The list exists twice on purpose: the server enforces it, the deploy checker reads it from JSON (a `.mjs`
   * script cannot import TypeScript). This test is what stops the two copies from drifting — adding a variable to
   * one and forgetting the other fails here, before it fails in a cluster.
   */
  it("keeps the server list and the checker's JSON in step", () => {
    const config = JSON.parse(
      readFileSync(join(REPO_ROOT, "config/production-env.json"), "utf8"),
    ) as { requiredInProduction: Record<string, string> };

    expect(Object.keys(config.requiredInProduction).sort()).toEqual(
      Object.keys(PRODUCTION_REQUIRED_ENV).sort(),
    );
    // The reason for each key is documentation the operator reads; drift there is just as misleading.
    for (const key of Object.keys(config.requiredInProduction)) {
      expect(config.requiredInProduction[key]).toBe(
        PRODUCTION_REQUIRED_ENV[key as ProductionEnvKey],
      );
    }
  });

  it("refuses to boot production when a value is missing, naming every one", () => {
    const env = fullProductionEnv();
    env.STORE_PUBLIC_BASE_URL = "   ";
    delete env.SIGNUP_HASH_PEPPER;

    expect(() => assertEnvContract(env, { info: vi.fn(), warn: vi.fn() })).toThrow(
      /SIGNUP_HASH_PEPPER/,
    );
    expect(() => assertEnvContract(env, { info: vi.fn(), warn: vi.fn() })).toThrow(
      /STORE_PUBLIC_BASE_URL/,
    );
    // The message explains the consequence, not just the name.
    expect(() => assertEnvContract(env, { info: vi.fn(), warn: vi.fn() })).toThrow(
      /password-reset email/,
    );
  });

  it("starts production once the contract is satisfied, and says so once", () => {
    const info = vi.fn();
    const warn = vi.fn();

    expect(assertEnvContract(fullProductionEnv(), { info, warn })).toEqual({
      mode: "production",
      missing: [],
    });
    expect(info).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("never blocks development, and reports the defaults in one line", () => {
    const info = vi.fn();
    const warn = vi.fn();

    const result = assertEnvContract({ NODE_ENV: "development" }, { info, warn });

    expect(result.mode).toBe("development");
    expect(result.missing.length).toBeGreaterThan(0);
    expect(info).not.toHaveBeenCalled();
    // One line, not fifteen: a wall of warnings is read as noise and skipped.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/development defaults in use/);
  });

  it("treats an unset NODE_ENV as development (the dev stack's default)", () => {
    expect(readEnvContract({}).mode).toBe("development");
    expect(readEnvContract({ NODE_ENV: "production" }).mode).toBe("production");
  });
});
