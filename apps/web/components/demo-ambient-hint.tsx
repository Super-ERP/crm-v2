"use client"

import * as React from "react"
import { X } from "lucide-react"

/** Ambient corner indicator shown in demo mode without shifting page layout. */
export function DemoAmbientHint() {
  const [dismissed, setDismissed] = React.useState(false)

  if (dismissed) return null

  return (
    <div
      role="status"
      data-demo-ambient-hint
      title="Interactive demo · All companies, people and transactions are fictional."
      className="fixed right-3 bottom-3 z-40 max-w-[calc(100vw-1.5rem)]"
    >
      <div className="flex items-center gap-2 rounded-lg border border-border/80 bg-popover/95 px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-xs">
        <span className="size-1.5 shrink-0 rounded-full bg-info" aria-hidden />
        <span className="font-medium text-foreground">Demo</span>
        <span className="hidden sm:inline">· Fictional sample data</span>
        <button
          type="button"
          aria-label="Dismiss demo notice"
          onClick={() => setDismissed(true)}
          className="ml-0.5 inline-flex size-4 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>
  )
}
