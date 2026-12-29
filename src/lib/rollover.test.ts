// Characterization tests for the month roll-over decisions (SPEC §2, §11).
// Written against the RegisterView.tsx behavior before the extraction
// (#40, and #64 for the sections marked #64) and kept unchanged through it. Two cases pin current behavior
// that is logged in docs/BACKLOG.md as needs-decision — don't "fix" them
// here without that decision.

import { describe, it, expect } from 'vitest'
import {
  isArchived,
  autoCreateOpeningBalance,
  carryForward,
  carryReach,
  carriesAtOnce,
  nextMonthOf,
  prevMonthOf,
  shouldShowMismatchPrompt,
  shouldAutoCreateRegister,
  autoCarryApplies,
  shouldRearmMismatchPrompt,
  mismatchUpdateBlocked,
  shouldShowClosePrompt,
  isHappyClose,
  closePromptNote,
  closeUpdatesNextOpening,
  shouldPromoteToHardClosed,
  readyToCloseTransition,
  isCorruptArchived,
  isEditingClosedRegister,
  statusAfterUnlock,
  relockBlocked,
  statusAfterRelock,
  autoCarryNote,
  shouldShowRelockCarryNote,
  registerChanged,
  neighbourChanged,
  monthChanged,
} from './rollover'
import type { DbRegister, DbTransaction, MonthStatus } from '@/types'

// ── Fixture factories ───────────────────────────────────────────────────────

function reg(overrides: Partial<DbRegister> = {}): DbRegister {
  return {
    id: 'reg-next',
    account_id: 'acct-1',
    month: 5,
    year: 2025,
    opening_balance: 1000,
    current_bank_bal: null,
    available_bank_bal: null,
    is_locked: false,
    is_manual_opening: false,
    month_status: 'open',
    last_closed_type: null,
    created_at: '2025-05-01T00:00:00Z',
    updated_at: '2025-05-01T00:00:00Z',
    ...overrides,
  }
}

let seq = 0
function tx(overrides: Partial<DbTransaction> & { status: DbTransaction['status'] }): DbTransaction {
  seq++
  return {
    id: `tx-${seq}`,
    register_id: 'reg-src',
    row_order: seq,
    check_number: null,
    date: '2025-04-01',
    description: `Transaction ${seq}`,
    debit: null,
    credit: null,
    notes: null,
    scheduled_date: null,
    created_at: '2025-04-01T00:00:00Z',
    updated_at: '2025-04-01T00:00:00Z',
    ...overrides,
  }
}

// This month open, closing 1200; next month fresh open with opening 1000.
const thisMonth = (month_status: MonthStatus = 'open') => ({ month_status })
const base = { register: thisMonth(), nextMonthReg: reg(), closingBalance: 1200 }

/**
 * The first step of the carry from this month (April) into the next, in the shape of the
 * function that decided it before #168, so that its cases below stay as they were.
 */
function shouldAutoUpdateNextOpening({ register, nextMonthReg, closingBalance }: {
  register: { month_status: MonthStatus } | null
  nextMonthReg: DbRegister | null | undefined
  closingBalance: number | null
}): boolean {
  if (!register || closingBalance == null) return false
  const source = reg({ id: 'reg-src', month: 4, is_locked: isArchived(register), ...register })
  if (!carriesAtOnce(source)) return false
  const later = nextMonthReg ? [{ register: nextMonthReg, transactions: [] }] : []
  return carryForward('change', source, closingBalance, later).updates.length > 0
}

// ── isArchived ──────────────────────────────────────────────────────────────

describe('isArchived', () => {
  it.each<[MonthStatus, boolean]>([
    ['open', false],
    ['ready_to_close', false],
    ['soft_closed', true],
    ['hard_closed', true],
  ])('%s → %s', (month_status, expected) => {
    expect(isArchived({ month_status })).toBe(expected)
  })

  it('missing register is not archived', () => {
    expect(isArchived(null)).toBe(false)
    expect(isArchived(undefined)).toBe(false)
  })
})

// ── autoCreateOpeningBalance ────────────────────────────────────────────────

describe('autoCreateOpeningBalance', () => {
  it('carry source with no transactions → its opening balance', () => {
    expect(autoCreateOpeningBalance({ opening_balance: 500 }, [])).toBe(500)
  })

  it('carries the closing balance, status-blind', () => {
    const txs = [
      tx({ status: 'cleared', credit: 300 }),
      tx({ status: 'pending', debit: 50 }),
      tx({ status: 'scheduled', debit: 25.5 }),
    ]
    expect(autoCreateOpeningBalance({ opening_balance: 500 }, txs)).toBeCloseTo(724.5, 2)
  })

  it('ignores void rows and rows with no amount', () => {
    const txs = [
      tx({ status: 'cleared', credit: 100 }),
      tx({ status: 'void', debit: 999 }),
      tx({ status: 'recorded' }),
    ]
    expect(autoCreateOpeningBalance({ opening_balance: 500 }, txs)).toBe(600)
  })

  it('only void rows → opening balance unchanged', () => {
    expect(autoCreateOpeningBalance({ opening_balance: 500 }, [tx({ status: 'void', credit: 10 })])).toBe(500)
  })
})

// ── A change in an open month: the first step ─────────────────────────────────────────────

describe('a change in this month carries into the next one', () => {
  it('fresh open next month with a different opening → updates', () => {
    expect(shouldAutoUpdateNextOpening(base)).toBe(true)
  })

  it('no register or no next month → no update', () => {
    expect(shouldAutoUpdateNextOpening({ ...base, register: null })).toBe(false)
    expect(shouldAutoUpdateNextOpening({ ...base, nextMonthReg: undefined })).toBe(false)
  })

  it('closing balance still loading (null) → no update', () => {
    expect(shouldAutoUpdateNextOpening({ ...base, closingBalance: null })).toBe(false)
  })

  it.each<MonthStatus>(['soft_closed', 'hard_closed'])('this month %s → no update', (s) => {
    expect(shouldAutoUpdateNextOpening({ ...base, register: thisMonth(s) })).toBe(false)
  })

  // Pins current behavior — BACKLOG needs-decision: the mismatch prompt
  // requires 'open', but auto-update also runs while ready_to_close.
  it('this month ready_to_close → still updates (current behavior)', () => {
    expect(shouldAutoUpdateNextOpening({ ...base, register: thisMonth('ready_to_close') })).toBe(true)
  })

  it('balances within currencyEq tolerance → no update', () => {
    expect(shouldAutoUpdateNextOpening({ ...base, closingBalance: 1000.004 })).toBe(false)
  })

  it('balances one cent apart → updates', () => {
    expect(shouldAutoUpdateNextOpening({ ...base, closingBalance: 1000.01 })).toBe(true)
  })

  it.each<MonthStatus>(['soft_closed', 'hard_closed'])('next month archived (%s) → no update', (s) => {
    expect(shouldAutoUpdateNextOpening({ ...base, nextMonthReg: reg({ month_status: s }) })).toBe(false)
  })

  // Pins current behavior — BACKLOG needs-decision: is_locked is checked
  // here but not by the mismatch prompt.
  it('next month locked → no update', () => {
    expect(shouldAutoUpdateNextOpening({ ...base, nextMonthReg: reg({ is_locked: true }) })).toBe(false)
  })

  it('next month manually entered → no update', () => {
    expect(shouldAutoUpdateNextOpening({ ...base, nextMonthReg: reg({ is_manual_opening: true }) })).toBe(false)
  })

  it.each(['soft', 'hard'] as const)('next month previously closed (%s), now open → no update', (t) => {
    expect(shouldAutoUpdateNextOpening({ ...base, nextMonthReg: reg({ last_closed_type: t }) })).toBe(false)
  })

  it('next month ready_to_close (fresh) → updates', () => {
    expect(shouldAutoUpdateNextOpening({ ...base, nextMonthReg: reg({ month_status: 'ready_to_close' }) })).toBe(true)
  })
})

