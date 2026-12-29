import { describe, it, expect } from 'vitest'
import { computeRunningBalance } from '@/lib/balance'
import type { DbTransaction, Transaction } from '@/types'
import { COLUMN_LABEL, COLUMN_ORDER, type GridField } from './gridModel'
import { nextSort, sortRows, viewNotice, visibleRowIds, type ColumnSort } from './sortView'

// Sorting the register by a column, as a view (#129, SPEC §16)

function row(id: string, date: string, row_order: number, over: Partial<DbTransaction> = {}): DbTransaction {
  return {
    id, register_id: 'reg', row_order, check_number: null, date, description: id,
    status: 'recorded', debit: null, credit: null, notes: null, scheduled_date: null,
    confirmation_number: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
    ...over,
  }
}

// Opening 1000. In register order: 100 and 9 catch amounts compared as text; the two 12.50s and the
// two entries on Dec 5 are ties; the void row has no balance.
const STORED = [
  row('Rent', '2026-12-01', 1, { debit: 100, status: 'cleared', check_number: 1002, notes: 'December' }),
  row('coffee', '2026-12-05', 5, { debit: 9, status: 'pending', confirmation_number: 'A10' }),
  row('Pay', '2026-12-05', 6, { credit: 500, status: 'cleared' }),
  row('Mistake', '2026-12-08', 2, { debit: 70, status: 'void', check_number: 999 }),
  row('Bus', '2026-12-12', 4, { debit: 12.5, confirmation_number: 'A9' }),
  row('Art', '2026-12-20', 3, { debit: 12.5, status: 'scheduled', scheduled_date: '2026-12-28' }),
]
const ROWS = computeRunningBalance(1000, STORED)
const REGISTER_ORDER = ['Rent', 'coffee', 'Pay', 'Mistake', 'Bus', 'Art']
const REAL_BALANCES = { Rent: 900, coffee: 891, Pay: 1391, Mistake: null, Bus: 1378.5, Art: 1366 }

const ids = (rows: { id: string }[]) => rows.map((r) => r.id)
const sorted = (field: GridField, direction: ColumnSort['direction']) => ids(sortRows(ROWS, { field, direction }))
const EVERY_SORT = COLUMN_ORDER.flatMap((field): ColumnSort[] => [
  { field, direction: 'ascending' },
  { field, direction: 'descending' },
])

describe('nextSort: header clicks', () => {
  it('sorts ascending, then descending, then clears', () => {
    const first = nextSort(null, 'debit')
    const second = nextSort(first, 'debit')
    expect(first).toEqual({ field: 'debit', direction: 'ascending' })
    expect(second).toEqual({ field: 'debit', direction: 'descending' })
    expect(nextSort(second, 'debit')).toBeNull()
  })

  it('starts ascending on another column', () => {
    expect(nextSort({ field: 'debit', direction: 'descending' }, 'date')).toEqual({ field: 'date', direction: 'ascending' })
  })
})

