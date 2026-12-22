"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { showActionError } from "@/lib/show-action-error"

type OptimisticEntry = {
  value: unknown
  baseInitial: object
  pending: boolean
  version: number
}

type DirectSaveResult =
  | { ok: boolean; error?: string; contact?: { name: string; role: string } }
  | void

/** Zero-useEffect serialized optimistic field saver for Attio-style inline editing.
 *  Applies each patch immediately, queues server saves FIFO, rolls back only keys
 *  whose version still matches on failure, and optionally refreshes once drained. */
export function useDirectRecord<TRecord extends object>({
  initial,
  onSave,
  refreshOnDrain = true,
  onSuccess,
}: {
  initial: TRecord
  onSave: (nextRecord: TRecord, patch: Partial<TRecord>) => Promise<DirectSaveResult>
  refreshOnDrain?: boolean
  onSuccess?: (patch: Partial<TRecord>) => void
}) {
  const router = useRouter()
  const [optimistic, setOptimistic] = React.useState<Record<string, OptimisticEntry>>({})
  const [pendingCount, setPendingCount] = React.useState(0)
  const [error, setError] = React.useState("")
  const optimisticRef = React.useRef<Record<string, OptimisticEntry>>({})
  const versionRef = React.useRef<Record<string, number>>({})
  const queueRef = React.useRef<Promise<void>>(Promise.resolve())
  const inFlightRef = React.useRef(0)

  const record = React.useMemo(() => {
    const entries = Object.entries(optimistic)
    if (entries.length === 0) return initial
    let merged: TRecord | null = null
    for (const [key, entry] of entries) {
      if (entry.pending || entry.baseInitial === initial) {
        if (!merged) merged = { ...initial }
        ;(merged as Record<string, unknown>)[key] = entry.value
      }
    }
    return merged ?? initial
  }, [initial, optimistic])

  function savePatch(patch: Partial<TRecord>): Promise<boolean> {
    const keys = Object.keys(patch)
    if (keys.length === 0) return Promise.resolve(true)
    const baseInitial = initial
    const versions: Record<string, number> = {}
    for (const key of keys) {
      const nextVersion = (versionRef.current[key] ?? 0) + 1
      versionRef.current[key] = nextVersion
      versions[key] = nextVersion
    }

    const mergedOptimistic: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(optimisticRef.current)) {
      if (entry.pending || entry.baseInitial === baseInitial) {
        mergedOptimistic[key] = entry.value
      }
    }
    const nextRecord = { ...baseInitial, ...mergedOptimistic, ...patch } as TRecord

    const nextEntries = { ...optimisticRef.current }
    for (const [key, value] of Object.entries(patch)) {
      nextEntries[key] = { value, baseInitial, pending: true, version: versions[key] }
    }
    optimisticRef.current = nextEntries

    setError("")
    setOptimistic(nextEntries)

    inFlightRef.current += 1
    setPendingCount(inFlightRef.current)

    return new Promise<boolean>((resolve) => {
      queueRef.current = queueRef.current.then(async () => {
        let ok = false
        try {
          const result = await onSave(nextRecord, patch)
          if (result && result.ok === false) {
            const message = result.error || "Could not save changes."
            setError(message)
            showActionError(result as { ok: false; error: string; contact?: { name: string; role: string } })
            const rolled = { ...optimisticRef.current }
            for (const key of keys) {
              if (rolled[key]?.version === versions[key]) delete rolled[key]
            }
            optimisticRef.current = rolled
            setOptimistic(rolled)
            ok = false
          } else {
            ok = true
            const settled = { ...optimisticRef.current }
            for (const key of keys) {
              if (settled[key]?.version === versions[key]) {
                settled[key] = { ...settled[key], pending: false }
              }
            }
            optimisticRef.current = settled
            setOptimistic(settled)
            onSuccess?.(patch)
          }
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "Could not save changes."
          setError(message)
          showActionError({ ok: false, error: message })
          const rolled = { ...optimisticRef.current }
          for (const key of keys) {
            if (rolled[key]?.version === versions[key]) delete rolled[key]
          }
          optimisticRef.current = rolled
          setOptimistic(rolled)
          ok = false
        } finally {
          inFlightRef.current -= 1
          setPendingCount(inFlightRef.current)
          if (ok && refreshOnDrain && inFlightRef.current === 0) {
            router.refresh()
          }
          resolve(ok)
        }
      })
    })
  }

  return {
    record,
    saving: pendingCount > 0,
    pendingCount,
    error,
    savePatch,
  }
}
