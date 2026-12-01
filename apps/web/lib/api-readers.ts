import "server-only"

/**
 * Shared read layer for the six list/detail CRM resources. Each `<entity>List`
 * / `<entity>Get` pair is the exact Drizzle query body that used to live inline
 * inside the corresponding UI server action's `withTenant(...)` callback — moved
 * here so the server action AND (later) the REST API route handler call the
 * SAME implementation. Behavior-preserving: callers control paging via
 * `{ limit, offset }`; the UI actions pass their historical defaults (see each
 * actions.ts) so their return shape/values are unchanged.
 */

export type { PagingOpts, ReadResult } from "./api-readers/shared"
export * from "./api-readers/leads"
export * from "./api-readers/accounts"
export * from "./api-readers/persons"
export * from "./api-readers/opportunities"
export * from "./api-readers/funnels"
export * from "./api-readers/quotations"
export * from "./api-readers/registry"
