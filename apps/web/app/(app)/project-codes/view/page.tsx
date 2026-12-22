import { notFound } from "next/navigation"
import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { getProjectCodeDetail } from "../actions"
import { ProjectCodeDetailBody } from "./project-code-detail-body"

export default async function ProjectCodePage({ searchParams }: { searchParams: Promise<{ code?: string; tab?: string }> }) {
  const sp = await searchParams
  if (typeof sp.code !== "string") notFound()
  const detail = await getProjectCodeDetail(sp.code)
  if (!detail) notFound()
  return (
    <PageBody>
      <RecordPageHeader
        breadcrumbs={[{ label: "Project Codes", href: "/project-codes" }, { label: detail.code }]}
        title={detail.code}
      />
      <ProjectCodeDetailBody key={detail.code} initialDetail={detail} initialTab={sp.tab} />
    </PageBody>
  )
}
