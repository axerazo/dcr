// ============================================================
// useCarryForward — carries a month's closing balance into every later month
// it reaches (SPEC §11; #168). How far that is, and with what amounts, is
// decided in src/lib/rollover.ts.
//
// It works from the database, not from the screen: the months further on aren't
// on screen, and in a window that is out of date the amounts there may be old.
// ============================================================

import { useCallback, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { computeClosingBalance } from '@/lib/balance'
import { carriesAtOnce, carryForward, type OpeningUpdate } from '@/lib/rollover'
import { fetchCarryForwardMonths, fetchCarrySource, saveCarriedOpening } from '@/hooks/carryForwardData'
import { rereadIfOutOfDate } from '@/hooks/shownMonth'
import { useUnderWay } from '@/hooks/useUnderWay'
import type { DbRegister } from '@/types'

/** As in useRegister */
const registerKey = ({ account_id, month, year }: DbRegister) => ['register', account_id, month, year]

const MAX_WAIT_MS = 30_000

interface Options {
  onDone: (month: DbRegister) => void
  onFailed: (month: DbRegister, err: unknown) => void
}

export function useCarryForward({ onDone, onFailed }: Options) {
  const queryClient = useQueryClient()

  // One at a time, closes, re-locks and new months (#169) included: each reads other months and
  // then saves, so two at once could leave an older amount behind. Each request of
  // a carry gives up by itself (carryForwardData.ts). If something here takes much longer all the
  // same, the next one goes on, so that carrying and closing don't stop until a reload.
  const last = useRef<Promise<unknown>>(Promise.resolve())
  // From the moment one is asked for, until none is left: the Yearly Summary waits for it (#172)
  const { isUnderWay: isTurnTaken, track } = useUnderWay()
  const inTurn = useCallback(<T,>(job: () => Promise<T>): Promise<T> => track(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const longEnough = new Promise((resolve) => (timer = setTimeout(resolve, MAX_WAIT_MS)))
    const run = Promise.race([last.current, longEnough]).then(() => {
      clearTimeout(timer)
      return job()
    })
    last.current = run.catch(() => {})
    return run
  })(), [track])

  const saveOpenings = useCallback(
    async (updates: OpeningUpdate[], onSaved?: (update: OpeningUpdate, stored: DbRegister) => Promise<unknown>) => {
      for (const update of updates) {
        const stored = await saveCarriedOpening(update)
        if (!stored) throw new Error('An opening balance was changed by hand in the meantime.')
        // Shown at once if that month has been read, and read again if it is on screen
        const queryKey = registerKey(stored)
        queryClient.setQueryData<DbRegister | null>(queryKey, (shown) => (shown === undefined ? undefined : stored))
        void queryClient.invalidateQueries({ queryKey })
        await onSaved?.(update, stored)
      }
    },
    [queryClient],
  )

  // Asked for again while it waits its turn, a month is carried once: it is read when it starts
  const waiting = useRef(new Set<string>())
  const carryFrom = useCallback(
    (month: DbRegister) => {
      if (waiting.current.has(month.id)) return
      waiting.current.add(month.id)
      void inTurn(async () => {
        waiting.current.delete(month.id)
        try {
          const { register, transactions } = await fetchCarrySource(month.id)
          rereadIfOutOfDate(queryClient, { register, transactions }) // changed in another window (#175)
          if (!carriesAtOnce(register)) return // closed since it was asked for
          const closingBalance = computeClosingBalance(register.opening_balance, transactions)
          const { updates } = carryForward('change', register, closingBalance, await fetchCarryForwardMonths('change', register))
          await saveOpenings(updates)
          onDone(month)
        } catch (err) {
          onFailed(month, err)
        }
      })
    },
    [inTurn, queryClient, saveOpenings, onDone, onFailed],
  )

  return { carryFrom, saveOpenings, inTurn, isTurnTaken }
}
