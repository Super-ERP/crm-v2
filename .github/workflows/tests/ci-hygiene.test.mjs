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
  "deploy.yml",
]

function loadYamlFile(url) {
  const source = readFileSync(url, "utf8")
  return { source, doc: parse(source) }
}

test("composite setup action and all workflows SHA-pin third-party actions", () => {
  assert.equal(existsSync(setupActionUrl), true, "missing .github/actions/setup-workspace/action.yml")
  const targets = [
    setupActionUrl,
    ...WORKFLOW_FILES.map((file) => new URL(`../${file}`, import.meta.url)),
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

test("quality.yml skips duplicate push runs on main, scopes installs, and caches web checks", () => {
  const { doc } = loadYamlFile(new URL("../quality.yml", import.meta.url))
  const jobs = doc.jobs ?? {}

  assert.deepEqual(doc.on?.pull_request?.branches, ["main", "staging"])
  assert.deepEqual(doc.on?.push?.branches, ["staging"])

  const setupFilter = (jobName) => {
    const step = (jobs[jobName]?.steps ?? []).find((s) => s.uses === "./.github/actions/setup-workspace")
    assert.ok(step, `quality.yml:${jobName} must use ./.github/actions/setup-workspace`)
    return step.with?.filter
  }

  assert.equal(setupFilter("quality"), "--filter web...")
  assert.equal(setupFilter("web-checks"), "--filter web...")
  assert.equal(setupFilter("web-unit"), "--filter web...")
  assert.equal(setupFilter("web-build"), "--filter web...")
  assert.equal(setupFilter("quotation-pagination"), "--filter web...")
  assert.equal(jobs.vendor, undefined)
  assert.equal(setupFilter("workflows"), "--filter .")

  assert.match(
    String(jobs.quality?.services?.postgres?.options ?? ""),
    /--tmpfs \/var\/lib\/postgresql\/data/,
    "quality postgres service should run on tmpfs for faster isolated DB tests",
  )

  const qualityRuns = (jobs.quality?.steps ?? []).map((s) => s.run).filter(Boolean)
  assert.ok(qualityRuns.includes("pnpm run test:db"), "quality job must run pnpm run test:db")
  assert.ok(!qualityRuns.includes("pnpm test"), "quality job must not duplicate unit tests alongside web-unit")

  const webSteps = jobs["web-checks"]?.steps ?? []
  const cacheStep = webSteps.find((s) => String(s.uses ?? "").startsWith("actions/cache@"))
  assert.ok(cacheStep, "web-checks must cache apps/web/.next/cache")
  assert.equal(cacheStep.with?.path, "apps/web/.next/cache")

  const webRuns = webSteps.map((s) => s.run).filter(Boolean)
  assert.ok(
    webRuns.some((r) => r.includes("--cache") && r.includes(".next/cache/.eslintcache")),
    "web-checks must cache ESLint results inside .next/cache",
  )
  assert.ok(
    webRuns.some((r) => r.includes("--incremental") && r.includes(".next/cache/.tsbuildinfo")),
    "web-checks must cache incremental TypeScript build info inside .next/cache",
  )

  const webUnitRuns = (jobs["web-unit"]?.steps ?? []).map((s) => s.run).filter(Boolean)
  assert.ok(
    webUnitRuns.some((r) => r.includes("test:unit")),
    "web-unit job must run web unit tests",
  )

  const webBuildSteps = jobs["web-build"]?.steps ?? []
  const webBuildCache = webBuildSteps.find((s) => String(s.uses ?? "").startsWith("actions/cache@"))
  assert.ok(webBuildCache, "web-build must cache apps/web/.next/cache")
  assert.equal(webBuildCache.with?.path, "apps/web/.next/cache")
  const webBuildStep = webBuildSteps.find((s) => String(s.run ?? "").includes("run build"))
  assert.ok(webBuildStep, "web-build job must run next build")
  assert.equal(webBuildStep.env?.SKIP_TYPECHECK, "1", "web-build must skip duplicate typecheck")

  const dockerfile = readFileSync(dockerfileUrl, "utf8")
  assert.match(
    dockerfile,
    /--mount=type=cache,[^\\\n]*target=\/app\/apps\/web\/\.next\/cache/,
    "Dockerfile web build stage must mount /app/apps/web/.next/cache with BuildKit cache",
  )
})

test(".dockerignore keeps deploy assets and does not reference retired packages", () => {
  const lines = readFileSync(dockerignoreUrl, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))

  for (const forbidden of [
    "apps/control-plane/*",
    "deploy",
    "deploy/*",
  ]) {
    assert.ok(!lines.includes(forbidden), `.dockerignore must not include ${forbidden}`)
  }
})