// ── shouldShowMismatchPrompt ────────────────────────────────────────────────

describe('shouldShowMismatchPrompt', () => {
  const manual = { ...base, nextMonthReg: reg({ is_manual_opening: true }), dismissedForBalance: null }

  it('manually-entered next month opening that differs → shows', () => {
    expect(shouldShowMismatchPrompt(manual)).toBe(true)
  })

  it.each(['soft', 'hard'] as const)('next month previously closed (%s), now open → shows', (t) => {
    expect(
      shouldShowMismatchPrompt({ ...manual, nextMonthReg: reg({ last_closed_type: t }) }),
    ).toBe(true)
  })

  it('fresh next month (auto-update handles it) → hidden', () => {
    expect(shouldShowMismatchPrompt({ ...manual, nextMonthReg: reg() })).toBe(false)
  })

  it('no register or no next month → hidden', () => {
    expect(shouldShowMismatchPrompt({ ...manual, register: undefined })).toBe(false)
    expect(shouldShowMismatchPrompt({ ...manual, nextMonthReg: null })).toBe(false)
  })

  it('closing balance still loading (null) → hidden', () => {
    expect(shouldShowMismatchPrompt({ ...manual, closingBalance: null })).toBe(false)
  })

  it.each<MonthStatus>(['ready_to_close', 'soft_closed', 'hard_closed'])('this month %s → hidden', (s) => {
    expect(shouldShowMismatchPrompt({ ...manual, register: thisMonth(s) })).toBe(false)
  })

  it.each<MonthStatus>(['soft_closed', 'hard_closed'])('next month archived (%s) → hidden', (s) => {
    expect(
      shouldShowMismatchPrompt({
        ...manual,
        nextMonthReg: reg({ month_status: s, is_manual_opening: true, last_closed_type: 'soft' }),
      }),
    ).toBe(false)
  })

  // Pins current behavior — BACKLOG needs-decision: is_locked does not
  // suppress the prompt.
  it('next month locked but not archived → still shows (current behavior)', () => {
    expect(
      shouldShowMismatchPrompt({ ...manual, nextMonthReg: reg({ is_manual_opening: true, is_locked: true }) }),
    ).toBe(true)
  })

  it('balances within currencyEq tolerance → hidden', () => {
    expect(shouldShowMismatchPrompt({ ...manual, closingBalance: 999.996 })).toBe(false)
  })

  it('dismissed at the current closing balance → hidden', () => {
    expect(shouldShowMismatchPrompt({ ...manual, dismissedForBalance: 1200 })).toBe(false)
  })

  it('dismissed within currencyEq tolerance of the current balance → hidden', () => {
    expect(shouldShowMismatchPrompt({ ...manual, dismissedForBalance: 1200.004 })).toBe(false)
  })

  it('dismissed at a different balance → shows again (re-arms)', () => {
    expect(shouldShowMismatchPrompt({ ...manual, dismissedForBalance: 1150 })).toBe(true)
  })
})

// ── Mutual exclusion ────────────────────────────────────────────────────────

describe('auto-update and mismatch prompt', () => {
  it('never both fire for any status/flag combination', () => {
    const statuses: MonthStatus[] = ['open', 'ready_to_close', 'soft_closed', 'hard_closed']
    const both: string[] = []
    const check = (label: string, input: Parameters<typeof shouldAutoUpdateNextOpening>[0]) => {
      if (
        shouldAutoUpdateNextOpening(input) &&
        shouldShowMismatchPrompt({ ...input, dismissedForBalance: null })
      ) both.push(label)
    }
    for (const thisStatus of statuses) {
      for (const closingBalance of [1200, 1000, null]) {
        check(`this=${thisStatus} closing=${closingBalance} next=none`, {
          register: thisMonth(thisStatus),
          nextMonthReg: null,
          closingBalance,
        })
        for (const nextStatus of statuses)
          for (const last_closed_type of [null, 'soft', 'hard'] as const)
            for (const is_manual_opening of [false, true])
              for (const is_locked of [false, true])
                check(
                  `this=${thisStatus} closing=${closingBalance} next=${nextStatus} closed=${last_closed_type} manual=${is_manual_opening} locked=${is_locked}`,
                  {
                    register: thisMonth(thisStatus),
                    nextMonthReg: reg({ month_status: nextStatus, last_closed_type, is_manual_opening, is_locked }),
                    closingBalance,
                  },
                )
      }
    }
    expect(both).toEqual([])
  })
})

// ── carryForward: a close or a re-lock (SPEC §11; #87, #168) ─────────────────

