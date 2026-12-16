/** Records the viewer can open, as serialisable keys a server page can pass to client components. */
export type LinkKind = "account" | "person" | "lead" | "opportunity" | "funnel" | "quotation" | "project" | "product" | "projectCode"
export type LinkRequest = Partial<Record<LinkKind, readonly (string | null | undefined)[]>>
export type LinkAccess = readonly string[]

export const recordLinkKey = (kind: LinkKind, id: string) => `${kind}:${id}`

export function canOpenRecord(access: LinkAccess | undefined, kind: LinkKind, id: string | null | undefined): boolean {
  return !!id && !!access?.includes(recordLinkKey(kind, id))
}
