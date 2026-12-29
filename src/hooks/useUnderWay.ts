// ============================================================
// useUnderWay — is any of these saves still under way? (SPEC §11; #169)
//
// Counts from the click until everything that belongs to the save is done, and goes on when the
// user leaves the month: a new month waits for it before it is created.
// ============================================================

import { useCallback, useState } from 'react'

export function useUnderWay() {
  const [count, setCount] = useState(0)

  const track = useCallback(
    <A extends unknown[], R>(save: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        setCount((n) => n + 1)
        try {
          return await save(...args)
        } finally {
          setCount((n) => n - 1)
        }
      },
    [],
  )

  return { isUnderWay: count > 0, track }
}
