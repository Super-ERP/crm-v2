import createClient from "openapi-fetch"
import type { paths } from "./schema"

export type { paths }

/** Same-origin typed Hono OpenAPI client (Next.js rewrites / Caddy route `/api/v2/*`). */
export const apiV2 = createClient<paths>({
  baseUrl: "",
  credentials: "include",
})

export class ApiV2Error extends Error {
  readonly code: string
  readonly status: number
  readonly details?: unknown

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message)
    this.name = "ApiV2Error"
    this.code = code
    this.status = status
    this.details = details
  }
}

type ErrorEnvelope = {
  ok?: false
  error?: {
    code?: unknown
    message?: unknown
    details?: unknown
  }
}

type OkEnvelope = {
  ok: true
  data?: unknown
}

/**
 * Unwraps an `openapi-fetch` response matching `{ ok: true, data }` / `{ ok: false, error: { code, message } }`.
 * Throws {@link ApiV2Error} with the server's error message when the request fails.
 */
export function unwrapApiV2<T>(result: {
  data?: OkEnvelope | undefined
  error?: unknown
  response: Response
}): T {
  const status = result.response.status
  if (result.error !== undefined || !result.response.ok) {
    const err = result.error as ErrorEnvelope | string | undefined
    if (err && typeof err === "object" && err.error && typeof err.error === "object") {
      const code = typeof err.error.code === "string" && err.error.code ? err.error.code : "API_ERROR"
      const message =
        typeof err.error.message === "string" && err.error.message.trim()
          ? err.error.message
          : `Request failed (${status}).`
      throw new ApiV2Error(code, message, status, err.error.details)
    }
    if (typeof err === "string" && err.trim()) {
      throw new ApiV2Error("API_ERROR", err, status)
    }
    throw new ApiV2Error(
      "API_ERROR",
      result.response.statusText || `Request failed (${status}).`,
      status
    )
  }
  if (!result.data) {
    throw new ApiV2Error("EMPTY_RESPONSE", "Unexpected empty response from API.", status)
  }
  return result.data.data as T
}

export type CleanVoidEntityType = paths["/api/v2/voids/impact"]["post"]["requestBody"]["content"]["application/json"]["type"]

export const CLEAN_VOID_ENTITY_TYPES: readonly CleanVoidEntityType[] = [
  "lead",
  "account",
  "person",
  "product",
  "opportunity",
  "funnel",
  "quotation",
  "contract",
  "contract_year",
]

const CLEAN_VOID_ENTITY_TYPE_SET = new Set<string>(CLEAN_VOID_ENTITY_TYPES)

export function isCleanVoidEntityType(type: string): type is CleanVoidEntityType {
  return CLEAN_VOID_ENTITY_TYPE_SET.has(type)
}

export type MeResponse = paths["/api/v2/me"]["get"]["responses"]["200"]["content"]["application/json"]["data"]
export type VoidImpactInput = paths["/api/v2/voids/impact"]["post"]["requestBody"]["content"]["application/json"]
export type VoidRequestInput = paths["/api/v2/voids/request"]["post"]["requestBody"]["content"]["application/json"]
export type VoidDecideInput = paths["/api/v2/voids/{id}/decide"]["post"]["requestBody"]["content"]["application/json"]
export type ReversalRequestInput = paths["/api/v2/reversals/request"]["post"]["requestBody"]["content"]["application/json"]
export type ReversalDecideInput = paths["/api/v2/reversals/{id}/decide"]["post"]["requestBody"]["content"]["application/json"]
export type FunnelBomRowInput = NonNullable<paths["/api/v2/funnels/{id}/bom"]["put"]["requestBody"]>["content"]["application/json"]["rows"][number]
export type SwapWonInput = NonNullable<paths["/api/v2/quotations/{id}/swap-won"]["post"]["requestBody"]>["content"]["application/json"]
export type MilestoneStatusInput = NonNullable<paths["/api/v2/payment-milestones/{id}/status"]["patch"]["requestBody"]>["content"]["application/json"]
export type StageApprovalDecideInput = paths["/api/v2/approvals/stage/{id}/decide"]["post"]["requestBody"]["content"]["application/json"]
export type QuotationApprovalDecideInput = paths["/api/v2/approvals/quotation/{id}/decide"]["post"]["requestBody"]["content"]["application/json"]

export async function getMe(): Promise<MeResponse> {
  return unwrapApiV2<MeResponse>(await apiV2.GET("/api/v2/me"))
}

export async function previewVoidImpact<T = Record<string, unknown>>(target: VoidImpactInput): Promise<T> {
  return unwrapApiV2<T>(await apiV2.POST("/api/v2/voids/impact", { body: target }))
}

export async function requestVoid<T = Record<string, unknown>>(body: VoidRequestInput): Promise<T> {
  return unwrapApiV2<T>(await apiV2.POST("/api/v2/voids/request", { body }))
}

export async function decideVoid<T = Record<string, unknown>>(id: string, body: VoidDecideInput): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.POST("/api/v2/voids/{id}/decide", {
      params: { path: { id } },
      body,
    })
  )
}

export async function cancelVoid<T = Record<string, unknown>>(id: string, note?: string): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.POST("/api/v2/voids/{id}/cancel", {
      params: { path: { id } },
      body: note !== undefined ? { note } : undefined,
    })
  )
}

export async function requestReversal<T = Record<string, unknown>>(body: ReversalRequestInput): Promise<T> {
  return unwrapApiV2<T>(await apiV2.POST("/api/v2/reversals/request", { body }))
}

export async function decideReversal<T = Record<string, unknown>>(id: string, body: ReversalDecideInput): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.POST("/api/v2/reversals/{id}/decide", {
      params: { path: { id } },
      body,
    })
  )
}

export async function saveFunnelBom<T = unknown>(funnelId: string, rows: FunnelBomRowInput[]): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.PUT("/api/v2/funnels/{id}/bom", {
      params: { path: { id: funnelId } },
      body: { rows },
    })
  )
}

export async function undoWonPreflight<T = unknown>(quotationId: string): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.POST("/api/v2/quotations/{id}/undo-won-preflight", {
      params: { path: { id: quotationId } },
    })
  )
}

export async function undoWon<T = unknown>(quotationId: string, reason: string): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.POST("/api/v2/quotations/{id}/undo-won", {
      params: { path: { id: quotationId } },
      body: { reason },
    })
  )
}

export async function swapWon<T = unknown>(quotationId: string, body: SwapWonInput): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.POST("/api/v2/quotations/{id}/swap-won", {
      params: { path: { id: quotationId } },
      body,
    })
  )
}

export async function updateMilestoneStatus<T = unknown>(milestoneId: string, body: MilestoneStatusInput): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.PATCH("/api/v2/payment-milestones/{id}/status", {
      params: { path: { id: milestoneId } },
      body,
    })
  )
}

export async function revertMilestoneInvoiced<T = unknown>(milestoneId: string, reason: string): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.POST("/api/v2/payment-milestones/{id}/revert-invoiced", {
      params: { path: { id: milestoneId } },
      body: { reason },
    })
  )
}

export async function decideStageApproval<T = Record<string, unknown>>(id: string, body: StageApprovalDecideInput): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.POST("/api/v2/approvals/stage/{id}/decide", {
      params: { path: { id } },
      body,
    })
  )
}

export async function decideQuotationApproval<T = Record<string, unknown>>(id: string, body: QuotationApprovalDecideInput): Promise<T> {
  return unwrapApiV2<T>(
    await apiV2.POST("/api/v2/approvals/quotation/{id}/decide", {
      params: { path: { id } },
      body,
    })
  )
}
