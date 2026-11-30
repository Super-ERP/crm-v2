"use client"

import * as React from "react"
import { HelpCircleIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

/** Separate help hit area inside the same outline; help never changes the quote. */
export function SetPrimaryQuotationButton({
  disabled,
  onSetPrimary,
  quoteNumber,
  netLabel,
  hasExistingPrimary,
}: {
  disabled: boolean
  onSetPrimary: () => void | Promise<void>
  quoteNumber?: string
  netLabel?: string
  hasExistingPrimary?: boolean
}) {
  const [confirmOpen, setConfirmOpen] = React.useState(false)

  return (
    <>
      <div role="group" aria-label="Primary quotation" className="inline-flex w-full items-center rounded-lg border border-input bg-background">
        <Button type="button" variant="ghost" className="flex-1" disabled={disabled} onClick={() => setConfirmOpen(true)}>
          Set as primary
        </Button>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger render={<button type="button" aria-label="What does setting a primary quotation do?" className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"><HelpCircleIcon className="size-3.5" aria-hidden="true" /></button>} />
            <TooltipContent>Uses this quotation’s net amount for the Funnel’s quoted value and syncs the Funnel Product List. Manual estimates still take precedence in Deal value; own forecast uses estimates. This help control does not change the primary quotation.</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {quoteNumber ? `Set ${quoteNumber} as primary quotation?` : "Set as primary quotation?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {hasExistingPrimary
                ? "This will replace the current primary quotation on this Funnel, update the Funnel’s quoted value"
                : "This will set this quotation as the primary quotation on the Funnel, update the Funnel’s quoted value"}
              {netLabel ? ` (${netLabel} excl. tax)` : ""}, and sync the Funnel Product List to match its line items.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmOpen(false)
                void onSetPrimary()
              }}
            >
              Confirm primary quotation
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
