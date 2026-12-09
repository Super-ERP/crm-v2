# Mark as Won (JIE-113) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace "Accept" and "Record customer acceptance" with one **Mark as Won** action. It records the Proof of Purchase and moves the Funnel to Closed Won in the same transaction, or creates a manager-approval request when that's needed. The quotation status `accepted` is renamed `won`.

**Architecture:**
- **Pure checks:** `lib/quotation-won.ts` holds the check rules, which take plain input and return a list of blockers, warnings and info notes.
- **Shared loader:** `server/services/quotation-won.ts` loads that input from the database. The dialog's preflight and the submit both use it, so they can't drift apart.
- **Stage logic:** the body of `requestStageAdvance` moves into an in-transaction function, `advanceStageInTx`. Marking Won calls it with the same entry checks as a manual move.
- **Below 4a:** the Won data is stored on the `stage_approval_requests` row, and `decideApproval` applies it when the request is approved.

**Tech Stack:** Next.js 16 (`apps/web`, read `node_modules/next/dist/docs/` before touching routing or actions), Drizzle and PostgreSQL migrations, Vitest (unit tests plus DB tests).

**Spec:** `docs/superpowers/specs/2026-12-03-quotation-won-flow-design.md` (approved 3 Dec 2026).

## Global Constraints

- **Branch:** `feat/jie-113-won`, created from `feat/p1-cycle1` in a new worktree. **No push, no PR, no release** until the user says go. Never use bare `git stash`.
- **Migrations:** start at `0122` (cycle 1 ends at `0121`). Each migration gets a journal entry.
- **Leave the other "accepted" values alone:** `intercompany_response` ('accepted' | 'declined') and the deployment-control states are different enums. Do not rename them.
- **Copy (exact strings):**
  - Button: "Mark as Won".
  - Undo: "Undo Won".
  - Status label: "Won".
  - Pending badge: "Won — waiting for approval".
  - Toast actions: "Create Project" and "View Funnel".
- **Lapsed rule:** keep `lapsedQuotationBlocker(validUntil, today, manageAny, "won")` from `lib/quotation-role-rules.ts`. Sales Admin and Admin (`quotation.manage_any`) get a warning plus audit `lapsed: true, validUntil`. Everyone else is blocked.
- **Proof of Purchase:** a file of up to `MAX_ATTACHMENT_BYTES`. It's required unless the actor has `quotation.manage_any` **and** gives a no-proof reason (1–500 characters).
- **Dates:** "Date accepted" uses the existing `acceptanceDateError` rules: not in the future, not before the quotation date, Asia/Kuala_Lumpur day. It's stored as `accepted_at = <date>T00:00:00+08:00`.
- **One Won quotation per Funnel:** enforced by the unique index `quotations_won_uq`.
- **Create Project stays manual.** It's only offered as a toast action.
- **DB tests:** `TEST_DATABASE_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:5492/crm_shared`, `TEST_DATABASE_URL=postgres://crm_app:test_app@127.0.0.1:5492/crm_shared`. Migrate with `CRM_APP_PASSWORD=test_app`, and build `@crm/control-protocol` first. Run the DB suite on its own, not in parallel with the unit suite.

## Review Focus

1. **A won funnel can go stale through rollback or approval.** A Won request is pending, then someone moves the Funnel elsewhere. Approving it must close it as obsolete, leave the quotation unchanged, and not throw. Test in Task 5.
2. **Intercompany "accepted" must survive the rename.** The funnel detail's intercompany responses still show Accepted. Test in Task 1.
3. **A Sales Admin backfills a Draft quotation on a Funnel below 4a without approval rights.** The billing check must judge the chosen quotation as if it were Won, not reject it because it's a Draft. Test in Task 4.
4. **Two users press Mark as Won on two quotations of the same Funnel at once.** One succeeds; the other gets the "already Won" blocker message, not a raw unique-index error. Test in Task 4.
5. **Undo Won on a legacy Funnel that was already Closed Won before the Won.** The Funnel must stay Closed Won; only the quotation reverts. Test in Task 6.

---

### Task 1: Rename Accepted → Won (database, code, saved views, permission cleanup)

