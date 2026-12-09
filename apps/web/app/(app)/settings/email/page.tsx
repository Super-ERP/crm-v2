import { Forbidden } from "@/components/forbidden"
import { getServerContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { getEmailSettingsData } from "./actions"
import { EmailSettingsClient } from "./email-client"

export default async function EmailSettingsPage() {
  const ctx = await getServerContext()
  if (!ctx || !ctx.can(PERMISSIONS.TENANT_SETTINGS)) {
    return (
      <Forbidden description="Only administrators with tenant settings permission can view outbound email configuration and send test emails." />
    )
  }

  const data = await getEmailSettingsData()
  return <EmailSettingsClient data={data} />
}
