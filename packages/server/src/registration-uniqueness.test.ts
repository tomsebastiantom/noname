import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-02`: registration must happen in **one** place.
 *
 * Found while taking this row: `mountWebhookRoutes` builds the webhooks domain, registers its outbound router and mounts the routes — and composition then called
 * `registerWebhookOutboundRouter` a second time with the same arguments. `eventBus.subscribe` was therefore called twice, so every domain event produced two
 * outbound deliveries per matching subscription, and nothing failed.
 *
 * The guard is deliberately narrow: it counts **call sites** of a registration function across `src`, excluding tests, and pins them to the module that builds
 * the domain. A second registration anywhere is a defect of this class.
 */
const SRC = path.join(process.cwd(), "packages/server/src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

function callSites(symbol: string): string[] {
  const files = sourceFiles(SRC);
  const hits: string[] = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    // A call site, not the definition or an export list.
    const pattern = new RegExp(`^\\s*${symbol}\\(`, "m");
    if (pattern.test(text)) hits.push(path.relative(SRC, file).replaceAll("\\", "/"));
  }
  return hits.sort();
}

describe("registration uniqueness", () => {
  it("registers the webhook outbound router in exactly one place", () => {
    const sites = callSites("registerWebhookOutboundRouter");
    expect(sites).toEqual(["domains/webhooks/index.ts"]);
  });

  it("keeps the extension dispatcher and the forms outbound router single-registration", () => {
    // All three now register where they are built: the domain factories and the module that composes the forms domain. Either way: exactly one site.
    expect(callSites("registerExtensionDispatcher")).toEqual(["domains/integrations/index.ts"]);
    expect(callSites("registerFormOutboundRouter")).toEqual(["routes/forms.ts"]);
  });
});
