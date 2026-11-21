import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["./packages/**/*.test.ts"],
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
      include: ["./packages/server/src/**/*.ts"],
      exclude: ["./packages/server/src/**/*.test.ts", "./packages/server/src/drizzle.ts"],
    },
  },
});