**Files:**
- Create: `apps/web/db/migrations/0122_quotation_won.sql` plus a journal entry in `db/migrations/meta/_journal.json`
- Modify:
  - `db/schema/quotations.ts:27-35,142-146` (enum value, index name `quotations_won_uq`);
  - `db/schema/pipeline.ts:59` (`quote_won`);
  - `lib/quotation-transitions.ts`, `lib/quotation-primary.ts`, `lib/payment-milestone-lifecycle.ts`, `lib/quotation-list-query.ts`, `lib/quotation-revision-policy.ts`;
  - `server/services/table-controls/relationships.ts:53`, `server/services/milestone-access.ts`, `server/services/milestone-status.ts`, `server/services/record-void-sales.ts`;
  - `app/(app)/payment-milestones/actions.ts`, `app/(app)/funnel/actions.ts`, `app/(app)/quotations/*`;
  - every quotation-status `"accepted"` in `db/seed-sample.ts` and the status badge;
  - `lib/permissions.ts:52-55,254-257,419-420` (remove `QUOTATION_RECORD_ACCEPTANCE`).
- Test: `tests/quotation-won-rename-db.test.ts` (new); update the existing tests that assert `"accepted"`.

- [ ] **Step 1: Write the failing DB test** `tests/quotation-won-rename-db.test.ts`. Use the same pattern as `tests/account-kind-migration-db.test.ts`: its own database, migrated to the latest version. Tests:
  - `it("renames quotation_status accepted to won and keeps the rows")`:
    - `select enum_range(null::quotation_status)::text` contains `won` and not `accepted`;
    - `pg_indexes` has `quotations_won_uq` and no `quotations_accepted_uq`;
    - `enum_range(null::stage_change_source)` contains `quote_won`;
    - `enum_range(null::intercompany_response)` still equals `{accepted,declined}`.
  - `it("rewrites saved views that filter on accepted")`:
    - insert a `saved_views` row before replaying the saved-view statement, with `filters = '[{"id":"status","value":["sent","accepted"]}]'`;
    - after the replay, `filters` equals `[{"id":"status","value":["sent","won"]}]`.
  - `it("drops quotation.record_acceptance from permissions and roles")`: no `permissions` row has that key.
- [ ] **Step 2: Run it and check it fails:** `pnpm --filter web exec vitest run --config vitest.db.config.ts tests/quotation-won-rename-db.test.ts` (use the DB config the `test:db` script uses). Expected: FAIL on `won`.
- [ ] **Step 3: Write `0122_quotation_won.sql`.** Statements, separated by `--> statement-breakpoint`:
  1. `ALTER TYPE quotation_status RENAME VALUE 'accepted' TO 'won'`
  2. `ALTER INDEX quotations_accepted_uq RENAME TO quotations_won_uq`
  3. `ALTER TYPE stage_change_source RENAME VALUE 'quote_accept' TO 'quote_won'`
  4. An `UPDATE saved_views SET filters = …` statement that walks `jsonb_array_elements(filters)`. Where `id = 'status'` and the list key is a quotation list, replace the `"accepted"` value with `"won"` in each value array. Run `select distinct list_key from saved_views` on the test DB first and match the quotation key exactly.
  5. `DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key='quotation.record_acceptance')`, then `DELETE FROM permissions WHERE key='quotation.record_acceptance'`.

  Partial-index predicates follow an enum rename automatically, so there's no need to recreate the index.
- [ ] **Step 4: Rename it in the code.**
  - Run `grep -rn "\"accepted\"\|'accepted'\|quote_accept\|RECORD_ACCEPTANCE" apps/web --include=*.ts --include=*.tsx | grep -v intercompany | grep -v deployment` and change every **quotation-status** hit to `won`.
  - Labels: "Accepted" → "Won" (badge green).
  - Keep `acceptedAt` / `accepted_at`; the column name doesn't change.
  - Leave `autoWinOnQuoteAccept` as it is.
- [ ] **Step 5: Run checks:** the step 1 test passes. `pnpm --filter web run typecheck && pnpm --filter web run lint` is clean. `pnpm run test:unit` passes after updating the expected strings.
  - Also add `it("still shows intercompany responses as Accepted")` to the existing intercompany unit tests if one renders labels. Otherwise, run `grep -n "accepted" app/(app)/funnel/[id]/funnel-detail-body.tsx` and confirm the lines are unchanged.
- [ ] **Step 6: Commit:** `feat(JIE-113): rename quotation status Accepted to Won`

### Task 2: Pure Won checks

**Files:**
- Create: `apps/web/lib/quotation-won.ts`
- Delete: `apps/web/lib/quotation-acceptance.ts`. Move `acceptanceDateError`, `backfillAcceptanceDate` and `classifyBackfill` into the new file, unchanged apart from `accepted`→`won`.
- Test: `apps/web/tests/quotation-won.test.ts` (rename from `quotation-acceptance.test.ts` and extend it)

