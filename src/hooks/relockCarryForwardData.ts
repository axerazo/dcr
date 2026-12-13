// ============================================================
// Data for the re-lock carry-forward (SPEC §11 re-lock exception; #87).
//
// Loads the consecutive months after a re-locked month, with their rows, in
// the shape relockCarryForward (src/lib/rollover.ts) takes. Read-only: the
// caller applies the updates through useUpdateRegister and the audit log.
// ============================================================

import { supabase } from '@/lib/supabase'
import { isArchived, type CarryForwardMonth } from '@/lib/rollover'
import type { DbRegister, DbTransaction } from '@/types'

function nextMonthOf(month: number, year: number) {
  return month === 12 ? { month: 1, year: year + 1 } : { month: month + 1, year }
}

/**
 * The months the re-lock cascade can reach after (month, year), in order: the
 * consecutive registers up to and including the first one that is not archived
 * (the cascade never goes further), stopping at the first calendar month with
 * no register (it never skips a gap).
 */
export async function fetchCarryForwardMonths(
  accountId: string,
  month: number,
  year: number,
): Promise<CarryForwardMonth[]> {
  const { data: regData, error: regError } = await supabase
    .from('registers')
    .select('*')
    .eq('account_id', accountId)
    .or(`year.gt.${year},and(year.eq.${year},month.gt.${month})`)
    .order('year', { ascending: true })
    .order('month', { ascending: true })
  if (regError) throw regError

  const reach: DbRegister[] = []
  let expected = nextMonthOf(month, year)
  for (const reg of (regData ?? []) as DbRegister[]) {
    if (reg.month !== expected.month || reg.year !== expected.year) break
    reach.push(reg)
    if (!isArchived(reg)) break
    expected = nextMonthOf(reg.month, reg.year)
  }

  // One query per register, so no month's rows are cut off by a response row cap.
  const months: CarryForwardMonth[] = []
  for (const register of reach) {
    const { data: txData, error: txError } = await supabase
      .from('transactions')
      .select('*')
      .eq('register_id', register.id)
    if (txError) throw txError
    months.push({ register, transactions: (txData ?? []) as DbTransaction[] })
  }
  return months
}
