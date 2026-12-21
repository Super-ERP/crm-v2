import assert from 'node:assert/strict'
import test from 'node:test'
import { releaseScope } from '../scripts/release-scope.mjs'

for (const [files, expected] of [
  [['docs/guide.md', 'README.md'], { erp: false }],
  [['apps/web/tests/login.test.ts'], { erp: false }],
  [['apps/web/lib/auth.ts', 'deploy/client/compose.yaml'], { erp: true }],
  [['pnpm-lock.yaml'], { erp: true }],
  [['new-runtime/config.json'], { erp: true }],
]) test(`routes ${files.join(', ')}`, () => assert.deepEqual(releaseScope(files), expected))

test('test-only edits still run checks when CHECK_MODE includes tests', () => {
  assert.deepEqual(releaseScope(['apps/web/tests/auth.test.ts'], { includeTests: true }), {
    erp: true,
    quotation_pagination: false,
  })
})

test('CHECK_MODE scopes quotation pagination checks to quotation layout and shared inputs', () => {
  for (const unrelated of [
    ['apps/web/tests/auth.test.ts'],
    ['apps/web/server/services/leads.ts'],
  ]) {
    assert.deepEqual(releaseScope(unrelated, { includeTests: true }), {
      erp: true,
      quotation_pagination: false,
    })
  }
  for (const relevant of [
    ['apps/web/app/(app)/quotations/[id]/preview/qm-quotation-document.tsx'],
    ['apps/web/app/globals.css'],
    ['pnpm-lock.yaml'],
  ]) {
    assert.deepEqual(releaseScope(relevant, { includeTests: true }), {
      erp: true,
      quotation_pagination: true,
    })
  }
})

test('cumulative scope retains ERP changes when a newer documentation push supersedes them', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  const directory = mkdtempSync(join(tmpdir(), 'release-scope-'))
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  try {
    git('init'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Test')
    writeFileSync(join(directory, 'README.md'), 'initial'); git('add', '.'); git('commit', '-m', 'initial')
    const base = git('rev-parse', 'HEAD')
    mkdirSync(join(directory, 'apps/web/lib'), { recursive: true })
    writeFileSync(join(directory, 'apps/web/lib/auth.ts'), 'changed'); git('add', '.'); git('commit', '-m', 'ERP change')
    writeFileSync(join(directory, 'README.md'), 'documentation'); git('add', '.'); git('commit', '-m', 'newer docs')
    const output = join(directory, 'outputs')
    execFileSync(process.execPath, [new URL('../scripts/release-scope.mjs', import.meta.url).pathname], { cwd: directory, env: { ...process.env, SOURCE_SHA: git('rev-parse', 'HEAD'), BASE_SHA: base, GITHUB_OUTPUT: output } })
    assert.equal(readFileSync(output, 'utf8'), 'erp=true\n')
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