**Interfaces (produced):**
```ts
export const WON_STARTABLE_STATUSES: readonly QuotationStatus[] // ["draft","approved","sent","expired"]
export type WonCheckCode = "deleted" | "status" | "pending_approval" | "funnel_closed" | "lapsed" | "no_proof"
  | "other_won" | "funnel_already_won" | "needs_approval" | "nature" | "project_code" | "account_code"
  | "stage_fields" | "relink" | "billing_mismatch" | "seed_milestone" | "replace_pending" | "date"
export type WonCheck = { code: WonCheckCode; level: "blocker" | "warning" | "info"; message: string }
export type WonCheckInput = {
  status: QuotationStatus; deleted: boolean; manageAny: boolean
  quoteDate: string | null; validUntil: string | null; today: string; acceptedOn: string
  hasProof: boolean; noProofReason: string | null
  funnelStatus: "open" | "won" | "lost" | "on_hold"
  otherWonQuoteNumber: string | null
  needsApproval: boolean              // below 4a and actor can't move directly
  missingNature: boolean; missingProjectCode: boolean; missingAccountCode: boolean
  missingStageFields: string[]        // labels
  milestones: { count: number; relinkable: number; totalMatches: boolean }
  pendingRequestStageName: string | null
}
export function canSeeMarkAsWon(status: QuotationStatus, funnelStatus: string, manageAny: boolean, lapsed: boolean): boolean
export function evaluateWonChecks(input: WonCheckInput): WonCheck[]
export function hasWonBlocker(checks: WonCheck[]): boolean
```

