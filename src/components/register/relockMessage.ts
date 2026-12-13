// Re-lock success message text (SPEC §12 step 9, §11 re-lock exception; #87, #89).

import { formatCurrency } from '@/lib/balance'
import type { RelockCarryForward } from '@/lib/rollover'
import { MONTH_NAMES } from '@/types'

/** How long the message shows when nothing carried forward. */
export const RELOCK_SUCCESS_MS = 3000
/** Longer when the message also names carried-forward openings, so it can be read. */
export const RELOCK_SUCCESS_WITH_CHANGES_MS = 6000

/**
 * "Success! October has been re-locked." followed by one sentence per updated
 * opening, and a note when the cascade stopped at a hand-entered opening.
 */
export function relockSuccessMessage(
  relockedMonth: string,
  relockedYear: number,
  cascade: RelockCarryForward,
): string {
  // Name the year only for months in a later year than the re-locked one ("January 2026").
  const label = (m: { month: number; year: number }) =>
    m.year === relockedYear ? MONTH_NAMES[m.month - 1] : `${MONTH_NAMES[m.month - 1]} ${m.year}`

  const sentences = [`Success! ${relockedMonth} has been re-locked.`]
  for (const update of cascade.updates) {
    sentences.push(`${label(update)}'s opening updated to ${formatCurrency(update.after)}.`)
  }
  if (cascade.stoppedAtManual) {
    sentences.push(`${label(cascade.stoppedAtManual)}'s opening was entered by hand and was not changed.`)
  }
  return sentences.join(' ')
}

/** Display time for a re-lock success message. */
export function relockSuccessDuration(cascade: RelockCarryForward): number {
  return cascade.updates.length > 0 || cascade.stoppedAtManual
    ? RELOCK_SUCCESS_WITH_CHANGES_MS
    : RELOCK_SUCCESS_MS
}
