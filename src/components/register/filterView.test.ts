import { describe, it, expect } from 'vitest'
import { computeRunningBalance } from '@/lib/balance'
import type { DbTransaction } from '@/types'
import { activeFilters, matchesFilters, type ColumnFilters } from './filterView'
import { STATUS_ORDER } from './gridModel'
import { visibleRowIds } from './sortView'

// Filtering the register by column, as a view (#151, SPEC §16)

function row(id: string, date: string, row_order: number, over: Partial<DbTransaction> = {}): DbTransaction {
  return {
    id, register_id: 'reg', row_order, check_number: null, date, description: id,
    status: 'recorded', debit: null, credit: null, notes: null, scheduled_date: null,
    confirmation_number: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
    ...over,
  }
}

// Opening 500
const STORED = [
  row('Rent', '2026-12-01', 1, { debit: 1250, status: 'cleared', check_number: 1002 }), //      -750.00
  row('Electric Co', '2026-12-02', 2, { debit: 145.2, status: 'pending', notes: 'Winter, late' }), // -895.20
  row('Pay', '2026-12-12', 3, { credit: 2000, status: 'cleared', confirmation_number: 'A-45x' }), //  1104.80
  row('Mistake', '2026-12-22', 4, { debit: 45, status: 'void' }), //                            no balance
  row('Gas', '2026-12-22', 5, { debit: 45, status: 'scheduled', scheduled_date: '2027-01-02' }), //   1059.80
  row('Phone', '2026-12-26', 6, { debit: 59.8, status: 'in_flight', scheduled_date: '2026-12-27' }), // 1000.00
]
const ROWS = computeRunningBalance(500, STORED)
const found = (filters: ColumnFilters) => ROWS.filter((r) => matchesFilters(r, filters)).map((r) => r.id)

describe('activeFilters', () => {
  it('leaves out the boxes that hold nothing to look for', () => {
    expect(activeFilters({})).toBeNull()
    expect(activeFilters({ description: '', notes: '   ', debit: '$', credit: ',', status: '' })).toBeNull()
    expect(activeFilters({ description: 'gas', notes: '' })).toEqual({ description: 'gas' })
  })
})

describe('matchesFilters: text, numbers and amounts', () => {
  it('finds any part of the value', () => {
    expect(found({ description: 'elec' })).toEqual(['Electric Co'])
    expect(found({ check_number: '00' })).toEqual(['Rent'])
    expect(found({ confirmation_number: '45' })).toEqual(['Pay'])
    expect(found({ debit: '45' })).toEqual(['Electric Co', 'Mistake', 'Gas']) // $145.20 too
    expect(found({ credit: '2' })).toEqual(['Pay'])
  })

  it('ignores capitals, $, commas and extra spaces, typed or shown', () => {
    expect(found({ description: 'ELECTRIC co' })).toEqual(['Electric Co'])
    expect(found({ description: ' electric  co ' })).toEqual(['Electric Co'])
    expect(found({ notes: 'winter late' })).toEqual(['Electric Co'])
    for (const debit of ['1250', '1,250', '$1,250.00', '1250.00', '$ 1250']) expect(found({ debit })).toEqual(['Rent'])
  })

  it('matches amounts as they show, cents included', () => {
    expect(found({ debit: '45.00' })).toEqual(['Mistake', 'Gas'])
    expect(found({ debit: '.20' })).toEqual(['Electric Co'])
  })

  it('matches the balance the engine gives, and a void row has none', () => {
    expect(found({ balance: '1059.80' })).toEqual(['Gas'])
    expect(found({ balance: '-' })).toEqual(['Rent', 'Electric Co'])
    expect(found({ balance: '-$895' })).toEqual(['Electric Co'])
    expect(found({ balance: '0' })).not.toContain('Mistake')
    // Exactly zero on paper, -2.8e-17 in floats: no minus is shown, so none is found (#171)
    const [, zero] = computeRunningBalance(0.3, [
      row('a', '2026-12-01', 1, { debit: 0.1 }), row('b', '2026-12-02', 2, { debit: 0.2 }),
    ])
    expect([matchesFilters(zero, { balance: '-' }), matchesFilters(zero, { balance: '0.00' })]).toEqual([false, true])
  })

  it('never finds an empty cell', () => {
    expect(found({ notes: 'null' })).toEqual([])
    expect(found({ credit: '0' })).toEqual(['Pay'])
  })

  it('takes every character as itself', () => {
    expect(found({ description: '.' })).toEqual([])
    expect(found({ description: '(' })).toEqual([])
  })
})