describe('sortRows', () => {
  it.each(EVERY_SORT)('$field $direction: every row keeps its real balance', (sort) => {
    const view = sortRows(ROWS, sort)
    expect(ids(view).sort()).toEqual([...REGISTER_ORDER].sort())
    expect(Object.fromEntries(view.map((r) => [r.id, r.balance]))).toEqual(REAL_BALANCES)
  })

  it.each(EVERY_SORT)('$field $direction: the saved order is not touched', (sort) => {
    const before = structuredClone(ROWS)
    const view = sortRows(ROWS, sort)
    expect(ROWS).toEqual(before)
    for (const r of view) expect(r.row_order).toBe(STORED.find((s) => s.id === r.id)!.row_order)
  })

  it('compares amounts as numbers, with empty cells last and ties in register order, both ways', () => {
    expect(sorted('debit', 'ascending')).toEqual(['coffee', 'Bus', 'Art', 'Mistake', 'Rent', 'Pay'])
    expect(sorted('debit', 'descending')).toEqual(['Rent', 'Mistake', 'Bus', 'Art', 'coffee', 'Pay'])
    expect(sorted('credit', 'descending')).toEqual(['Pay', 'Rent', 'coffee', 'Mistake', 'Bus', 'Art'])
  })

  it('sorts balances by the engine’s figure, with a void row last', () => {
    expect(sorted('balance', 'ascending')).toEqual(['coffee', 'Rent', 'Art', 'Bus', 'Pay', 'Mistake'])
    expect(sorted('balance', 'descending')).toEqual(['Pay', 'Bus', 'Art', 'Rent', 'coffee', 'Mistake'])
  })

  it('puts a balance of zero or below among the numbers, not with the empty cells', () => {
    const rows: Transaction[] = computeRunningBalance(10, [
      row('a', '2026-12-01', 1, { debit: 10 }),
      row('b', '2026-12-02', 2, { debit: 5 }),
      row('c', '2026-12-03', 3, { credit: 50 }),
    ])
    expect(ids(sortRows(rows, { field: 'balance', direction: 'ascending' }))).toEqual(['b', 'a', 'c'])
    expect(ids(sortRows(rows, { field: 'balance', direction: 'descending' }))).toEqual(['c', 'a', 'b'])
  })

  it('treats balances that read the same as equal, whatever the float sums leave behind', () => {
    // b and e both read $0.30
    const rows = computeRunningBalance(0, [
      row('a', '2026-12-01', 1, { credit: 0.1 }),
      row('b', '2026-12-02', 2, { credit: 0.2 }),
      row('c', '2026-12-03', 3, { credit: 0.5 }),
      row('d', '2026-12-04', 4, { debit: 0.8 }),
      row('e', '2026-12-05', 5, { credit: 0.3 }),
    ])
    expect(rows[1].balance).not.toBe(rows[4].balance)
    expect(ids(sortRows(rows, { field: 'balance', direction: 'ascending' }))).toEqual(['d', 'a', 'b', 'e', 'c'])
    expect(ids(sortRows(rows, { field: 'balance', direction: 'descending' }))).toEqual(['c', 'b', 'e', 'a', 'd'])
  })

  it('sorts dates by day, keeping register order within a day', () => {
    expect(sorted('date', 'ascending')).toEqual(REGISTER_ORDER)
    expect(sorted('date', 'descending')).toEqual(['Art', 'Bus', 'Mistake', 'coffee', 'Pay', 'Rent'])
    expect(sorted('scheduled_date', 'ascending')[0]).toBe('Art')
  })

  it('sorts text without minding capitals, and numbers inside text by size', () => {
    expect(sorted('description', 'ascending')).toEqual(['Art', 'Bus', 'coffee', 'Mistake', 'Pay', 'Rent'])
    expect(sorted('confirmation_number', 'ascending').slice(0, 2)).toEqual(['Bus', 'coffee'])
    expect(sorted('check_number', 'ascending').slice(0, 2)).toEqual(['Mistake', 'Rent'])
    expect(sorted('notes', 'descending')[0]).toBe('Rent')
  })

  it('sorts statuses in SPEC §7’s order', () => {
    expect(sorted('status', 'ascending')).toEqual(['Bus', 'Art', 'coffee', 'Rent', 'Pay', 'Mistake'])
    expect(sorted('status', 'descending')).toEqual(['Mistake', 'Rent', 'Pay', 'coffee', 'Art', 'Bus'])
  })
})

