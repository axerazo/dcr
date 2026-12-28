// ============================================================
// Month roll-over decisions — SPEC §2, §11
//
// Pure predicates for the monthly roll-over and the month-status lifecycle:
// what a newly auto-created register opens with, when next month's opening
// is silently carried forward, when the opening-balance mismatch prompt is
// shown, how Close & Archive, unlock and re-lock change a month's status,
// and which roll-over prompts and notes apply. RegisterView owns the
// effects, refs and mutations; it only asks these functions what to do
// (#40, #64). CORE (CLAUDE.md Hard rule 1).
// ============================================================

import { computeClosingBalance, currencyEq } from './balance'
import { allTransactionsCleared } from './monthStatus'
import type { DbRegister, DbTransaction, MonthStatus } from '@/types'

type RegisterStatus = Pick<DbRegister, 'month_status'>

type NextMonthRegister = Pick<
  DbRegister,
  'opening_balance' | 'month_status' | 'is_locked' | 'is_manual_opening' | 'last_closed_type'
>

export interface RolloverInput {
  /** The register being viewed (this month). */
  register: RegisterStatus | null | undefined
  /** The register for the month after this one, if it exists. */
  nextMonthReg: NextMonthRegister | null | undefined
  /** This month's closing balance (computeClosingBalance), null while loading. */
  closingBalance: number | null
}

/**
 * Archived = soft or hard closed. An archived month's opening balance is
 * part of a committed record and is never changed by the roll-over.
 */
export function isArchived(reg: RegisterStatus | null | undefined): boolean {
  return reg?.month_status === 'soft_closed' || reg?.month_status === 'hard_closed'
}

/**
 * Opening balance for a register auto-created from the most recent prior
 * register (SPEC §11 auto-carry): the carry source's closing balance —
 * last amount-bearing, non-void row, status-blind.
 */
export function autoCreateOpeningBalance(
  carrySource: Pick<DbRegister, 'opening_balance'>,
  carrySourceTxs: DbTransaction[],
): number {
  return computeClosingBalance(carrySource.opening_balance, carrySourceTxs)
}

/**
 * Should next month's opening balance be silently set to this month's
 * closing balance? Only for a genuinely fresh open next month: not
 * archived, not locked, never closed before, not manually entered.
 * SPEC §2: nothing changes without user knowledge — the other cases go
 * through the mismatch prompt instead.
 */
export function shouldAutoUpdateNextOpening({
  register,
  nextMonthReg,
  closingBalance,
}: RolloverInput): boolean {
  if (!register || !nextMonthReg) return false
  if (isArchived(register)) return false
  if (closingBalance == null) return false
  if (currencyEq(closingBalance, nextMonthReg.opening_balance)) return false
  if (isArchived(nextMonthReg)) return false
  if (nextMonthReg.is_locked) return false
  if (nextMonthReg.last_closed_type !== null || nextMonthReg.is_manual_opening) return false
  return true
}

/**
 * Should the opening-balance mismatch prompt be shown? Only when this month
 * is open, next month exists and is not archived, the balances differ, and
 * next month's opening needs a user decision (previously closed and now
 * reopened, or manually entered). Hidden while the user has dismissed it
 * at the current closing balance; re-arms when the balance moves.
 */
export function shouldShowMismatchPrompt({
  register,
  nextMonthReg,
  closingBalance,
  dismissedForBalance,
}: RolloverInput & { dismissedForBalance: number | null }): boolean {
  if (!register || register.month_status !== 'open') return false
  if (closingBalance == null) return false
  if (isArchived(nextMonthReg)) return false
  if (!nextMonthReg) return false
  if (currencyEq(closingBalance, nextMonthReg.opening_balance)) return false

  const requiresDecision =
    nextMonthReg.last_closed_type !== null || nextMonthReg.is_manual_opening === true

  if (!requiresDecision) return false
  if (dismissedForBalance !== null && currencyEq(dismissedForBalance, closingBalance)) return false
  return true
}

// ── Re-lock carry-forward (SPEC §11 re-lock exception, §12 step 9; #87) ──────

/** A month after the re-locked one, with the rows that make up its closing balance. */
export interface CarryForwardMonth {
  register: Pick<DbRegister, 'id' | 'month' | 'year' | 'opening_balance' | 'month_status' | 'is_manual_opening'>
  transactions: DbTransaction[]
}

