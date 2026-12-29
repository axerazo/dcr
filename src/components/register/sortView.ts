// ============================================================
// sortView — the rules for sorting the register by a column (#129, ADR 0001, SPEC §16)
//
// A sort is a view: it only decides which order the rows are drawn in. It is never saved, and
// balances are worked out before it, over register order, so no sort can change one.
//   Header clicks  lowest first → highest first → register order again
//   Empty cells    last, in both directions
//   Equal cells    keep register order
//   Blank rows     hidden while a sort is on. A row you have started and not saved yet stays, at
//                  the bottom, so a sort never hides unsaved typing.
//   While you work rows keep their places until focus leaves the grid. A save can change where
//                  many rows belong, and your next keys must not land in another entry.
//
// Kept free of React so it can be unit-tested.
// ============================================================

import type { Transaction, TransactionStatus } from '@/types'
import { COLUMN_LABEL, displayOrder, type GridField } from './gridModel'

export interface ColumnSort {
  field: GridField
  direction: 'ascending' | 'descending'
}

/** What a click on a column's header does: ascending, then descending, then no sort */
export function nextSort(sort: ColumnSort | null, field: GridField): ColumnSort | null {
  if (sort?.field !== field) return { field, direction: 'ascending' }
  return sort.direction === 'ascending' ? { field, direction: 'descending' } : null
}

/** SPEC §7's order */
const STATUS_ORDER: TransactionStatus[] = ['recorded', 'scheduled', 'in_flight', 'pending', 'cleared', 'void']

/** What a row is sorted on, or null when its cell is empty. YYYY-MM-DD dates sort as text. */
function sortValue(row: Transaction, field: GridField): number | string | null {
  if (field === 'status') return STATUS_ORDER.indexOf(row.status)
  const value = row[field]
  // Running balances are sums of floats, so two that read the same can differ far past the cents
  if (field === 'debit' || field === 'credit' || field === 'balance') {
    return value == null ? null : Math.round(Number(value) * 100)
  }
  return value === undefined || value === '' ? null : value
}

const text = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** The rows as the sort shows them. `rows`: in register order, with the engine's balances. */
export function sortRows(rows: readonly Transaction[], { field, direction }: ColumnSort): Transaction[] {
  const sign = direction === 'ascending' ? 1 : -1
  return [...rows].sort((rowA, rowB) => {
    const a = sortValue(rowA, field)
    const b = sortValue(rowB, field)
    if (a === null || b === null) return Number(a === null) - Number(b === null)
    if (typeof a === 'number' && typeof b === 'number') return sign * (a - b)
    return sign * text.compare(String(a), String(b))
  })
}

/**
 * The ids of the rows on screen, top to bottom.
 * `held`: see displayOrder. `keptOrder`: the order a sorted register keeps while it has the focus.
 */
export function visibleRowIds(
  rows: readonly Transaction[],
  blankIds: readonly string[],
  sort: ColumnSort | null,
  isStarted: (blankId: string) => boolean,
  held: { id: string; index: number } | null,
  keptOrder: readonly string[] | null,
): string[] {
  const entryIds = rows.map((r) => r.id)
  if (!sort) return displayOrder(entryIds, blankIds, held)
  const sorted = [...sortRows(rows, sort).map((r) => r.id), ...blankIds.filter(isStarted)]
  if (!keptOrder) return sorted
  const existing = new Set([...entryIds, ...blankIds])
  const kept = new Set(keptOrder.filter((id) => existing.has(id)))
  return [...kept, ...sorted.filter((id) => !kept.has(id))]
}

const NUMBERS = ['lowest first', 'highest first'] as const
const DATES = ['earliest first', 'latest first'] as const
const TEXT = ['A to Z', 'Z to A'] as const
const ORDER_WORDS: Record<GridField, readonly [string, string]> = {
  check_number: NUMBERS,
  date: DATES,
  description: TEXT,
  status: ['Recorded to Void', 'Void to Recorded'],
  debit: NUMBERS,
  credit: NUMBERS,
  balance: NUMBERS,
  notes: TEXT,
  confirmation_number: TEXT,
  scheduled_date: DATES,
}

/** The line above the grid while a sort is on. A locked month has no blank rows or moves to explain. */
export function sortNotice({ field, direction }: ColumnSort, isLocked: boolean): string {
  const how = ORDER_WORDS[field][direction === 'ascending' ? 0 : 1]
  const view = `Sorted by ${COLUMN_LABEL[field]}, ${how}. This is only a view: your row order and balances stay the same.`
  if (isLocked) return view
  return `${view} Blank rows are hidden. Rows can't be cut, copied or pasted, because their places here aren't their places in the register.`
}
