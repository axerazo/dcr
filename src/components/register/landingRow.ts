// ============================================================
// landingRow — where the register opens (#61, #146; SPEC §11)
// The register opens with the most recent entry whose Date (not Sched. Date) is on or
// before today in view, whatever its status: at the top when that entry fits on screen
// from there, otherwise scrolled to it.
// ============================================================

/** Today's local date as YYYY-MM-DD. Local, never UTC-shifted (CLAUDE.md Hard rule 6). */
export function todayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/**
 * Returns the id of the most recent entry dated on or before `today`, or null when
 * there is none (empty month, or only future-dated entries).
 *
 * Expects the register's display order: date ascending, then row_order within a date
 * (see useTransactions and rowOrder.ts). So the landing entry is the last one with
 * date <= today, and on a same-day tie the last row of that day wins.
 */
export function findLandingTransactionId(
  transactions: ReadonlyArray<{ id: string; date: string }>,
  today: string,
): string | null {
  for (let i = transactions.length - 1; i >= 0; i--) {
    // YYYY-MM-DD strings compare chronologically as text
    if (transactions[i].date <= today) return transactions[i].id
  }
  return null
}

export interface OpeningScrollInput {
  /** Landing row's top edge, measured from the top of the scrolled content (px). */
  rowTop: number
  /** Landing row's height (px). */
  rowHeight: number
  /** Height of the sticky header, opening balance row included (px). */
  headerHeight: number
  /** Visible height of the scroll container, sticky header included (px). */
  visibleHeight: number
}

/**
 * How far down the register opens. Stays at the top when the whole landing row shows from
 * there, so a short month never hides row 1 (#146). Otherwise the row is centered in the
 * area below the sticky header.
 */
export function openingScrollTop({ rowTop, rowHeight, headerHeight, visibleHeight }: OpeningScrollInput): number {
  if (rowTop + rowHeight <= visibleHeight) return 0
  return rowTop - headerHeight - (visibleHeight - headerHeight - rowHeight) / 2
}

export interface Landing {
  registerId: string
  /** Where the register was placed (px), as the browser clamped it. */
  scrollTop: number
  /** The scroll container's visible height at that moment (px). */
  visibleHeight: number
}

/**
 * Whether to place the register now. Once when it's first shown, so saves, edits and status
 * changes never move the view (#61). And again when a notice above it loads a moment later and
 * changes its height, which could hide an entry that just fitted (#146), but only until the user
 * clicks, types or scrolls.
 */
export function shouldPlaceRegister(landed: Landing | null, now: Landing, usedSinceLanding: boolean): boolean {
  if (landed?.registerId !== now.registerId) return true
  if (usedSinceLanding || now.scrollTop !== landed.scrollTop) return false
  return now.visibleHeight !== landed.visibleHeight
}
