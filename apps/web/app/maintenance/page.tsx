import Link from "next/link"
import { redirect } from "next/navigation"
import { WrenchIcon } from "lucide-react"

import { getDeploymentAccess } from "@/lib/deployment-control"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

export const dynamic = "force-dynamic"

export default async function MaintenancePage() {
  const access = await getDeploymentAccess()
  if (access.mode !== "maintenance") {
    redirect("/dashboard")
  }

  const message =
    access.maintenanceMessage ||
    "The CRM workspace is temporarily unavailable for scheduled maintenance. Please check back shortly."

  return (
    <div className="flex min-h-svh items-center justify-center bg-muted/30 p-6">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="mx-auto mb-2 flex size-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <WrenchIcon className="size-5" />
          </div>
          <CardTitle className="text-xl">Maintenance mode</CardTitle>
          <CardDescription>Workspace temporarily paused</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-center">
          <p className="text-sm text-muted-foreground whitespace-pre-wrap">
            {message}
          </p>
          <div className="pt-2">
            <Link
              href="/sign-in"
              className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              Administrator sign-in
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