describe('carryForward from a closed month', () => {
  const october = { month: 10, year: 2025, month_status: 'soft_closed', is_locked: true } as const
  const relockCarryForward = (closing: number, later: Parameters<typeof carryForward>[3]) => {
    const { updates, stoppedAt } = carryForward('relock', october, closing, later)
    if (!stoppedAt) return { updates, stoppedAtManual: null }
    const { reason, ...stoppedAtManual } = stoppedAt
    expect(reason).toBe('manual')
    return { updates, stoppedAtManual }
  }
  // October re-locked; later months follow. Openings start at 1000.
  const month = (m: number, overrides: Partial<DbRegister> = {}, txs: DbTransaction[] = []) => ({
    register: reg({ id: `reg-${m}`, month: m, year: 2025, ...overrides }),
    transactions: txs,
  })

  it('one month: open next month with a different opening → updated, cascade ends', () => {
    const result = relockCarryForward(950, [month(11)])
    expect(result.updates).toEqual([
      { registerId: 'reg-11', month: 11, year: 2025, before: 1000, after: 950 },
    ])
    expect(result.stoppedAtManual).toBeNull()
  })

  it('multi-month chain: each archived month carries its new closing into the next', () => {
    // Nov hard_closed: −100 debit. Dec soft_closed: +40 credit. Jan open (current).
    const result = relockCarryForward(950, [
      month(11, { month_status: 'hard_closed', is_locked: true }, [tx({ status: 'cleared', debit: 100 })]),
      month(12, { month_status: 'soft_closed', is_locked: true, opening_balance: 900 }, [
        tx({ status: 'cleared', credit: 40 }),
      ]),
      month(1, { year: 2026, opening_balance: 940 }),
    ])
    expect(result.updates.map((u) => [u.registerId, u.before, u.after])).toEqual([
      ['reg-11', 1000, 950],
      ['reg-12', 900, 850],
      ['reg-1', 940, 890],
    ])
    expect(result.stoppedAtManual).toBeNull()
  })

  // Changed by #168: it ended after the first month that wasn't archived
  it('goes on through the open months after the first one, across the year end', () => {
    const result = relockCarryForward(950, [
      month(11, { month_status: 'hard_closed', is_locked: true }),
      month(12, { month_status: 'open' }, [tx({ status: 'recorded', debit: 50 })]),
      month(1, { year: 2026, month_status: 'ready_to_close' }, [tx({ status: 'cleared', credit: 5 })]),
      month(2, { year: 2026, month_status: 'open' }),
    ])
    expect(result.updates.map((u) => [u.registerId, u.after])).toEqual([
      ['reg-11', 950],
      ['reg-12', 950],
      ['reg-1', 900],
      ['reg-2', 905],
    ])
  })

  it('a closed month after an open one waits for that one to close', () => {
    const result = relockCarryForward(950, [
      month(11, { month_status: 'open' }),
      month(12, { month_status: 'soft_closed', is_locked: true, last_closed_type: 'soft' }),
      month(1, { year: 2026 }),
    ])
    expect(result.updates.map((u) => u.registerId)).toEqual(['reg-11'])
  })

  it('a month locked by itself carries like a closed one', () => {
    const later = [month(11, { month_status: 'soft_closed', is_locked: true })]
    expect(carryForward('close', { ...october, month_status: 'open' }, 950, later).updates).toHaveLength(1)
  })

  it('an unlocked (open, previously closed) month in the chain is updated and ends it', () => {
    const result = relockCarryForward(950, [
      month(11, { month_status: 'open', is_locked: false, last_closed_type: 'hard' }),
      month(12, { month_status: 'soft_closed', is_locked: true }),
    ])
    expect(result.updates.map((u) => u.registerId)).toEqual(['reg-11'])
  })

  it('a reopened month in the chain carries on into a month that follows it by itself', () => {
    const result = relockCarryForward(950, [
      month(11, { month_status: 'open', last_closed_type: 'soft' }, [tx({ status: 'cleared', debit: 50 })]),
      month(12),
      month(1, { year: 2026, last_closed_type: 'soft' }),
    ])
    expect(result.updates.map((u) => [u.registerId, u.after])).toEqual([['reg-11', 950], ['reg-12', 900]])
  })

  it('manual-opening next month → unchanged and reported', () => {
    const result = relockCarryForward(950, [month(11, { is_manual_opening: true })])
    expect(result.updates).toEqual([])
    expect(result.stoppedAtManual).toEqual({ registerId: 'reg-11', month: 11, year: 2025 })
  })

  it('manual opening later in the chain → earlier months updated, stops there', () => {
    const result = relockCarryForward(950, [
      month(11, { month_status: 'hard_closed', is_locked: true }),
      month(12, { month_status: 'soft_closed', is_locked: true, is_manual_opening: true }),
      month(1, { year: 2026 }),
    ])
    expect(result.updates.map((u) => u.registerId)).toEqual(['reg-11'])
    expect(result.stoppedAtManual).toEqual({ registerId: 'reg-12', month: 12, year: 2025 })
  })

  it('manual opening that already matches → nothing changes, nothing reported', () => {
    const result = relockCarryForward(1000, [month(11, { is_manual_opening: true })])
    expect(result).toEqual({ updates: [], stoppedAtManual: null })
  })

  it('no change: closing equals next opening → no updates', () => {
    const result = relockCarryForward(1000, [
      month(11, { month_status: 'hard_closed', is_locked: true }),
      month(12),
    ])
    expect(result).toEqual({ updates: [], stoppedAtManual: null })
  })

  it('no later months → no updates', () => {
    expect(relockCarryForward(950, [])).toEqual({ updates: [], stoppedAtManual: null })
  })

  it('void rows and rows without an amount do not count toward the carried closing', () => {
    const result = relockCarryForward(950, [
      month(11, { month_status: 'hard_closed', is_locked: true }, [
        tx({ status: 'cleared', debit: 100 }),
        tx({ status: 'void', debit: 500 }),
        tx({ status: 'cleared' }),
      ]),
      month(12, { opening_balance: 900 }),
    ])
    expect(result.updates.map((u) => [u.registerId, u.after])).toEqual([
      ['reg-11', 950],
      ['reg-12', 850],
    ])
  })

  it('carried balance within currencyEq tolerance of the opening → no update', () => {
    const result = relockCarryForward(1000.004, [month(11)])
    expect(result.updates).toEqual([])
  })

  it('carried balance one cent off → updated', () => {
    const result = relockCarryForward(999.99, [month(11)])
    expect(result.updates).toHaveLength(1)
  })

  it('a matching opening is left alone but the cascade carries on (repairs stale later months)', () => {
    // Nov already opens at 950 (e.g. an earlier re-lock failed part-way), but Dec is stale.
    const result = relockCarryForward(950, [
      month(11, { month_status: 'hard_closed', is_locked: true, opening_balance: 950 }, [
        tx({ status: 'cleared', debit: 100 }),
      ]),
      month(12, { month_status: 'soft_closed', is_locked: true, opening_balance: 1000 }),
      month(1, { year: 2026, opening_balance: 850 }),
    ])
    expect(result.updates.map((u) => [u.registerId, u.before, u.after])).toEqual([['reg-12', 1000, 850]])
  })

  it('no change anywhere in an archived chain → no updates', () => {
    const result = relockCarryForward(950, [
      month(11, { month_status: 'hard_closed', is_locked: true, opening_balance: 950 }, [
        tx({ status: 'cleared', debit: 100 }),
      ]),
      month(12, { opening_balance: 850 }),
    ])
    expect(result).toEqual({ updates: [], stoppedAtManual: null })
  })

  it('a matching manual opening mid-chain still ends the cascade, unreported', () => {
    const result = relockCarryForward(950, [
      month(11, { month_status: 'hard_closed', is_locked: true }),
      month(12, { month_status: 'soft_closed', is_locked: true, is_manual_opening: true, opening_balance: 950 }),
      month(1, { year: 2026 }),
    ])
    expect(result.updates.map((u) => u.registerId)).toEqual(['reg-11'])
    expect(result.stoppedAtManual).toBeNull()
  })

  it('a manual opening after the first non-archived month is never reached', () => {
    const result = relockCarryForward(950, [
      month(11, { month_status: 'open' }),
      month(12, { is_manual_opening: true }),
    ])
    expect(result.updates.map((u) => u.registerId)).toEqual(['reg-11'])
    expect(result.stoppedAtManual).toBeNull()
  })

  it('a close stops at a month that was closed before and is open now, and reports it', () => {
    const later = (opening_balance: number) => [
      month(11, { month_status: 'soft_closed', is_locked: true, last_closed_type: 'soft' }),
      month(12, { last_closed_type: 'soft', opening_balance }),
      month(1, { year: 2026 }),
    ]
    const result = carryForward('close', october, 950, later(700))
    expect(result.updates.map((u) => u.registerId)).toEqual(['reg-11'])
    expect(result.stoppedAt).toEqual({ registerId: 'reg-12', month: 12, year: 2025, reason: 'reopened' })
    expect(carryForward('close', october, 950, later(950)).stoppedAt).toBeNull()
  })

  it('a close and a re-lock are the same otherwise', () => {
    const later = [
      month(11, { month_status: 'hard_closed', is_locked: true, last_closed_type: 'hard' }, [tx({ status: 'cleared', debit: 100 })]),
      month(12, { month_status: 'soft_closed', is_locked: true, last_closed_type: 'soft' }),
      month(1, { year: 2026 }),
      month(2, { year: 2026 }),
    ]
    const closed = carryForward('close', october, 950, later)
    expect(closed.updates.map((u) => u.after)).toEqual([950, 850, 850, 850])
    expect(carryForward('relock', october, 950, later)).toEqual(closed)
  })

  // November has no register
  it('a missing month: the next open month opens at the closing balance before it', () => {
    const result = relockCarryForward(950, [month(12), month(1, { year: 2026 })])
    expect(result.updates.map((u) => [u.registerId, u.after])).toEqual([['reg-12', 950], ['reg-1', 950]])
  })

  it('a missing month, then a closed one → unchanged and reported (migration 012 refuses it)', () => {
    const closed = (opening_balance: number) => month(12, { month_status: 'soft_closed', is_locked: true, opening_balance })
    expect(carryForward('close', october, 950, [closed(1000), month(1, { year: 2026 })])).toEqual({
      updates: [],
      stoppedAt: { registerId: 'reg-12', month: 12, year: 2025, reason: 'gap' },
    })
    expect(carryForward('close', october, 950, [closed(950)]).stoppedAt).toBeNull()
  })

  it('December closed, January closed: right after each other', () => {
    const december = { ...october, month: 12 }
    const january = month(1, { year: 2026, month_status: 'soft_closed', is_locked: true })
    expect(carryForward('close', december, 950, [january]).updates).toHaveLength(1)
    expect(carryForward('close', december, 950, [{ ...january, register: { ...january.register, year: 2027 } }]).stoppedAt?.reason).toBe('gap')
  })
})

