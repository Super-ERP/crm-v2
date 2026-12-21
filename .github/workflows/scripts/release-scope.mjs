import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const QUOTATION_PAGINATION_RE = new RegExp([
  '^apps/web/app/\\(app\\)/quotations/',
  '^apps/web/app/globals\\.css$',
  '^apps/web/public/(qa-academy|qm-quandatics)-logo\\.png$',
  '^apps/web/components/quotation-',
  '^apps/web/lib/quotation-',
  '^scripts/quotation-pagination/',
  '^apps/web/tests/fixtures/qa-qm-pagination\\.tsx$',
  '^(package\\.json|pnpm-lock\\.yaml|apps/web/package\\.json|\\.github/workflows/quality\\.yml|\\.github/workflows/scripts/release-scope\\.mjs)$',
].join('|'))

export function releaseScope(files, { includeTests = false } = {}) {
  let erp = false
  let quotation_pagination = false
  for (const file of files) {
    if (QUOTATION_PAGINATION_RE.test(file)) quotation_pagination = true
    if (/^(docs\/|README(?:\.[^/]*)?$)/i.test(file) || (!includeTests && /(^|\/)(tests\/|[^/]+\.(test|spec)\.[^/]+$)/.test(file))) continue
    erp = true
  }
  return includeTests ? { erp, quotation_pagination } : { erp }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sha = process.env.SOURCE_SHA
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('Invalid source SHA')
  const base = process.env.BASE_SHA
  if (base && !/^[0-9a-f]{40}$/.test(base)) throw new Error('Invalid base SHA')
  const args = base ? ['diff', '--name-only', base, sha] : ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-m', sha]
  const files = execFileSync('git', args, { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
  for (const [key, value] of Object.entries(releaseScope(files, { includeTests: process.env.CHECK_MODE === 'true' }))) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`)
}
