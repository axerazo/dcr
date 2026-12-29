// ============================================================
// monthLock — what can be edited while a month is being closed or re-locked (#155, SPEC §12)
//
// The month is read-only from the click, not only once the lock shows. The database refuses the
// same changes for windows that don't know about the lock (migration 012).
//
// Kept free of React so it can be unit-tested.
// ============================================================

import type { DbRegister } from '@/types'

export interface MonthLockInput {
  /** The month shows as locked */
  isLocked: boolean
  /** Close & Archive or a re-lock, or an unlock or reopen (#173), is being saved for this month */
  isClosing: boolean
  /** Relock was clicked, and waits for a save under way (#127, #154). It can still be refused. */
  relockWaits: boolean
  /** A click is being checked against the stored month (#162). It can still be refused. */
  isChecking: boolean
}

export function monthEditing({ isLocked, isClosing, relockWaits, isChecking }: MonthLockInput): {
  isReadOnly: boolean
  /** Kept while a re-lock waits: the row being saved is one of them, and it stays on screen.
   *  Kept during a check too, so the view doesn't move when the click is refused. */
  showBlankRows: boolean
} {
  return {
    isReadOnly: isLocked || isClosing || relockWaits || isChecking,
    showBlankRows: !isLocked && !isClosing,
  }
}

/**
 * What to show once a close or re-lock is stored: the row that save returned. The read that comes
 * after a save can be slow, or fail, and the month must not look open until then. A month that
 * already shows as locked stays as it is, because that read may be newer.
 */
export function withStoredLock(
  shown: DbRegister | null | undefined,
  stored: DbRegister,
): DbRegister | null | undefined {
  return shown && !shown.is_locked ? stored : shown
}
