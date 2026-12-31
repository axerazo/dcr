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
 * A month that isn't over isn't read. Nor is one that has no register: it has no entries. After a
 * failed read the entries can be older than the last save there, so nothing is said about them.
 */
function useOpenEntriesIn(accountId: string, month: MonthOfYear, isWanted: boolean) {
  const register = useRegister(isWanted ? accountId : null, month.month, month.year)
  const entries = useTransactions(register.data?.id)
  return {
    isReading: register.fetchStatus === 'fetching' || entries.fetchStatus === 'fetching',
    open: entries.data && !readFailed(register) && !readFailed(entries) ? openEntriesOf(month, entries.data) : null,
  }
}

/**
 * The months with open entries, in calendar order. On arriving in a month it waits for a save that
 * is still under way and for the reads, so that it doesn't show an entry that has just been cleared.
 * After that it keeps showing what it last read while it reads again.
 */
export function useOpenEntriesBefore(
  accountId: string,
  shown: MonthOfYear, // month 0 is the Yearly Summary
  isSaving: boolean,
): OpenEntries[] {
  const now = new Date()
  const [twoBefore, before] = twoMonthsBefore(shown)
  const isMonth = shown.month !== 0
  const reads = [
    useOpenEntriesIn(accountId, twoBefore, isMonth && isMonthOver(twoBefore, now)),
    useOpenEntriesIn(accountId, before, isMonth && isMonthOver(before, now)),
  ]

  const visitKey = `${accountId}:${shown.year}-${shown.month}`
  const [visit, setVisit] = useState({ key: visitKey, isRead: false })
  if (visit.key !== visitKey) setVisit({ key: visitKey, isRead: false })
  else if (!visit.isRead && !isSaving && reads.every((read) => !read.isReading))
    setVisit({ key: visitKey, isRead: true })

  if (visit.key !== visitKey || !visit.isRead) return []
  return reads.flatMap((read) => read.open ?? [])
}
