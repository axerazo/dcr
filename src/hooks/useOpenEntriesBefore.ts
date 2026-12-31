// ============================================================
// useOpenEntriesBefore — reads what is still open in the two months before the one on screen
// (SPEC §11; #177)
//
// The same reads as when those months are on screen themselves, so a save there is seen here too.
// ============================================================

import { useState } from 'react'
import {
  isMonthOver,
  openEntriesOf,
  twoMonthsBefore,
  type MonthOfYear,
  type OpenEntries,
} from '@/components/register/openEntries'
import { readFailed } from '@/components/register/monthRead'
import { useRegister } from './useRegister'
import { useTransactions } from './useTransactions'

/**
 * What is still open in one earlier month. A month that isn't over isn't read. Nor are the entries
 * of one that has no register.
 *
 * On arriving in the month on screen (`visitKey`) it waits for a save that is still under way and
 * for the reads, so that it doesn't name an entry that has just been cleared. After that it keeps
 * what it last read while it reads again. After a failed read, or without a connection, the entries
 * can be older than the last save there, so nothing is said about them until a read has worked.
 */
function useOpenEntriesIn(
  accountId: string,
  month: MonthOfYear,
  { isWanted, isSaving, visitKey }: { isWanted: boolean; isSaving: boolean; visitKey: string },
): OpenEntries | null {
  const register = useRegister(isWanted ? accountId : null, month.month, month.year)
  const entries = useTransactions(register.data?.id)
  const isReading = register.fetchStatus === 'fetching' || entries.fetchStatus === 'fetching'
  const isFailed = readFailed(register) || readFailed(entries)

  const [visit, setVisit] = useState({ key: visitKey, isRead: false })
  if (visit.key !== visitKey) setVisit({ key: visitKey, isRead: false })
  else if (visit.isRead && isFailed) setVisit({ key: visitKey, isRead: false })
  else if (!visit.isRead && !isSaving && !isReading && !isFailed) setVisit({ key: visitKey, isRead: true })

  if (visit.key !== visitKey || !visit.isRead || isFailed || !entries.data) return null
  return openEntriesOf(month, entries.data)
}

/**
 * The months with open entries, in calendar order. Each is read for itself, so that one that is
 * slow or can't be read doesn't hold back the other.
 */
export function useOpenEntriesBefore(
  accountId: string,
  shown: MonthOfYear, // month 0 is the Yearly Summary
  isSaving: boolean,
): OpenEntries[] {
  const now = new Date()
  const [twoBefore, before] = twoMonthsBefore(shown)
  const visitKey = `${accountId}:${shown.year}-${shown.month}`
  const isWanted = (month: MonthOfYear) => shown.month !== 0 && isMonthOver(month, now)
  return [
    useOpenEntriesIn(accountId, twoBefore, { isWanted: isWanted(twoBefore), isSaving, visitKey }),
    useOpenEntriesIn(accountId, before, { isWanted: isWanted(before), isSaving, visitKey }),
  ].flatMap((open) => open ?? [])
}
