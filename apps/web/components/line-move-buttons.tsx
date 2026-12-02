"use client"

import { ChevronDown, ChevronUp } from "lucide-react"
import { Button } from "@/components/ui/button"

/** Move a quotation line up or down (JIE-112). Order is saved by position. */
export function LineMoveButtons({ index, count, onMove, disabled }: { index: number; count: number; onMove: (from: number, to: number) => void; disabled?: boolean }) {
  return (
    <>
      <Button type="button" variant="ghost" size="icon-sm" disabled={disabled || index === 0} onClick={() => onMove(index, index - 1)} aria-label={`Move line ${index + 1} up`}>
        <ChevronUp className="size-4" />
      </Button>
      <Button type="button" variant="ghost" size="icon-sm" disabled={disabled || index === count - 1} onClick={() => onMove(index, index + 1)} aria-label={`Move line ${index + 1} down`}>
        <ChevronDown className="size-4" />
      </Button>
    </>
  )
}
