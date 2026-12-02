import "server-only"

/**
 * Shared paging and count helpers for per-entity API readers.
 */

export type PagingOpts = { limit: number; offset: number }
export type ReadResult<T> = { rows: T[]; total: number }

export const countOf = (rows: { count: number }[]): number => rows[0]?.count ?? 0