/** One opening balance the re-lock changes. */
export interface OpeningUpdate {
  registerId: string
  month: number
  year: number
  before: number
  after: number
}

export interface RelockCarryForward {
  /** Openings to update, in month order. */
  updates: OpeningUpdate[]
  /** The hand-entered month the cascade stopped at without changing it, if any. */
  stoppedAtManual: { registerId: string; month: number; year: number } | null
}

/**
 * What re-locking an edited month carries forward (SPEC §11, re-lock exception).
 *
 * `closingBalance` is the re-locked month's closing balance. `laterMonths` are
 * the consecutive months after it, in order; the caller stops the list at the
 * first missing month. Starting with the next month:
 * - an opening entered by hand (`is_manual_opening`) is never changed: the
 *   cascade stops there, and reports it if the carried balance differs;
 * - an opening that differs from the carried balance (outside currencyEq) is
 *   updated; one that already matches is left as is;
 * - an archived month then carries its closing balance, under the carried
 *   opening, into the next month. The first month that is not archived ends
 *   the cascade.
 * A matching opening does not end the cascade: a later archived month may still
 * be stale (an earlier re-lock that failed part-way), and carrying on lets the
 * next re-lock repair it.
 */
export function relockCarryForward(
  closingBalance: number,
  laterMonths: CarryForwardMonth[],
): RelockCarryForward {
  const updates: OpeningUpdate[] = []
  let carried = closingBalance

  for (const { register, transactions } of laterMonths) {
    const matches = currencyEq(carried, register.opening_balance)
    if (register.is_manual_opening) {
      const stoppedAtManual = matches
        ? null
        : { registerId: register.id, month: register.month, year: register.year }
      return { updates, stoppedAtManual }
    }
    if (!matches) {
      updates.push({
        registerId: register.id,
        month: register.month,
        year: register.year,
        before: register.opening_balance,
        after: carried,
      })
    }
    if (!isArchived(register)) break
    carried = computeClosingBalance(carried, transactions)
  }

  return { updates, stoppedAtManual: null }
}

// ── Auto-create (SPEC §11 auto-carry; #64) ──────────────────────────────────

export interface AutoCreateInput {
  /** This month's register query is still loading. */
  regLoading: boolean
  /** This month's register, if it exists. */
  register: object | null | undefined
  /** The most-recent-prior-register query is still loading. */
  carrySourceLoading: boolean
  /** The most recent register before this month (gaps allowed), if any. */
  carrySource: object | null | undefined
  /** The carry source's transactions are still loading. */
  carryTxLoading: boolean
}

/**
 * Should a missing register be created now, seeded from the carry source?
 * Only once everything has loaded, when this month has no register and a
 * prior register exists. With no prior register the Initialize form is shown
 * instead (first-ever register or backfill).
 */
export function shouldAutoCreateRegister({
  regLoading,
  register,
  carrySourceLoading,
  carrySource,
  carryTxLoading,
}: AutoCreateInput): boolean {
  if (regLoading || register) return false
  if (carrySourceLoading || !carrySource || carryTxLoading) return false
  return true
}

/**
 * While this month has no register: does auto-carry apply (show "Preparing…"
 * while the register is created) rather than the Initialize form? True while
 * the carry source is still loading, so the form never flashes up.
 */
export function autoCarryApplies(
  carrySourceLoading: boolean,
  carrySource: object | null | undefined,
): boolean {
  return carrySourceLoading || carrySource != null
}

// ── Mismatch prompt (SPEC §11; #64) ─────────────────────────────────────────

/**
 * Should a dismissed mismatch prompt re-arm? Yes once this month's closing
 * balance has moved away (outside currencyEq) from the balance it was
 * dismissed at.
 */
export function shouldRearmMismatchPrompt(
  dismissedForBalance: number | null,
  closingBalance: number | null,
): boolean {
  return (
    closingBalance != null &&
    dismissedForBalance !== null &&
    !currencyEq(dismissedForBalance, closingBalance)
  )
}

/**
 * Is "Use this month's closing balance" in the mismatch prompt blocked?
 * Yes when next month is archived: its opening is part of a committed record,
 * so the prompt shows an inline message instead of updating it.
 */
export function mismatchUpdateBlocked(
  nextMonthReg: RegisterStatus | null | undefined,
): boolean {
  return isArchived(nextMonthReg)
}

// ── Close & Archive (SPEC §11, §12; #64) ────────────────────────────────────

