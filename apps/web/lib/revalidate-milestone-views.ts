import "server-only"
import { revalidatePath } from "next/cache"

/** A milestone is one record shared by quotation, Funnel and detail views. */
export function revalidateMilestoneViews() {
  for (const path of ['/payment-milestones','/quotations','/funnel']) revalidatePath(path,'layout')
}
