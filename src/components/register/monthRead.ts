// ============================================================
// monthRead — has a month been read from the database? (SPEC §11, A Month That Isn't Read Yet; #167)
//
// Until a month's entries are there, the list is empty, and an empty list has a closing balance
// too: the opening. So the view asks here before it works anything out from the entries.
//
// Kept free of React so it can be unit-tested.
// ============================================================

import type { UseQueryResult } from '@tanstack/react-query'

type Read = Pick<UseQueryResult, 'data' | 'status' | 'fetchStatus'>

/** Read, and not being read again: what it holds is what is stored, as far as this window knows. */
export function isSettled({ status, fetchStatus }: Read): boolean {
  return status === 'success' && fetchStatus === 'idle'
}

/** The last read failed, or can't start because there is no connection. */
export function readFailed({ status, fetchStatus }: Read): boolean {
  return status === 'error' || fetchStatus === 'paused'
}

/**
 * There is nothing to show: it was never read, or there was no register the last time (`null`),
 * and it may have been created since.
 */
export function isUnread(read: Read): boolean {
  return read.data == null && readFailed(read)
}

/** Takes the month's place, so that it doesn't look like a month without entries. */
export function unreadMessage(month: string): string {
  return `${month} couldn't be read, so its entries and balances aren't shown. Check your connection, then try again.`
}

/** Takes the place of a month that has no register yet: a new month starts from the one before it. */
export function notCreatedMessage(month: string): string {
  return `${month} isn't set up yet, and the month before it couldn't be read, so it has no opening balance to start from. Check your connection, then try again.`
}

/** Takes the place of a month that has no register yet, when saving the new one failed. */
export function notSetUpMessage(month: string): string {
  return `${month} couldn't be set up. Check your connection, then try again.`
}

/** Shown above a month that is on screen, when it or the month after it couldn't be read (again). */
export function outdatedMessage(month: string, nextMonth: string): string {
  return `The latest changes couldn't be read, so ${month} may not be up to date here, and ${nextMonth}'s opening balance may not be updated. Check your connection, then try again.`
}
