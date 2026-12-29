// What the user reads when a closing balance was carried into later months, or couldn't be
// (SPEC §11, §12 step 9; #87, #89, #168).

import { formatCurrency } from '@/lib/balance'
import { errorDetail } from '@/lib/saveError'
import type { CarryForward, CarryStopReason } from '@/lib/rollover'
import { MONTH_NAMES } from '@/types'

/** How long the message shows when nothing carried forward. */
export const SUCCESS_MS = 3000
/** Longer when the message also names carried-forward openings, so it can be read. */
export const SUCCESS_WITH_CHANGES_MS = 6000
/** And a little more for each one after the second. */
export const SUCCESS_PER_EXTRA_CHANGE_MS = 1500

const NOT_CHANGED: Record<CarryStopReason, (month: string) => string> = {
  manual: (month) => `${month}'s opening was entered by hand and was not changed.`,
  reopened: (month) => `${month} was closed before and is open now, so its opening was not changed. Check it there.`,
  gap: (month) => `${month} is closed and the month before it isn't set up, so its opening was not changed.`,
}

/** One sentence per updated opening, and a note when the carry stopped at a month it can't change. */
function carrySentences(year: number, carry: CarryForward): string[] {
  // Name the year only for months in a later year than the closed one ("January 2026").
  const label = (m: { month: number; year: number }) =>
    m.year === year ? MONTH_NAMES[m.month - 1] : `${MONTH_NAMES[m.month - 1]} ${m.year}`

  const sentences = carry.updates.map(
    (update) => `${label(update)}'s opening updated to ${formatCurrency(update.after)}.`,
  )
  if (carry.stoppedAt) sentences.push(NOT_CHANGED[carry.stoppedAt.reason](label(carry.stoppedAt)))
  return sentences
}

/** "Success! October has been re-locked." and what it changed. */
export function relockSuccessMessage(month: string, year: number, carry: CarryForward): string {
  return [`Success! ${month} has been re-locked.`, ...carrySentences(year, carry)].join(' ')
}

/** "October is closed." and what it changed. Shown only when there is something to say. */
export function closeSuccessMessage(month: string, year: number, carry: CarryForward): string {
  return [`${month} is closed.`, ...carrySentences(year, carry)].join(' ')
}

/** Display time for either message. */
export function successDuration(carry: CarryForward): number {
  const changes = carrySentences(0, carry).length
  return changes === 0 ? SUCCESS_MS : SUCCESS_WITH_CHANGES_MS + Math.max(0, changes - 2) * SUCCESS_PER_EXTRA_CHANGE_MS
}

/** The month closed, but a later opening wasn't saved. Closing it once more repairs that. `isHard`: it is hard closed at once. */
export function closeCarryFailedMessage(month: string, isHard: boolean): string {
  const again = isHard ? `Unlock and re-lock ${month}` : `Reopen ${month} and close it again`
  return `${month} is closed, but updating the following months' opening balances failed. ${again} to try again.`
}

/** The same after a re-lock. */
export function relockCarryFailedMessage(month: string): string {
  return `${month} has been re-locked, but updating the following months' opening balances failed. Unlock and re-lock ${month} to try again.`
}

/** A change in an open month wasn't carried, or not all the way. */
export function carryFailedMessage(month: string, err: unknown): string {
  const lead = `${month}'s closing balance couldn't be carried into the months after it, so their opening balances may not be up to date. Open ${month} again to retry.`
  const detail = errorDetail(err)
  return detail ? `${lead} Details: ${detail}` : lead
}
