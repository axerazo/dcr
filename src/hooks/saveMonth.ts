// ============================================================
// Saves whether a month is closed, locked or open (SPEC §16, When a Save Fails; #173).
//
// It asks the database itself instead of going through useUpdateRegister: without a connection
// that one waits, says nothing, and saves whenever the connection is back. Closing or reopening a
// month then is not what the user clicked for, so here it fails at once and the user is told.
// ============================================================

import { supabase } from '@/lib/supabase'
import { currencyEq } from '@/lib/balance'
import { answerInTime } from '@/hooks/carryForwardData'
import type { DbRegister } from '@/types'

export type MonthChanges = Partial<
  Pick<DbRegister, 'month_status' | 'is_locked' | 'last_closed_type' | 'opening_balance' | 'is_manual_opening'>
>

export type MonthSave =
  | { saved: DbRegister }
  /** `stored`: the month as it was read again after the save failed, or null when it couldn't be */
  | { saved: null; err: unknown; stored: DbRegister | null }

/** Does the month hold these changes? */
export function holdsChanges(month: DbRegister, changes: MonthChanges): boolean {
  const { opening_balance, ...others } = changes
  if (opening_balance !== undefined && !currencyEq(opening_balance, month.opening_balance)) return false
  return Object.entries(others).every(([field, value]) => month[field as keyof DbRegister] === value)
}

/**
 * Saves the changes, or says why not. After a failure it reads the month again: when only the
 * answer was lost, the change is there all the same, and counts as saved.
 */
export async function saveMonth(id: string, changes: MonthChanges): Promise<MonthSave> {
  const answer = await answered((signal) =>
    supabase.from('registers').update(changes).eq('id', id).select().abortSignal(signal).single(),
  )
  if (!answer.error) return { saved: answer.data as DbRegister }

  const { data } = await answered((signal) =>
    supabase
      .from('registers')
      .select('*')
      .eq('id', id)
      .neq('id', crypto.randomUUID()) // no cached answer, see storedMonth.ts
      .abortSignal(signal)
      .retry(false) // the user is waiting to hear that it failed
      .maybeSingle(),
  )
  const stored = data as DbRegister | null
  if (stored && holdsChanges(stored, changes)) return { saved: stored }
  return { saved: null, err: answer.error, stored }
}

/** No answer in time counts as an error too. */
async function answered(ask: (signal: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }>) {
  try {
    return await answerInTime(ask)
  } catch (error) {
    return { data: null, error }
  }
}
