"use client"

import * as React from "react"
import {
  QueryClient,
  QueryClientContext,
  useQuery,
  type DefaultError,
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query"

/**
 * Returns the nearest QueryClient from `<QueryProvider>`, or a stable per-instance
 * fallback so SSR `renderToStaticMarkup` unit tests that mount components directly
 * do not throw "No QueryClient set".
 */
export function useAppQueryClient(): QueryClient {
  const contextClient = React.useContext(QueryClientContext)
  const [fallbackClient] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            staleTime: 15_000,
            refetchOnWindowFocus: false,
          },
        },
      })
  )
  return contextClient ?? fallbackClient
}

/** TanStack Query wrapper that works both inside `<QueryProvider>` and in isolated SSR renders. */
export function useAppQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>
): UseQueryResult<TData, TError> {
  const queryClient = useAppQueryClient()
  return useQuery(options, queryClient)
}

/**
 * Pure event-driven debounce state with zero `useEffect` hooks.
 * `value` updates immediately for controlled inputs; `debouncedValue` updates after `delayMs`.
 */
export function useDebouncedState<T>(initial: T, delayMs: number) {
  const [value, setRawValue] = React.useState<T>(initial)
  const [debouncedValue, setDebouncedValue] = React.useState<T>(initial)
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const setValue = React.useCallback(
    (next: T) => {
      setRawValue(next)
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      if (delayMs <= 0) {
        timerRef.current = null
        setDebouncedValue(next)
        return
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setDebouncedValue(next)
      }, delayMs)
    },
    [delayMs]
  )

  const setImmediate = React.useCallback((next: T) => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setRawValue(next)
    setDebouncedValue(next)
  }, [])

  return { value, debouncedValue, setValue, setImmediate }
}
