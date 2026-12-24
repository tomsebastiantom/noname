import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every API path is mounted exactly once.
 *
 * `SRV-C-01` moves mounts out of `bootstrap.ts` into `routes/` modules; twice during that work the moved mount was added to the module and the original line was
 * left behind, so the path was registered twice — compiles, runs, and silently means the composition file no longer describes what it wires. Hono merges sub-apps,
 * so nothing failed. This test is the thing that fails.
 */
const SRC = path.resolve(__dirname);
const MOUNT = /app\.route\(\s*"([^"]+)"/g;

/**
 * Paths that legitimately carry more than one sub-app. Each needs its reason here, or the guard below would have to be weakened for every genuine
 * composition: `/api/platform/tenants` is the provisioning routes plus the directory routes, which are two surfaces on one prefix and are mounted from the
 * same module on purpose. `/api/releases` is the release control plane (create/list/prune/rollout/gate) plus the attestation record route
 * (`GET /:id/record`), two routers from two modules on one prefix by design; only the attestation half existed before D-006.
 * `/api/integrations` is the integrations domain's surface (comms/OAuth/webhook sessions) plus the `llm` domain's tenant
 * surface (`/:orgId/llm/...`, mounted from `routes/llm.ts`); the LLM routes deliberately share the integrations prefix
 * (RFC-LLM §11), and their paths do not shadow the legacy `/llm` integration route being removed by L4.
 */
const COMPOSED_PATHS = new Set(["/api/platform/tenants", "/api/releases", "/api/integrations"]);

function files(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, out);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

describe("mount paths are unique", () => {
  it("mounts no path twice", () => {
    const seen = new Map<string, string[]>();
    for (const file of [path.join(SRC, "bootstrap.ts"), ...files(path.join(SRC, "routes"))]) {
      const text = fs.readFileSync(file, "utf8");
      for (const match of text.matchAll(MOUNT)) {
        const mountPath = match[1] ?? "";
        const list = seen.get(mountPath) ?? [];
        list.push(path.relative(SRC, file));
        seen.set(mountPath, list);
      }
    }
    const duplicates = [...seen.entries()]
      .filter(([mountPath, where]) => where.length > 1 && !COMPOSED_PATHS.has(mountPath))
      .map(([mountPath, where]) => `${mountPath} mounted in ${where.join(", ")}`);
    expect(duplicates).toEqual([]);
  });
});
