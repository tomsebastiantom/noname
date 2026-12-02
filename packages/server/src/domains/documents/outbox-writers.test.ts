import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-03`: a writer that accepts an announcement must **use** it.
 *
 * This guard exists because of a real regression: `publishDocument(id, _announce)` — the parameter had been renamed as unused, the enqueue block was gone, and the services had
 * already stopped publishing inline, so the events were silently dropped. No test failed, because the tests asserted the *handoff* and nothing asserted the *delivery*.
 */
const ADAPTER = "packages/server/src/domains/documents/adapters/postgres.ts";

function bodyOf(name: string): string {
  const source = readFileSync(ADAPTER, "utf8");
  const start = source.indexOf(`async ${name}(`);
  if (start === -1) throw new Error(`${name} not found`);
  const end = source.indexOf("\n    async ", start + 1);
  return source.slice(start, end === -1 ? undefined : end);
}

describe("outbox writers", () => {
  for (const writer of ["createDocument", "updateDocument", "publishDocument", "archiveDocument"]) {
    it(`${writer} uses the announcement it accepts`, () => {
      const body = bodyOf(writer);
      // A parameter named `_announce` is biome telling us it is unused: that is exactly how the events were lost.
      expect(body).not.toContain("_announce");
      if (body.includes("announce)")) {
        expect(body).toContain("enqueue(tx");
      }
    });
  }
});
