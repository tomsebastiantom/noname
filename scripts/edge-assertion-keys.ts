/**
 * Generates an Ed25519 key pair for the edge identity assertion (stage 2 of
 * docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md).
 *
 *   pnpm tsx scripts/edge-assertion-keys.ts
 *
 * The output is deliberately split by destination:
 *
 *   EDGE_ASSERTION_PRIVATE_KEY  → `wrangler secret put` (never a var, never committed)
 *   EDGE_ASSERTION_PUBLIC_KEY   → a worker var; public by definition, served at /.well-known/jwks.json
 *
 * The API needs neither value. It fetches the JWKS URL and caches it, so publishing a new key is a worker deploy,
 * not a server redeploy.
 *
 * Formats matter: Workers import PKCS#8/SPKI and explicitly do not support raw private-key import, so this emits
 * DER-based base64 rather than the 32-byte seed. Rotation is additive — generate a second pair, publish it, deploy,
 * then remove the old `kid` from the worker's key set.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const kid = `ed25519:${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;

const privateKeyB64 = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
const publicKeyB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");

console.log("# Edge identity assertion key pair — store each value where it belongs.\n");
console.log(`# key id (EDGE_ASSERTION_KID): ${kid}\n`);
console.log("# worker secret — wrangler secret put EDGE_ASSERTION_PRIVATE_KEY");
console.log(privateKeyB64);
console.log("\n# worker var EDGE_ASSERTION_PUBLIC_KEY — public, served at /.well-known/jwks.json");
console.log(publicKeyB64);
console.log(
  "\n# the API needs only EDGE_ASSERTION_JWKS_URL (e.g. https://edge.example.com/.well-known/jwks.json):",
);
console.log("# it fetches and caches the key set, so no key material is configured on the server.");
