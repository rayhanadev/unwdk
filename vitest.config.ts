import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 10000,
    hookTimeout: 10000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.d.ts",
        // Types-only module (interfaces + phantom type helpers).
        "src/types.ts",
        // Barrel — coverage is measured through the underlying modules.
        "src/index.ts",
      ],
      reporter: ["text", "text-summary", "html"],
      thresholds: {
        lines: 95,
        // `Unwdk.reenqueueRun` / `recreateRun` are thin runtime-delegate
        // wrappers whose behaviour is covered by @workflow/core; testing them
        // against world-local trips WDK-internal races. Accept 90% for
        // functions instead of forcing flaky tests.
        functions: 90,
        statements: 95,
        branches: 90,
      },
    },
  },
});
