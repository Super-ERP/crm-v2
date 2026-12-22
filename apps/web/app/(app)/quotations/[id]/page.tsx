import { notFound } from "next/navigation"
import { and, asc, isNull, eq, sql } from "drizzle-orm"
import { withTenant } from "@/lib/actions"
import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { milestonePhase } from "@/lib/payment-milestone-lifecycle"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { QuotationBillingSchedule } from "@/components/quotation-billing-schedule"
import { tenantSettings, paymentMilestones, funnels, pipelineStages, quotations } from "@/db/schema"
import { listTaxOptions, listProjectNatures, listProductOptions } from "@/lib/lookups"
import { PageBody } from "@/components/page-header"
import { listEntityAttachments } from "@/app/(app)/_shared/attachment-actions"
import { listOpportunityProducts } from "@/app/(app)/funnel/actions"
import {
  getQuotation,
  canApproveQuotation,
  canDirectlyApproveQuotation,
  getQuotationDocument,
  getProjectForQuotation,
  getQuotationFormMeta,
} from "../actions"
import { pageLinkAccess } from "@/server/services/record-link-access"
import { QuotationForm } from "../quotation-form"
import { pendingWonRequestFor } from "@/server/services/quotation-won"
import { getPendingReversalFor } from "@/server/services/reversal-requests"
import { canManageAllRecords } from "@/lib/access-scope"

async function getTaxInclusive(): Promise<boolean> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, ctx) => {
    const [s] = await tx
      .select({ taxInclusive: tenantSettings.taxInclusive })
      .from(tenantSettings)
      .where(eq(tenantSettings.organizationId, ctx.tenantId))
      .limit(1)
    return s?.taxInclusive ?? false
  })
}

