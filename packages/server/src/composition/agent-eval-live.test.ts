import { describe, expect, it } from "vitest";
import { createLiveEvalRuntime } from "./agent-eval-live";

/**
 * Live-eval CLI runtime (review S5): the live mode is composed over Postgres + Vault, never env keys
 * or an env model. Missing configuration is a clear typed unavailability reason (CLI exit 2).
 */
describe("agent-eval live runtime composition", () => {
  it("rejects a missing DATABASE_URL with a clear reason", () => {
    const result = createLiveEvalRuntime({ env: {} });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("DATABASE_URL");
      expect(result.reason).toContain("not from env");
    }
  });

  it("rejects missing Vault configuration with a clear reason (keys are Vault-only)", () => {
    const result = createLiveEvalRuntime({
      env: { DATABASE_URL: "postgres://user:pass@localhost:5432/app" },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("VAULT_ADDR");
      expect(result.reason).toContain("Vault-only");
    }
  });
});
