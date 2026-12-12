import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * **The cutover's boundary, as a gate** (L31 round 2, review P2).
 *
 * The XState deletion is the kind of change that grows back: a re-export, a compatibility wrapper, a dev dependency "for the
 * old tests". Two cheap assertions make that visible in CI rather than in a review comment:
 *
 * 1. `packages/server` declares no `xstate` dependency — the stateMachine path's only implementation is the document computer;
 * 2. no file under `src/` or `scripts/` imports it.
 *
 * It says nothing about the rest of the monorepo: `@automerge/automerge-repo` (the client's CRDT package) depends on
 * `xstate` transitively, which is why the lockfile still contains the package — that edge is not this path, and asserting
 * its absence would be asserting something false.
 *
 * The complementary gate is type-level and lives in `index.ts`: `assertComputerIsRequired` is a `// @ts-expect-error` call
 * that fails `pnpm typecheck` the moment a default computer comes back.
 */
const SERVER_ROOT = path.resolve(__dirname, "../../..");

describe("the XState path stays deleted", () => {
  it("declares no xstate dependency in packages/server/package.json", () => {
    const manifest = JSON.parse(readFileSync(path.join(SERVER_ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    for (const block of ["dependencies", "devDependencies", "optionalDependencies"] as const) {
      expect(Object.keys(manifest[block] ?? {}), `${block} of packages/server`).not.toContain(
        "xstate",
      );
    }
  });

  it("imports xstate nowhere in packages/server source", () => {
    // This file is the one exception: it must spell the package name to look for it, so it would find itself.
    const self = path.basename(__filename);
    // The `scripts/` folder was deleted with its npm entries, so only existing directories are scanned: a deleted folder is
    // absence, not a failure.
    const sources = ["src", "scripts"]
      .filter((dir) => existsSync(path.join(SERVER_ROOT, dir)))
      .flatMap((dir) =>
        readdirSync(path.join(SERVER_ROOT, dir), { recursive: true, encoding: "utf8" })
          .filter((file) => /\.(mts|ts)$/.test(file) && path.basename(file) !== self)
          .map((file) => path.join(SERVER_ROOT, dir, file)),
      );
    expect(sources.length).toBeGreaterThan(100);

    // Every way a module can name the package: a static import/export, `require`, or a dynamic `import()`, with or without a
    // subpath. (Round 3, review P2-8: the first version matched only `from "xstate"` and would have missed the other three.)
    const importsXstate =
      /(?:from\s*|require\s*\(\s*|import\s*\(\s*|export\s+\*\s+from\s*)(["'])xstate(?:\/[^"']*)?\1/;
    const offenders = sources.filter((file) => importsXstate.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  }, 60_000);
});
