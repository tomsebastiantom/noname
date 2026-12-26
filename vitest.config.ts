import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // Every extension: a `*.test.tsx` (or a root `scripts/*.test.mts`) that the runner does not
    // include is a test nobody runs.
    include: ["./packages/**/*.test.ts", "./packages/**/*.test.tsx", "./scripts/**/*.test.mts"],
    // The eval checks drive a simulated browser and take ~5s each in isolation; under the full suite's parallel
    // load they crossed the 5s default and failed as timeouts while passing alone. A finite ceiling is still
    // wanted (it catches real hangs), so this is a load allowance, not "no timeout".
    testTimeout: 15_000,
    env: {
      MANIFEST_STORE: "memory",
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      // Every package, not one: a server-only figure reads as "the product is covered" while the client, the edge
      // and the catalogues are not measured at all.
      include: ["./packages/*/src/**/*.ts", "./packages/*/src/**/*.tsx"],
      exclude: [
        "./packages/*/src/**/*.test.ts",
        "./packages/*/src/**/*.test.tsx",
        "./packages/*/src/**/*.d.ts",
        "./packages/server/src/drizzle.ts",
      ],
      // A floor, measured 2026-11-30 across every package (38.3 / 36.04 / 35.48 / 39.61) and set just below it, so
      // the number is enforced rather than reported. It may only rise: raising it is the point, lowering it needs a
      // reason in the commit message.
      thresholds: {
        statements: 38,
        branches: 35,
        functions: 35,
        lines: 39,
      },
    },
  },
});
