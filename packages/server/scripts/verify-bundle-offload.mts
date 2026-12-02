#!/usr/bin/env tsx
/**
 * Verifies the catalog-build offload (EXT-06) in the runtime the server actually uses.
 *
 * Why a script and not a vitest test: a nested TypeScript worker cannot start inside vitest's own worker pool (the inner thread cannot resolve the entry through the
 * pool's loader), so a test there would either skip or lie. tsx is how the server runs, and tsx is where the worker has to work.
 *
 * Usage: `pnpm --dir packages/server verify:bundle-offload`
 *
 * The input fails the source validator before rspack runs, which keeps this fast while exercising everything the offload adds: thread spawn, message transfer,
 * base64 decoding and error propagation.
 */
import { bundleCatalogOffThread } from "../src/domains/tenant/adapters/bundler-offload";

let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
};

try {
  await bundleCatalogOffThread({ scope: "verify-offload", source: "   " });
  check("an invalid source rejects through the worker", false, "it resolved instead of rejecting");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  check("an invalid source rejects through the worker", /empty/.test(message), message.slice(0, 120));
}

console.log(failures === 0 ? "bundle offload verified" : `${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
