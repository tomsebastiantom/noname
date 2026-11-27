import { describe, expect, it } from "vitest";
import { assertProductionSecrets, missingProductionSecretGroups } from "./production-secrets";

/** Minimal stand-in for `process.env`: the assertion only ever reads named keys. */
function env(values: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...values };
}

const ALL_GROUPS = ["preview session", "comms unsubscribe", "edge HMAC"];

describe("assertProductionSecrets", () => {
  it("is a no-op outside production", () => {
    for (const nodeEnv of [undefined, "", "development", "test", "staging"]) {
      expect(() =>
        assertProductionSecrets(env(nodeEnv ? { NODE_ENV: nodeEnv } : {})),
      ).not.toThrow();
    }
  });

  it("throws in production when no signing secret is configured", () => {
    expect(() => assertProductionSecrets(env({ NODE_ENV: "production" }))).toThrowError(
      /Refusing to start with NODE_ENV=production/,
    );
  });

  it("names every missing group and its exact variables in one error", () => {
    let message = "";
    try {
      assertProductionSecrets(env({ NODE_ENV: "production" }));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    for (const group of ALL_GROUPS) expect(message).toContain(group);
    for (const variable of [
      "PREVIEW_SESSION_SECRET",
      "AUTH_SECRET",
      "COMMS_UNSUBSCRIBE_SECRET",
      "WORKER_SERVER_SECRET",
    ]) {
      expect(message).toContain(variable);
    }
    // One error, not one per group.
    expect(message.match(/edge HMAC/g)).toHaveLength(1);
  });

  it("passes when the preview group is satisfied by either variable", () => {
    for (const variable of ["PREVIEW_SESSION_SECRET", "AUTH_SECRET"]) {
      expect(() =>
        assertProductionSecrets(
          env({ NODE_ENV: "production", [variable]: "s", WORKER_SERVER_SECRET: "e" }),
        ),
      ).not.toThrow();
    }
  });

  it("passes when the comms unsubscribe group is satisfied by either variable", () => {
    for (const variable of ["COMMS_UNSUBSCRIBE_SECRET", "WORKER_SERVER_SECRET"]) {
      expect(() =>
        assertProductionSecrets(
          env({
            NODE_ENV: "production",
            PREVIEW_SESSION_SECRET: "p",
            // The edge group needs WORKER_SERVER_SECRET regardless, so it is always set here;
            // the declaration-order case (COMMS_UNSUBSCRIBE_SECRET alone) is covered below.
            [variable]: "c",
            WORKER_SERVER_SECRET: "e",
          }),
        ),
      ).not.toThrow();
    }
  });

  it("counts COMMS_UNSUBSCRIBE_SECRET as satisfying the comms group on its own", () => {
    expect(
      missingProductionSecretGroups(
        env({
          NODE_ENV: "production",
          PREVIEW_SESSION_SECRET: "p",
          COMMS_UNSUBSCRIBE_SECRET: "c",
        }),
      ),
    ).toEqual(["edge HMAC signing (WORKER_SERVER_SECRET)"]);
  });

  it("passes when every group is satisfied", () => {
    expect(() =>
      assertProductionSecrets(
        env({
          NODE_ENV: "production",
          PREVIEW_SESSION_SECRET: "preview",
          COMMS_UNSUBSCRIBE_SECRET: "comms",
          WORKER_SERVER_SECRET: "edge",
        }),
      ),
    ).not.toThrow();
    // WORKER_SERVER_SECRET alone satisfies both the edge and the comms groups.
    expect(() =>
      assertProductionSecrets(
        env({ NODE_ENV: "production", AUTH_SECRET: "auth", WORKER_SERVER_SECRET: "edge" }),
      ),
    ).not.toThrow();
  });

  it("reports only the groups that are still missing", () => {
    expect(
      missingProductionSecretGroups(
        env({ NODE_ENV: "production", PREVIEW_SESSION_SECRET: "preview" }),
      ),
    ).toEqual([
      "comms unsubscribe signing (COMMS_UNSUBSCRIBE_SECRET | WORKER_SERVER_SECRET)",
      "edge HMAC signing (WORKER_SERVER_SECRET)",
    ]);
  });

  it("treats whitespace-only values as unset", () => {
    expect(() =>
      assertProductionSecrets(
        env({
          NODE_ENV: "production",
          PREVIEW_SESSION_SECRET: "   ",
          AUTH_SECRET: "\t\n",
          COMMS_UNSUBSCRIBE_SECRET: " ",
          WORKER_SERVER_SECRET: "  ",
        }),
      ),
    ).toThrowError(/preview session signing[\s\S]*comms unsubscribe signing[\s\S]*edge HMAC/);
  });

  it("treats empty strings as unset but accepts a value padded with spaces", () => {
    expect(() =>
      assertProductionSecrets(
        env({ NODE_ENV: "production", PREVIEW_SESSION_SECRET: "", WORKER_SERVER_SECRET: "" }),
      ),
    ).toThrow();
    expect(() =>
      assertProductionSecrets(
        env({
          NODE_ENV: "production",
          PREVIEW_SESSION_SECRET: "  preview  ",
          WORKER_SERVER_SECRET: "edge",
        }),
      ),
    ).not.toThrow();
  });
});
