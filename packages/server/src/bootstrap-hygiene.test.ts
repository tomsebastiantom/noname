import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-11`: the composition root must not carry mutable late-binding slots for values it can create in order.
 *
 * The export seam used `let reportsExportHandler: ExportHandler | null = null` plus a throw inside the port, because the workflows domain was built
 * before reports. Reordering removed both. This guard fails if a `let …: … | null = null` slot or a "is not configured" late-binding throw comes
 * back — they turn a wiring mistake into a runtime 500 mid-run instead of a type error.
 */
const BOOTSTRAP = path.resolve(__dirname, "bootstrap.ts");

describe("composition root hygiene", () => {
  const source = fs.readFileSync(BOOTSTRAP, "utf8");

  it("declares no mutable nullable handler slots", () => {
    const slots = source.match(/^\s*let\s+\w+\s*:\s*[\w<>]+\s*\|\s*null\s*=\s*null;/gm) ?? [];

    expect(slots).toEqual([]);
  });

  it("never subscribes on a domain's behalf", () => {
    // SRV-C-02: `subscribe: (event, handler) => eventBus.subscribe(event, handler)` is the root restating the bus. Domains get `eventBus.subscribe`
    // directly, so this must find no call.
    expect(source).not.toMatch(/eventBus\.subscribe\(/);
  });

  it("has no late-binding 'is not configured' throws", () => {
    expect(source).not.toMatch(/is not configured/);
  });

  it("passes the reports export handler to the workflow domain directly", () => {
    // The seam is a value, not an indirection: one occurrence of the handler as the port.
    expect(source).toMatch(/export:\s*reportsExportHandler/);
  });
});
