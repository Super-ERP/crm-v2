import path from "node:path"
import { defineConfig } from "vitest/config"

const DB_TEST_FILES = [
  "tests/**/*-db.test.ts",
  "tests/account-owner-cascade.test.ts",
  "tests/product-taxonomy-concurrency.test.ts",
]

const ISOLATED_DB_TESTS = [
  "tests/auth-invitation-query-db.test.ts",
  "tests/commit-stage-db.test.ts",
  "tests/email-outbox-db.test.ts",
  "tests/flexible-milestones-db.test.ts",
  "tests/funnel-clone-db.test.ts",
  "tests/funnel-currency-totals-db.test.ts",
  "tests/funnel-products-primary-db.test.ts",
  "tests/funnel-record-save-db.test.ts",
  "tests/lead-conversion-subaccount-db.test.ts",
  "tests/notifications-stage-db.test.ts",
  "tests/project-code-directory-db.test.ts",
  "tests/quotation-numbering-concurrency-db.test.ts",
  "tests/quotation-subaccount-db.test.ts",
  "tests/record-void-db.test.ts",
  "tests/record-void-queue-db.test.ts",
  "tests/related-void-records-db.test.ts",
  "tests/reset-master-db.test.ts",
  "tests/void-duplicate-funnel-db.test.ts",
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
          include: ISOLATED_DB_TESTS,
        },
      },
      {
        extends: true,
        test: {
          name: "db-shared",
          include: DB_TEST_FILES,
          exclude: ISOLATED_DB_TESTS,
        },
      },
    ],
  },
})