- [ ] **Step 1: Write the failing tests** in `tests/quotation-won.test.ts`. Use a `base()` fixture: sent, today `2026-12-03`, valid until `2026-12-31`, proof attached, funnel open, nothing missing, milestones `{count:1,relinkable:0,totalMatches:true}`. Then:
  - `it("has no checks for a clean sent quotation")` → `[]`
  - `it("blocks a salesperson past Valid Until")`:
    - `{ validUntil: "2026-11-30" }` → `{code:"lapsed", level:"blocker"}`, with the message from `lapsedQuotationBlocker(..., "won")`;
    - the same input with `manageAny:true` → `level:"warning"`, message containing "lapsed on 2026-11-30".
  - `it("requires Proof of Purchase unless Sales Admin gives a reason")`:
    - `hasProof:false` → blocker `no_proof`;
    - `manageAny:true, noProofReason:null` → blocker;
    - `manageAny:true, noProofReason:"Verbal PO, email lost"` → no `no_proof` check.
  - `it("blocks a second Won quotation and points to a new Funnel")`: `otherWonQuoteNumber:"QM-12"` → blocker message containing "QM-12 is already Won for this Funnel" and "new Funnel".
  - `it("blocks Lost and On Hold funnels")`: `funnel_closed` blocker "Reopen the Funnel first".
  - `it("only lets Sales Admin start from Draft, Approved or Expired")`: `status:"draft"` + `manageAny:false` → `status` blocker; with `manageAny:true` → no blocker. `pending_approval` → blocker "Decide or recall the approval first".
  - `it("warns when manager approval is needed")`: `needsApproval:true` → warning `needs_approval`.
  - `it("lists missing Closed Won entry requirements")`:
    - `missingAccountCode` → blocker "Ask Sales Admin to assign the Account Code";
    - `missingStageFields:["Vision"]` → blocker containing "Vision";
    - `missingNature` / `missingProjectCode` → **info** (they're filled inline; the action re-checks).
  - `it("blocks a mismatched billing schedule and notes relink and seeding")`:
    - `{count:2,relinkable:2,totalMatches:false}` → blocker `billing_mismatch`;
    - `{count:2,relinkable:2,totalMatches:true}` → info `relink`;
    - `{count:0,…}` → info `seed_milestone`.
  - `it("notes an already Closed Won funnel and a pending request")` → info `funnel_already_won`; info `replace_pending` containing the stage name.
  - `it("rejects bad dates")` → blocker `date` using the `acceptanceDateError` messages.
  - `canSeeMarkAsWon`:
    - a salesperson sees it on sent and not lapsed;
    - Sales Admin sees it on draft, approved, sent and expired;
    - nobody sees it on won, rejected or void, or when `funnelStatus` is lost or on_hold.
- [ ] **Step 2: Run them and check they fail:** `pnpm --filter web exec vitest run tests/quotation-won.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `lib/quotation-won.ts`.** Return checks in display order: blockers first, then warnings, then info.
- [ ] **Step 4: Check they pass:** the same command passes, and `pnpm --filter web run typecheck` is clean after fixing the old imports.
- [ ] **Step 5: Commit:** `feat(JIE-113): pure Mark as Won checks`

### Task 3: Run a stage move inside a caller's transaction

**Files:**
- Modify:
  - `apps/web/server/services/stage.ts:243-590`;
  - `apps/web/server/services/billing-schedule.ts:317` (add an optional quotation override).
- Create: migration `0123_stage_request_won.sql` plus its journal entry; `db/schema/approvals.ts` (new columns).
- Test: `tests/stage-advance-in-tx-db.test.ts` (new)

**Interfaces (produced):**
```ts
// stage.ts
export type AdvanceInput = { funnelId: string; targetStageId: string; reason?: string; customFields?: Record<string,string>;
  skipPpvvc?: boolean; projectCodeChoice?: ProjectCodeChoice; billingSchedule?: BillingScheduleInput[];
  source?: "manual" | "quote_won"
  /** Judge the billing schedule against this quotation as if it were Won (Mark as Won below 4a). */
  wonQuotationId?: string
  /** Stored on the approval request; applied by decideApproval. */
  wonRequest?: WonRequestPayload }
export async function advanceStageInTx(tx: Tx, ctx: ServerContext, input: AdvanceInput): Promise<AdvanceOutcome & { outboxIds: string[] }>
export async function requestStageAdvance(ctx, input): Promise<AdvanceOutcome> // now a wrapper: runInTenant + advanceStageInTx + scheduleOutboxDrain
/** Same route decision advanceStageInTx makes; used by the Won preflight. */
export async function wouldNeedStageApproval(tx: Tx, ctx: ServerContext, funnel: { currentStageId: string; pipelineId: string }, targetStageId: string): Promise<boolean>
// approvals schema
wonQuotationId: uuid("won_quotation_id").references(() => quotations.id, { onDelete: "set null" })
wonPayload: jsonb("won_payload").$type<WonRequestPayload>()
export type WonRequestPayload = { acceptedOn: string; note: string; attachmentId: string | null; noProofReason: string | null; lapsed: boolean; validUntil: string | null; previousStatus: QuotationStatus }
// billing-schedule.ts
export async function assertBillingScheduleForFunnel(tx: Tx, funnelId: string, opts?: { quotationId?: string }): Promise<void>
```

- [ ] **Step 1: Write the failing DB tests:**
  - `it("advanceStageInTx rolls back with the caller's transaction")`: run it inside `runInTenant`, throw after it, and check the funnel stage is unchanged.
  - `it("stores the Won payload on the approval request when approval is needed")`: a salesperson moves 3 → Closed Won. The request row has `won_quotation_id` and `won_payload.acceptedOn`.
  - `it("checks the billing schedule against the given quotation even when it is a Draft")`: a draft quotation, a schedule equal to its net, and `wonQuotationId` set → no error. Without `wonQuotationId` → "Select a primary quotation…" / status error, as today.
- [ ] **Step 2: Run them and check they fail.**
- [ ] **Step 3: Implement.**
  - Move the body of the `runInTenant` callback into `advanceStageInTx` unchanged, but with these differences:
    - collect `outboxIds` locally;
    - pass `input.source ?? "manual"` to `applyStageMove`, whose `source` type becomes `"manual" | "approval" | "quote_won"`;
    - insert `wonQuotationId` / `wonPayload` in `createApprovalRequest` when they're given;
    - pass `{ quotationId: input.wonQuotationId }` to both `assertBillingScheduleForFunnel` calls.
  - `createApprovalRequest`'s existing-request reuse must update the Won columns when a pending request to the same stage exists.
  - In `assertBillingScheduleForFunnel`, when `opts.quotationId` is set, read that quotation instead of `primaryQuotationId` and skip the primary-eligible status check. The amount comparison stays the same.
  - Export `wouldNeedStageApproval`, built from the existing `requiresApprovalForTransition` + `resolveApprovalRoute` pair.
  - Write the migration: `ALTER TABLE stage_approval_requests ADD COLUMN won_quotation_id uuid REFERENCES quotations(id) ON DELETE SET NULL, ADD COLUMN won_payload jsonb`. Add a partial index on `won_quotation_id WHERE status='pending'`.
- [ ] **Step 4: Run the new tests and the existing stage DB tests** (`grep -l requestStageAdvance tests/*db*.ts`). All pass.
- [ ] **Step 5: Commit:** `refactor(JIE-113): run stage advance inside a caller transaction`

### Task 4: Mark as Won service

**Files:**
- Create: `apps/web/server/services/quotation-won.ts`, replacing `server/services/quotation-acceptance.ts`. Keep `makePrimary`, `relinkMilestones` and `switchToAcceptedPrimary`, renamed `switchToWonPrimary`.
- Test: `tests/quotation-won-db.test.ts` (new; fold in the cases from any existing acceptance DB tests)

**Interfaces:**
- Consumes:
  - `evaluateWonChecks`, `hasWonBlocker` and `WonCheck` (Task 2);
  - `advanceStageInTx`, `WonRequestPayload` and `assertBillingScheduleForFunnel(…, {quotationId})` (Task 3);
  - `assignFunnelProjectCode` and `assertCommitNature` (existing);
  - `milestonePresetRows` and `saveBillingSchedule` (existing) for the seeded 100% row.
- Produces:
```ts
export const QUOTATION_WON = "quotation.won"
export const QUOTATION_WON_UNDONE = "quotation.won_undone"
export type StoredFile = { fileName: string; contentType: string; byteSize: number; storageKey: string }
export type WonPreflight = {
  quotation: { id: string; quoteNumber: string; status: QuotationStatus; quoteDate: string | null; validUntil: string | null; net: string; currency: string }
  funnel: { id: string; name: string; stageName: string; status: string; projectCode: string | null; projectNatureCode: string | null; accountId: string }
  checks: WonCheck[]
  outcome: "move" | "approval" | "already_won"
  ask: { nature: boolean; projectCode: boolean }
  otherWon: { id: string; quoteNumber: string } | null
}
export async function getWonPreflight(tx: Tx, ctx: ServerContext, input: { quotationId: string; acceptedOn: string; hasProof: boolean; noProofReason: string | null }): Promise<WonPreflight>
export type MarkWonInput = { quotationId: string; acceptedOn: string; note: string; proof: StoredFile | null; noProofReason: string | null
  projectNatureCode?: string; projectCodeChoice?: ProjectCodeChoice; source: "manual" | "backfill"; batchId?: string }
export type MarkWonResult = { funnelId: string; quoteNumber: string; outcome: "moved" | "approval_requested" | "already_won"; approvalRequestId?: string; outboxIds: string[] }
export async function markQuotationWon(tx: Tx, ctx: ServerContext, input: MarkWonInput): Promise<MarkWonResult>
/** Applies the quotation side (status, Primary, relink/seed milestones, audit). Used by markQuotationWon and decideApproval. */
export async function applyQuotationWon(tx: Tx, ctx: ServerContext, quotationId: string, payload: WonRequestPayload, meta: { source: string; stageOutcome: MarkWonResult["outcome"]; batchId?: string }): Promise<void>
```

- [ ] **Step 1: Write the failing DB tests.** Use the fixtures from the existing quotation/stage DB tests: a tenant with stages 3, 4a and Closed Won, Project Nature configured, an account with a code, and a rep reporting to a manager.
  - `it("salesperson at 4a: quotation Won + Primary, Funnel Closed Won, one audit row")`: `status:"won"`, `funnel.status:"won"`, the stage history source is `quote_won`, and the audit `quotation.won` metadata has `stageOutcome:"moved"` and `attachmentId`.
  - `it("salesperson below 4a: creates a Won request and leaves the quotation unchanged")`: `outcome:"approval_requested"`, the quotation is still `sent`, and the attachment is stored on the quotation.
  - `it("fills Project Nature and generates the Project Code inline")`: the funnel lacks both; the input passes `projectNatureCode` and `{mode:"new"}` → the funnel has both and is Closed Won.
  - `it("refuses a mismatched billing schedule")`: throws the `billing_mismatch` message; nothing changes (status is still `sent`).
  - `it("seeds a 100% milestone when none exist")`: one milestone, amount equal to the quotation net, linked to the quotation.
  - `it("already Closed Won funnel: only the quotation changes")`: `outcome:"already_won"`; the stage is unchanged.
  - `it("Sales Admin backfills a Draft below 4a without stage approval rights")`, Review Focus 3: `outcome:"approval_requested"`, no error.
  - `it("second concurrent Mark as Won on the same Funnel gets the friendly blocker")`, Review Focus 4:
    - two separate connections, each in `runInTenant`;
    - the second throws a message containing "is already Won for this Funnel";
    - catch unique violation `23505` on `quotations_won_uq` and rethrow it as that message.
  - `it("salesperson without proof is refused")` and `it("Sales Admin without proof records noProofReason in the audit")`.
- [ ] **Step 2: Run them and check they fail.**
- [ ] **Step 3: Implement `markQuotationWon`.** Steps:
  1. Lock in the existing order: funnel then quotation.
  2. Apply the inline nature and code: set `projectNatureCode`, then `assignFunnelProjectCode` when it's missing.
  3. Build the `WonCheckInput` with the same loader `getWonPreflight` uses, and throw the first blocker message.
  4. Store the proof attachment.
  5. If the outcome is `already_won` or `move`: call `applyQuotationWon`, then (for `move`) `advanceStageInTx({ targetStageId: wonStage.id, source:"quote_won", projectCodeChoice: funnel.projectCode ? {mode:"existing", code: funnel.projectCode} : input.projectCodeChoice, skipPpvvc: false })`.
  6. If `approval`: call `advanceStageInTx({ …, wonQuotationId, wonRequest: payload })` only.

  `needsApproval` comes from `requiresApprovalForTransition` plus `resolveApprovalRoute`, the same pair `advanceStageInTx` uses. Use `wouldNeedStageApproval` (Task 3) for that; don't duplicate the routing.
- [ ] **Step 4: Run them and check they pass:** the new DB tests and `tests/funnel-products-primary-db.test.ts`.
- [ ] **Step 5: Commit:** `feat(JIE-113): Mark as Won service closes the Funnel in one transaction`

### Task 5: Won request approve / reject / cancel, plus the edit lock while pending

**Files:**
- Modify:
  - `apps/web/server/services/stage.ts:631-924` (`decideApproval`);
  - `apps/web/app/(app)/quotations/actions.ts` (`updateQuotation` and the status-change actions refuse while a pending Won request exists);
  - the approvals inbox row (`app/(app)/approvals/…`): show "Won: QM-x, accepted <date>" with the proof file link.
- Test: extend `tests/quotation-won-db.test.ts`

**Interfaces:**
- Consumes: `applyQuotationWon` (Task 4) and the `wonQuotationId` / `wonPayload` columns (Task 3).
- Produces: `export async function pendingWonRequestFor(tx: Tx, tenantId: string, quotationId: string): Promise<{ id: string } | null>` in `server/services/quotation-won.ts`.

- [ ] **Step 1: Write the failing tests:**
  - `it("manager approves a Won request: quotation Won and Funnel Closed Won together")`;
  - `it("manager rejects: nothing changes, proof file stays on the quotation")`;
  - `it("requester cancels: nothing changes")`;
  - `it("approving a stale Won request closes it as obsolete and leaves the quotation")`, Review Focus 1: the Funnel was moved to Lost after the request;
  - `it("a quotation with a pending Won request can't be edited or re-sent")`: `updateQuotation` returns an error containing "waiting for approval".
- [ ] **Step 2: Run them and check they fail.**
- [ ] **Step 3: Implement.** In `decideApproval`'s approve branch, after the `claimed` check and **before** `applyStageMove`:
  - if `req.wonQuotationId && req.wonPayload`, call `applyQuotationWon(tx, ctx, req.wonQuotationId, req.wonPayload, { source: "approval", stageOutcome: "moved" })`;
  - if the quotation is no longer in a startable status, resolve as obsolete with the note "The quotation changed after the request; request closed.".

  Pass `"quote_won"` as the `applyStageMove` source for Won requests.
- [ ] **Step 4: Run the tests and check they pass.**
- [ ] **Step 5: Commit:** `feat(JIE-113): approve or reject a Won request`

### Task 6: Undo Won

**Files:**
- Modify: `apps/web/server/services/quotation-won.ts`
- Test: extend `tests/quotation-won-db.test.ts`

**Interfaces (produced):** `export async function undoQuotationWon(tx: Tx, ctx: ServerContext, input: { quotationId: string; reason: string }): Promise<{ funnelId: string; status: QuotationStatus; funnelReopened: boolean }>`

- [ ] **Step 1: Write the failing tests:**
  - `it("restores the previous status and reopens the Funnel at 4a when this Won moved it")`: `status:"sent"`, still Primary, Funnel at 4a, and a stage history row with `reason` = the undo reason;
  - `it("leaves a legacy Closed Won funnel closed")`, Review Focus 5: the audit `quotation.won` has `stageOutcome:"already_won"` → the Funnel stays Won;
  - `it("clears Primary when the restored status is Draft or Expired")`;
  - `it("is blocked when a Project is linked")`: a `projects` row with `quotation_id = q.id` or (`funnel_id = q.funnelId`, not deleted) → "Archive or unlink the Project first";
  - `it("is blocked when a milestone is invoiced")`: the existing message.
- [ ] **Step 2: Run them and check they fail.**
- [ ] **Step 3: Implement.** Start from `undoQuotationAcceptance`. Read `previousStatus` and `stageOutcome` from the latest `quotation.won` audit row; fall back to the legacy `quotation.acceptance_recorded` `before.status`, then `"sent"`. When `stageOutcome === "moved"` and the Funnel is still WON, call `advanceStageInTx` to the `4a` stage with `reason`. Won → 4a is a direct rollback, so no approval is needed.
- [ ] **Step 4: Run the tests and check they pass.**
- [ ] **Step 5: Commit:** `feat(JIE-113): Undo Won restores both records`

### Task 7: Server actions and the Mark as Won dialog

**Files:**
- Create:
  - `apps/web/app/(app)/quotations/won-actions.ts`, replacing `acceptance-actions.ts`. Keep the backfill actions and route them through `markQuotationWon` with `source:"backfill"` and `noProofReason` = the batch note.
  - `apps/web/app/(app)/quotations/mark-won-dialog.tsx`, replacing `record-acceptance-dialog.tsx`.
- Modify:
  - `app/(app)/quotations/quotation-form.tsx:38,105,148-164,238,261-264,553-590,1391-1394`: remove the Accept button and `acceptQuotation` usage; add `showMarkWon` from `canSeeMarkAsWon` and a "Won — waiting for approval" badge;
  - `app/(app)/quotations/[id]/page.tsx:76-82`: pass `canMarkWon`, `manageAny`, `canUndoWon` and `pendingWonRequest`;
  - `app/(app)/quotations/actions.ts:1873-1960`: delete `acceptQuotation`.
- Test: `tests/quotation-won-actions.test.ts` (mocked `withTenant`, same style as `tests/quotation-approval-actions.test.ts`)

**Interfaces (produced):**
```ts
export async function getWonPreflightAction(input: { quotationId: string; acceptedOn: string; hasProof: boolean; noProofReason: string | null }): Promise<ActionResult<WonPreflight>>
export async function markQuotationWonAction(formData: FormData): Promise<ActionResult<{ outcome: MarkWonResult["outcome"]; funnelId: string }>>
// form fields: quotationId, acceptedOn, note, file?, noProofReason?, projectNatureCode?, projectCodeMode? ("new"|"existing"), projectCode?
export async function undoQuotationWonAction(quotationId: string, reason: string): Promise<ActionResult<{ status: string; funnelReopened: boolean }>>
```
Permissions:
- Mark as Won: `quotation.accept`. The manage-any powers are checked inside, through `ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY)`.
- Undo: `quotation.acceptance_undo`.

- [ ] **Step 1: Write the failing action tests:**
  - `markQuotationWonAction` rejects a file over `MAX_ATTACHMENT_BYTES` **before** storage is called;
  - it calls `scheduleOutboxDrain` with the returned `outboxIds`;
  - it revalidates `/quotations/<id>`, `/funnel/<funnelId>` and `/payment-milestones`;
  - `getWonPreflightAction` writes nothing (the mock `tx.update` is never called).
- [ ] **Step 2: Run them and check they fail.**
- [ ] **Step 3: Implement the actions,** then the dialog. The dialog:
  - calls `getWonPreflightAction` on open and whenever date, file or no-proof changes (debounced 300 ms);
  - shows the checks with the existing `StatusCallout` (blocker = destructive, warning = amber, info = neutral);
  - shows the date, file, "No Proof of Purchase available" checkbox plus reason (manage-any only), the note, and Project Nature and Project Code. For Project Code, reuse `components/project-code-picker.tsx`. Show those last two only when `ask.nature` / `ask.projectCode` is true;
  - shows the "This will:" list built from `outcome`;
  - disables the submit while `hasWonBlocker(checks)`;
  - fix buttons:
    - `lapsed` → the existing revision action;
    - `other_won` → `CloneFunnelDialog` with `sourceFunnelId`, plus an "Undo Won on QM-x" link to `/quotations/<otherWon.id>` for manage-any users;
    - `billing_mismatch` → link `/funnel/<id>?tab=milestones`;
    - `stage_fields` → link `/funnel/<id>`;
    - `account_code` → `/accounts/<accountId>` for manage-any users.

  Success toast: "QM-x is Won · Funnel moved to Closed Won" (or "… · waiting for <manager> to approve"), with actions "Create Project" (`/projects/new?funnelId=<id>&quotationId=<id>`; check that route's query params in `project-create-form.tsx`) and "View Funnel".
- [ ] **Step 4: Check it passes:** the action tests pass, typecheck and lint are clean, and `pnpm --filter web run build` passes.
- [ ] **Step 5: Check it in the browser** (use the `run` skill against the local test DB). Walk through:
  1. a salesperson on a sent quotation at 4a → Closed Won;
  2. a salesperson below 4a → the pending badge; approve as the manager;
  3. a Sales Admin draft with no proof and a reason;
  4. a mismatched schedule → the blocker and the Adjust milestones link.

  Take screenshots into `/tmp/claude-1000/p1/`.
- [ ] **Step 6: Commit:** `feat(JIE-113): Mark as Won dialog with up-front checks`

### Task 8: Closed Won from the Funnel stage path opens Mark as Won

**Files:**
- Modify: `apps/web/app/(app)/funnel/stage-advance-dialog.tsx:170-260`; `app/(app)/funnel/[id]/page.tsx` (pass the primary quotation id, status and quote number)
- Test: `tests/stage-advance-won-routing.test.ts` (pure helper)

**Interfaces (produced):** `export function closedWonRoute(input: { targetKind: string; primaryQuotationStatus: QuotationStatus | null; hasQuotations: boolean }): "mark_won" | "stage_move" | "already_won"` in `lib/quotation-won.ts`

- [ ] **Step 1: Write the failing tests:**
  - `closedWonRoute({targetKind:"WON", primaryQuotationStatus:"sent", hasQuotations:true})` → `"mark_won"`;
  - `primaryQuotationStatus:"won"` → `"already_won"`, so the plain stage move is allowed;
  - `hasQuotations:false` → `"stage_move"`;
  - `targetKind:"LOST"` → `"stage_move"`.
- [ ] **Step 2: Run them and check they fail.**
- [ ] **Step 3: Implement the helper.** In the stage dialog, when the route is `"mark_won"`, render `MarkWonDialog` for the primary quotation instead of the stage form. Also enforce this on the server in `advanceStageAction`: refuse a `manual` WON move when the funnel has a non-Won primary quotation, with "Use Mark as Won on QM-x to close this Funnel.".
- [ ] **Step 4: Check they pass,** plus `tests/*stage*` unit and DB tests.
- [ ] **Step 5: Commit:** `feat(JIE-113): route Closed Won through Mark as Won when a quotation exists`

### Task 9: API, docs, release notes and full verification

**Files:**
- Modify:
  - `/api/v1` quotation docs: `docs/gitbook-reference/stages-and-statuses.md`, `documents-and-actions.md` and `permissions-and-approvals.md` (Accepted → Won; Record customer acceptance removed; Mark as Won and Undo Won);
  - `docs/gitbook-changelog/` (new entry, API change: `status` value `accepted` → `won`).
- Create: `docs/operations/2026-12-03-jie-113-release-notes.md`. It lists the production query for Won quotations on Funnels not yet Closed Won, for Sales Admin to finish, and the team notice text.

- [ ] **Step 1: Write the docs and release notes.** Run the read-only production query and paste its result into the notes:
  ```sql
  select q.quote_number, f.name, s.name stage from quotations q join funnels f on f.id=q.funnel_id join pipeline_stages s on s.id=f.current_stage_id where q.status='accepted' and q.deleted_at is null and s.kind<>'WON';
  ```
- [ ] **Step 2: Run the full check:**
  - `pnpm run check` → all pass;
  - recreate `crm-p1-test-db`, migrate from zero through `0123`, then `pnpm run test:db` (alone) → all pass;
  - `pnpm --filter web run build` → OK.

  Record the counts in the ledger.
- [ ] **Step 3: Commit:** `docs(JIE-113): Won rename, Mark as Won guide and release notes`. **Do not push.**
