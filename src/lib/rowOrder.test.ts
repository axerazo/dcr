import { describe, it, expect } from 'vitest'
import { computeClosingBalance, computeRunningBalance, currencyEq } from './balance'
import {
  compareRegisterRows,
  nextRowOrder,
  placeAbove,
  rowOrderForDateChange,
  sortRegisterRows,
  withRowOrderForDateChange,
} from './rowOrder'
import type { DbTransaction } from '@/types'

// Register row order (SPEC §11, ADR 0001, #126): date, then row_order within a date.

function tx(
  id: string,
  date: string,
  row_order: number,
  amounts: { debit?: number; credit?: number } = {},
  created_at = '2026-11-01T00:00:00Z',
): DbTransaction {
  return {
    id,
    register_id: 'reg-1',
    row_order,
    check_number: null,
    date,
    description: `Row ${id}`,
    status: 'cleared',
    debit: amounts.debit ?? null,
    credit: amounts.credit ?? null,
    notes: null,
    scheduled_date: null,
    created_at,
    updated_at: created_at,
  }
}

describe('sortRegisterRows (#126)', () => {
  it('lists rows on different dates by date, whatever their row_order', () => {
    // row_order runs against the dates on purpose
    const rows = [
      tx('d20', '2026-11-20', 1),
      tx('d05', '2026-11-05', 2),
      tx('d12', '2026-11-12', 3),
    ]
    expect(sortRegisterRows(rows).map((r) => r.id)).toEqual(['d05', 'd12', 'd20'])
  })

  it('lists rows on the same date by row_order, not by when they were created', () => {
    // created_at runs against row_order on purpose: row_order wins
    const rows = [
      tx('wendys', '2026-11-12', 9, {}, '2026-11-12T08:00:00Z'),
      tx('gas', '2026-11-12', 4, {}, '2026-11-12T20:00:00Z'),
      tx('walmart', '2026-11-12', 7, {}, '2026-11-12T09:00:00Z'),
    ]
    expect(sortRegisterRows(rows).map((r) => r.id)).toEqual(['gas', 'walmart', 'wendys'])
  })

  it('mixes both: date first, row_order inside each date', () => {
    const rows = [
      tx('b2', '2026-11-03', 1),
      tx('a1', '2026-11-01', 6),
      tx('b1', '2026-11-03', 8),
      tx('a2', '2026-11-01', 9),
      tx('b0', '2026-11-03', 0),
    ]
    expect(sortRegisterRows(rows).map((r) => r.id)).toEqual(['a1', 'a2', 'b0', 'b2', 'b1'])
  })

  it('per-row balances follow the register order, not the input order', () => {
    // Input order: row_order and dates both scrambled.
    const rows = [
      tx('late', '2026-11-20', 2, { debit: 50 }),
      tx('sameDaySecond', '2026-11-10', 5, { debit: 30 }),
      tx('early', '2026-11-02', 9, { credit: 200 }),
      tx('sameDayFirst', '2026-11-10', 3, { credit: 10 }),
    ]
    const withBalances = computeRunningBalance(1000, sortRegisterRows(rows))
    expect(withBalances.map((r) => r.id)).toEqual(['early', 'sameDayFirst', 'sameDaySecond', 'late'])
    const expected = [1200, 1210, 1180, 1130]
    withBalances.forEach((r, i) => {
      expect(currencyEq(r.balance as number, expected[i])).toBe(true)
    })
  })

  it('does not change the array it is given', () => {
    const rows = [tx('b', '2026-11-02', 1), tx('a', '2026-11-01', 2)]
    sortRegisterRows(rows)
    expect(rows.map((r) => r.id)).toEqual(['b', 'a'])
  })

  it('breaks a duplicate row_order on one date by created_at, so the order is stable', () => {
    const rows = [
      tx('second', '2026-11-12', 4, {}, '2026-11-12T10:00:00Z'),
      tx('first', '2026-11-12', 4, {}, '2026-11-12T09:00:00Z'),
    ]
    expect(sortRegisterRows(rows).map((r) => r.id)).toEqual(['first', 'second'])
    expect(compareRegisterRows(rows[0], rows[0])).toBe(0)
  })
})

