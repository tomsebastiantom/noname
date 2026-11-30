import { describe, expect, it } from "vitest";
import { ED25519 } from "./ed25519";
import { KEY_ID_PREFIX, normalizeAlgorithmName } from "./keys";

/**
 * SIG-04: the same algorithm was spelled `"Ed25519"`, `"ed25519"` and as the `ed25519:` kid prefix, so a comparison
 * between an attestation record and a JWK could fail on case alone.
 */
describe("one algorithm identifier", () => {
  it("uses the JOSE alg value as the canonical name", () => {
    expect(ED25519).toBe("Ed25519");

    // The kid prefix stays lower-case because key ids are identifiers, not algorithm names.
    expect(KEY_ID_PREFIX).toBe("ed25519");
  });

  it("normalizes a value already persisted in the other case", () => {
    expect(normalizeAlgorithmName("ed25519")).toBe(ED25519);
    expect(normalizeAlgorithmName(" Ed25519 ")).toBe(ED25519);
  });

  it("leaves an unknown algorithm visible instead of pretending it is Ed25519", () => {
    expect(normalizeAlgorithmName("ES256")).toBe("ES256");
  });
});
