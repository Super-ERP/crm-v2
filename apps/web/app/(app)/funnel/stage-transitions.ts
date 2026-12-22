/** Client adapter for the shared server-authoritative transition policy. */
import {
  canTransition as sharedCanTransition,
  isRollbackTransition,
  isTerminalKind as sharedIsTerminalKind,
  type TransitionStage,
} from "@/lib/stage-gate"

export type { TransitionStage }

export function isTerminalKind(kind: string): boolean {
  return sharedIsTerminalKind(kind)
}

/**
 * Whether a deal in `from` may move to `to`:
 *  - never to the stage it's already in,
 * The implementation delegates to the same pure policy used by the server.
 */
export function canTransition(
  from: TransitionStage,
  to: TransitionStage
): boolean {
  return sharedCanTransition(from, to)
}

/** The subset of `stages` a deal currently in `currentStageId` may move to. */
export function selectableTargets<T extends TransitionStage>(
  stages: T[],
  currentStageId: string
): T[] {
  const from = stages.find((s) => s.id === currentStageId)
  if (!from) return []
  return stages.filter((s) => canTransition(from, s))
}

type StagePathLabelStage = TransitionStage & { name: string }

type StagePathAction = "Move back" | "Advance"

export function stagePathAction(
  from: StagePathLabelStage,
  to: StagePathLabelStage
): StagePathAction {
  return isRollbackTransition(from, to) ? "Move back" : "Advance"
}

export function stagePathActionLabel(
  from: StagePathLabelStage,
  to: StagePathLabelStage
): string {
  return `${stagePathAction(from, to)} to ${to.name}`
}

export function stagePathInstruction(
  from: StagePathLabelStage,
  targets: StagePathLabelStage[]
): string {
  const actions = new Set(targets.map((target) => stagePathAction(from, target)))
  if (actions.size === 1) return `Click a stage to ${[...actions][0]}.`
  return "Click a stage to Move back or Advance."
}

/** Returns the immediate next stage on the OPEN/WON ladder, or null when terminal/parked/last. */
export function nextLadderStage<T extends { id: string; kind: string; sortOrder: number }>(
  stages: readonly T[],
  currentStageId: string
): T | null {
  const current = stages.find((s) => s.id === currentStageId)
  if (!current || current.kind === "WON" || current.kind === "LOST" || current.kind === "PARKED") {
    return null
  }
  const ladder = [...stages]
    .filter((s) => s.kind === "OPEN" || s.kind === "WON")
    .sort((a, b) => a.sortOrder - b.sortOrder)
  const idx = ladder.findIndex((s) => s.id === currentStageId)
  if (idx < 0 || idx >= ladder.length - 1) return null
  return ladder[idx + 1]
}
