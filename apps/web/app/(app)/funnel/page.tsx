import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import {
  listAccountOptions,
  listMembers,
  listFunnelsWithStages,
  listCustomFunnelFields,
  listCurrencies,
} from "@/lib/lookups"
import { SiteHeader } from "@/components/site-header"
import { PageBody } from "@/components/page-header"
import { listFunnelPage, listFunnelFilterOptions, listPersonsWithAccount } from "./actions"
import { FunnelViews } from "./funnel-views"
import { OpportunityForm } from "./opportunity-form"

export default async function OpportunitiesPage() {
  const ctx = await requireContext()
  const [
    initialPage,
    filterOptions,
    accounts,
    persons,
    members,
    pipelines,
    customFunnelFields,
    currencies,
  ] = await Promise.all([
    listFunnelPage({ pageIndex: 0, pageSize: 25, search: "", sorting: [], filters: [] }),
    listFunnelFilterOptions(),
    listAccountOptions(),
    listPersonsWithAccount(),
    listMembers(),
    listFunnelsWithStages(),
    listCustomFunnelFields(),
    listCurrencies(),
  ])

  const canCreate = ctx.can(PERMISSIONS.OPPORTUNITY_CREATE)
  const canAdvance = ctx.can(PERMISSIONS.STAGE_ADVANCE)

  const newButton = canCreate ? (
    <OpportunityForm
      key="new-funnel"
      accounts={accounts}
      persons={persons}
      members={members}
      pipelines={pipelines}
      currencies={currencies}
    />
  ) : undefined

  return (
    <>
      <SiteHeader title="Funnel" />
      <PageBody>
        <FunnelViews initialPage={initialPage} filterOptions={filterOptions} pipelines={pipelines} canAdvance={canAdvance} customFieldDefs={customFunnelFields} memberId={ctx.memberId} newButton={newButton} />
      </PageBody>
    </>
  )
}
