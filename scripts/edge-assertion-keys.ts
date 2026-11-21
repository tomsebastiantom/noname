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
 *   EDGE_ASSERTION_PUBLIC_KEYS  → the server's key set: {"<kid>":"<spki>"}; add the previous kid during rotation
 *
 * Formats matter: Workers import PKCS#8/SPKI and explicitly do not support raw private-key import, so this emits
 * DER-based base64 rather than the 32-byte seed. Rotation is additive — generate a second pair, publish it, deploy,
 * then drop the old `kid` from the server key set.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const kid = `ed25519:${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;

const privateKeyB64 = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
const publicKeyB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");

console.log("# Edge identity assertion key pair — store each value where it belongs.\n");
console.log(`# key id: ${kid}\n`);
console.log(`# worker secret (wrangler secret put EDGE_ASSERTION_PRIVATE_KEY):`);
console.log(privateKeyB64);
console.log(`\n# worker var — public, served at /.well-known/jwks.json:`);
console.log(publicKeyB64);
console.log(`\n# server key set (EDGE_ASSERTION_PUBLIC_KEYS), merge with any existing kid during rotation:`);
console.log(JSON.stringify({ [kid]: publicKeyB64 }));
