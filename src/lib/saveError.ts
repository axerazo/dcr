// saveError — the message shown when a transaction save fails (#119), or a new opening
// balance's does (#154), or closing, unlocking, reopening or re-locking a month (#173).
//
// Before #119 a failed edit, add or void was caught and dropped, so the row
// quietly kept its old values. The register now shows this message instead.
// Kept here as a pure function so it can be unit-tested without the UI.

export type SaveKind = 'edit' | 'add' | 'void' | 'move' | 'opening'

const MAX_DETAIL_LENGTH = 200

/** Best-effort text from a thrown value (Error, a Supabase error object, or a string). */
export function errorDetail(err: unknown): string {
  let text = ''
  if (err instanceof Error) text = err.message
  else if (typeof err === 'string') text = err
  else if (err && typeof err === 'object' && 'message' in err) {
    const m = (err as { message: unknown }).message
    if (typeof m === 'string') text = m
  }
  text = text.trim()
  if (text.length > MAX_DETAIL_LENGTH) text = `${text.slice(0, MAX_DETAIL_LENGTH - 1)}…`
  return text
}

/** The user-facing message for a failed save of one transaction, or of a month's opening balance
 *  (#154; `description` is the month's name). */
export function describeSaveError(
  kind: SaveKind,
  err: unknown,
  description?: string | null,
): string {
  const name = description?.trim() ? `"${description.trim()}"` : null
  let lead: string
  switch (kind) {
    case 'edit':
      lead = name
        ? `Your change to ${name} wasn't saved, so the row still shows the last saved values.`
        : `Your change wasn't saved, so the row still shows the last saved values.`
      break
    case 'add':
      lead = name ? `The new transaction ${name} wasn't saved.` : `The new transaction wasn't saved.`
      break
    case 'void':
      lead = name ? `${name} wasn't marked void.` : `The transaction wasn't marked void.`
      break
    case 'move':
      lead = name
        ? `${name} wasn't moved, so the rows are still in the last saved order.`
        : `The row wasn't moved, so the rows are still in the last saved order.`
      break
    case 'opening':
      lead = `${description?.trim() ? `${description.trim()}'s` : 'The'} new opening balance wasn't saved, so the register still shows the last saved one.`
      break
  }
  const detail = errorDetail(err)
  return detail ? `${lead} Details: ${detail}` : lead
}

/** What the user clicked: Close & Archive, Unlock & Edit, Reopen or Relock Register */
export type MonthStep = 'close' | 'unlock' | 'reopen' | 'relock'

const MONTH_STEPS: Record<MonthStep, { done: string; before: string; locks: boolean }> = {
  close: { done: 'closed', before: 'open', locks: true },
  unlock: { done: 'unlocked', before: 'locked', locks: false },
  reopen: { done: 'reopened', before: 'closed', locks: false },
  relock: { done: 're-locked', before: 'unlocked', locks: true },
}

/**
 * The user-facing message for a month that couldn't be closed, unlocked, reopened or re-locked
 * (#173). `stored` is the month as it was read again after the failure: it says "still open" only
 * when that was seen. Null when it couldn't be read either.
 */
export function describeMonthStepError(
  step: MonthStep,
  month: string,
  err: unknown,
  stored: { is_locked: boolean } | null,
): string {
  const { done, before, locks } = MONTH_STEPS[step]
  const lead = `${month} wasn't ${done}, because the change couldn't be saved.`
  const next =
    stored && stored.is_locked !== locks
      ? `It is still ${before}. Try again.`
      : 'Check your connection, then try again.'
  const detail = errorDetail(err)
  return detail ? `${lead} ${next} Details: ${detail}` : `${lead} ${next}`
}

/**
 * The month is closed, and the one after it too, but it couldn't be marked as hard closed (SPEC
 * §11). Opening it does that again.
 */
export function describeHardCloseError(month: string, err: unknown): string {
  const lead = `${month} is closed, but it couldn't be marked as fully closed. Open ${month} again to retry.`
  const detail = errorDetail(err)
  return detail ? `${lead} Details: ${detail}` : lead
}
