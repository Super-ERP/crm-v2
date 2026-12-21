
import { canEnterProjectCodes } from "@/lib/project-code-permissions"
import { isPaymentMilestoneEligible, milestonePhase } from "@/lib/payment-milestone-lifecycle"
import { isPrimaryEligibleStatus } from "@/lib/quotation-primary"
import { QuotationBillingSchedule } from "@/components/quotation-billing-schedule"
import { sql } from "drizzle-orm"
import { withTenant } from "@/lib/actions"
import Link from "next/link"
import { notFound } from "next/navigation"
import { FolderPlusIcon, ClockIcon, FileTextIcon, ChevronRightIcon } from "lucide-react"
import { StageBadge } from "../stage-badge"
import { StatusBadge } from "@/components/status-badge"
import { ProjectCodeLink } from "@/components/project-code-link"

import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { canManageAllRecords, ownsOrManages } from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import { CancelPendingStageButton } from "../cancel-pending-stage-button"
import { getEntitledModuleMap } from "@/lib/modules.server"
import {
  listAccountOptions,
  listFunnelsWithStages,
  listProductOptions,
  listProjectNatures,
  listCustomFunnelFields,
  listEntities,
  listCurrencies,
} from "@/lib/lookups"
import { PageBody } from "@/components/page-header"
import { StatusCallout } from "@/components/status-callout"
import { Button } from "@/components/ui/button"
import { listActivities, type ActivityRow } from "@/app/(app)/_shared/activity-actions"
import { listOpportunityDocuments } from "@/app/(app)/_shared/attachment-actions"
import {
  getOpportunity,
  listOpportunityProjects,
  listOpportunityProducts,
  listFunnelAccountFamily,
  listPersonsWithAccount,
} from "../actions"
import { listFunnelMilestones } from "@/app/(app)/payment-milestones/actions"
import { listFunnelApprovalHistory } from "@/app/(app)/approvals/actions"
import { buildStageGate } from "@/lib/stage-gate"
import { StageAdvanceDialog } from "../stage-advance-dialog"
import { isTerminalKind, selectableTargets } from "../stage-transitions"
import { listDealCosts } from "../cost-actions"
import { listContractYears } from "../contract-actions"
import { pageLinkAccess } from "@/server/services/record-link-access"
import { FunnelDetailBody } from "./funnel-detail-body"
import { CloneFunnelDialog } from "../clone-funnel-dialog"

