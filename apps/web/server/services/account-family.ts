import "server-only"
import { and, eq, isNull } from "drizzle-orm"
import type { Tx } from "@/db"
import { accounts } from "@/db/schema"

export type AccountFamilyMember = {
  id: string
  name: string
  code: string | null
  parentAccountId: string | null
  accountType: string | null
  isCustomer: boolean | null
  ownerMemberId: string | null
  registrationNumber: string | null
  currency: string
  phone: string | null
  billingAddress: unknown
  quotationTemplateCode: string | null
}

export type AccountFamily = {
  rootAccount: AccountFamilyMember
  subaccounts: AccountFamilyMember[]
  allAccounts: AccountFamilyMember[]
  allAccountIds: string[]
}

const FAMILY_SELECT = {
  id: accounts.id,
  name: accounts.name,
  code: accounts.code,
  parentAccountId: accounts.parentAccountId,
  accountType: accounts.accountType,
  isCustomer: accounts.isCustomer,
  ownerMemberId: accounts.ownerMemberId,
  registrationNumber: accounts.registrationNumber,
  currency: accounts.currency,
  phone: accounts.phone,
  billingAddress: accounts.billingAddress,
  quotationTemplateCode: accounts.quotationTemplateCode,
}

/**
 * Resolves the root parent account and all active subaccount descendants for
 * any account in the family. Safe against cycles via a visited set.
 */
export async function getAccountFamily(
  tx: Tx,
  tenantId: string,
  accountId: string
): Promise<AccountFamily | null> {
  const rawRows = await tx
    .select(FAMILY_SELECT)
    .from(accounts)
    .where(and(eq(accounts.tenantId, tenantId), isNull(accounts.deletedAt)))
  const rows = [...rawRows].sort((a, b) => a.name.localeCompare(b.name))

  const byId = new Map<string, AccountFamilyMember>()
  const childrenByParent = new Map<string, AccountFamilyMember[]>()
  for (const row of rows) {
    byId.set(row.id, row)
    if (row.parentAccountId) {
      const list = childrenByParent.get(row.parentAccountId)
      if (list) list.push(row)
      else childrenByParent.set(row.parentAccountId, [row])
    }
  }

  let cursor = byId.get(accountId)
  if (!cursor) return null

  const seenUp = new Set<string>([cursor.id])
  while (cursor.parentAccountId) {
    const parent = byId.get(cursor.parentAccountId)
    if (!parent || seenUp.has(parent.id)) break
    seenUp.add(parent.id)
    cursor = parent
  }

  const rootAccount = cursor
  const subaccounts: AccountFamilyMember[] = []
  const seenDown = new Set<string>([rootAccount.id])
  const queue = [...(childrenByParent.get(rootAccount.id) ?? [])]
  while (queue.length > 0) {
    const next = queue.shift()!
    if (seenDown.has(next.id)) continue
    seenDown.add(next.id)
    subaccounts.push(next)
    for (const child of childrenByParent.get(next.id) ?? []) {
      if (!seenDown.has(child.id)) queue.push(child)
    }
  }

  const allAccounts = [rootAccount, ...subaccounts]
  return {
    rootAccount,
    subaccounts,
    allAccounts,
    allAccountIds: allAccounts.map((a) => a.id),
  }
}

export function isAccountInFamily(
  family: Pick<AccountFamily, "allAccountIds"> | null | undefined,
  candidateAccountId: string | null | undefined
): boolean {
  if (!family || !candidateAccountId) return false
  return family.allAccountIds.includes(candidateAccountId)
}
