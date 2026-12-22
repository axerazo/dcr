// ============================================================
// Register row order (SPEC §11 Row Behavior; ADR 0001; #126)
//
// Within a month, rows are always listed by date. Rows that share a date keep
// the order the user sets, held in `row_order`. Only cut and paste (#128) may
// change that order, and only within the same date. The register never follows
// the bank's order.
//
//   Display order  date ascending, then row_order ascending
//   New entry      row_order = the month's highest + 1 → last on its own date
//   Date edit      row_order = the month's highest + 1 in the same save →
//                  last on its new date
//   Cut and paste  the rows between the old and new place swap row_orders (#128)
//   Copy and paste the rows from the paste down each take the next row_order, and
//                  the copy takes the one that frees up (#128)
//
// Running balances are computed by the engine (computeRunningBalance in
// balance.ts) over rows in this order; nothing here touches balances.
// Kept free of Supabase so it can be unit-tested.
// ============================================================

import type { DbTransaction } from '@/types'

type OrderedRow = { date: string; row_order: number; created_at?: string }

/**
 * Compares two rows in register display order: date, then row_order.
 * created_at breaks a tie only if two rows on one date ever share a row_order
 * (nothing allows that, but a stable order beats an arbitrary one).
 */
export function compareRegisterRows(a: OrderedRow, b: OrderedRow): number {
  // YYYY-MM-DD strings compare chronologically as text (no Date parsing, Hard rule 6)
  if (a.date !== b.date) return a.date < b.date ? -1 : 1
  if (a.row_order !== b.row_order) return a.row_order - b.row_order
  const ca = a.created_at ?? ''
  const cb = b.created_at ?? ''
  if (ca !== cb) return ca < cb ? -1 : 1
  return 0
}

/** Returns a new array in register display order. The input is not changed. */
export function sortRegisterRows<T extends OrderedRow>(rows: ReadonlyArray<T>): T[] {
  return [...rows].sort(compareRegisterRows)
}

/** The row_order for a row added to the month: the month's highest + 1, or 1 when empty. */
export function nextRowOrder(rows: ReadonlyArray<{ row_order: number }>): number {
  return rows.length > 0 ? Math.max(...rows.map((r) => r.row_order)) + 1 : 1
}

/**
 * The row_order a save must also write when it changes a row's Date, so the row
 * lands last on its new date. Returns null when the Date doesn't change (the row
 * keeps its place) or the save doesn't touch Date.
 */
export function rowOrderForDateChange(
  row: { date: string },
  newDate: string | undefined,
  monthRows: ReadonlyArray<{ row_order: number }>,
): number | null {
  if (newDate === undefined || newDate === row.date) return null
  return nextRowOrder(monthRows)
}

/**
 * The update a row save sends: the user's changes, plus the new row_order when
 * the save changes the row's Date (so the row lands last on its new date).
 */
export function withRowOrderForDateChange<C extends Partial<DbTransaction>>(
  row: { date: string },
  changes: C,
  monthRows: ReadonlyArray<{ row_order: number }>,
): C & { row_order?: number } {
  const moved = rowOrderForDateChange(row, changes.date, monthRows)
  return moved === null ? changes : { ...changes, row_order: moved }
}

/** One row's new place. `from` is what the database must still hold for the save to go through. */
export interface RowOrderChange {
  id: string
  from: number
  to: number
}

/**
 * The saves that put a row directly above `targetId` on the target's date (#128): a row that is
 * already on that date moves there; any other id is a new row. Only that date's rows change, and
 * only those whose place changes. Returns null when there is no such target, or when the row to
 * move has another date: a move never changes a date.
 *
 * `free`: the lowest row_order the month isn't using. A new row needs one more than its date has.
 */
export function placeAbove(
  monthRows: ReadonlyArray<OrderedRow & { id: string }>,
  rowId: string,
  targetId: string,
  free: number,
): { rowOrder: number; changes: RowOrderChange[] } | null {
  const target = monthRows.find((r) => r.id === targetId)
  const moving = monthRows.find((r) => r.id === rowId)
  if (!target || (moving && moving.date !== target.date)) return null

  const day = sortRegisterRows(monthRows.filter((r) => r.date === target.date))
  let places = day.map((r) => r.row_order)
  if (!moving) places.push(free)
  // Two rows sharing a place can't be told apart by swapping places, so number the day afresh
  if (new Set(places).size < places.length) places = places.map((_, i) => free + i)

  let wanted = day.map((r) => r.id)
  if (rowId !== targetId) {
    wanted = wanted.filter((id) => id !== rowId)
    wanted.splice(wanted.indexOf(targetId), 0, rowId)
  }
  const before = new Map(day.map((r) => [r.id, r.row_order]))
  return {
    rowOrder: places[wanted.indexOf(rowId)],
    changes: wanted
      .map((id, i) => ({ id, from: before.get(id), to: places[i] }))
      .filter((c): c is RowOrderChange => c.from !== undefined && c.from !== c.to),
  }
}
