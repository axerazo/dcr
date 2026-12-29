import { describe, expect, it, vi } from 'vitest'

// The account's later months, as the database has them
const db = vi.hoisted(() => ({ registers: [] as object[] }))
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const query: Record<string, unknown> = {
        then: (resolve: (answer: unknown) => void) =>
          resolve({ data: table === 'registers' ? db.registers : [], error: null }),
      }
      for (const method of ['select', 'eq', 'neq', 'or', 'order', 'abortSignal']) query[method] = () => query
      return query
    },
  },
}))
const { fetchCarryForwardMonths } = await import('./carryForwardData')

const later = (id: string, month: number, is_manual_opening: boolean) => ({
  id, month, year: 2026, opening_balance: 90, is_manual_opening, month_status: 'open', is_locked: false, last_closed_type: null,
})
const october = { account_id: 'a', month: 10, year: 2026, month_status: 'soft_closed', is_locked: true } as const

describe('fetchCarryForwardMonths: the month a close hands over (#173)', () => {
  it('goes on past it, although its opening is still stored as entered by hand', async () => {
    db.registers = [later('nov', 11, true), later('dec', 12, false)]
    const months = await fetchCarryForwardMonths('close', october, 'nov')
    expect(months.map(({ register }) => [register.id, register.is_manual_opening])).toEqual([['nov', false], ['dec', false]])
  })

  it('stops at any other opening entered by hand', async () => {
    db.registers = [later('nov', 11, true), later('dec', 12, false)]
    const months = await fetchCarryForwardMonths('close', october)
    expect(months.map(({ register }) => [register.id, register.is_manual_opening])).toEqual([['nov', true]])
  })
})
