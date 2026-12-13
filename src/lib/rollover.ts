// ============================================================
// Month roll-over decisions — SPEC §2, §11
//
// Pure predicates for the monthly roll-over: what a newly auto-created
// register opens with, when next month's opening is silently carried
// forward, and when the opening-balance mismatch prompt is shown.
// RegisterView owns the effects, refs and mutations; it only asks these
// functions what to do. CORE (CLAUDE.md Hard rule 1).
// ============================================================

import { computeClosingBalance, currencyEq } from './balance'
import type { DbRegister, DbTransaction } from '@/types'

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
