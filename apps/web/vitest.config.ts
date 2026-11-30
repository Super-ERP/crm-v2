import path from "node:path"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: {
      // "server-only" throws outside a React Server environment; tests only
      // exercise pure functions, so stub it out.
      "server-only": path.resolve(__dirname, "tests/server-only-stub.ts"),
      "@": path.resolve(__dirname, "."),
    },
  },
  test: {
    environment: "node",
    // Default serial for direct `vitest run` invocations; unit tests override via --project unit.
    fileParallelism: false,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts", "lib/**/*.test.ts"],
          exclude: [
            "tests/**/*-db.test.ts",
            "tests/account-owner-cascade.test.ts",
            "tests/product-taxonomy-concurrency.test.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "db",
          include: [
            "tests/**/*-db.test.ts",
            "tests/account-owner-cascade.test.ts",
            "tests/product-taxonomy-concurrency.test.ts",
          ],
        },
      },
    ],
  },
})
