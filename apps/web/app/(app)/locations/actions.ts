"use server"
import { runInTenant } from "@/db"
import { requireContext } from "@/lib/server-context"
import { locationOptions } from "@/server/services/locations"

export async function searchLocations(kind: 'country' | 'state' | 'city', country = '', state = '', search = '') {
  if (!['country','state','city'].includes(kind)) throw new Error('Invalid location type')
  const ctx = await requireContext()
  return runInTenant(ctx.tenantId, tx => locationOptions(tx,ctx.tenantId,kind,country,state,search))
}