describe('nextRowOrder (#126)', () => {
  it('is 1 for an empty month', () => {
    expect(nextRowOrder([])).toBe(1)
  })

  it("is the month's highest row_order + 1, whatever the dates", () => {
    expect(nextRowOrder([{ row_order: 3 }, { row_order: 12 }, { row_order: 7 }])).toBe(13)
  })

  it('a new entry lands last among the rows of its own date', () => {
    const month = [
      tx('a', '2026-11-05', 1),
      tx('b', '2026-11-10', 2),
      tx('c', '2026-11-10', 3),
      tx('d', '2026-11-20', 4),
    ]
    // New entry dated the 10th, entered after the 20th's row
    const added = tx('new', '2026-11-10', nextRowOrder(month))
    expect(sortRegisterRows([...month, added]).map((r) => r.id)).toEqual(['a', 'b', 'c', 'new', 'd'])
  })
})

describe('rowOrderForDateChange (#126)', () => {
  const month = [
    tx('a', '2026-11-05', 1),
    tx('moving', '2026-11-05', 2),
    tx('b', '2026-11-10', 3),
    tx('c', '2026-11-10', 4),
    tx('d', '2026-11-20', 5),
  ]

  it('returns null when the save does not touch Date', () => {
    expect(rowOrderForDateChange(month[1], undefined, month)).toBeNull()
  })

  it('returns null when Date is saved unchanged, so the row keeps its place', () => {
    expect(rowOrderForDateChange(month[1], '2026-11-05', month)).toBeNull()
  })

  it("gives the month's highest + 1 when Date changes", () => {
    expect(rowOrderForDateChange(month[1], '2026-11-10', month)).toBe(6)
  })

  it('a date edit lands the row last on its new date', () => {
    const newDate = '2026-11-10'
    const newOrder = rowOrderForDateChange(month[1], newDate, month)
    expect(newOrder).not.toBeNull()
    const after = month.map((r) =>
      r.id === 'moving' ? { ...r, date: newDate, row_order: newOrder as number } : r,
    )
    expect(sortRegisterRows(after).map((r) => r.id)).toEqual(['a', 'b', 'c', 'moving', 'd'])
  })

  it('a date edit to an earlier date also lands last on that date', () => {
    const edited = month[4] // 'd' on the 20th, moved back to the 5th
    const newOrder = rowOrderForDateChange(edited, '2026-11-05', month) as number
    const after = month.map((r) => (r.id === 'd' ? { ...r, date: '2026-11-05', row_order: newOrder } : r))
    expect(sortRegisterRows(after).map((r) => r.id)).toEqual(['a', 'moving', 'd', 'b', 'c'])
  })
})

describe('withRowOrderForDateChange (#126, the save payload)', () => {
  const month = [tx('a', '2026-11-05', 1), tx('b', '2026-11-10', 2), tx('c', '2026-11-20', 3)]

  it('adds row_order = highest + 1 when the save changes Date, keeping the other changes', () => {
    const changes = { date: '2026-11-20', description: 'Edited' }
    expect(withRowOrderForDateChange(month[0], changes, month)).toEqual({
      date: '2026-11-20',
      description: 'Edited',
      row_order: 4,
    })
  })

  it('sends the changes as they are when Date is saved unchanged', () => {
    const changes = { date: '2026-11-05', description: 'Edited' }
    expect(withRowOrderForDateChange(month[0], changes, month)).toEqual(changes)
  })

  it('sends the changes as they are when the save has no Date (e.g. a status change)', () => {
    const changes = { status: 'cleared' as const }
    expect(withRowOrderForDateChange(month[0], changes, month)).toEqual(changes)
  })
})

