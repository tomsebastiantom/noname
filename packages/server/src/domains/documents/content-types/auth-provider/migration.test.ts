import { describe, expect, it } from "vitest";
import { type AuthProviderSecretRow, planAuthProviderSecretMigration } from "./migration";

/**
 * SRV-ID-04 step 4: the migration's rule, proven without a database or a Vault.
 *
 * The script is a thin adapter over this function, so a test here is a test of what the migration does — and the idempotence case is the one that matters, because the plan runs it
 * on a live tenant where a second run must change nothing.
 */
const row = (id: string, data: Record<string, unknown>): AuthProviderSecretRow => ({
  id,
  orgId: "org-1",
  data,
});

const withSecret = {
  name: "Acme",
  provider_key: "acme",
  client_id: "id-1",
  client_secret: "shhh",
  authorization_endpoint: "https://acme/auth",
  token_endpoint: "https://acme/token",
  user_endpoint: "https://acme/user",
};

const store = () => {
  const written: Array<{ provider: string; payload: Record<string, string> }> = [];
  return {
    written,
    putOrgSecret: async (input: {
      provider: string;
      payload: Record<string, string>;
    }): Promise<void> => {
      written.push({ provider: input.provider, payload: input.payload });
    },
  };
};

describe("auth-provider secret migration", () => {
  it("moves the secret rows and leaves the clean ones alone", async () => {
    const s = store();
    const result = await planAuthProviderSecretMigration(
      // "b" is what a migrated row looks like: the display fields survive, the secret does not, the pointer does.
      [
        row("a", withSecret),
        row("b", {
          name: "Acme",
          provider_key: "acme",
          client_id: "id-1",
          authorization_endpoint: "https://acme/auth",
          token_endpoint: "https://acme/token",
          user_endpoint: "https://acme/user",
          secretRef: "auth_provider/acme",
        }),
      ],
      s,
      "migration",
    );

    expect(result.migrated.map((entry) => entry.id)).toEqual(["a"]);
    expect(result.skipped).toEqual(["b"]);
    expect(s.written).toEqual([{ provider: "acme", payload: { client_secret: "shhh" } }]);
  });

  it("is idempotent: a second run over the migrated data changes nothing", async () => {
    const s = store();
    const first = await planAuthProviderSecretMigration([row("a", withSecret)], s, "migration");
    const second = await planAuthProviderSecretMigration(
      [row("a", first.migrated[0]!.data)],
      s,
      "migration",
    );

    expect(first.migrated).toHaveLength(1);
    expect(second.migrated).toEqual([]);
    // One store write total: the second pass must not rewrite the same secret.
    expect(s.written).toHaveLength(1);
  });

  it("reports rows it cannot read as skipped rather than throwing mid-migration", async () => {
    const s = store();
    // No provider_key means the row cannot be identified; it must not abort the other rows.
    const result = await planAuthProviderSecretMigration(
      [row("broken", { client_secret: "x" }), row("good", withSecret)],
      s,
      "migration",
    );

    expect(result.skipped).toEqual(["broken"]);
    expect(result.migrated.map((entry) => entry.id)).toEqual(["good"]);
  });
});
