"use client"

import * as React from "react"
import { checkConversionDuplicates } from "@/app/(app)/leads/conversion-duplicate-actions"
import { useAppQuery } from "@/hooks/use-app-query"

type DuplicateCheckValue = {
  registrationDuplicate?: boolean
  codeDuplicate?: boolean
  similarName?: boolean
  error?: string
}

export function useConversionDuplicateCheck(
  leadId: string,
  registration: string,
  code: string | undefined,
  enabled: boolean,
  parentAccountId?: string | null
) {
  const [attempt, retry] = React.useReducer((n: number) => n + 1, 0)
  const query = useAppQuery<DuplicateCheckValue>({
    queryKey: ["conversion-duplicate-check", leadId, registration, code ?? "", parentAccountId ?? "", attempt],
    queryFn: async () => {
      try {
        return await checkConversionDuplicates(leadId, registration, code, parentAccountId)
      } catch {
        return { error: "The check could not finish." }
      }
    },
    enabled,
    staleTime: 0,
    retry: false,
  })
  const checked = enabled && !query.isFetching && query.data ? query.data : null
  return {
    retry,
    checking: enabled && !checked,
    ...checked,
    blocked:
      enabled &&
      (!checked ||
        !!checked.error ||
        !!checked.registrationDuplicate ||
        !!checked.codeDuplicate),
  }
}
