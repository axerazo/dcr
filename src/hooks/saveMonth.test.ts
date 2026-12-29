import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbRegister } from '@/types'

// What the database answers: first to the save, then to the read after a failed save
const db = vi.hoisted(() => ({ answers: [] as { data: unknown; error: unknown }[], calls: [] as unknown[][] }))
vi.mock('@/lib/supabase', () => {
  const query: Record<string, unknown> = {
    // Without an answer left, the request stays open
    then: (resolve: (answer: unknown) => void) => db.answers.length > 0 && resolve(db.answers.shift()),
  }
  for (const method of ['update', 'select', 'eq', 'neq', 'abortSignal', 'retry', 'single', 'maybeSingle'])
    query[method] = (...args: unknown[]) => {
      db.calls.push([method, ...args])
      return query
    }
  return { supabase: { from: () => query } }
})
const { holdsChanges, saveMonth } = await import('./saveMonth')

const open = {
  id: 'oct', month: 10, year: 2026, opening_balance: 100, is_manual_opening: false,
  month_status: 'ready_to_close', is_locked: false, last_closed_type: null,
} as DbRegister
const lock = { month_status: 'soft_closed', is_locked: true, last_closed_type: 'soft' } as const
const closed: DbRegister = { ...open, ...lock }
const refused = { data: null, error: { message: 'permission denied' } }

beforeEach(() => {
  db.answers = []
  db.calls = []
})

describe('saveMonth (#173)', () => {
  it('returns the stored month, and reads nothing again', async () => {
    db.answers = [{ data: closed, error: null }]
    expect(await saveMonth('oct', lock)).toEqual({ saved: closed })
    expect(db.calls).toContainEqual(['update', lock])
    expect(db.calls).toContainEqual(['eq', 'id', 'oct'])
    expect(db.calls).toContainEqual(['abortSignal', expect.any(AbortSignal)]) // it gives up by itself
    expect(db.answers).toHaveLength(0)
  })

  it('returns the error and the month as it still is when the save is refused', async () => {
    db.answers = [refused, { data: open, error: null }]
    expect(await saveMonth('oct', lock)).toEqual({ saved: null, err: refused.error, stored: open })
    // Read past every cache, and without trying again: the user is waiting
    const reading = db.calls.slice(db.calls.findIndex(([method]) => method === 'single') + 1)
    expect(reading.map(([method]) => method)).toEqual(['select', 'eq', 'neq', 'abortSignal', 'retry', 'maybeSingle'])
    expect(reading).toContainEqual(['retry', false])
  })

  it('counts as saved when only the answer was lost', async () => {
    db.answers = [refused, { data: closed, error: null }]
    expect(await saveMonth('oct', lock)).toEqual({ saved: closed })
  })

  it("says when the month couldn't be read again either", async () => {
    db.answers = [refused, { data: null, error: { message: 'Failed to fetch' } }]
    expect(await saveMonth('oct', lock)).toEqual({ saved: null, err: refused.error, stored: null })
  })
})

describe('saveMonth without an answer (#173)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('gives up, on the save and on reading the month again', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const limit = new AbortController()
      setTimeout(() => limit.abort(new Error('too late')), 0)
      return limit.signal
    })
    expect(await saveMonth('oct', lock)).toEqual({ saved: null, err: new Error('too late'), stored: null })
  })
})

describe('holdsChanges', () => {
  it('needs every change to be there', () => {
    expect(holdsChanges(closed, lock)).toBe(true)
    expect(holdsChanges(open, lock)).toBe(false)
    expect(holdsChanges({ ...closed, last_closed_type: 'hard' }, lock)).toBe(false)
  })

  it('compares an opening balance as an amount', () => {
    expect(holdsChanges(open, { opening_balance: 100.0000001, is_manual_opening: false })).toBe(true)
    expect(holdsChanges(open, { opening_balance: 100.01, is_manual_opening: false })).toBe(false)
    expect(holdsChanges(open, { opening_balance: 100, is_manual_opening: true })).toBe(false)
  })
})
