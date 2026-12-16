import path from "node:path"
import { defineConfig } from "vitest/config"

const DB_TEST_FILES = [
  "tests/**/*-db.test.ts",
  "tests/account-owner-cascade.test.ts",
  "tests/product-taxonomy-concurrency.test.ts",
]

const ISOLATED_DB_TESTS = [
  "tests/account-owner-cascade.test.ts",
  "tests/approval-queue-stage-db.test.ts",
  "tests/approval-routing-db.test.ts",
  "tests/auth-invitation-query-db.test.ts",
  "tests/billing-schedule-write-db.test.ts",
  "tests/commit-stage-db.test.ts",
  "tests/finance-clarity-db.test.ts",
  "tests/finance-reference-access-db.test.ts",
  "tests/funnel-currency-totals-db.test.ts",
  "tests/funnel-record-save-db.test.ts",
  "tests/lead-conversion-db.test.ts",
  "tests/location-import-db.test.ts",
  "tests/locations-db.test.ts",
  "tests/payment-milestone-invoicing-db.test.ts",
  "tests/project-code-directory-db.test.ts",
  "tests/quotation-approval-inbox-db.test.ts",
  "tests/quotation-numbering-concurrency-db.test.ts",
  "tests/process-lock-exits-db.test.ts",
  "tests/quotation-won-db.test.ts",
  "tests/record-void-db.test.ts",
  "tests/record-void-queue-db.test.ts",
  "tests/related-void-records-db.test.ts",
  "tests/reset-master-db.test.ts",
  "tests/service-seat-access-db.test.ts",
  "tests/stage-advance-in-tx-db.test.ts",
  "tests/table-core-adapters-db.test.ts",
  "tests/table-relationships-db.test.ts",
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