// ── carryForward: a change in an open month (SPEC §11; #168) ─────────────────

describe('carryForward from an open month', () => {
  const october = { month: 10, year: 2025, month_status: 'open', is_locked: false } as const
  const month = (m: number, overrides: Partial<DbRegister> = {}, txs: DbTransaction[] = []) => ({
    register: reg({ id: `reg-${m}`, month: m, year: m < 10 ? 2026 : 2025, ...overrides }),
    transactions: txs,
  })
  const ids = (...later: ReturnType<typeof month>[]) => carryForward('change', october, 950, later).updates.map((u) => u.registerId)

  it('reaches every open month, each under its new opening', () => {
    const result = carryForward('change', october, 950, [
      month(11, {}, [tx({ status: 'cleared', debit: 100 })]),
      month(12, { opening_balance: 900 }, [tx({ status: 'pending', debit: 25.5 }), tx({ status: 'void', debit: 9 })]),
      month(1, { opening_balance: 874.5 }),
    ])
    expect(result.updates.map((u) => [u.registerId, u.before, u.after])).toEqual([
      ['reg-11', 1000, 950],
      ['reg-12', 900, 850],
      ['reg-1', 874.5, 824.5],
    ])
    expect(result.stoppedAt).toBeNull()
  })

  it('an opening that already matches does not end it', () => {
    expect(ids(month(11, { opening_balance: 950 }), month(12))).toEqual(['reg-12'])
  })

  it('a missing month does not end it', () => {
    expect(ids(month(12), month(2))).toEqual(['reg-12', 'reg-2'])
  })

  it.each<[string, Partial<DbRegister>]>([
    ['entered by hand', { is_manual_opening: true }],
    ['closed', { month_status: 'soft_closed', is_locked: true, last_closed_type: 'soft' }],
    ['hard closed', { month_status: 'hard_closed', is_locked: true, last_closed_type: 'hard' }],
    ['closed before, open now', { last_closed_type: 'soft' }],
    ['locked by itself', { is_locked: true }],
  ])('stops at a month that is %s, and changes nothing after it', (_, overrides) => {
    expect(ids(month(11), month(12, overrides), month(1))).toEqual(['reg-11'])
    expect(ids(month(11, overrides), month(12))).toEqual([])
    expect(carryForward('change', october, 950, [month(11, overrides)])).toEqual({ updates: [], stoppedAt: null })
  })
})

describe('carryReach', () => {
  it('names the months it gets to and where it stops, whatever the balances', () => {
    const closed = { month_status: 'soft_closed', is_locked: true } as const
    const nov = reg({ id: 'nov', month: 11, ...closed })
    const dec = reg({ id: 'dec', month: 12, ...closed, is_manual_opening: true })
    const source = { month: 10, year: 2025, ...closed }
    expect(carryReach('close', source, [nov, dec])).toEqual({ months: [nov], stoppedAt: { register: dec, reason: 'manual' } })
    expect(carryReach('close', source, [])).toEqual({ months: [], stoppedAt: null })
  })
})

