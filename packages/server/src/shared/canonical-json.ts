import { createHash } from "node:crypto";
import { canonicalizeJson } from "@noname/signing";

export { canonicalizeJson };

/** SHA-256 of the UTF-8 bytes of `text`, lowercase hex. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Domain-scoped digest over a canonical structure. The caller supplies the domain and a verifier must use
 * the same string — that is what keeps a digest of one kind from being passed off as another.
 */
export function digestOf(value: unknown, domain: string): string {
  return sha256Hex(domain + canonicalizeJson(value));
}