export default async function QuotationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const detail = await getQuotation(id)
  if (!detail) notFound()

  const [
    taxOptions,
    taxInclusive,
    projectNatures,
    products,
    attachments,
    project,
    ctx,
    modules,
    formMeta,
    preview,
    canApprove,
    canDirectApprove,
  ] = await Promise.all([
    listTaxOptions(),
    getTaxInclusive(),
    listProjectNatures(),
    listProductOptions(),
    listEntityAttachments("quotation", id),
    getProjectForQuotation(id),
    requireContext(),
    getEntitledModuleMap(),
    getQuotationFormMeta(detail.quotation.funnelId, detail.quotation.billToAccountId, id),
    getQuotationDocument(id),
    canApproveQuotation(id),
    canDirectlyApproveQuotation(),
  ])

  const links = await pageLinkAccess({
    funnel: [detail.quotation.funnelId],
    account: [detail.accountId],
    opportunity: [detail.container?.id],
    person: [detail.quotation.attentionContactId],
    project: [project?.id],
    product: detail.lines.map((line) => line.productId),
  })

  const perms = {
    canUpdate: ctx.can(PERMISSIONS.QUOTATION_UPDATE),
    canApprove,
    canDirectApprove,
    canAccept: ctx.can(PERMISSIONS.QUOTATION_ACCEPT),
    canDelete: ctx.can(PERMISSIONS.QUOTATION_DELETE),
    canCreateProject:
      modules.projects && ctx.can(PERMISSIONS.PROJECT_CREATE),
    canCreateRevision: ctx.can(PERMISSIONS.QUOTATION_CREATE),
    canMarkWon: ctx.can(PERMISSIONS.QUOTATION_ACCEPT),
    canUndoWon: ctx.can(PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO),
    canManageAny: ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY),
  }

  const [funnelMeta, schedule] = await Promise.all([
    withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, tctx) => {
      const [funnel] = await tx
        .select({
          currency: funnels.currency,
          status: funnels.status,
          accountId: funnels.accountId,
          stageCode: pipelineStages.code,
          stageKind: pipelineStages.kind,
        })
        .from(funnels)
        .leftJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
        .where(
          and(
            eq(funnels.id, detail.quotation.funnelId),
            eq(funnels.tenantId, tctx.tenantId),
            isNull(funnels.deletedAt)
          )
        )
        .limit(1)
      const funnelQuotes = await tx
        .select({
          id: quotations.id,
          quoteNumber: quotations.quoteNumber,
          status: quotations.status,
          realisationKind: quotations.realisationKind,
          bomSupersededAt: quotations.bomSupersededAt,
        })
        .from(quotations)
        .where(
          and(
            eq(quotations.tenantId, tctx.tenantId),
            eq(quotations.funnelId, detail.quotation.funnelId),
            isNull(quotations.deletedAt)
          )
        )
        .orderBy(asc(quotations.createdAt))
      const newerQuote = detail.quotation.bomSupersededById
        ? funnelQuotes.find((q) => q.id === detail.quotation.bomSupersededById) ?? null
        : null
      const swapCandidates = funnelQuotes
        .filter((q) => q.id !== id && q.status === "approved" && q.bomSupersededAt === null)
        .map((q) => ({ id: q.id, quoteNumber: q.quoteNumber }))
      const pendingWon = await pendingWonRequestFor(tx, tctx.tenantId, id)
      const pendingUndoWon = await getPendingReversalFor(tx, tctx.tenantId, "undo_won", id)
      return {
        funnelCurrency: funnel?.currency ?? null,
        funnelStatus: funnel?.status ?? null,
        stageCode: funnel?.stageCode ?? null,
        stageKind: funnel?.stageKind ?? null,
        funnelAccountId: funnel?.accountId ?? null,
        funnelQuotes,
        swapCandidates,
        newerQuote: newerQuote ? { id: newerQuote.id, quoteNumber: newerQuote.quoteNumber } : null,
        pendingWonRequest: !!pendingWon,
        pendingWonRequestInfo: pendingWon
          ? {
              id: pendingWon.id,
              requesterMemberId: pendingWon.requesterMemberId,
              canApprove:
                tctx.isSuperadmin ||
                (tctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE) &&
                  tctx.memberId !== pendingWon.requesterMemberId),
              canCancel:
                tctx.isSuperadmin ||
                canManageAllRecords(tctx) ||
                tctx.memberId === pendingWon.requesterMemberId,
            }
          : null,
        pendingUndoWonRequest: pendingUndoWon
          ? { id: pendingUndoWon.id, reason: pendingUndoWon.reason }
          : null,
      }
    }),
    ctx.can(PERMISSIONS.PAYMENT_MILESTONE_VIEW)
      ? withTenant(PERMISSIONS.PAYMENT_MILESTONE_VIEW, (tx) =>
          tx
            .select()
            .from(paymentMilestones)
            .where(
              and(
                eq(paymentMilestones.funnelId, detail.quotation.funnelId),
                isNull(paymentMilestones.deletedAt)
              )
            )
            .orderBy(asc(paymentMilestones.sortOrder), asc(paymentMilestones.id))
        )
      : Promise.resolve(null),
  ])

  const [lockedMilestoneIds, funnelProducts] = await Promise.all([
    schedule?.length
      ? withTenant(PERMISSIONS.PAYMENT_MILESTONE_VIEW, async (tx, tctx) => {
          const locked = await tx.execute<{ id: string }>(
            sql`select m.id from payment_milestones m where m.funnel_id = ${detail.quotation.funnelId} and m.tenant_id = ${tctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))`
          )
          return locked.map((r) => r.id)
        })
      : Promise.resolve<string[]>([]),
    ctx.can(PERMISSIONS.OPPORTUNITY_VIEW)
      ? listOpportunityProducts(detail.quotation.funnelId)
      : Promise.resolve([]),
  ])
  const lockedMilestoneSet = new Set(lockedMilestoneIds)
  const lineIdSet = new Set(detail.lines.map((line) => line.id))

  const bomTotal =
    funnelProducts.length > 0
      ? (
          funnelProducts.reduce(
            (sum, p) => sum + Math.round(Number(p.totalPrice ?? 0) * 100),
            0
          ) / 100
        ).toFixed(2)
      : "0.00"

  return (
    <>
      <PageBody>
        <QuotationForm
          detail={detail}
          preview={preview}
          taxOptions={taxOptions}
          taxInclusive={taxInclusive}
          projectNatures={projectNatures}
          products={products}
          contacts={formMeta.contacts}
          initialBillToAccounts={formMeta.billToAccounts}
          initialAccountFamily={formMeta.accountFamily}
          bomItems={formMeta.bomItems}
          newerQuote={funnelMeta.newerQuote}
          project={
            project ? { id: project.id, projectCode: project.projectCode } : null
          }
          documents={attachments.map((a) => ({
            ...a,
            source: "Quotation",
            ownedHere: true,
          }))}
          billingScheduleCount={schedule?.length ?? 0}
          funnelCurrency={funnelMeta.funnelCurrency}
          funnelStatus={funnelMeta.funnelStatus}
          pendingWonRequest={funnelMeta.pendingWonRequest}
          pendingWonRequestInfo={funnelMeta.pendingWonRequestInfo}
          pendingUndoWonRequest={funnelMeta.pendingUndoWonRequest}
          billingSchedule={
            schedule ? (
              <QuotationBillingSchedule
                key="billing-schedule"
                funnelId={detail.quotation.funnelId}
                quotationId={id}
                currency={detail.quotation.currency}
                netValue={bomTotal}
                quotations={funnelMeta.funnelQuotes}
                lockedIds={lockedMilestoneIds}
                defaultAccountId={funnelMeta.funnelAccountId}
                fallbackAccountName={formMeta.accountFamily.find((m) => m.id === funnelMeta.funnelAccountId)?.name}
                products={funnelProducts.map((p) => ({
                  id: p.id,
                  productName: p.productName,
                  description: p.description,
                  accountId: p.accountId,
                  totalPrice: p.totalPrice,
                }))}
                accounts={formMeta.accountFamily.map((m) => ({
                  id: m.id,
                  name: m.name,
                  label: m.code ? `${m.name} (${m.code})` : m.name,
                }))}
                initial={schedule.map((row) => ({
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
                    stageCode: funnelMeta.stageCode,
                    stageKind: funnelMeta.stageKind,
                    funnelStatus: funnelMeta.funnelStatus,
                    quotationStatus: funnelMeta.funnelQuotes.find((q) => q.id === row.quotationId)?.status,
                  }),
                  quotationId: row.quotationId,
                  quotationLineItemId:
                    lockedMilestoneSet.has(row.id) ||
                    (row.quotationLineItemId && lineIdSet.has(row.quotationLineItemId))
                      ? row.quotationLineItemId
                      : null,
                  opportunityProductId: row.opportunityProductId,
                  accountId: row.accountId,
                  expectedInvoiceMonth: row.expectedInvoiceMonth ?? "",
                  expectedInvoiceYear: row.expectedInvoiceYear ?? 0,
                }))}
                lines={detail.lines}
                canManage={ctx.can(PERMISSIONS.PAYMENT_MILESTONE_MANAGE)}
              />
            ) : null
          }
          perms={perms}
          links={links}
          swapCandidates={funnelMeta.swapCandidates}
        />

      </PageBody>
    </>
  )
}