describe('carriesAtOnce', () => {
  it('open and ready_to_close, until closed or locked', () => {
    expect(carriesAtOnce(reg())).toBe(true)
    expect(carriesAtOnce(reg({ month_status: 'ready_to_close' }))).toBe(true)
    expect(carriesAtOnce(reg({ month_status: 'soft_closed', is_locked: true }))).toBe(false)
    expect(carriesAtOnce(reg({ month_status: 'hard_closed', is_locked: true }))).toBe(false)
    expect(carriesAtOnce(reg({ is_locked: true }))).toBe(false)
  })
})

describe('nextMonthOf / prevMonthOf', () => {
  it('within a year and across the year end', () => {
    expect(nextMonthOf({ month: 11, year: 2025 })).toEqual({ month: 12, year: 2025 })
    expect(nextMonthOf({ month: 12, year: 2025 })).toEqual({ month: 1, year: 2026 })
    expect(prevMonthOf({ month: 12, year: 2025 })).toEqual({ month: 11, year: 2025 })
    expect(prevMonthOf({ month: 1, year: 2026 })).toEqual({ month: 12, year: 2025 })
  })
})

// ═══ #64: decisions moved from RegisterView.tsx ═════════════════════════════
// Each section pins the RegisterView behavior before #64, including two quirks
// kept on purpose (isHappyClose's null-as-0, closeUpdatesNextOpening keying on
// is_locked). Change them only with a decision, not as a "fix".

const ALL_STATUSES: MonthStatus[] = ['open', 'ready_to_close', 'soft_closed', 'hard_closed']
const ARCHIVED: MonthStatus[] = ['soft_closed', 'hard_closed']
const NOT_ARCHIVED: MonthStatus[] = ['open', 'ready_to_close']

// ── shouldAutoCreateRegister / autoCarryApplies ─────────────────────────────

describe('shouldAutoCreateRegister', () => {
  const ready = {
    regLoading: false,
    register: null,
    carrySourceLoading: false,
    carrySource: reg({ id: 'reg-src' }),
    isSaving: false,
  }

  it('no register, carry source loaded → creates', () => {
    expect(shouldAutoCreateRegister(ready)).toBe(true)
  })

  it('register still loading → waits', () => {
    expect(shouldAutoCreateRegister({ ...ready, regLoading: true })).toBe(false)
  })

  it('register already exists → no create', () => {
    expect(shouldAutoCreateRegister({ ...ready, register: reg() })).toBe(false)
  })

  it('carry source still loading → waits', () => {
    expect(shouldAutoCreateRegister({ ...ready, carrySourceLoading: true })).toBe(false)
  })

  it('an entry or an opening balance still saving → waits (#169)', () => {
    expect(shouldAutoCreateRegister({ ...ready, isSaving: true })).toBe(false)
  })

  it('no prior register (first-ever or backfill) → no create', () => {
    expect(shouldAutoCreateRegister({ ...ready, carrySource: null })).toBe(false)
    expect(shouldAutoCreateRegister({ ...ready, carrySource: undefined })).toBe(false)
  })
})

describe('autoCarryApplies', () => {
  it('carry source exists → auto-carry ("Preparing…")', () => {
    expect(autoCarryApplies(false, reg())).toBe(true)
  })
  it('carry source still loading → auto-carry, so the Initialize form never flashes', () => {
    expect(autoCarryApplies(true, undefined)).toBe(true)
  })
  it('loaded and no prior register → Initialize form', () => {
    expect(autoCarryApplies(false, null)).toBe(false)
    expect(autoCarryApplies(false, undefined)).toBe(false)
  })
})

// ── shouldRearmMismatchPrompt / mismatchUpdateBlocked ───────────────────────

describe('shouldRearmMismatchPrompt', () => {
  it('closing balance moved away from the dismissed balance → re-arms', () => {
    expect(shouldRearmMismatchPrompt(1200, 1250)).toBe(true)
  })
  it('closing balance one cent away → re-arms', () => {
    expect(shouldRearmMismatchPrompt(1200, 1200.01)).toBe(true)
  })
  it('same balance, or within currencyEq tolerance → stays dismissed', () => {
    expect(shouldRearmMismatchPrompt(1200, 1200)).toBe(false)
    expect(shouldRearmMismatchPrompt(1200, 1200.004)).toBe(false)
  })
  it('never dismissed → nothing to re-arm', () => {
    expect(shouldRearmMismatchPrompt(null, 1200)).toBe(false)
  })
  it('closing balance still loading → no change', () => {
    expect(shouldRearmMismatchPrompt(1200, null)).toBe(false)
  })
})

describe('mismatchUpdateBlocked', () => {
  it.each(ARCHIVED)('next month %s → blocked (inline message instead)', (s) => {
    expect(mismatchUpdateBlocked(reg({ month_status: s }))).toBe(true)
  })
  it.each(NOT_ARCHIVED)('next month %s → not blocked', (s) => {
    expect(mismatchUpdateBlocked(reg({ month_status: s }))).toBe(false)
  })
  it('next month locked but not archived → not blocked (archive status decides)', () => {
    expect(mismatchUpdateBlocked(reg({ month_status: 'open', is_locked: true }))).toBe(false)
  })
})

// ── Close & Archive ─────────────────────────────────────────────────────────

describe('shouldShowClosePrompt', () => {
  it('ready_to_close, never closed, not dismissed → shows', () => {
    expect(shouldShowClosePrompt(reg({ month_status: 'ready_to_close' }), false)).toBe(true)
  })
  it('ready_to_close after a soft close → shows', () => {
    expect(
      shouldShowClosePrompt(reg({ month_status: 'ready_to_close', last_closed_type: 'soft' }), false),
    ).toBe(true)
  })
  it('dismissed → hidden', () => {
    expect(shouldShowClosePrompt(reg({ month_status: 'ready_to_close' }), true)).toBe(false)
  })
  it('previously hard closed → hidden (Re-lock instead)', () => {
    expect(
      shouldShowClosePrompt(reg({ month_status: 'ready_to_close', last_closed_type: 'hard' }), false),
    ).toBe(false)
  })
  it.each<MonthStatus>(['open', 'soft_closed', 'hard_closed'])('month %s → hidden', (s) => {
    expect(shouldShowClosePrompt(reg({ month_status: s }), false)).toBe(false)
  })
})

