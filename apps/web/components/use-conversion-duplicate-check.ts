"use client"

import * as React from "react"
import { checkConversionDuplicates } from "@/app/(app)/leads/conversion-duplicate-actions"

type Result = { key: string; registrationDuplicate?: boolean; codeDuplicate?: boolean; similarName?: boolean; error?: string }
export function useConversionDuplicateCheck(leadId: string, registration: string, code: string | undefined, enabled: boolean) {
  const key = JSON.stringify([leadId, registration, code])
  const [result, setResult] = React.useState<Result | null>(null)
  const [attempt, retry] = React.useReducer((n: number) => n + 1, 0)
  React.useEffect(() => {
    if (!enabled) return
    setResult(null)
    let current = true
    const timer = setTimeout(() => {
      checkConversionDuplicates(leadId, registration, code).then(value => {
        if (current) setResult({ key, ...value })
      }).catch(() => { if (current) setResult({ key, error: "The check could not finish." }) })
    }, 400)
    return () => { current = false; clearTimeout(timer) }
  }, [leadId, registration, code, enabled, key, attempt])
  const checked = enabled && result?.key === key ? result : null
  return { retry, checking: enabled && !checked, ...checked, blocked: enabled && (!checked || !!checked.error || !!checked.registrationDuplicate || !!checked.codeDuplicate) }
}
