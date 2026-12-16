import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const { parse } = await import("yaml")

const workflowSource = readFileSync(new URL("../deploy.yml", import.meta.url), "utf8")
const workflow = parse(workflowSource)
const updater = readFileSync(new URL("../../../deploy/client/apply-release-manifest.sh", import.meta.url), "utf8")

test("production deploy is manual-only on self-hosted production runner without extra signing bloat", () => {
  assert.ok(workflow.on?.workflow_dispatch)
  assert.equal(workflow.on?.workflow_run, undefined)
  assert.equal(workflow.on?.push, undefined)
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.operation.options, ["Deploy latest", "Roll back"])
  assert.equal(workflow.on.workflow_dispatch.inputs.release_tag.required, false)
  assert.equal(workflow.on.workflow_dispatch.inputs.release_run_id, undefined)
  assert.equal(workflow.on.workflow_dispatch.inputs.bundle_sha256, undefined)

  const job = workflow.jobs?.deploy
  assert.equal(job?.["runs-on"], "self-hosted")
  assert.equal(job?.environment, "production")
  assert.match(workflowSource, /DEPLOYMENT_ENV=production/)
  assert.match(workflowSource, /docker login ghcr\.io/)
  assert.match(workflowSource, /--password-stdin/)
  assert.match(workflowSource, /DOCKER_CONFIG/)
  assert.match(workflowSource, /apply-release-manifest\.sh/)
  assert.match(workflowSource, /"\$CLIENT_DIR\/deploy\.sh"/)
  assert.doesNotMatch(workflowSource, /cosign|trivy|sbom-action|smoke-release|docker compose|--build/)
})

test("manifest updater pins three exact ERP digest repositories", () => {
  for (const repository of ["crm-web", "crm-migrator", "crm-backup"]) {
    assert.match(updater, new RegExp(repository))
  }
  assert.match(updater, /sha256:\[0-9a-f\]\{64\}/)
  assert.match(updater, /\.images \| length == 3/)
  assert.doesNotMatch(updater, /release-images\.yml/)
})

test("rollback rejects migration downgrades before installing deployment files", () => {
  const guard = workflowSource.indexOf("Rollback crosses database migrations")
  const installStep = workflowSource.indexOf("install -d -m 0700")
  assert.ok(guard > 0 && installStep > guard, "migration rollback guard must execute before file install")
})
