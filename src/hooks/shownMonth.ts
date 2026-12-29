// ============================================================
// Keeps the month on screen in step with what a carry has just read (SPEC §11, A Window That Is
// Out of Date; #175).
//
// A carry works from the database (useCarryForward), so in a window that is out of date the next
// month gets the right opening, while the month on screen still shows the old one.
// ============================================================

import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { monthChanged, registerChanged, type CarryForwardMonth } from '@/lib/rollover'
import type { DbRegister, DbTransaction } from '@/types'

/**
 * Reads the month again for the screen when it, or its entries, differ from `stored`. Not
 * `stored` itself: something can have been saved here since it was read, and that would show the
 * old amount again. A part that isn't loaded, or is being read already, is left alone. With one
 * window they are the same, unless something was saved in between; then it is one read more.
 */
export function rereadIfOutOfDate(queryClient: QueryClient, stored: CarryForwardMonth<DbRegister>): void {
  const { register, transactions } = stored
  const reread = <T>(queryKey: QueryKey, isOutOfDate: (shown: T) => boolean) => {
    const shown = queryClient.getQueryData<T>(queryKey)
    if (shown == null || queryClient.isFetching({ queryKey, exact: true }) > 0) return
    if (isOutOfDate(shown)) void queryClient.invalidateQueries({ queryKey, exact: true })
  }

  // The keys useRegister and useTransactions use
  reread<DbRegister>(['register', register.account_id, register.month, register.year], (shown) =>
    registerChanged(shown, register),
  )
  reread<DbTransaction[]>(['transactions', register.id], (shown) =>
    monthChanged({ register, transactions: shown }, { register, transactions }),
  )
}