describe('matchesFilters: dates', () => {
  it('finds a day', () => {
    expect(found({ date: '22' })).toEqual(['Mistake', 'Gas'])
    expect(found({ date: '2' })).toEqual(['Electric Co']) // not the 12th, 22nd or 26th
    expect(found({ date: '02' })).toEqual(['Electric Co'])
  })

  it('never matches the year by itself, nor the month', () => {
    expect(found({ date: '26' })).toEqual(['Phone']) // the 26th, though every entry is in 2026
    expect(found({ date: '12' })).toEqual(['Pay']) // the 12th, though every entry is in December
    expect(found({ date: '2026' })).toEqual([])
  })

  it('finds a month and day, with or without leading zeros', () => {
    expect(found({ date: '12/22' })).toEqual(['Mistake', 'Gas'])
    expect(found({ date: '12/2' })).toEqual(['Electric Co'])
    expect(found({ date: '11/22' })).toEqual([])
    expect(found({ scheduled_date: '1/2' })).toEqual(['Gas'])
    expect(found({ scheduled_date: '01/02' })).toEqual(['Gas'])
  })

  it('keeps finding a date typed in full, at every character on the way', () => {
    expect(found({ date: '12/' })).toHaveLength(ROWS.length)
    for (const date of ['12/22/', '12/22/2', '12/22/20', '12/22/202', '12/22/2026', '12/22/26']) {
      expect(found({ date })).toEqual(['Mistake', 'Gas'])
    }
    expect(found({ date: '12/22/2025' })).toEqual([])
    for (const date of ['0', '02', '12/0', '12/02', '12/02/2026']) expect(found({ date })).toContain('Electric Co')
    expect(found({ date: '12/0' })).toEqual(['Rent', 'Electric Co']) // the 1st to the 9th
    expect(found({ scheduled_date: '0' })).toEqual(['Gas'])
  })

  it('finds nothing for what isn’t a date, and never an empty Sched. Date', () => {
    for (const date of ['00', 'dec', '12/22/2026/', '/22', '12//2026', '122']) expect(found({ date })).toEqual([])
    expect(found({ scheduled_date: '12/' })).toEqual(['Phone'])
    expect(found({ scheduled_date: '27' })).toEqual(['Phone'])
  })
})

describe('matchesFilters: status', () => {
  it.each(STATUS_ORDER)('%s: finds the entries with that status and no other', (status) => {
    expect(found({ status })).toEqual(STORED.filter((r) => r.status === status).map((r) => r.id))
  })
})

describe('matchesFilters: two boxes', () => {
  it('needs both to match', () => {
    expect(found({ debit: '45', date: '22' })).toEqual(['Mistake', 'Gas'])
    expect(found({ debit: '45', date: '22', status: 'scheduled' })).toEqual(['Gas'])
    expect(found({ debit: '45', description: 'rent' })).toEqual([])
  })
})

describe('a filter is a view', () => {
  it('changes no row: every match keeps its real balance and its saved place', () => {
    const before = structuredClone(ROWS)
    const filters: ColumnFilters = { debit: '45' }
    const ids = visibleRowIds(ROWS, [], null, (r) => matchesFilters(r, filters), () => false, null, null)
    expect(ROWS).toEqual(before)
    // From an opening of 500 over every row, not over the three shown
    expect(ids.map((id) => ROWS.find((r) => r.id === id)!.balance)).toEqual([
      expect.closeTo(-895.2, 5), null, expect.closeTo(1059.8, 5),
    ])
  })
})
