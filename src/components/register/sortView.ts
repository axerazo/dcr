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
// A filter (filterView.ts, #151) is a view too, on its own or with a sort, and follows the same
// last two rules: visibleRowIds and viewNotice cover both.
//
// Kept free of React so it can be unit-tested.
// ============================================================

import type { Transaction } from '@/types'
import type { ColumnFilters } from './filterView'
import { COLUMN_LABEL, COLUMN_ORDER, STATUS_ORDER, displayOrder, type GridField } from './gridModel'

export interface ColumnSort {
  field: GridField
  direction: 'ascending' | 'descending'
}

/** What a click on a column's header does: ascending, then descending, then no sort */
export function nextSort(sort: ColumnSort | null, field: GridField): ColumnSort | null {
  if (sort?.field !== field) return { field, direction: 'ascending' }
  return sort.direction === 'ascending' ? { field, direction: 'descending' } : null
}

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
 * `matches`: which entries the filters let through, or null when none is on.
 * `held`: see displayOrder. `keptOrder`: the rows a sorted or filtered register keeps, in their
 * places, while it has the focus.
 */
export function visibleRowIds(
  rows: readonly Transaction[],
  blankIds: readonly string[],
  sort: ColumnSort | null,
  matches: ((row: Transaction) => boolean) | null,
  isStarted: (blankId: string) => boolean,
  held: { id: string; index: number } | null,
  keptOrder: readonly string[] | null,
): string[] {
  const entryIds = rows.map((r) => r.id)
  if (!sort && !matches) return displayOrder(entryIds, blankIds, held)
  const found = matches ? rows.filter(matches) : rows
  const view = [...(sort ? sortRows(found, sort) : found).map((r) => r.id), ...blankIds.filter(isStarted)]
  if (!keptOrder) return view
  const existing = new Set([...entryIds, ...blankIds])
  const kept = new Set(keptOrder.filter((id) => existing.has(id)))
  return [...kept, ...view.filter((id) => !kept.has(id))]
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

/** More columns than this are counted instead of named, so the line above the grid stays short */
const MAX_NAMED = 3

function filteredBy(filters: ColumnFilters): string {
  const names = COLUMN_ORDER.filter((field) => filters[field] !== undefined).map((field) => COLUMN_LABEL[field])
  if (names.length > MAX_NAMED) return `${names.length} columns`
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * The line above the grid while a sort, a filter or both are on; '' when neither is. A locked
 * month has no blank rows or moves to explain.
 */
export function viewNotice(sort: ColumnSort | null, filters: ColumnFilters | null, isLocked: boolean): string {
  const parts = [
    sort && `sorted by ${COLUMN_LABEL[sort.field]}, ${ORDER_WORDS[sort.field][sort.direction === 'ascending' ? 0 : 1]}`,
    filters && `filtered by ${filteredBy(filters)}`,
  ].filter(Boolean)
  if (parts.length === 0) return ''
  const what = parts.join(', and ')
  const view = `${what[0].toUpperCase()}${what.slice(1)}. This is only a view: your row order and balances stay the same.`
  if (isLocked) return view
  return `${view} Blank rows are hidden. Rows can't be cut, copied or pasted, because their places here aren't their places in the register.`
}
