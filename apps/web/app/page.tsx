import { redirect } from "next/navigation"
import { getServerContext, MaintenanceModeError } from "@/lib/server-context"

export default async function Home() {
  let ctx: Awaited<ReturnType<typeof getServerContext>>
  try {
    ctx = await getServerContext()
  } catch (error) {
    if (error instanceof MaintenanceModeError) {
      redirect("/maintenance")
    }
    throw error
  }
  if (!ctx) redirect("/sign-in")
  redirect("/dashboard")
}
