// ============================================================
// Data for the carry-forward (SPEC §11; #87, #168) and for a new month (#169).
//
// Loads the later months a carry gets to, with their rows, in the shape
// carryForward (src/lib/rollover.ts) takes, and saves one new opening. Loads the
// month a new month starts from the same way. It reads the database itself: the
// screen has only the month right after this one, and it can hold amounts that
// are no longer right (#162).
// ============================================================

import { supabase } from '@/lib/supabase'
import { mostRecentRegisterBefore } from '@/hooks/useRegister'
import { fetchTransactions } from '@/hooks/useTransactions'
import { carryReach, type CarryForwardMonth, type CarrySource, type CarryStep, type OpeningUpdate } from '@/lib/rollover'
import type { DbRegister } from '@/types'

// Each request gets this long. A carry without an answer ends as failed, instead of saving an old
// amount much later, over a newer one.
const ANSWER_WITHIN_MS = 10_000
const inTime = () => AbortSignal.timeout(ANSWER_WITHIN_MS)
/** The signal alone doesn't end the wait for a new sign-in token, which comes before a request. */
export async function answerInTime<T>(ask: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const signal = inTime()
  const tooLate = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  return Promise.race([ask(signal), tooLate])
}
const readEntries = (registerId: string, notCached: string) =>
  answerInTime(() => fetchTransactions(registerId, notCached))

/**
 * The later months a carry from `source` gets to, in order, and the one it stops
 * at, if any. `source` can say how the month will be once it is closed or
 * re-locked. `handedOver`: the month whose opening that same close sets, so it
 * no longer counts as entered by hand (#173).
 */
export async function fetchCarryForwardMonths(
  step: CarryStep,
  source: CarrySource & Pick<DbRegister, 'account_id'>,
  handedOver?: string,
): Promise<CarryForwardMonth<DbRegister>[]> {
  const notCached = crypto.randomUUID() // see storedMonth.ts
  const { data, error } = await supabase
    .from('registers')
    .select('*')
    .eq('account_id', source.account_id)
    .or(`year.gt.${source.year},and(year.eq.${source.year},month.gt.${source.month})`)
    .neq('id', notCached)
    .order('year', { ascending: true })
    .order('month', { ascending: true })
    .abortSignal(inTime())
  if (error) throw error

  const laterMonths = ((data ?? []) as DbRegister[]).map((later) =>
    later.id === handedOver ? { ...later, is_manual_opening: false } : later,
  )
  const { months, stoppedAt } = carryReach(step, source, laterMonths)
  // One query per register, so no month's rows are cut off by a response row cap.
  const read = await Promise.all(
    months.map(async (register) => ({
      register,
      transactions: await readEntries(register.id, notCached),
    })),
  )
  // Nothing is carried out of the month it stops at, so its rows don't matter
  return stoppedAt ? [...read, { register: stoppedAt.register, transactions: [] }] : read
}

/** A month and its rows as they are stored now. */
export async function fetchCarrySource(registerId: string): Promise<CarryForwardMonth<DbRegister>> {
  const notCached = crypto.randomUUID()
  const [{ data, error }, transactions] = await Promise.all([
    supabase.from('registers').select('*').eq('id', registerId).neq('id', notCached).abortSignal(inTime()).single(),
    readEntries(registerId, notCached),
  ])
  if (error) throw error
  return { register: data as DbRegister, transactions }
}

/**
 * The month a new month starts from, and its rows, as they are stored now: the most recent one
 * before it that has a register (SPEC §11; #169). Looked up again here, because another month can
 * have been created since the new one was opened.
 */
export async function fetchNewMonthSource(
  { account_id, month, year }: Pick<DbRegister, 'account_id' | 'month' | 'year'>,
): Promise<CarryForwardMonth<DbRegister>> {
  const notCached = crypto.randomUUID()
  const { data, error } = await mostRecentRegisterBefore(account_id, month, year, notCached)
    .abortSignal(inTime())
    .single()
  if (error) throw error
  const register = data as DbRegister
  return { register, transactions: await readEntries(register.id, notCached) }
}

/**
 * Saves one carried opening. Never over an opening entered by hand, also when
 * that happened after the months were read: null then, and nothing is saved.
 */
export async function saveCarriedOpening({ registerId, after }: OpeningUpdate): Promise<DbRegister | null> {
  const { data, error } = await supabase
    .from('registers')
    .update({ opening_balance: after })
    .eq('id', registerId)
    .eq('is_manual_opening', false)
    .select()
    .abortSignal(inTime())
    .maybeSingle()
  if (error) throw error
  return data as DbRegister | null
}
