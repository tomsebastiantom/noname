import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Build scripts must run node-shebang CLIs (tsc, Vite, Rspack) through Bun.
 *
 * `bun run build` still resolves `node_modules/.bin` executables by their shebang. Without `bunx --bun`,
 * Vite 8 and TypeScript 7 run on whatever system `node` is first on PATH — an old Node 18 lacks Vite 8's
 * `node:util.styleText` and TypeScript 7's extensionless bin entry. Bun's docs prescribe `bunx --bun` for
 * this; the build then depends on Bun 1.5 only, not on the host's Node version.
 */
const PACKAGES = ["browser-sdk", "cli", "client", "server"] as const;
const NODE_SHEBANG_CLIS = new Set(["tsc", "vite", "rspack"]);

function scriptOf(pkg: (typeof PACKAGES)[number], name: "build" | "dev"): string {
  const path = fileURLToPath(new URL(`../packages/${pkg}/package.json`, import.meta.url));
  const parsed = JSON.parse(readFileSync(path, "utf8")) as {
    scripts?: Record<string, string>;
  };
  return parsed.scripts?.[name] ?? "";
}

describe("workspace build scripts use the Bun runtime for node-shebang CLIs", () => {
  for (const pkg of PACKAGES) {
    it(`${pkg} build invokes CLIs only through bunx --bun`, () => {
      const build = scriptOf(pkg, "build");
      expect(build.length).toBeGreaterThan(0);
      const bare = build
        .split("&&")
        .map((segment) => segment.trim())
        .filter(Boolean)
        .filter((segment) => NODE_SHEBANG_CLIS.has(segment.split(/\s+/)[0] ?? ""));
      expect(bare).toEqual([]);
    });
  }

  it("browser-sdk runs Vite and tsc under Bun", () => {
    const build = scriptOf("browser-sdk", "build");
    expect(build).toContain("bunx --bun vite build");
    expect(build).toContain("bunx --bun tsc --emitDeclarationOnly");
  });

  it("server and cli run tsc under Bun", () => {
    expect(scriptOf("server", "build")).toBe("bunx --bun tsc -p tsconfig.build.json");
    expect(scriptOf("cli", "build")).toContain("bunx --bun tsc --emitDeclarationOnly");
  });

  it("client runs Rspack under Bun for dev and build", () => {
    expect(scriptOf("client", "dev")).toContain("bunx --bun rspack serve");
    expect(scriptOf("client", "build")).toContain("bunx --bun rspack build --node-env=production");
  });
});
