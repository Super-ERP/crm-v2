import type { ReactNode } from "react"
import { Building2Icon, TargetIcon } from "lucide-react"
import { OBJECT_TILES } from "@/components/object-tile"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

export function LeadConversionSection({ kind, description, children }: {
  kind: "account" | "opportunity"
  description?: ReactNode
  children: ReactNode
}) {
  const Icon = kind === "account" ? Building2Icon : TargetIcon
  return <Card>
    <CardHeader className="flex flex-row items-center gap-2.5 space-y-0">
      <div className={`flex size-8 shrink-0 items-center justify-center rounded-md text-white ${OBJECT_TILES[kind].color}`}>
        <Icon className="size-4" aria-hidden="true" />
      </div>
      <div className="grid gap-0.5">
        <CardTitle className="text-base"><h2>{kind === "account" ? "Account" : "Opportunity & Funnel"}</h2></CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </div>
    </CardHeader>
    <CardContent className="grid gap-4">{children}</CardContent>
  </Card>
}
