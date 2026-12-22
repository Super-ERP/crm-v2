import { redirect } from "next/navigation"

import { PageBody } from "@/components/page-header"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { getServerContext } from "@/lib/server-context"
import { SettingsNav } from "./settings-nav"

/**
 * Chrome shared by every settings section: the grouped sub-nav beside the
 * active section's content. Global top bar lives in app/(app)/layout.tsx.
 */
export default async function SettingsLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const ctx = await getServerContext()
  if (!ctx) redirect("/sign-in")
  const modules = await getEntitledModuleMap()

  return (
    <PageBody>
      <div className="flex flex-col gap-6 lg:flex-row lg:gap-8">
        <SettingsNav
          permissions={[...ctx.permissions]}
          isSuperadmin={ctx.isSuperadmin}
          modules={modules}
        />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </PageBody>
  )
}
