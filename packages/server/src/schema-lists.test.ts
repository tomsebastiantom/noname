import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The migration config and the runtime database schema are two hand-maintained lists of the same
 * modules. They had drifted (21 vs 13) and one config entry pointed at a file that no longer existed,
 * so a table could be migrated but invisible to `db.query`, or the reverse.
 */
function schemaPathsFromConfig(): string[] {
  const config = readFileSync(new URL("../drizzle.config.ts", import.meta.url), "utf8");
  return [...config.matchAll(/"(\.\/src\/domains\/[^"]+schema\.ts)"/g)].map((match) => match[1]);
}

function schemaImportsFromRuntime(): string[] {
  const runtime = readFileSync(new URL("./drizzle.ts", import.meta.url), "utf8");
  return [...runtime.matchAll(/from "\.\/(domains\/[^"]*schema)"/g)].map(
    (match) => `./src/${match[1]}.ts`,
  );
}

describe("database schema lists", () => {
  it("lists exactly the same schema modules in the migration config and the runtime", () => {
    const config = schemaPathsFromConfig().sort();
    const runtime = schemaImportsFromRuntime().sort();

    expect(runtime).toEqual(config);
  });

  it("only references schema files that exist", () => {
    for (const path of schemaPathsFromConfig()) {
      expect(() => readFileSync(new URL(`../${path.slice(2)}`, import.meta.url))).not.toThrow();
    }
  });
});
