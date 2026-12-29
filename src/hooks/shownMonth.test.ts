import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import type { DbRegister, DbTransaction } from '@/types'

import { rereadIfOutOfDate } from './shownMonth'

// SPEC §11, A Window That Is Out of Date (#175)

const november = {
  id: 'nov', account_id: 'acc', month: 11, year: 2026, opening_balance: 1000, is_manual_opening: true,
  month_status: 'open', is_locked: false, last_closed_type: null,
} as DbRegister
const water = { id: 'water', debit: 30, updated_at: '2026-11-02T10:00:00Z' } as DbTransaction
const stored = { register: november, transactions: [water] }

const MONTH = ['register', 'acc', 11, 2026]
const ENTRIES = ['transactions', 'nov']

let client: QueryClient
let reread: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  client = new QueryClient()
  reread = vi.spyOn(client, 'invalidateQueries')
})
const show = (register: Partial<DbRegister> = {}, transactions: DbTransaction[] = [water]) => {
  client.setQueryData(MONTH, { ...november, ...register })
  client.setQueryData(ENTRIES, transactions)
}
const readAgain = () => reread.mock.calls.map((call: unknown[]) => (call[0] as { queryKey: unknown }).queryKey)

describe('rereadIfOutOfDate', () => {
  it('reads nothing when the screen shows what is stored', () => {
    show()
    rereadIfOutOfDate(client, stored)
    expect(readAgain()).toEqual([])
  })

  it('reads the month again when its opening changed in another window', () => {
    show({ opening_balance: 100 })
    rereadIfOutOfDate(client, stored)
    expect(readAgain()).toEqual([MONTH])
  })

  it('reads the month again when it was closed in another window', () => {
    show()
    rereadIfOutOfDate(client, { ...stored, register: { ...november, month_status: 'soft_closed', is_locked: true, last_closed_type: 'soft' } })
    expect(readAgain()).toEqual([MONTH])
  })

  it('ready to close or open is no difference: the app moves between them by itself', () => {
    show({ month_status: 'ready_to_close' })
    rereadIfOutOfDate(client, stored)
    expect(readAgain()).toEqual([])
  })

  it.each([
    ['changed', [{ ...water, debit: 20, updated_at: '2026-11-01T10:00:00Z' }]],
    ['added', []],
    ['missing', [water, { ...water, id: 'gas' }]],
  ])('reads the entries again when one was %s in another window', (_what, shown) => {
    show({}, shown as DbTransaction[])
    rereadIfOutOfDate(client, stored)
    expect(readAgain()).toEqual([ENTRIES])
  })

  it('shows what is stored by then, not the amounts it was given', () => {
    show({ opening_balance: 100 })
    rereadIfOutOfDate(client, stored)
    expect(client.getQueryData<DbRegister>(MONTH)?.opening_balance).toBe(100)
    expect(client.getQueryState(MONTH)?.isInvalidated).toBe(true)
  })

  it('leaves a month alone that is being read already', async () => {
    show({ opening_balance: 100 })
    let answer: (register: DbRegister) => void = () => undefined
    const reading = client.fetchQuery({ queryKey: MONTH, queryFn: () => new Promise<DbRegister>((resolve) => { answer = resolve }) })
    rereadIfOutOfDate(client, stored)
    expect(readAgain()).toEqual([])
    answer(november)
    await reading
  })

  it('leaves a month alone that was never on screen', () => {
    rereadIfOutOfDate(client, stored)
    expect(readAgain()).toEqual([])
    expect(client.getQueryData(MONTH)).toBeUndefined()
  })
})
