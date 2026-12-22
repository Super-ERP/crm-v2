export type QuotationStepState = "done" | "current" | "upcoming" | "rejected"

export type QuotationStep = {
  id: "draft" | "approval" | "approved" | "won"
  label: string
  state: QuotationStepState
}

/**
 * Maps a quotation's lifecycle status onto the 4 visual progress stages shown
 * on the detail page header rail.
 */
export function buildQuotationSteps(input: {
  status: string
  bomOutdated?: boolean
  pendingWonRequest?: boolean
}): QuotationStep[] {
  const status = input.status.toLowerCase()
  const states: [QuotationStepState, QuotationStepState, QuotationStepState, QuotationStepState] =
    status === "pending_approval"
      ? ["done", "current", "upcoming", "upcoming"]
      : status === "approved" || status === "sent"
        ? input.pendingWonRequest
          ? ["done", "done", "done", "current"]
          : ["done", "done", "current", "upcoming"]
        : status === "won"
          ? ["done", "done", "done", "done"]
          : status === "rejected"
            ? ["done", "done", "rejected", "upcoming"]
            : status === "expired"
              ? ["done", "done", "current", "upcoming"]
              : ["current", "upcoming", "upcoming", "upcoming"]

  return [
    { id: "draft", label: "Draft", state: states[0] },
    { id: "approval", label: "Approval", state: states[1] },
    { id: "approved", label: "Approved", state: states[2] },
    { id: "won", label: "Won", state: states[3] },
  ]
}
