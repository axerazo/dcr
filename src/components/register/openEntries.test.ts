import { describe, it, expect } from 'vitest'
import type { DbTransaction, TransactionStatus } from '@/types'
import { isMonthOver, openEntriesOf, openEntriesText, openMonthName, twoMonthsBefore } from './openEntries'

// What the next month says about entries that haven't cleared (SPEC §11, #177)

const NOVEMBER = { month: 11, year: 2026 }

const entry = (status: TransactionStatus, amounts: { debit?: number; credit?: number }): DbTransaction => ({
  id: `${status}-${amounts.debit ?? 0}-${amounts.credit ?? 0}`, register_id: 'nov', row_order: 1,
  check_number: null, date: '2026-11-05', description: 'Entry', status,
  debit: amounts.debit ?? null, credit: amounts.credit ?? null, notes: null, scheduled_date: null,
  confirmation_number: null, created_at: '2026-11-05T00:00:00Z', updated_at: '2026-11-05T00:00:00Z',
})

describe('twoMonthsBefore', () => {
  it('gives the two calendar months right before, in calendar order', () => {
    expect(twoMonthsBefore({ month: 12, year: 2026 })).toEqual([{ month: 10, year: 2026 }, NOVEMBER])
  })

  it('crosses the year end', () => {
    expect(twoMonthsBefore({ month: 1, year: 2027 })).toEqual([NOVEMBER, { month: 12, year: 2026 }])
    expect(twoMonthsBefore({ month: 2, year: 2027 })).toEqual([{ month: 12, year: 2026 }, { month: 1, year: 2027 }])
  })
})

describe('isMonthOver', () => {
  const december = { month: 12, year: 2026 }

  it('December is not over on its last day, up to the last minute', () => {
    expect(isMonthOver(december, new Date(2026, 11, 30))).toBe(false)
    expect(isMonthOver(december, new Date(2026, 11, 31, 23, 59, 59))).toBe(false)
  })

  it('December is over from January 1, local time', () => {
    expect(isMonthOver(december, new Date(2027, 0, 1, 0, 0, 0))).toBe(true)
  })

  it('a month of the year before is over, a later month is not', () => {
    expect(isMonthOver(NOVEMBER, new Date(2026, 11, 1))).toBe(true)
    expect(isMonthOver({ month: 1, year: 2027 }, new Date(2026, 11, 31))).toBe(false)
    expect(isMonthOver({ month: 12, year: 2025 }, new Date(2026, 0, 15))).toBe(true)
  })
})

describe('openEntriesOf', () => {
  it('counts every entry that is not cleared or void, and adds up its money in and out', () => {
    const open = openEntriesOf(NOVEMBER, [
      entry('recorded', { credit: 200 }),
      entry('scheduled', { debit: 10 }),
      entry('in_flight', { debit: 20 }),
      entry('pending', { debit: 10 }),
      entry('cleared', { debit: 500 }),
      entry('cleared', { credit: 700 }),
      entry('void', { debit: 900 }),
      entry('void', { credit: 900 }),
    ])
    expect(open).toEqual({ ...NOVEMBER, count: 4, moneyIn: 200, moneyOut: 40 })
  })

  it('is null once everything is cleared or void, and for a month without entries', () => {
    expect(openEntriesOf(NOVEMBER, [entry('cleared', { debit: 5 }), entry('void', { credit: 5 })])).toBeNull()
    expect(openEntriesOf(NOVEMBER, [])).toBeNull()
  })
})

describe('openEntriesText', () => {
  const text = (count: number, moneyIn: number, moneyOut: number) =>
    openEntriesText({ ...NOVEMBER, count, moneyIn, moneyOut })

  it('gives the count and the money both ways', () => {
    expect(text(2, 200, 40)).toBe('still has 2 open entries: $200.00 coming in, $40.00 going out')
  })

  it('says "1 open entry", and leaves out a side without money', () => {
    expect(text(1, 0, 1234.5)).toBe('still has 1 open entry: $1,234.50 going out')
    expect(text(1, 75, 0)).toBe('still has 1 open entry: $75.00 coming in')
    expect(text(1, 0, 0)).toBe('still has 1 open entry')
  })

  it('shows whole cents for a sum of cents', () => {
    expect(text(2, 0.1 + 0.2, 0)).toBe('still has 2 open entries: $0.30 coming in')
  })
})

describe('openMonthName', () => {
  it('adds the year only when it is not the year on screen', () => {
    expect(openMonthName(NOVEMBER, 2026)).toBe('November')
    expect(openMonthName(NOVEMBER, 2027)).toBe('November 2026')
  })
})
