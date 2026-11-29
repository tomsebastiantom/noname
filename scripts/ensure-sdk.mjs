#!/usr/bin/env node
import { spawnSync } from "node:child_process";
/**
 * Build @noname/browser-sdk only when its dist is older than its sources.
 *
 * `packages/client`'s dev script used to run `pnpm --filter @noname/browser-sdk build` on every start —
 * measured at 3.2 s per start for an artefact that changes only when the SDK does. This keeps the
 * guarantee (the client always imports a current build) without paying for it on every start.
 */
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const sdk = join(root, "packages", "browser-sdk");
const dist = join(sdk, "dist");
const src = join(sdk, "src");

/** Newest mtime in a tree, 0 when it does not exist. */
function newest(dir) {
  let newestAt = 0;
  const walk = (current) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else {
        const { mtimeMs } = statSync(path);
        if (mtimeMs > newestAt) newestAt = mtimeMs;
      }
    }
  };
  walk(dir);
  return newestAt;
}

const distAt = newest(dist);
const srcAt = newest(src);
const sdkManifest = statSync(join(sdk, "package.json")).mtimeMs;

if (distAt > Math.max(srcAt, sdkManifest)) {
  console.log("[browser-sdk] dist is current — skipping build");
  process.exit(0);
}

console.log("[browser-sdk] sources are newer than dist — building");
const result = spawnSync("pnpm", ["--filter", "@noname/browser-sdk", "build"], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (result.status !== 0) {
  console.error(
    "[browser-sdk] build failed — the client would import a stale bundle, so stop here",
  );
  process.exit(result.status ?? 1);
}