/**
 * Is the ready-to-close prompt shown? Only in ready_to_close, until the user
 * dismisses it, and never for a month that was hard closed before (those use
 * Re-lock instead of Close & Archive).
 */
export function shouldShowClosePrompt(
  register: Pick<DbRegister, 'month_status' | 'last_closed_type'>,
  dismissed: boolean,
): boolean {
  return (
    register.month_status === 'ready_to_close' &&
    !dismissed &&
    register.last_closed_type !== 'hard'
  )
}

/**
 * Happy close: closing needs no decision about next month's opening. True
 * when there is no next month, next month is archived (its opening can't
 * change), the balances already match, or the user chose "Keep" with a reason.
 * Current behavior, kept on purpose: a closing balance still loading (null)
 * is compared as 0.
 */
export function isHappyClose({
  nextMonthReg,
  closingBalance,
  keepAcknowledged,
}: {
  nextMonthReg: Pick<DbRegister, 'opening_balance' | 'month_status'> | null | undefined
  closingBalance: number | null
  keepAcknowledged: boolean
}): boolean {
  return (
    nextMonthReg == null ||
    isArchived(nextMonthReg) ||
    currencyEq(closingBalance ?? 0, nextMonthReg.opening_balance) ||
    keepAcknowledged
  )
}

/**
 * Does Close & Archive write this month's closing balance into next month's
 * opening? Only on the "use closing" path, when next month exists and is not
 * locked. Current behavior, kept on purpose: the check is next month's
 * is_locked, not its archive status.
 */
export function closeUpdatesNextOpening(
  useClosing: boolean,
  nextMonthReg: Pick<DbRegister, 'is_locked'> | null | undefined,
): boolean {
  return useClosing && nextMonthReg != null && !nextMonthReg.is_locked
}

/**
 * Should `month` be promoted from soft_closed to hard_closed? Yes when it is
 * soft_closed and the month after it is archived (SPEC §11: soft_closed →
 * hard_closed once the next month closes). One rule, used three ways:
 * - Close & Archive, prior month: (priorMonth, the month just soft closed);
 * - Close & Archive, this month: (the month just soft closed, nextMonth);
 * - the stale soft_closed correction on load: (this month, nextMonth).
 */
export function shouldPromoteToHardClosed(
  month: RegisterStatus | null | undefined,
  nextMonth: RegisterStatus | null | undefined,
): boolean {
  return month?.month_status === 'soft_closed' && isArchived(nextMonth)
}

// ── A window that is out of date (SPEC §11, §12; #162) ──────────────────────

type RegisterState = Pick<
  DbRegister,
  'opening_balance' | 'is_manual_opening' | 'month_status' | 'is_locked' | 'last_closed_type'
>

/** A month as a window shows it, or as the database holds it. */
export interface MonthState {
  register: RegisterState
  transactions: Pick<DbTransaction, 'id' | 'updated_at'>[]
}

/**
 * Has a month's register changed since the window read it? `null` is a month
 * that has no register. Open and ready_to_close count as the same: which of the
 * two it is follows from the entries, and the app moves it by itself when a
 * month is opened.
 */
export function registerChanged(
  shown: RegisterState | null | undefined,
  stored: RegisterState | null | undefined,
): boolean {
  if (!shown || !stored) return Boolean(shown) !== Boolean(stored)
  return (
    !currencyEq(shown.opening_balance, stored.opening_balance) ||
    shown.is_manual_opening !== stored.is_manual_opening ||
    shown.is_locked !== stored.is_locked ||
    isArchived(shown) !== isArchived(stored) ||
    shown.last_closed_type !== stored.last_closed_type
  )
}

/**
 * The same for the month right before or after the one on screen, except that a
 * new opening doesn't count while the live roll-over keeps it: in a month never
 * closed, with an opening not entered by hand (shouldAutoUpdateNextOpening). It
 * follows the month before it, and this very window can have saved it a moment
 * ago.
 */
export function neighbourChanged(
  shown: RegisterState | null | undefined,
  stored: RegisterState | null | undefined,
): boolean {
  if (shown && stored && !stored.is_manual_opening && stored.last_closed_type === null) {
    return registerChanged({ ...shown, opening_balance: stored.opening_balance }, stored)
  }
  return registerChanged(shown, stored)
}

