import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"

const { parse } = await import("yaml")

const setupActionUrl = new URL("../../actions/setup-workspace/action.yml", import.meta.url)
const dockerignoreUrl = new URL("../../../.dockerignore", import.meta.url)
const dockerfileUrl = new URL("../../../Dockerfile", import.meta.url)

const WORKFLOW_FILES = [
  "quality.yml",
  "release.yml",
  "release-images.yml",
  "deploy-staging.yml",
  "deploy.yml",
  "deploy-control-plane.yml",
]

function loadYamlFile(url) {
  const source = readFileSync(url, "utf8")
  return { source, doc: parse(source) }
}

test("composite setup action exists and all third-party actions are SHA-pinned", () => {
  assert.equal(existsSync(setupActionUrl), true, "missing .github/actions/setup-workspace/action.yml")
  const targets = [
    setupActionUrl,
    new URL("../quality.yml", import.meta.url),
    new URL("../deploy-control-plane.yml", import.meta.url),
  ]

  for (const url of targets) {
    const source = readFileSync(url, "utf8")
    const uses = [...source.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1])
    assert.ok(uses.length > 0, `expected actions in ${url.pathname}`)
    for (const action of uses) {
      if (action.startsWith("./")) continue
      assert.match(action, /^[^@\s]+@[0-9a-f]{40}$/, `action is not SHA-pinned in ${url.pathname}: ${action}`)
    }
  }
})

test("every workflow job sets timeout-minutes and avoids floating ubuntu-latest", () => {
  for (const file of WORKFLOW_FILES) {
    const { doc } = loadYamlFile(new URL(`../${file}`, import.meta.url))
    for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
      assert.ok(
        typeof job["timeout-minutes"] === "number" && job["timeout-minutes"] > 0,
        `${file}:${jobName} must define a positive timeout-minutes`,
      )
      assert.notEqual(
        job["runs-on"],
        "ubuntu-latest",
        `${file}:${jobName} must pin an OS version instead of ubuntu-latest`,
      )
    }
  }
})

test("quality.yml scopes pnpm installs, splits unit/DB suites, and caches web build/lint", () => {
  const { doc } = loadYamlFile(new URL("../quality.yml", import.meta.url))
  const jobs = doc.jobs ?? {}

  const setupFilter = (jobName) => {
    const step = (jobs[jobName]?.steps ?? []).find((s) => s.uses === "./.github/actions/setup-workspace")
    assert.ok(step, `quality.yml:${jobName} must use ./.github/actions/setup-workspace`)
    return step.with?.filter
  }

  assert.equal(setupFilter("quality"), "--filter web... --filter @crm/deployment-agent...")
  assert.equal(setupFilter("web-checks"), "--filter web...")
  assert.equal(setupFilter("quotation-pagination"), "--filter web...")
  assert.equal(setupFilter("vendor"), "--filter control-plane... --filter @crm/deployment-agent...")
  assert.equal(setupFilter("workflows"), "--filter .")

  const qualityRuns = (jobs.quality?.steps ?? []).map((s) => s.run).filter(Boolean)
  assert.ok(qualityRuns.includes("pnpm run test:db"), "quality job must run pnpm run test:db")
  assert.ok(!qualityRuns.includes("pnpm test"), "quality job must not duplicate unit tests alongside web-checks")

  const webSteps = jobs["web-checks"]?.steps ?? []
  const cacheStep = webSteps.find((s) => String(s.uses ?? "").startsWith("actions/cache@"))
  assert.ok(cacheStep, "web-checks must cache apps/web/.next/cache")
  assert.equal(cacheStep.with?.path, "apps/web/.next/cache")

  const webRuns = webSteps.map((s) => s.run).filter(Boolean)
  assert.ok(webRuns.includes("pnpm run test:unit"), "web-checks job must run pnpm run test:unit")
  assert.ok(
    webRuns.some((r) => r.includes("--cache") && r.includes(".next/cache/.eslintcache")),
    "web-checks must cache ESLint results inside .next/cache",
  )
  assert.ok(
    webRuns.some((r) => r.includes("--incremental") && r.includes(".next/cache/.tsbuildinfo")),
    "web-checks must cache incremental TypeScript build info inside .next/cache",
  )

  const dockerfile = readFileSync(dockerfileUrl, "utf8")
  assert.match(
    dockerfile,
    /--mount=type=cache,[^\\\n]*target=\/app\/apps\/web\/\.next\/cache/,
    "Dockerfile web build stage must mount /app/apps/web/.next/cache with BuildKit cache",
  )
})

test(".dockerignore excludes control-plane sources while preserving lockfile and agent inputs", () => {
  const lines = readFileSync(dockerignoreUrl, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))

  assert.ok(lines.includes("apps/control-plane/*"), ".dockerignore must exclude apps/control-plane/*")
  assert.ok(
    lines.includes("!apps/control-plane/package.json"),
    ".dockerignore must keep apps/control-plane/package.json for pnpm frozen-lockfile",
  )
  for (const forbidden of [
    "apps/deployment-agent",
    "apps/deployment-agent/*",
    "deploy",
    "deploy/*",
  ]) {
    assert.ok(!lines.includes(forbidden), `.dockerignore must not exclude ${forbidden} needed by agent Dockerfile`)
  }
})