export default async function OpportunityDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const detail = await getOpportunity(id)
  if (!detail) notFound()

  const { opportunity: opp, accountName, container, ownerName, personName, stage } = detail

  const [
    ctx,
    accounts,
    persons,
    pipelines,
    projectNatures,
    customFunnelFields,
    activity,
    documents,
    relatedProjects,
    relatedProducts,
    catalogProducts,
    productAccountFamily,
    dealCosts,
    contractYears,
    entities,
    currencies,
    milestones,
    approvalHistory,
    modules,
  ] = await Promise.all([
    requireContext(),
    listAccountOptions(),
    listPersonsWithAccount(),
    listFunnelsWithStages(),
    listProjectNatures(),
    listCustomFunnelFields(),
    listActivities("opportunity", id),
    listOpportunityDocuments(id),
    listOpportunityProjects(id),
    listOpportunityProducts(id),
    listProductOptions(),
    listFunnelAccountFamily(id),
    listDealCosts(id),
    listContractYears(id),
    listEntities(),
    listCurrencies(),
    listFunnelMilestones(id),
    listFunnelApprovalHistory(id),
    getEntitledModuleMap(),
  ])

  const activityWithApprovals: ActivityRow[] = [
    ...activity,
    ...approvalHistory.map((row): ActivityRow => ({
      id: `approval-${row.id}`,
      type: "system",
      subject: `Approval ${row.status}: ${row.fromStageName ?? "—"} → ${row.targetStageName}`,
      body: row.reason || null,
      outcome:
        row.status === "pending"
          ? "Pending approval"
          : `${row.status[0].toUpperCase()}${row.status.slice(1)} by ${row.approverName ?? "Unknown"}`,
      nextStep: row.decisionNote ? `Decision note: ${row.decisionNote}` : null,
      dueAt: null,
      memberName: row.requesterName,
      occurredAt: row.requestedAt,
      changes: null,
    })),
  ].sort(
    (a, b) =>
      new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime()
  )

  // Resolve the project-nature display name for the overview (falls back to the
  // raw code if the picklist entry was renamed/removed).
  const natureName = (code: string) =>
    projectNatures.find((p) => p.code === code)?.name ?? code
  const projectNatureName = opp.projectNatureCode
    ? natureName(opp.projectNatureCode)
    : null
  // The full set of natures this deal covers (display names).
  const projectNatureNames = (
    opp.projectNatures ?? (opp.projectNatureCode ? [opp.projectNatureCode] : [])
  ).map(natureName)

  // Funnel completeness — drives the per-stage entry-requirement gate. Presets
  // read real columns; custom fields read opp.customFields against the tenant's
  // custom field definitions.
  const dealScopeMode = (opp.dealScopeMode ?? "synced") as "synced" | "independent"
  const isZeroValueDeal =
    opp.amount != null &&
    Number(opp.amount) === 0 &&
    (!!opp.primaryQuotationId || dealScopeMode === "independent")
  const dealScopeTotal =
    relatedProducts.length > 0
      ? (
          relatedProducts.reduce(
            (sum, item) => sum + Math.round(Number(item.totalPrice ?? 0) * 100),
            0
          ) / 100
        ).toFixed(2)
      : null

  const gate = buildStageGate(
    {
      hasEstimate:
        (opp.estimatedAmount != null && Number(opp.estimatedAmount) > 0) ||
        isZeroValueDeal,
      hasCloseDate: !!opp.expectedCloseDate,
      hasContact: !!opp.primaryPersonId,
      hasNature: projectNatureNames.length > 0,
      hasQuote: !!opp.primaryQuotationId,
      hasVision: !!container?.vision?.trim(),
      hasPain: !!container?.pain?.trim(),
      hasOwnerContact: !!container?.ownerContactId,
      hasOwnerBudgetLimit:
        container?.ownerBudgetLimit != null && Number(container.ownerBudgetLimit) > 0,
      hasOppEstimatedBudget:
        container?.estimatedBudget != null && Number(container.estimatedBudget) > 0,
      hasOppEstimatedCloseDate: !!container?.estimatedCloseDate,
      hasValue: !!container?.value?.trim(),
      hasPowerSponsorContact: !!container?.powerSponsorContactId,
      hasPowerSponsorBudgetLimit:
        container?.powerSponsorBudgetLimit != null &&
        Number(container.powerSponsorBudgetLimit) > 0,
      hasControl: !!container?.control?.trim(),
      hasProcurementStage: !!opp.procurementStage?.trim(),
      hasNegotiationDone: !!opp.negotiationDone,
      hasNegotiationDate: !!opp.negotiationDate,
      hasExpectedInvoice:
        isZeroValueDeal ||
        (!!opp.expectedInvoiceMonth && !!opp.expectedInvoiceYear) ||
        milestones.some((m) => !!m.expectedInvoiceMonth && !!m.expectedInvoiceYear),
      hasProjectYear: opp.projectYear != null,
      hasAwardDate: !!opp.awardDate,
      hasPurchaseOrderNumber: !!opp.purchaseOrderNumber?.trim(),
      hasContract: !!opp.contract?.trim(),
    },
    (opp.customFields ?? {}) as Record<string, unknown>,
    customFunnelFields
  )

  // Stage-action state: Closed Lost is immutable; Closed Won can only be
  // reopened to an open stage; OPEN and KIV/PARKED stages use the same dialog.
  const selectable = selectableTargets(
    detail.funnelStagesList.map((s) => ({
      id: s.id,
      kind: s.kind,
      sortOrder: s.sortOrder,
    })),
    opp.currentStageId
  )
  const terminal = isTerminalKind(stage.kind) && selectable.length === 0
  const pendingApproval = detail.pendingApproval
  const pendingApprovalHref = pendingApproval
    ? `/approvals?tab=${pendingApproval.requesterMemberId === ctx.memberId ? "mine" : "incoming"}&kind=stage&id=${pendingApproval.id}`
    : "/approvals"
  const links = await pageLinkAccess({
    person: [container?.powerSponsorContactId, opp.primaryPersonId],
    product: relatedProducts.map((row) => row.productId),
    quotation: relatedProducts.map((row) => row.quotationId),
    account: [opp.accountId, ...relatedProducts.map((row) => row.accountId)],
  })

  // Per-affordance gates — mirrors the server-action permission checks so a
  // read-only role sees a clean detail view with no create/edit/advance CTAs.
  const canUpdate = ctx.can(PERMISSIONS.OPPORTUNITY_UPDATE)
  const canAdvance = ctx.can(PERMISSIONS.STAGE_ADVANCE)
  const canCreateQuote = ctx.can(PERMISSIONS.QUOTATION_CREATE)
  const canManageMilestones = ctx.can(PERMISSIONS.PAYMENT_MILESTONE_MANAGE)
  const acceptedQuotation = detail.quotations.find((q) => q.status === "won" && !q.deletedAt)
  const primaryQuotation = detail.quotations.find(
    (q) => q.id === opp.primaryQuotationId && !q.deletedAt
  ) ?? null
  const milestoneEligible = isPaymentMilestoneEligible({
    stageCode: stage.code,
    stageKind: stage.kind,
    funnelStatus: opp.status,
    quotationStatus: acceptedQuotation?.status,
  })
  const canManageDealScope = canUpdate || ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY)
  const canEditPrimaryPlan = Boolean(primaryQuotation && isPrimaryEligibleStatus(primaryQuotation.status))
  const milestoneSum = (
    milestones.reduce((sum, m) => sum + Math.round(Number(m.amount || 0) * 100), 0) / 100
  ).toFixed(2)
  const scheduleNetValue =
    dealScopeMode === "independent" && dealScopeTotal !== null
      ? dealScopeTotal
      : canEditPrimaryPlan
        ? (primaryQuotation?.netValue ?? "0.00")
        : (acceptedQuotation?.netValue ?? dealScopeTotal ?? primaryQuotation?.netValue ?? milestoneSum)
  const { lockedMilestoneIds, primaryLineIds } =
    ctx.can(PERMISSIONS.PAYMENT_MILESTONE_VIEW) && (milestones.length > 0 || primaryQuotation)
      ? await withTenant(PERMISSIONS.PAYMENT_MILESTONE_VIEW, async (tx, tctx) => {
          const [lockedRows, lineRows] = await Promise.all([
            milestones.length > 0
              ? tx.execute<{ id: string }>(
                  sql`select m.id from payment_milestones m where m.funnel_id = ${id} and m.tenant_id = ${tctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))`
                )
              : Promise.resolve([]),
            primaryQuotation && milestones.some((m) => !!m.quotationLineItemId)
              ? tx.execute<{ id: string }>(
                  sql`select id from quotation_line_items where quotation_id = ${primaryQuotation.id}`
                )
              : Promise.resolve([]),
          ])
          return {
            lockedMilestoneIds: lockedRows.map((r) => r.id),
            primaryLineIds: new Set(lineRows.map((r) => r.id)),
          }
        })
      : { lockedMilestoneIds: [], primaryLineIds: new Set<string>() }
  const lockedMilestoneSet = new Set(lockedMilestoneIds)
  const canManageFunnelSchedule = canManageMilestones && opp.status !== "lost"
  const inlineBillingSchedule =
    ctx.can(PERMISSIONS.PAYMENT_MILESTONE_VIEW) &&
    (dealScopeMode === "independent" || canEditPrimaryPlan || milestones.length > 0) ? (
      <QuotationBillingSchedule
        funnelId={id}
        quotationId={primaryQuotation?.id}
        currency={primaryQuotation?.currency ?? opp.currency}
        netValue={scheduleNetValue}
        dealScopeMode={dealScopeMode}
        hideSummary
        quotations={detail.quotations
          .filter((q) => !q.deletedAt)
          .map((q) => ({
            id: q.id,
            quoteNumber: q.quoteNumber,
            status: q.status,
            isPrimary: q.isPrimary,
            realisationKind: q.realisationKind,
          }))}
        lockedIds={lockedMilestoneIds}
        fallbackAccountName={accountName}
        defaultAccountId={opp.accountId}
        canOperate={canManageMilestones && milestoneEligible}
        planHref={
          !canManageFunnelSchedule && canManageMilestones && canEditPrimaryPlan && primaryQuotation
            ? `/quotations/${primaryQuotation.id}?tab=milestones`
            : undefined
        }
        products={relatedProducts.map((p) => ({
          id: p.id,
          productName: p.productName,
          description: p.description,
          accountId: p.accountId,
          totalPrice: p.totalPrice,
        }))}
        accounts={productAccountFamily.map((m) => ({
          id: m.id,
          name: m.name,
          label: m.code ? `${m.name} (${m.code})` : m.name,
        }))}
        initial={milestones.map((row) => ({
          id: row.id,
          title: row.title,
          amount: row.amount,
          description: row.description,
          dueDate: row.dueDate,
          invoiceNumber: row.invoiceNumber,
          invoiceDate: row.invoiceDate,
          status: row.status,
          phase: milestonePhase({
            status: row.status,
            stageCode: stage.code,
            stageKind: stage.kind,
            funnelStatus: opp.status,
            quotationStatus: detail.quotations.find((q) => q.id === row.quotationId)?.status,
          }),
          quotationId: row.quotationId,
          quotationLineItemId:
            lockedMilestoneSet.has(row.id) ||
            (row.quotationLineItemId && primaryLineIds.has(row.quotationLineItemId))
              ? row.quotationLineItemId
              : null,
          opportunityProductId: row.opportunityProductId,
          accountId: row.accountId,
          expectedInvoiceMonth: row.expectedInvoiceMonth ?? "",
          expectedInvoiceYear: row.expectedInvoiceYear ?? 0,
        }))}
        canManage={canManageFunnelSchedule}
      />
    ) : null
  const canCreateProject =
    modules.projects && ctx.can(PERMISSIONS.PROJECT_CREATE)

  const canCreateFunnel = ctx.can(PERMISSIONS.OPPORTUNITY_CREATE)
  const canCloneAnyOrForOwner =
    canManageAllRecords(ctx) || ctx.can(PERMISSIONS.FUNNEL_CREATE_FOR_OWNER)
  const manageableForClone =
    canCreateFunnel && !canCloneAnyOrForOwner && opp.ownerMemberId !== ctx.memberId
      ? await withTenant(PERMISSIONS.OPPORTUNITY_CREATE, (tx, tctx) => manageableMemberIds(tx, tctx))
      : null
  const canCloneFunnel =
    canCreateFunnel &&
    (canCloneAnyOrForOwner ||
      opp.ownerMemberId === ctx.memberId ||
      ownsOrManages(manageableForClone, opp.ownerMemberId))

  const workflowActions = (
        <div className="flex flex-wrap items-center gap-2" aria-label="Workflow actions">
            {canCloneFunnel ? (
              <CloneFunnelDialog sourceFunnelId={opp.id} sourceFunnelName={opp.name} />
            ) : null}
            {canCreateQuote ? (
              <Button
                variant="outline"
                nativeButton={false}
                render={
                  <Link href={`/quotations/new?funnelId=${opp.id}`} />
                }
              >
                <FileTextIcon />
                New quotation
              </Button>
            ) : null}
            {canCreateProject ? (
              <Button
                variant="outline"
                nativeButton={false}
                render={
                  <Link
                    href={`/projects/new?funnelId=${opp.id}&accountId=${opp.accountId}`}
                  />
                }
              >
                <FolderPlusIcon />
                Create project
              </Button>
            ) : null}
            {pendingApproval ? (
              <Button
                variant="outline"
                nativeButton={false}
                render={<Link href={pendingApprovalHref} />}
              >
                <ClockIcon />
                Awaiting approval
              </Button>
            ) : !canAdvance ? null : terminal ? null : selectable.length === 0 ? (
              <Button variant="outline" disabled>
                No further stages available
              </Button>
            ) : (
              <StageAdvanceDialog
                funnelId={opp.id}
                currentStageId={opp.currentStageId}
                stages={detail.funnelStagesList}
                gate={gate}
                customFieldDefs={customFunnelFields}
                customValues={(opp.customFields ?? {}) as Record<string, string>}
                opportunityId={container?.id}
                opportunityName={container?.name}
                ppvvc={container}
                canEditPpvvc={canUpdate}
                wonQuotation={
                  primaryQuotation
                    ? {
                        id: primaryQuotation.id,
                        quoteNumber: primaryQuotation.quoteNumber,
                        status: primaryQuotation.status,
                        validUntil: primaryQuotation.validUntil,
                        canMarkWon: ctx.can(PERMISSIONS.QUOTATION_ACCEPT),
                        manageAny: ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY),
                        canCreateRevision: ctx.can(PERMISSIONS.QUOTATION_CREATE),
                        canCreateProject: modules.projects && ctx.can(PERMISSIONS.PROJECT_CREATE),
                        projectNatures,
                      }
                    : null
                }
              />
            )}
        </div>
  )

  return (
    <>
      <PageBody>
        <div className="flex flex-col gap-3 border-b pb-4">
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Link href="/funnel" className="hover:text-foreground hover:underline">
              Funnel
            </Link>
            {container ? (
              <>
                <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />
                <Link href={`/opportunities/${container.id}`} className="truncate hover:text-foreground hover:underline">
                  {container.name}
                </Link>
              </>
            ) : null}
          </nav>

          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-semibold tracking-tight break-words">{opp.name}</h1>
                <StageBadge
                  name={stage.name}
                  kind={stage.kind}
                  probability={stage.probability}
                />
                {opp.status !== "open" ? <StatusBadge status={opp.status} /> : null}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {accountName ? (
                  <Link href={`/accounts/${opp.accountId}`} className="font-medium text-foreground/80 hover:underline">
                    {accountName}
                  </Link>
                ) : null}
                {opp.projectCode || detail.container?.projectCode ? (
                  <ProjectCodeLink code={opp.projectCode || detail.container?.projectCode} />
                ) : null}
                {ownerName ? <span>Owner: {ownerName}</span> : null}
              </div>
            </div>
            <div className="shrink-0">{workflowActions}</div>
          </div>
        </div>


        {pendingApproval ? (
          <StatusCallout tone="warning" className="flex flex-wrap items-center gap-2 p-3">
            <ClockIcon className="size-4 shrink-0 text-warning" />
            <span>
              Pending approval{" "}
              <span className="text-muted-foreground">→</span>{" "}
              <span className="font-medium">
                {pendingApproval.targetStageName}
              </span>
              . This Funnel can&apos;t advance until the request is decided.
            </span>
            <Link href={pendingApprovalHref} className="font-medium underline">
              View in Approvals
            </Link>
            {pendingApproval.requesterMemberId === ctx.memberId || canManageAllRecords(ctx) || ctx.isSuperadmin ? (
              <CancelPendingStageButton
                requestId={pendingApproval.id}
                targetStageName={pendingApproval.targetStageName}
              />
            ) : null}
          </StatusCallout>
        ) : null}

        <FunnelDetailBody
          workflowActions={workflowActions}
          links={links}
          crmProjectCode={detail.container?.projectCode}
          projectCode={opp.projectCode}
          crossDealProjectCode={opp.crossDealProjectCode}
          funnelId={opp.id}
          currentStageId={opp.currentStageId}
          stages={detail.funnelStagesList}
          interactive={canAdvance && !terminal && !pendingApproval}
          name={opp.name}
          accountId={opp.accountId}
          accountName={accountName}
          accountOptions={accounts}
          container={container}
          ownerName={ownerName}
          personId={opp.primaryPersonId}
          personName={personName}
          persons={persons}
          quotedAmount={opp.amount}
          estimatedAmount={opp.estimatedAmount}
          recognizedPercent={opp.recognizedPercent}
          currency={opp.currency}
          currencies={currencies}
          primaryQuotationId={opp.primaryQuotationId}
          quoteNumber={detail.quoteNumber}
          status={opp.status}
          projectNatureName={projectNatureName}
          projectNatureCodes={opp.projectNatures ?? (opp.projectNatureCode ? [opp.projectNatureCode] : [])}
          projectNatureCatalog={projectNatures}
          funnelName={pipelines.find((f) => f.id === opp.pipelineId)?.name ?? null}
          description={opp.description}
          projectYear={opp.projectYear}
          awardDate={opp.awardDate}
          purchaseOrderNumber={opp.purchaseOrderNumber}
          contract={opp.contract}
          isIntercompany={opp.isIntercompany}
          parties={detail.parties}
          partnerResponses={detail.partnerResponses}
          entityOptions={entities}
          expectedCloseDate={opp.expectedCloseDate}
          procurementStage={opp.procurementStage}
          negotiationDone={opp.negotiationDone}
          negotiationDate={opp.negotiationDate}
          expectedInvoiceMonth={opp.expectedInvoiceMonth}
          expectedInvoiceYear={opp.expectedInvoiceYear}
          createdAt={opp.createdAt}
          stageName={stage.name}
          stageKind={stage.kind}
          stageProbability={stage.probability}
          quotations={detail.quotations}
          projects={relatedProjects}
          products={relatedProducts}
          catalogProducts={catalogProducts}
          productAccountFamily={productAccountFamily.map((m) => ({
            id: m.id,
            name: m.name,
            label: m.code ? `${m.name} (${m.code})` : m.name,
          }))}
          primaryQuoteNet={
            detail.quotations.find(
              (q) => q.id === opp.primaryQuotationId && !q.deletedAt
            )?.netValue ?? null
          }
          costs={dealCosts}
          costRevenue={Number(opp.amount ?? opp.estimatedAmount ?? 0)}
          canManageCosts={canUpdate}
          canCreateQuote={canCreateQuote}
          canUpdateQuote={ctx.can(PERMISSIONS.QUOTATION_UPDATE)}
          canCreateProject={canCreateProject}
          canEdit={canUpdate}
          canManageDealScope={canManageDealScope}
          canEnterProjectCode={canEnterProjectCodes(ctx)}
          financeEnabled={modules.finance}
          projectsEnabled={modules.projects}
          contractYears={contractYears}
          projectNatureNames={projectNatureNames}
          gate={gate}
          customFieldDefs={customFunnelFields}
          customValues={(opp.customFields ?? {}) as Record<string, string>}
          activity={activityWithApprovals}
          documents={documents}
          milestones={milestones}
          billingSchedule={inlineBillingSchedule}
          canManageMilestones={canManageMilestones}
          milestoneValueCeiling={
            dealScopeMode === "independent" && dealScopeTotal !== null
              ? dealScopeTotal
              : (primaryQuotation?.netValue ?? opp.estimatedAmount ?? null)
          }
          milestoneEligible={milestoneEligible}
          dealScopeMode={dealScopeMode}
          canViewMilestones={ctx.can(PERMISSIONS.PAYMENT_MILESTONE_VIEW)}
        />
      </PageBody>
    </>
  )
}