describe('placeAbove (#128)', () => {
  const month = [
    tx('early', '2026-11-05', 1, { debit: 5 }),
    tx('gas', '2026-11-12', 2, { debit: 40 }),
    tx('lunch', '2026-11-12', 5, { debit: 12 }),
    tx('groceries', '2026-11-12', 6, { credit: 7 }),
    tx('coffee', '2026-11-12', 9, { debit: 3 }),
    tx('late', '2026-11-20', 3, { debit: 100 }),
  ]
  type Placed = NonNullable<ReturnType<typeof placeAbove>>
  const apply = (rows: DbTransaction[], { changes }: Placed) =>
    sortRegisterRows(
      rows.map((r) => ({ ...r, row_order: changes.find((c) => c.id === r.id)?.to ?? r.row_order })),
    )
  const ids = (rows: DbTransaction[]) => rows.map((r) => r.id)

  it('moves a row up: it lands directly above the target and the rows between shift down', () => {
    const placed = placeAbove(month, 'groceries', 'gas', 10)!
    expect(placed).toEqual({
      rowOrder: 2,
      changes: [
        { id: 'groceries', from: 6, to: 2 },
        { id: 'gas', from: 2, to: 5 },
        { id: 'lunch', from: 5, to: 6 },
      ],
    })
    expect(ids(apply(month, placed))).toEqual(['early', 'groceries', 'gas', 'lunch', 'coffee', 'late'])
  })

  it('moves a row down: it lands directly above the target', () => {
    const placed = placeAbove(month, 'gas', 'coffee', 10)!
    expect(ids(apply(month, placed))).toEqual(['early', 'lunch', 'groceries', 'gas', 'coffee', 'late'])
    expect(placed.rowOrder).toBe(6)
  })

  it('changes balances only between the two places, and never the closing balance', () => {
    const balances = (rows: DbTransaction[]) =>
      new Map(computeRunningBalance(1000, rows).map((r) => [r.id, r.balance as number]))
    const before = balances(sortRegisterRows(month))
    const after = balances(apply(month, placeAbove(month, 'groceries', 'gas', 10)!))
    const changed = [...after].filter(([id, b]) => !currencyEq(b, before.get(id)!)).map(([id]) => id)
    // gas 955, lunch 943, groceries 950 becomes groceries 1002, gas 962, lunch 950
    expect(currencyEq(after.get('groceries')!, 1002)).toBe(true)
    expect(currencyEq(after.get('gas')!, 962)).toBe(true)
    expect(currencyEq(after.get('lunch')!, 950)).toBe(true)
    expect(changed.sort()).toEqual(['gas', 'groceries', 'lunch'])
    expect(currencyEq(computeClosingBalance(1000, month), after.get('late')!)).toBe(true)
  })

  it('needs no save when the row is already there', () => {
    expect(placeAbove(month, 'gas', 'lunch', 10)?.changes).toEqual([])
    expect(placeAbove(month, 'gas', 'gas', 10)?.changes).toEqual([])
  })

  it('refuses a target on another date, and a target that is gone', () => {
    expect(placeAbove(month, 'gas', 'late', 10)).toBeNull()
    expect(placeAbove(month, 'gas', 'nowhere', 10)).toBeNull()
  })

  it('makes room for a new row: it takes the target\'s place, and only rows below it on that date shift', () => {
    const placed = placeAbove(month, 'copy', 'groceries', 10)!
    expect(placed).toEqual({
      rowOrder: 6,
      changes: [
        { id: 'groceries', from: 6, to: 9 },
        { id: 'coffee', from: 9, to: 10 },
      ],
    })
    // Before the copy is stored, the order on screen is unchanged
    expect(ids(apply(month, placed))).toEqual(ids(sortRegisterRows(month)))
    const copy = tx('copy', '2026-11-12', placed.rowOrder)
    expect(ids(sortRegisterRows([...apply(month, placed), copy]))).toEqual([
      'early', 'gas', 'lunch', 'copy', 'groceries', 'coffee', 'late',
    ])
  })

  it('numbers the date afresh when two of its rows share a row_order', () => {
    const tied = [
      tx('a', '2026-11-12', 4, {}, '2026-11-12T08:00:00Z'),
      tx('b', '2026-11-12', 4, {}, '2026-11-12T09:00:00Z'),
      tx('c', '2026-11-12', 5),
    ]
    const placed = placeAbove(tied, 'b', 'a', 6)!
    expect(ids(apply(tied, placed))).toEqual(['b', 'a', 'c'])
    expect(placed.changes.map((c) => c.to)).toEqual([6, 7, 8])
  })

  it('works from the register order, whatever order the rows arrive in', () => {
    const placed = placeAbove([...month].reverse(), 'coffee', 'gas', 10)!
    expect(ids(apply(month, placed))).toEqual(['early', 'coffee', 'gas', 'lunch', 'groceries', 'late'])
  })
})
