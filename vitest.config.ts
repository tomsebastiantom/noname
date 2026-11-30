import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // Both extensions: a `*.test.tsx` that the runner does not include is a test nobody runs.
    include: ["./packages/**/*.test.ts", "./packages/**/*.test.tsx"],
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
    },
  },
});
