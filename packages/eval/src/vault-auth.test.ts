import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearVaultTokenCache, getVaultToken, vaultAuthFromEnv } from "./vault-auth";

afterEach(() => {
  clearVaultTokenCache();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("vaultAuthFromEnv", () => {
  it("requires an explicit mode", () => {
    expect(() => vaultAuthFromEnv({})).toThrow(/VAULT_AUTH_MODE is required/);
  });

  it("accepts token mode outside production", () => {
    const config = vaultAuthFromEnv({ VAULT_AUTH_MODE: "token", VAULT_TOKEN: "dev" });
    expect(config).toEqual({ mode: "token", token: "dev" });
  });

  it("rejects token mode in production", () => {
    expect(() =>
      vaultAuthFromEnv({
        VAULT_AUTH_MODE: "token",
        VAULT_TOKEN: "dev",
        NODE_ENV: "production",
      } as never),
    ).toThrow(/not allowed in production/);
  });

  it("rejects any mode but agent and kubernetes in production", () => {
    // ADR-EVAL-WORKLOAD-IDENTITY: production authenticates as the workload, never with a credential passed in from outside.
    for (const mode of ["token", "something-else"]) {
      expect(() =>
        vaultAuthFromEnv({ VAULT_AUTH_MODE: mode, NODE_ENV: "production" } as never),
      ).toThrow(/not allowed in production/);
    }
  });

  it("no longer offers approle, with its per-org credential map", () => {
    // The mode and VAULT_APPROLE_CREDENTIALS are deleted together: a per-tenant long-lived credential is what the ADR replaces.
    expect(() =>
      vaultAuthFromEnv({
        VAULT_AUTH_MODE: "approle",
        VAULT_ADDR: "http://vault",
        VAULT_APPROLE_CREDENTIALS: '{"org-1":{"roleId":"r","secretId":"s"}}',
        NODE_ENV: "development",
      } as never),
    ).toThrow(/unknown VAULT_AUTH_MODE "approle"/);
  });
});

describe("getVaultToken", () => {
  it("returns the dev token", async () => {
    await expect(getVaultToken("org-a", { mode: "token", token: "dev" })).resolves.toBe("dev");
  });

  it("reads an agent token file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vault-auth-"));
    const file = join(dir, "token");
    writeFileSync(file, "agent-token\n");

    await expect(getVaultToken("org-a", { mode: "agent", tokenFile: file })).resolves.toBe(
      "agent-token",
    );
  });
});
