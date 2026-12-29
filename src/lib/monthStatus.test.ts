// When is a month ready to close, as far as its entries go (SPEC §11; #179)?
// What the month's status does with the answer is in rollover.test.ts
// (readyToCloseTransition).

import { describe, it, expect } from 'vitest'
import { allTransactionsCleared, pendingTransactionCount } from './monthStatus'
import { computeClosingBalance } from './balance'
import { carryForward } from './rollover'
import type { DbRegister, DbTransaction } from '@/types'

let seq = 0
function tx(status: DbTransaction['status'], amounts: { debit?: number; credit?: number } = { debit: 10 }): DbTransaction {
  seq++
  return {
    id: `tx-${seq}`,
    register_id: 'reg',
    row_order: seq,
    check_number: null,
    date: '2025-10-01',
    description: `Transaction ${seq}`,
    debit: amounts.debit ?? null,
    credit: amounts.credit ?? null,
    notes: null,
    scheduled_date: null,
    created_at: '2025-10-01T00:00:00Z',
    updated_at: '2025-10-01T00:00:00Z',
    status,
  }
}

const UNCLEARED = ['recorded', 'scheduled', 'in_flight', 'pending'] as const

describe('allTransactionsCleared', () => {
  it('no entries → false: a month without entries stays open', () => {
    expect(allTransactionsCleared([])).toBe(false)
  })
  it('only void entries → true: void counts as resolved (#179)', () => {
    expect(allTransactionsCleared([tx('void')])).toBe(true)
    expect(allTransactionsCleared([tx('void'), tx('void', { credit: 15 })])).toBe(true)
  })
  it('only cleared entries, or cleared and void ones → true', () => {
    expect(allTransactionsCleared([tx('cleared')])).toBe(true)
    expect(allTransactionsCleared([tx('cleared'), tx('void')])).toBe(true)
    expect(allTransactionsCleared([tx('void'), tx('cleared')])).toBe(true)
  })
  it.each(UNCLEARED)('one %s entry → false, whatever the others are', (status) => {
    expect(allTransactionsCleared([tx(status)])).toBe(false)
    expect(allTransactionsCleared([tx('void'), tx(status)])).toBe(false)
    expect(allTransactionsCleared([tx(status), tx('cleared'), tx('void')])).toBe(false)
  })
})

describe('pendingTransactionCount', () => {
  it('counts every entry that is neither cleared nor void', () => {
    expect(pendingTransactionCount([])).toBe(0)
    expect(pendingTransactionCount([tx('void'), tx('cleared')])).toBe(0)
    expect(pendingTransactionCount([tx('void'), ...UNCLEARED.map((s) => tx(s)), tx('cleared')])).toBe(4)
  })
})

describe('closing a month with only void entries (#179)', () => {
  // The example in the issue: October opens at 1,000 and its one 40.00 debit is voided, after
  // November (960, one 50.00 debit) was closed. December is open, at 910.
  it('ends at its opening balance, and carries it through the closed month after it', () => {
    const october = [tx('void', { debit: 40 })]
    const closing = computeClosingBalance(1000, october)
    expect(closing).toBe(1000)

    const month = (overrides: Partial<DbRegister>, transactions: DbTransaction[] = []) => ({
      register: { id: `reg-${overrides.month}`, year: 2025, is_manual_opening: false, ...overrides } as DbRegister,
      transactions,
    })
    const { updates, stoppedAt } = carryForward(
      'close',
      { month: 10, year: 2025, month_status: 'soft_closed', is_locked: true },
      closing,
      [
        month(
          { month: 11, opening_balance: 960, month_status: 'soft_closed', is_locked: true, last_closed_type: 'soft' },
          [tx('cleared', { debit: 50 })],
        ),
        month({ month: 12, opening_balance: 910, month_status: 'open', is_locked: false, last_closed_type: null }),
      ],
    )
    expect(updates.map((u) => [u.month, u.before, u.after])).toEqual([
      [11, 960, 1000],
      [12, 910, 950],
    ])
    expect(stoppedAt).toBeNull()
  })
})
