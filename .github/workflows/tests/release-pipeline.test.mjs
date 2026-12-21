import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"

const { parse } = await import("yaml")

const releaseSource = readFileSync(new URL("../release.yml", import.meta.url), "utf8")
const releaseWorkflow = parse(releaseSource)
const dockerfile = readFileSync(new URL("../../../Dockerfile", import.meta.url), "utf8")
const deployScript = readFileSync(new URL("../../../deploy/client/deploy.sh", import.meta.url), "utf8")

test("unified release workflow triggers on main push and auto-chains staging", () => {
  assert.deepEqual(releaseWorkflow.on?.push?.branches, ["main"])
  assert.equal(releaseWorkflow.concurrency?.group, "release-main")
  assert.equal(releaseWorkflow.concurrency?.["cancel-in-progress"], false)
  assert.equal(releaseWorkflow.env?.IMAGE_NAMESPACE, "ghcr.io/super-erp")

  const releaseJob = releaseWorkflow.jobs?.release
  assert.ok(releaseJob)
  assert.equal(releaseJob["runs-on"], "self-hosted")
  assert.equal(releaseJob.permissions?.contents, "write")
  assert.equal(releaseJob.permissions?.packages, "write")

  const stagingJob = releaseWorkflow.jobs?.["deploy-staging"]
  assert.ok(stagingJob)
  assert.equal(stagingJob.needs, "release")
  assert.equal(stagingJob["runs-on"], "self-hosted")
  assert.equal(stagingJob.environment, "staging")
  assert.match(releaseSource, /DEPLOYMENT_ENV=staging/)
  assert.match(releaseSource, /"\$STAGING_DIR\/deploy\.sh"/)
  assert.doesNotMatch(releaseSource, /gh workflow run deploy\.yml/)
})

test("release workflow handles SemVer labels, conditional backup reuse, and single dependency Docker build", () => {
  for (const label of ["release:none", "release:minor", "release:major"]) {
    assert.match(releaseSource, new RegExp(label.replace(":", "\\:")))
  }
  assert.match(releaseSource, /release-scope\.mjs/)
  assert.match(releaseSource, /git tag -a/)
  assert.match(releaseSource, /docker\/backup\//)
  assert.match(releaseSource, /docker buildx imagetools create/)
  assert.match(releaseSource, /gh release upload "\$RELEASE_TAG" release-manifest\.json/)

  const webStep = releaseWorkflow.jobs.release.steps.find((s) => s.id === "build-web")
  const migratorStep = releaseWorkflow.jobs.release.steps.find((s) => s.id === "build-migrator")
  assert.equal(webStep?.with?.target, "runner")
  assert.equal(webStep?.with?.builder, "crm-builder")
  assert.equal(webStep?.with?.provenance, false)
  assert.equal(webStep?.with?.sbom, false)
  assert.equal(migratorStep?.with?.target, "migrator")
  assert.equal(migratorStep?.with?.builder, "crm-builder")
  assert.equal(migratorStep?.with?.provenance, false)
  assert.equal(migratorStep?.with?.sbom, false)

  const installs = dockerfile.match(/RUN pnpm install --filter web\.\.\. --frozen-lockfile/g) ?? []
  assert.equal(installs.length, 1, "Dockerfile must install web dependencies once and reuse them for migrator")
  assert.doesNotMatch(dockerfile, /FROM .* AS migrator-base/)
  assert.doesNotMatch(dockerfile, /FROM .* AS migrator-deps/)
  assert.match(dockerfile, /SKIP_TYPECHECK=1/)
  assert.match(dockerfile, /DISABLE_TURBOPACK_FS_CACHE=1/)
  assert.doesNotMatch(releaseSource, /mode=max/)
})

test("Trivy, SBOM, Cosign, smoke double-boot, and retired workflows are removed", () => {
  assert.doesNotMatch(releaseSource, /cosign|trivy|sbom-action|smoke-release/)
  assert.doesNotMatch(deployScript, /verify-images\.sh|verify_images/)
  assert.match(deployScript, /if ! compose up -d --no-deps web backup gateway/)

  for (const retired of [
    "../release-images.yml",
    "../deploy-staging.yml",
    "../scripts/verify-quality.mjs",
    "../../../deploy/client/verify-images.sh",
    "../../../deploy/client/ops/smoke-release.mjs",
  ]) {
    assert.equal(existsSync(new URL(retired, import.meta.url)), false, `expected retired file deleted: ${retired}`)
  }
})