/**
 * Has a month changed since the window read it, its entries included? If so, it
 * can't be closed or re-locked, and its closing balance can't be carried: the
 * window would use a balance that is no longer right. Every save of an entry
 * moves its `updated_at`, so any change to an entry counts.
 */
export function monthChanged(shown: MonthState, stored: MonthState): boolean {
  if (registerChanged(shown.register, stored.register)) return true
  if (shown.transactions.length !== stored.transactions.length) return true
  const storedAt = new Map(stored.transactions.map((tx) => [tx.id, tx.updated_at]))
  return shown.transactions.some((tx) => storedAt.get(tx.id) !== tx.updated_at)
}

// ── Month status lifecycle (SPEC §11; #64) ──────────────────────────────────

/**
 * The automatic open ↔ ready_to_close move for this month, or null for none.
 * Only for a month that is open or ready_to_close and was never hard closed
 * (previously hard-closed months use Re-lock, so they never enter
 * ready_to_close). ready_to_close once every non-void row is cleared (and at
 * least one exists); back to open as soon as one isn't.
 */
export function readyToCloseTransition(
  register: Pick<DbRegister, 'month_status' | 'last_closed_type'> | null | undefined,
  transactions: DbTransaction[],
): MonthStatus | null {
  if (!register) return null
  if (register.last_closed_type === 'hard') return null
  if (isArchived(register)) return null

  const cleared = allTransactionsCleared(transactions)
  if (cleared && register.month_status === 'open') return 'ready_to_close'
  if (!cleared && register.month_status === 'ready_to_close') return 'open'
  return null
}

/**
 * Corrupt state: an archived month must not have uncleared (non-void,
 * non-cleared) rows. When it does, the view reopens and unlocks it and shows
 * a warning.
 */
export function isCorruptArchived(
  register: RegisterStatus | null | undefined,
  unclearedCount: number,
): boolean {
  return isArchived(register) && unclearedCount > 0
}

/**
 * Is this a previously hard-closed month unlocked for editing (the Relock bar
 * is up)?
 */
export function isEditingClosedRegister(
  register: Pick<DbRegister, 'month_status' | 'is_locked' | 'last_closed_type'> | null | undefined,
): boolean {
  return (
    register?.month_status === 'open' &&
    register.is_locked === false &&
    register.last_closed_type === 'hard'
  )
}

/** The status an unlock sets: archived months return to open; others keep theirs (null). */
export function statusAfterUnlock(register: RegisterStatus): MonthStatus | null {
  return isArchived(register) ? 'open' : null
}

/** Re-lock is refused while any non-void row in the month is uncleared. */
export function relockBlocked(unclearedCount: number): boolean {
  return unclearedCount > 0
}

/**
 * The status a re-lock sets: a month closed before returns to soft_closed
 * (shouldPromoteToHardClosed then promotes it if next month is archived);
 * any other month keeps its status (null).
 */
export function statusAfterRelock(
  register: Pick<DbRegister, 'last_closed_type'>,
): MonthStatus | null {
  return register.last_closed_type !== null ? 'soft_closed' : null
}

// ── Roll-over notes (SPEC §11; #64) ─────────────────────────────────────────

/**
 * Is the auto-carry note shown ("next month's opening auto-carries … N
 * transactions still pending")? While this month is open or ready_to_close,
 * has pending rows, and next month exists.
 */
export function shouldShowAutoCarryNote(
  register: RegisterStatus,
  pendingCount: number,
  nextMonthReg: object | null | undefined,
): boolean {
  return (
    (register.month_status === 'open' || register.month_status === 'ready_to_close') &&
    pendingCount > 0 &&
    nextMonthReg != null
  )
}

/**
 * Is the re-lock carry note shown ("changes … will carry into next month's
 * opening when you re-lock")? Only while this month is unlocked for editing,
 * next month is archived (so live carry-forward is blocked), and next month's
 * opening isn't hand-entered (the re-lock cascade never changes that one).
 */
export function shouldShowRelockCarryNote(
  register: Pick<DbRegister, 'month_status' | 'is_locked' | 'last_closed_type'> | null | undefined,
  nextMonthReg: Pick<DbRegister, 'month_status' | 'is_manual_opening'> | null | undefined,
): boolean {
  return (
    isEditingClosedRegister(register) &&
    isArchived(nextMonthReg) &&
    nextMonthReg != null &&
    !nextMonthReg.is_manual_opening
  )
}
