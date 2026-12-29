// ============================================================
// filterView — the rules for the filter box under each column (#151, SPEC §16)
//
// Like a sort (sortView.ts), a filter is a view: it only decides which entries are drawn. It is
// never saved, and balances are worked out before it, over every row, so no filter can change one.
//   Text, numbers, amounts   any part of what the cell shows, ignoring capitals, $ and commas
//   Dates                    by day (22), or by month and day (12/22); never by the year alone
//   Status                   picked from the list
//   Two or more boxes        an entry has to match every one
//
// Kept free of React so it can be unit-tested.
// ============================================================

import { formatCurrency } from '@/lib/balance'
import type { Transaction, TransactionStatus } from '@/types'
import { cellText, valuesOf, type GridField } from './gridModel'

/** What is typed in each box. A Status box holds a status, or '' for All. */
export type ColumnFilters = Partial<Record<GridField, string>>

/** Capitals, $ and commas don't count, and neither do extra spaces, which a cell doesn't show */
const plain = (text: string) => text.toLowerCase().replace(/[$,]/g, '').replace(/\s+/g, ' ').trim()

/** The boxes that filter now, or null when none does. A lone "$" isn't a filter yet. */
export function activeFilters(typed: ColumnFilters): ColumnFilters | null {
  const active = Object.entries(typed).filter(([, text]) => plain(text) !== '')
  return active.length > 0 ? Object.fromEntries(active) : null
}

/** 22 is a day; 12/22 is a month and day, and 12/ on the way there is the month. A date typed in full works too. */
const DATE = /^(\d{1,2})(?:\/(\d{0,2})(?:\/(\d{0,4}))?)?$/

/** `part`: 01 to 31. A lone 0 is the start of 01 to 09, so the list doesn't go empty on the way there. */
const samePart = (typed: string, part: string) => (typed === '0' ? part[0] === '0' : Number(typed) === Number(part))

function matchesDate(date: string | null, typed: string): boolean {
  const parts = DATE.exec(typed.trim())
  if (!parts || !date) return false
  const [year, month, day] = date.split('-')
  const [, first, second, typedYear = ''] = parts
  if (second === undefined) return samePart(first, day)
  return (
    samePart(first, month) &&
    (second === '' ? typedYear === '' : samePart(second, day)) &&
    (year.startsWith(typedYear) || year.slice(2) === typedYear)
  )
}

function matchesColumn(row: Transaction, field: GridField, typed: string): boolean {
  if (field === 'status') return row.status === (typed as TransactionStatus)
  if (field === 'date' || field === 'scheduled_date') return matchesDate(row[field], typed)
  const shown = field === 'balance' ? formatCurrency(row.balance) : cellText(field, valuesOf(row))
  return plain(shown).includes(plain(typed))
}

/** `row`: with the values its cells show and the engine's balance */
export function matchesFilters(row: Transaction, filters: ColumnFilters): boolean {
  return (Object.keys(filters) as GridField[]).every((field) => matchesColumn(row, field, filters[field]!))
}
