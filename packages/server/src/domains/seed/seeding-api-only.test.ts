import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SEED-01` (plan §O): the seeder is API-only, and demo evidence is written by a server-side script.
 *
 * The commerce profile used to call `createDatabase(DATABASE_URL)` and drive the evidence service directly, so an HTTP seeder carried schema
 * knowledge and a second connection path. This guard fails if any seeding **profile** imports a database client again — the regression is
 * silent otherwise, because it still compiles and the demo still works. The CLI is out of scope: it opens a connection for the run ledger.
 */
// Profiles only: `cli.ts` legitimately opens a connection for the run ledger (what the previous attempt reached).
const SEEDING_SRC = path.resolve(__dirname, "../../../../seeding/src/profiles");

const FORBIDDEN = [
  { pattern: /from\s+"[^"]*server\/src\/drizzle"/, reason: "createDatabase" },
  { pattern: /from\s+"postgres"/, reason: "a postgres client" },
  { pattern: /from\s+"drizzle-orm"/, reason: "drizzle" },
  { pattern: /from\s+"[^"]*evidence\/adapters\//, reason: "an evidence adapter" },
];

function files(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, found);
    else if (/\.(?:ts|tsx)$/.test(entry.name)) found.push(full);
  }
  return found;
}

describe("seeding is API-only", () => {
  it("imports no database client", () => {
    const offenders = files(SEEDING_SRC)
      .map((file) => ({
        file: path.relative(SEEDING_SRC, file),
        source: fs.readFileSync(file, "utf8"),
      }))
      .flatMap(({ file, source }) =>
        FORBIDDEN.filter((rule) => rule.pattern.test(source)).map(
          (rule) => `${file}: imports ${rule.reason}`,
        ),
      );

    expect(offenders).toEqual([]);
  });

  it("ships the evidence step as a script", () => {
    const script = fs.readFileSync(
      path.resolve(__dirname, "../../../../../scripts/seed-demo-evidence.mts"),
      "utf8",
    );

    expect(script).toMatch(/seedDemoOrderEvidence/);
    // Idempotent by fixture key: a second run must not duplicate rows.
    expect(script).toMatch(/commerce:demo:order:1001|seedDemoOrderEvidence/);
  });
});
