import path from "node:path"
import { defineConfig } from "vitest/config"

const DB_TEST_FILES = [
  "tests/**/*-db.test.ts",
  "tests/account-owner-cascade.test.ts",
  "tests/product-taxonomy-concurrency.test.ts",
]

const SHARED_DB_TESTS = [
  "tests/company-name-match-db.test.ts",
  "tests/deployment-control-db.test.ts",
  "tests/deployment-seats-db.test.ts",
  "tests/deployment-status-db.test.ts",
  "tests/ppvvc-sync-db.test.ts",
  "tests/product-taxonomy-concurrency.test.ts",
  "tests/rls-catalog-guard-db.test.ts",
  "tests/table-filter-parity-db.test.ts",
  "tests/table-preferences-db.test.ts",
]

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
    reporters: process.env.GITHUB_ACTIONS ? ["default", "github-actions"] : ["default"],
    // Default serial for direct `vitest run` invocations; unit & db-isolated override via CLI flags.
    fileParallelism: false,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts", "lib/**/*.test.ts"],
          exclude: DB_TEST_FILES,
        },
      },
      {
        extends: true,
        test: {
          name: "db-isolated",
          include: DB_TEST_FILES,
          exclude: SHARED_DB_TESTS,
        },
      },
      {
        extends: true,
        test: {
          name: "db-shared",
          include: SHARED_DB_TESTS,
        },
      },
    ],
  },
})
