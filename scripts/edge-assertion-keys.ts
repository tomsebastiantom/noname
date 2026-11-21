/**
 * Generates an Ed25519 key pair for the edge identity assertion — stage 2 of
 * docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md. See §7.2 of that RFC for why this is a script and not a
 * paragraph of instructions.
 *
 *   pnpm tsx scripts/edge-assertion-keys.ts --wrangler --name noname-edge
 *       Generates the pair and pipes the private key straight into
 *       `wrangler secret put`, so it never reaches stdout, a log, or shell history.
 *
 *   pnpm tsx scripts/edge-assertion-keys.ts
 *       Prints all values. Use only when you cannot run wrangler from here; the private key will be visible.
 *
 *   --env <name>    target a wrangler environment (e.g. production)
 *   --dry-run       show the wrangler command without running it (never prints the private key)
 *
 * Why the format matters: Workers import PKCS#8 and SPKI, and explicitly do not support raw private-key import.
 * The obvious `openssl` route produces PEM (or a raw seed, depending on the recipe) and fails at runtime — on the
 * first authenticated request, in production. This script emits the formats the runtime accepts, by construction.
 *
 * What it is not: a secret store. It writes nothing to disk, contacts no network, and is never run by CI. The
 * attestation keys are a different key family entirely (per-org, in Vault) — see the RFC on key separation.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
// Relative import on purpose: this script runs from the repo root, where workspace package links do not exist.
// Sharing the id format keeps one `kid` convention rather than a second one that drifts.
import { createKeyId } from "../packages/signing/src/keys";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const useWrangler = flag("--wrangler");
const dryRun = flag("--dry-run");
const workerName = value("--name") ?? "noname-edge";
const environment = value("--env");

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const kid = createKeyId();
const privateKeyB64 = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
const publicKeyB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");

function wranglerBin(): string {
  const local = join(
    process.cwd(),
    "packages",
    "workers",
    "node_modules",
    ".bin",
    process.platform === "win32" ? "wrangler.cmd" : "wrangler",
  );
  return existsSync(local) ? local : "wrangler";
}

function storeWithWrangler(): void {
  const bin = wranglerBin();
  const argv = [
    "secret",
    "put",
    "EDGE_ASSERTION_PRIVATE_KEY",
    "--name",
    workerName,
    ...(environment ? ["--env", environment] : []),
  ];

  if (dryRun) {
    console.log(`# dry run — would run: ${bin} ${argv.join(" ")}  (private key piped on stdin)`);
    return;
  }

  const result = spawnSync(bin, argv, {
    // The private key goes in on stdin and nowhere else: not argv (visible in process lists), not a temp file.
    input: `${privateKeyB64}\n`,
    stdio: ["pipe", "inherit", "inherit"],
    shell: process.platform === "win32",
  });

  if (result.error || result.status !== 0) {
    console.error(
      `\n[wrangler] failed to store the secret (status ${result.status ?? "spawn error"}).` +
        "\nThe key was not printed. Re-run without --wrangler if you need to store it manually.",
    );
    process.exit(1);
  }
}

console.log("# Edge identity assertion key pair\n");
console.log(`# key id (EDGE_ASSERTION_KID): ${kid}`);

if (useWrangler) {
  storeWithWrangler();
  console.log("# private key: stored in the worker via wrangler — never printed");
} else {
  console.log(
    "\n# WARNING: the private key is printed below because --wrangler was not given." +
      "\n# Prefer: pnpm tsx scripts/edge-assertion-keys.ts --wrangler --name " +
      workerName +
      "\n# worker secret — wrangler secret put EDGE_ASSERTION_PRIVATE_KEY",
  );
  console.log(privateKeyB64);
}

console.log("\n# worker var EDGE_ASSERTION_PUBLIC_KEY — public, served at /.well-known/jwks.json");
console.log(publicKeyB64);
console.log("\n# the API needs only EDGE_ASSERTION_JWKS_URL (e.g. https://edge.example.com/.well-known/jwks.json):");
console.log("# it fetches and caches the key set, so no key material is configured on the server.");
