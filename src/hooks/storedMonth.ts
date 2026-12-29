// ============================================================
// Reads a month as it is stored now, and shows it (SPEC §11, §12; #162).
//
// Before a month is closed or re-locked, or its closing balance is carried, RegisterView
// compares what this returns with the screen (monthChanged and registerChanged,
// src/lib/rollover.ts). It reads the database itself instead of refreshing the queries: with no
// connection those wait, and hand back the old rows as if they had been read again.
// ============================================================

import { notifyManager, type QueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { fetchTransactions } from '@/hooks/useTransactions'
import type { DbRegister, DbTransaction } from '@/types'

export interface StoredMonth {
  register: DbRegister
  transactions: DbTransaction[]
  /** The months right before and after it, or null when there is no register */
  priorMonthReg: DbRegister | null
  nextMonthReg: DbRegister | null
}

interface MonthOfYear {
  month: number
  year: number
}
export interface Neighbours {
  prior: MonthOfYear
  next: MonthOfYear
}

export async function fetchStoredMonth(
  shown: DbRegister,
  { prior, next }: Neighbours,
): Promise<StoredMonth> {
  // The service worker (vite.config.ts) answers a read that fails with one from the last 5
  // minutes, if it has the same address. An id that doesn't exist makes each address new.
  const notCached = crypto.randomUUID()
  const readRegister = async ({ month, year }: MonthOfYear) => {
    const { data, error } = await supabase
      .from('registers')
      .select('*')
      .eq('account_id', shown.account_id)
      .eq('month', month)
      .eq('year', year)
      .neq('id', notCached)
      .maybeSingle()
    if (error) throw error
    return data as DbRegister | null
  }
  const [register, transactions, priorMonthReg, nextMonthReg] = await Promise.all([
    readRegister(shown),
    fetchTransactions(shown.id, notCached),
    readRegister(prior),
    readRegister(next),
  ])
  if (!register) throw new Error('The month was not found.')
  return { register, transactions, priorMonthReg, nextMonthReg }
}

/**
 * Puts a month that was read again on screen, all of it at once: with new entries and an old
 * opening, or the other way around, the closing balance would be wrong for a moment, and the
 * live roll-over (SPEC §11) would save that in the next month.
 */
export async function showStoredMonth(
  queryClient: QueryClient,
  { register, transactions, priorMonthReg, nextMonthReg }: StoredMonth,
  { prior, next }: Neighbours,
): Promise<void> {
  // The keys useRegister and useTransactions use
  const key = ({ month, year }: MonthOfYear) => ['register', register.account_id, month, year]
  const reads = [
    { queryKey: key(register), data: register },
    { queryKey: ['transactions', register.id], data: transactions },
    { queryKey: key(prior), data: priorMonthReg },
    { queryKey: key(next), data: nextMonthReg },
  ]
  // A read already on its way may hold older rows than these
  await Promise.all(reads.map(({ queryKey }) => queryClient.cancelQueries({ queryKey })))
  notifyManager.batch(() => {
    for (const { queryKey, data } of reads) queryClient.setQueryData(queryKey, data)
  })
}
