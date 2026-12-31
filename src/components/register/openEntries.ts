// ============================================================
// openEntries — what is still open in the two months before the one on screen (SPEC §11; #177)
//
// Every entry of a month rolls into the next month's opening balance, cleared or not. So the next
// month says which entries haven't cleared yet. A reminder only: no balance or status uses it.
//
// Kept free of React so it can be unit-tested.
// ============================================================

import { currencyEq, formatCurrency } from '@/lib/balance'
import { pendingTransactionCount } from '@/lib/monthStatus'
import { prevMonthOf } from '@/lib/rollover'
import { MONTH_NAMES } from '@/types'
import type { DbTransaction } from '@/types'

export interface MonthOfYear {
  month: number // 1–12
  year: number
}

/** A month with entries that are neither cleared nor void. */
export interface OpenEntries extends MonthOfYear {
  count: number
  moneyIn: number
  moneyOut: number
}

/** The two calendar months right before this one, in calendar order. */
export function twoMonthsBefore(shown: MonthOfYear): [MonthOfYear, MonthOfYear] {
  const before = prevMonthOf(shown)
  return [prevMonthOf(before), before]
}

/** Is this month over? By the local date: December is over from January 1. */
export function isMonthOver({ month, year }: MonthOfYear, now: Date): boolean {
  return year * 12 + month < now.getFullYear() * 12 + now.getMonth() + 1
}

/** What is still open in a month, or null when nothing is. */
export function openEntriesOf({ month, year }: MonthOfYear, transactions: DbTransaction[]): OpenEntries | null {
  // Asked of the core count one entry at a time, so that "open" is defined there only
  const open = transactions.filter((tx) => pendingTransactionCount([tx]) > 0)
  if (open.length === 0) return null
  return {
    month,
    year,
    count: open.length,
    moneyIn: open.reduce((sum, tx) => sum + (tx.credit ?? 0), 0),
    moneyOut: open.reduce((sum, tx) => sum + (tx.debit ?? 0), 0),
  }
}

/** The month's name, with its year when that isn't the year on screen. */
export function openMonthName({ month, year }: MonthOfYear, shownYear: number): string {
  return year === shownYear ? MONTH_NAMES[month - 1] : `${MONTH_NAMES[month - 1]} ${year}`
}

/** What follows the month's name. A side without money isn't mentioned. */
export function openEntriesText({ count, moneyIn, moneyOut }: OpenEntries): string {
  const amounts = [
    currencyEq(moneyIn, 0) ? [] : `${formatCurrency(moneyIn)} coming in`,
    currencyEq(moneyOut, 0) ? [] : `${formatCurrency(moneyOut)} going out`,
  ].flat()
  const still = `still has ${count} open ${count === 1 ? 'entry' : 'entries'}`
  return amounts.length > 0 ? `${still}: ${amounts.join(', ')}` : still
}