describe('visibleRowIds', () => {
  const BLANKS = ['blank 1', 'blank 2', 'blank 3']
  const byDebit: ColumnSort = { field: 'debit', direction: 'ascending' }
  const none = () => false

  it('hides the blank rows while sorted, and clearing brings back register order and the blanks', () => {
    expect(visibleRowIds(ROWS, BLANKS, byDebit, null, none, null, null)).toEqual(sorted('debit', 'ascending'))
    expect(visibleRowIds(ROWS, BLANKS, null, null, none, null, null)).toEqual([...REGISTER_ORDER, ...BLANKS])
  })

  it('keeps a started, unsaved row at the bottom of a sorted register', () => {
    expect(visibleRowIds(ROWS, BLANKS, byDebit, null, (id) => id === 'blank 2', null, null)).toEqual([
      ...sorted('debit', 'ascending'), 'blank 2',
    ])
  })

  it('keeps every row in place while the grid has the focus, then sorts again', () => {
    const kept = sorted('debit', 'ascending')
    // Saved meanwhile: coffee goes from the lowest amount to the highest
    const saved = ROWS.map((r) => (r.id === 'coffee' ? { ...r, debit: 900 } : r))
    expect(visibleRowIds(saved, BLANKS, byDebit, null, none, null, kept)).toEqual(kept)
    expect(visibleRowIds(saved, BLANKS, byDebit, null, none, null, null)).toEqual(['Bus', 'Art', 'Mistake', 'Rent', 'coffee', 'Pay'])
  })

  it('keeps an emptied new row while the grid has the focus, and shows rows it did not know', () => {
    const kept = [...sorted('debit', 'ascending').filter((id) => id !== 'Bus'), 'blank 1', 'gone']
    expect(visibleRowIds(ROWS, BLANKS, byDebit, null, none, null, kept)).toEqual([...kept.slice(0, -1), 'Bus'])
  })

  describe('with a filter (#151)', () => {
    const twelveFifty = (r: Transaction) => r.debit === 12.5 // Bus, Art
    const nothing = () => false

    it('shows the matches in register order, hides the rest and the blank rows, and clearing brings all back', () => {
      expect(visibleRowIds(ROWS, BLANKS, null, twelveFifty, none, null, null)).toEqual(['Bus', 'Art'])
      expect(visibleRowIds(ROWS, BLANKS, null, null, none, null, null)).toEqual([...REGISTER_ORDER, ...BLANKS])
    })

    it('shows the matches in sorted order when a sort is on too', () => {
      const byName: ColumnSort = { field: 'description', direction: 'ascending' }
      expect(visibleRowIds(ROWS, BLANKS, byName, twelveFifty, none, null, null)).toEqual(['Art', 'Bus'])
    })

    it('never hides a started, unsaved row', () => {
      expect(visibleRowIds(ROWS, BLANKS, null, nothing, (id) => id === 'blank 2', null, null)).toEqual(['blank 2'])
    })

    it('keeps an entry that stops matching, in its place, while the grid has the focus', () => {
      const saved = ROWS.map((r) => (r.id === 'Bus' ? { ...r, debit: 80 } : r))
      expect(visibleRowIds(saved, BLANKS, null, twelveFifty, none, null, ['Bus', 'Art'])).toEqual(['Bus', 'Art'])
      expect(visibleRowIds(saved, BLANKS, null, twelveFifty, none, null, null)).toEqual(['Art'])
    })

    it('shows an entry that starts matching below the kept rows, so none of them moves', () => {
      const saved = ROWS.map((r) => (r.id === 'Rent' ? { ...r, debit: 12.5 } : r))
      expect(visibleRowIds(saved, BLANKS, null, twelveFifty, none, null, ['Bus', 'Art'])).toEqual(['Bus', 'Art', 'Rent'])
      expect(visibleRowIds(saved, BLANKS, null, twelveFifty, none, null, null)).toEqual(['Rent', 'Bus', 'Art'])
    })

    it('shows no rows when nothing matches', () => {
      expect(visibleRowIds(ROWS, BLANKS, null, nothing, none, null, null)).toEqual([])
    })
  })

  it('shows nothing but the notice for a sorted empty month', () => {
    expect(visibleRowIds([], BLANKS, byDebit, null, none, null, null)).toEqual([])
  })
})

describe('viewNotice', () => {
  it('says nothing when no sort and no filter is on', () => {
    expect(viewNotice(null, null, false)).toBe('')
  })

  it.each(EVERY_SORT)('$field $direction: names the column and says it is only a view', (sort) => {
    const text = viewNotice(sort, null, false)
    expect(text).toContain(`Sorted by ${COLUMN_LABEL[sort.field]}, `)
    expect(text).toContain('only a view')
  })

  it('tells the two directions apart', () => {
    for (const field of COLUMN_ORDER) {
      expect(viewNotice({ field, direction: 'ascending' }, null, false)).not.toBe(viewNotice({ field, direction: 'descending' }, null, false))
    }
  })

  it('names the filtered columns in screen order, and counts more than three', () => {
    expect(viewNotice(null, { notes: 'a' }, false)).toMatch(/^Filtered by Notes\. This is only a view/)
    expect(viewNotice(null, { credit: '5', date: '22' }, false)).toMatch(/^Filtered by Date and Credit\. /)
    expect(viewNotice(null, { notes: 'a', credit: '5', date: '22' }, false)).toMatch(/^Filtered by Date, Credit and Notes\. /)
    expect(viewNotice(null, { notes: 'a', credit: '5', date: '22', status: 'void' }, false)).toMatch(/^Filtered by 4 columns\. /)
  })

  it('names both when a sort and a filter are on', () => {
    expect(viewNotice({ field: 'debit', direction: 'ascending' }, { description: 'a' }, false)).toMatch(
      /^Sorted by Debit, lowest first, and filtered by Description\. This is only a view/,
    )
  })

  it('says why rows can’t be moved, except in a locked month, where they never can', () => {
    for (const [sort, filters] of [[{ field: 'debit', direction: 'ascending' }, null], [null, { debit: '5' }]] as const) {
      expect(viewNotice(sort, filters, false)).toContain("can't be cut, copied or pasted, because")
      expect(viewNotice(sort, filters, true)).not.toContain('pasted')
    }
  })
})