describe('isHappyClose', () => {
  const happy = { nextMonthReg: reg({ opening_balance: 1000 }), closingBalance: 1000, keepAcknowledged: false }

  it('no next month → happy', () => {
    expect(isHappyClose({ ...happy, nextMonthReg: null })).toBe(true)
    expect(isHappyClose({ ...happy, nextMonthReg: undefined })).toBe(true)
  })
  it.each(ARCHIVED)('next month %s with a different opening → happy (opening cannot change)', (s) => {
    expect(isHappyClose({ ...happy, nextMonthReg: reg({ month_status: s, opening_balance: 500 }) })).toBe(true)
  })
  it('balances match, or within currencyEq tolerance → happy', () => {
    expect(isHappyClose(happy)).toBe(true)
    expect(isHappyClose({ ...happy, closingBalance: 1000.004 })).toBe(true)
  })
  it('open next month with a different opening → unhappy', () => {
    expect(isHappyClose({ ...happy, closingBalance: 1200 })).toBe(false)
    expect(isHappyClose({ ...happy, closingBalance: 1000.01 })).toBe(false)
  })
  it('different opening but the user chose Keep with a reason → happy', () => {
    expect(isHappyClose({ ...happy, closingBalance: 1200, keepAcknowledged: true })).toBe(true)
  })
  it('closing balance still loading is compared as 0 (current behavior)', () => {
    expect(isHappyClose({ ...happy, closingBalance: null })).toBe(false)
    expect(isHappyClose({ ...happy, nextMonthReg: reg({ opening_balance: 0 }), closingBalance: null })).toBe(true)
  })
})

describe('closePromptNote', () => {
  const closed = { month_status: 'soft_closed', is_locked: true } as const
  const note = (nextMonthReg: DbRegister | null, closingBalance: number | null = 1200) =>
    closePromptNote({ nextMonthReg, closingBalance })

  it('says up to date only when it is', () => {
    expect(note(reg({ opening_balance: 1200 }))).toBe('up-to-date')
    expect(note(reg({ opening_balance: 1200, ...closed }))).toBe('up-to-date')
    expect(note(reg({ opening_balance: 1200.004 }))).toBe('up-to-date')
  })
  it('a closed next month that differs → closing changes it', () => {
    expect(note(reg(closed))).toBe('changes')
  })
  it('a closed next month entered by hand, or "Keep" → it stays', () => {
    expect(note(reg({ ...closed, is_manual_opening: true }))).toBe('stays')
    expect(note(reg({ is_manual_opening: true }))).toBe('stays')
  })
  it('no next month, or still loading → nothing to say', () => {
    expect(note(null)).toBeNull()
    expect(note(reg(), null)).toBeNull()
  })
})

describe('closeUpdatesNextOpening', () => {
  it('"use closing" path, next month exists and unlocked → updates', () => {
    expect(closeUpdatesNextOpening(true, reg())).toBe(true)
  })
  it('"keep" path → never updates', () => {
    expect(closeUpdatesNextOpening(false, reg())).toBe(false)
  })
  it('no next month → nothing to update', () => {
    expect(closeUpdatesNextOpening(true, null)).toBe(false)
    expect(closeUpdatesNextOpening(true, undefined)).toBe(false)
  })
  it('next month locked → no update', () => {
    expect(closeUpdatesNextOpening(true, reg({ is_locked: true }))).toBe(false)
  })
  it('keys on is_locked, not archive status (current behavior)', () => {
    expect(closeUpdatesNextOpening(true, reg({ month_status: 'soft_closed', is_locked: false }))).toBe(true)
  })
})

describe('shouldPromoteToHardClosed', () => {
  it.each(ARCHIVED)('soft_closed month, next month %s → promote', (s) => {
    expect(shouldPromoteToHardClosed(reg({ month_status: 'soft_closed' }), reg({ month_status: s }))).toBe(true)
  })
  it.each(NOT_ARCHIVED)('soft_closed month, next month %s → stays soft_closed', (s) => {
    expect(shouldPromoteToHardClosed(reg({ month_status: 'soft_closed' }), reg({ month_status: s }))).toBe(false)
  })
  it('soft_closed month, no next month → stays soft_closed', () => {
    expect(shouldPromoteToHardClosed(reg({ month_status: 'soft_closed' }), null)).toBe(false)
    expect(shouldPromoteToHardClosed(reg({ month_status: 'soft_closed' }), undefined)).toBe(false)
  })
  it.each<MonthStatus>(['open', 'ready_to_close', 'hard_closed'])('month %s → never promoted', (s) => {
    for (const next of ALL_STATUSES) {
      expect(shouldPromoteToHardClosed(reg({ month_status: s }), reg({ month_status: next }))).toBe(false)
    }
  })
  it('no month (e.g. no prior register) → nothing to promote', () => {
    expect(shouldPromoteToHardClosed(null, { month_status: 'soft_closed' })).toBe(false)
    expect(shouldPromoteToHardClosed(undefined, { month_status: 'soft_closed' })).toBe(false)
  })
  it('Close & Archive, prior month: prior soft_closed + the month just soft closed → promote', () => {
    expect(shouldPromoteToHardClosed(reg({ month_status: 'soft_closed' }), { month_status: 'soft_closed' })).toBe(true)
  })
  it('Close & Archive, this month: the month just soft closed + next month archived → promote', () => {
    expect(shouldPromoteToHardClosed({ month_status: 'soft_closed' }, reg({ month_status: 'hard_closed' }))).toBe(true)
  })
})

// ── Month status lifecycle ──────────────────────────────────────────────────

