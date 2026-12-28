// The red message when a window turns out to be out of date, or can't check (SPEC §11; #162).

import { errorDetail } from '@/lib/saveError'

/** What was clicked: Close & Archive, Relock Register, or "Use" / "Keep" in a mismatch prompt */
export type CheckedStep = 'close' | 'relock' | 'use' | 'keep'

interface CheckedMonth {
  /** Month names, e.g. "November" */
  month: string
  nextMonth: string
}

function notDone(step: CheckedStep, { month, nextMonth }: CheckedMonth): string {
  switch (step) {
    case 'close':
      return `${month} wasn't closed`
    case 'relock':
      return `${month} wasn't re-locked`
    case 'use':
      return `${nextMonth}'s opening balance wasn't changed`
    case 'keep':
      return `Your choice to keep ${nextMonth}'s opening balance wasn't saved`
  }
}

/**
 * Shown together with the months as they are now. `changed` is the month that turned out to be
 * different: this one, or the one before or after it. `isLocked`: this month is locked by now.
 */
export function outOfDateMessage(
  step: CheckedStep,
  months: CheckedMonth,
  changed: { month: string; isLocked: boolean },
): string {
  let now: string
  if (changed.isLocked) now = `${months.month} is already locked, and now shows as it was saved.`
  else if (changed.month === months.month)
    now = `${months.month} now shows its current entries and balance. Check them before you try again.`
  else now = `${changed.month} has changed. The page is up to date now, so check the amounts before you try again.`
  return `${notDone(step, months)}, because this window was out of date. ${now}`
}

/** Shown when the month couldn't be read, so nothing is known to have changed. */
export function checkFailedMessage(step: CheckedStep, months: CheckedMonth, err: unknown): string {
  const lead = `${notDone(step, months)}, because this window couldn't check that ${months.month} is up to date. Try again.`
  const detail = errorDetail(err)
  return detail ? `${lead} Details: ${detail}` : lead
}