describe('readyToCloseTransition', () => {
  const cleared = [tx({ status: 'cleared', debit: 10 }), tx({ status: 'void', debit: 5 })]
  const pending = [tx({ status: 'cleared', debit: 10 }), tx({ status: 'recorded', debit: 5 })]

  it('open, every non-void row cleared → ready_to_close', () => {
    expect(readyToCloseTransition(reg({ month_status: 'open' }), cleared)).toBe('ready_to_close')
  })
  it('ready_to_close, a row no longer cleared → back to open', () => {
    expect(readyToCloseTransition(reg({ month_status: 'ready_to_close' }), pending)).toBe('open')
  })
  it('already in the right state → no move', () => {
    expect(readyToCloseTransition(reg({ month_status: 'open' }), pending)).toBeNull()
    expect(readyToCloseTransition(reg({ month_status: 'ready_to_close' }), cleared)).toBeNull()
  })
  it('no rows → not ready (stays open)', () => {
    expect(readyToCloseTransition(reg({ month_status: 'open' }), [])).toBeNull()
    expect(readyToCloseTransition(reg({ month_status: 'ready_to_close' }), [])).toBe('open')
  })
  it('only void rows → ready_to_close, and it stays there (#179)', () => {
    const one = [tx({ status: 'void', debit: 40 })]
    const two = [tx({ status: 'void', debit: 40 }), tx({ status: 'void', credit: 15 })]
    expect(readyToCloseTransition(reg({ month_status: 'open' }), one)).toBe('ready_to_close')
    expect(readyToCloseTransition(reg({ month_status: 'open' }), two)).toBe('ready_to_close')
    expect(readyToCloseTransition(reg({ month_status: 'ready_to_close' }), one)).toBeNull()
  })
  it.each(['recorded', 'scheduled', 'in_flight', 'pending'] as const)('void rows and a new %s row → back to open (#179)', (status) => {
    const rows = [tx({ status: 'void', debit: 40 }), tx({ status, debit: 5 })]
    expect(readyToCloseTransition(reg({ month_status: 'ready_to_close' }), rows)).toBe('open')
    expect(readyToCloseTransition(reg({ month_status: 'open' }), rows)).toBeNull()
  })
  it('only void rows in a month that was hard closed before → never moves (uses Re-lock)', () => {
    const rows = [tx({ status: 'void', debit: 40 })]
    expect(readyToCloseTransition(reg({ month_status: 'open', last_closed_type: 'hard' }), rows)).toBeNull()
  })
  it('previously hard closed → never moves (uses Re-lock)', () => {
    expect(readyToCloseTransition(reg({ month_status: 'open', last_closed_type: 'hard' }), cleared)).toBeNull()
    expect(readyToCloseTransition(reg({ month_status: 'ready_to_close', last_closed_type: 'hard' }), pending)).toBeNull()
  })
  it('previously soft closed and reopened → moves as usual', () => {
    expect(readyToCloseTransition(reg({ month_status: 'open', last_closed_type: 'soft' }), cleared)).toBe('ready_to_close')
  })
  it.each(ARCHIVED)('%s month → never moves', (s) => {
    expect(readyToCloseTransition(reg({ month_status: s }), cleared)).toBeNull()
    expect(readyToCloseTransition(reg({ month_status: s }), pending)).toBeNull()
  })
  it('no register → no move', () => {
    expect(readyToCloseTransition(null, cleared)).toBeNull()
    expect(readyToCloseTransition(undefined, cleared)).toBeNull()
  })
})

describe('isCorruptArchived', () => {
  it.each(ARCHIVED)('%s month with uncleared rows → corrupt', (s) => {
    expect(isCorruptArchived(reg({ month_status: s }), 1)).toBe(true)
  })
  it.each(ARCHIVED)('%s month with every row cleared → fine', (s) => {
    expect(isCorruptArchived(reg({ month_status: s }), 0)).toBe(false)
  })
  it.each(NOT_ARCHIVED)('%s month with uncleared rows → fine', (s) => {
    expect(isCorruptArchived(reg({ month_status: s }), 3)).toBe(false)
  })
  it('no register → fine', () => {
    expect(isCorruptArchived(null, 3)).toBe(false)
  })
})

describe('isEditingClosedRegister', () => {
  it('open, unlocked, previously hard closed → editing (Relock bar up)', () => {
    expect(isEditingClosedRegister(reg({ month_status: 'open', is_locked: false, last_closed_type: 'hard' }))).toBe(true)
  })
  it('previously soft closed or never closed → not editing a closed register', () => {
    expect(isEditingClosedRegister(reg({ month_status: 'open', last_closed_type: 'soft' }))).toBe(false)
    expect(isEditingClosedRegister(reg({ month_status: 'open', last_closed_type: null }))).toBe(false)
  })
  it('still locked → not editing', () => {
    expect(isEditingClosedRegister(reg({ month_status: 'open', is_locked: true, last_closed_type: 'hard' }))).toBe(false)
  })
  it.each<MonthStatus>(['ready_to_close', 'soft_closed', 'hard_closed'])('month %s → not editing', (s) => {
    expect(isEditingClosedRegister(reg({ month_status: s, is_locked: false, last_closed_type: 'hard' }))).toBe(false)
  })
  it('no register → not editing', () => {
    expect(isEditingClosedRegister(null)).toBe(false)
    expect(isEditingClosedRegister(undefined)).toBe(false)
  })
})

describe('statusAfterUnlock', () => {
  it.each(ARCHIVED)('%s month → returns to open', (s) => {
    expect(statusAfterUnlock(reg({ month_status: s }))).toBe('open')
  })
  it.each(NOT_ARCHIVED)('%s month → keeps its status', (s) => {
    expect(statusAfterUnlock(reg({ month_status: s }))).toBeNull()
  })
})

describe('relockBlocked', () => {
  it('uncleared rows → refused', () => {
    expect(relockBlocked(1)).toBe(true)
    expect(relockBlocked(4)).toBe(true)
  })
  it('every row cleared → allowed', () => {
    expect(relockBlocked(0)).toBe(false)
  })
})

describe('statusAfterRelock', () => {
  it.each<'soft' | 'hard'>(['soft', 'hard'])('closed before (%s) → returns to soft_closed', (t) => {
    expect(statusAfterRelock(reg({ last_closed_type: t }))).toBe('soft_closed')
  })
  it('never closed → keeps its status', () => {
    expect(statusAfterRelock(reg({ last_closed_type: null }))).toBeNull()
  })
})

// ── Roll-over notes ─────────────────────────────────────────────────────────

describe('autoCarryNote', () => {
  const closed = reg({ month_status: 'soft_closed', is_locked: true, last_closed_type: 'soft' })

  it.each(NOT_ARCHIVED)('%s, pending rows, next month exists → live', (s) => {
    expect(autoCarryNote(reg({ month_status: s }), 2, reg())).toBe('live')
  })
  it.each(ARCHIVED)('%s → hidden', (s) => {
    expect(autoCarryNote(reg({ month_status: s }), 2, reg())).toBeNull()
  })
  it('no pending rows → hidden', () => {
    expect(autoCarryNote(reg(), 0, reg())).toBeNull()
  })
  it('no next month → hidden', () => {
    expect(autoCarryNote(reg(), 2, null)).toBeNull()
    expect(autoCarryNote(reg(), 2, undefined)).toBeNull()
  })
  it('next month closed already → on close (#168)', () => {
    expect(autoCarryNote(reg(), 2, closed)).toBe('on-close')
  })
  it('next month closed, entered by hand → hidden (closing never changes it)', () => {
    expect(autoCarryNote(reg(), 2, { ...closed, is_manual_opening: true })).toBeNull()
  })
  it('unlocked for editing → hidden, the re-lock note shows instead', () => {
    const editing = reg({ last_closed_type: 'hard' })
    expect(autoCarryNote(editing, 2, closed)).toBeNull()
    expect(shouldShowRelockCarryNote(editing, closed)).toBe(true)
  })
})

describe('shouldShowRelockCarryNote', () => {
  const editing = reg({ month_status: 'open', is_locked: false, last_closed_type: 'hard' })

  it.each(ARCHIVED)('editing a closed month, next month %s, opening carried → shown', (s) => {
    expect(shouldShowRelockCarryNote(editing, reg({ month_status: s }))).toBe(true)
  })
  it('next month hand-entered → hidden (re-lock never changes it)', () => {
    expect(shouldShowRelockCarryNote(editing, reg({ month_status: 'hard_closed', is_manual_opening: true }))).toBe(false)
  })
  it.each(NOT_ARCHIVED)('next month %s → hidden (live carry-forward applies)', (s) => {
    expect(shouldShowRelockCarryNote(editing, reg({ month_status: s }))).toBe(false)
  })
  it('no next month → hidden', () => {
    expect(shouldShowRelockCarryNote(editing, null)).toBe(false)
  })
  it('not editing a closed month → hidden', () => {
    expect(shouldShowRelockCarryNote(reg({ month_status: 'open', last_closed_type: 'soft' }), reg({ month_status: 'hard_closed' }))).toBe(false)
    expect(shouldShowRelockCarryNote(reg({ month_status: 'hard_closed', is_locked: true, last_closed_type: 'hard' }), reg({ month_status: 'hard_closed' }))).toBe(false)
  })
})

// ── A window that is out of date (#162). New rules, not characterization. ───

describe('registerChanged (SPEC §11; #162)', () => {
  it('is false for the same register', () => {
    expect(registerChanged(reg(), reg())).toBe(false)
  })

  it.each<[string, Partial<DbRegister>]>([
    ['the opening balance', { opening_balance: 1000.01 }],
    ['an opening now entered by hand', { is_manual_opening: true }],
    ['a lock', { is_locked: true }],
    ['a close', { month_status: 'soft_closed' }],
    ['a close and reopen', { last_closed_type: 'soft' }],
  ])('is true after a change to %s, either way around', (_what, change) => {
    expect(registerChanged(reg(), reg(change))).toBe(true)
    expect(registerChanged(reg(change), reg())).toBe(true)
  })

  it('compares openings as currency, so float noise is no change', () => {
    expect(registerChanged(reg({ opening_balance: 0.3 }), reg({ opening_balance: 0.1 + 0.2 }))).toBe(false)
  })

  it('ignores open ↔ ready_to_close, which the app moves by itself when a month is opened', () => {
    expect(registerChanged(reg({ month_status: 'ready_to_close' }), reg())).toBe(false)
    expect(registerChanged(reg(), reg({ month_status: 'ready_to_close' }))).toBe(false)
  })

  it('ignores fields that say nothing about the balance or the lock', () => {
    expect(registerChanged(reg(), reg({ updated_at: '2026-01-01T00:00:00Z', current_bank_bal: 5 }))).toBe(false)
  })

  it('sees a month that was created since, and none on both sides as no change', () => {
    expect(registerChanged(null, reg())).toBe(true)
    expect(registerChanged(undefined, reg())).toBe(true)
    expect(registerChanged(reg(), null)).toBe(true)
    expect(registerChanged(undefined, null)).toBe(false)
  })
})

describe('neighbourChanged (SPEC §11; #162)', () => {
  it('ignores a new opening that the live roll-over keeps', () => {
    expect(neighbourChanged(reg(), reg({ opening_balance: 1200 }))).toBe(false)
  })

  it('is true for a new opening that was entered by hand', () => {
    const byHand = { is_manual_opening: true }
    expect(neighbourChanged(reg(byHand), reg({ ...byHand, opening_balance: 1200 }))).toBe(true)
    expect(neighbourChanged(reg(byHand), reg(byHand))).toBe(false)
  })

  it.each(['soft', 'hard'] as const)('is true for a new opening in a month that was %s closed before: a user decides about that one', (type) => {
    const reopened = { last_closed_type: type }
    expect(neighbourChanged(reg(reopened), reg({ ...reopened, opening_balance: 1200 }))).toBe(true)
    expect(neighbourChanged(reg(reopened), reg(reopened))).toBe(false)
  })

  it('is true when an opening became one entered by hand, or stopped being one', () => {
    expect(neighbourChanged(reg(), reg({ is_manual_opening: true, opening_balance: 1200 }))).toBe(true)
    expect(neighbourChanged(reg({ is_manual_opening: true }), reg())).toBe(true)
  })

  it('is true for a close or a lock, also with a new opening', () => {
    const closed = { is_locked: true, month_status: 'soft_closed', last_closed_type: 'soft' } as const
    expect(neighbourChanged(reg(), reg(closed))).toBe(true)
    expect(neighbourChanged(reg(), reg({ ...closed, opening_balance: 1200 }))).toBe(true)
  })

  it('is true for a month created since, and false when there is none on either side', () => {
    expect(neighbourChanged(null, reg())).toBe(true)
    expect(neighbourChanged(undefined, reg())).toBe(true)
    expect(neighbourChanged(reg(), null)).toBe(true)
    expect(neighbourChanged(undefined, null)).toBe(false)
  })
})

describe('monthChanged (SPEC §11, §12; #162)', () => {
  const rent = tx({ status: 'cleared', debit: 10 })
  const pay = tx({ status: 'cleared', credit: 50 })
  const shown = { register: reg(), transactions: [rent, pay] }
  const saved = (row: DbTransaction, change: Partial<DbTransaction>) => ({ ...row, ...change, updated_at: '2025-05-02T00:00:00Z' })

  it('is false when nothing changed, in whatever order the entries come', () => {
    expect(monthChanged(shown, { register: reg(), transactions: [{ ...pay }, { ...rent }] })).toBe(false)
    expect(monthChanged({ register: reg(), transactions: [] }, { register: reg(), transactions: [] })).toBe(false)
  })

  it('is true when the register changed', () => {
    expect(monthChanged(shown, { ...shown, register: reg({ opening_balance: 900 }) })).toBe(true)
    expect(monthChanged(shown, { ...shown, register: reg({ is_locked: true, month_status: 'soft_closed' }) })).toBe(true)
  })

  it.each<[string, Partial<DbTransaction>]>([
    ['its amount', { debit: 20 }],
    ['its status', { status: 'recorded' }],
    ['only its description, so the closing balance is the same', { description: 'Rent, May' }],
  ])('is true when an entry was saved with a change to %s', (_what, change) => {
    expect(monthChanged(shown, { ...shown, transactions: [saved(rent, change), pay] })).toBe(true)
  })

  it('is true when an entry was added, is gone, or was replaced', () => {
    const added = tx({ status: 'cleared', debit: 1 })
    expect(monthChanged(shown, { ...shown, transactions: [rent, pay, added] })).toBe(true)
    expect(monthChanged(shown, { ...shown, transactions: [rent] })).toBe(true)
    expect(monthChanged(shown, { ...shown, transactions: [rent, added] })).toBe(true)
  })
})
