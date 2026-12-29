// ============================================================
// Month roll-over decisions — SPEC §2, §11
//
// Pure predicates for the monthly roll-over and the month-status lifecycle:
// what a newly auto-created register opens with, how far a changed closing
// balance is carried, when the opening-balance mismatch prompt is shown, how Close & Archive, unlock and re-lock change a month's status,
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

interface MonthOfYear {
  month: number
  year: number
}

/** The calendar month after this one: December is followed by January of the next year. */
export function nextMonthOf({ month, year }: MonthOfYear): MonthOfYear {
  return month === 12 ? { month: 1, year: year + 1 } : { month: month + 1, year }
}

/** The calendar month before this one. */
export function prevMonthOf({ month, year }: MonthOfYear): MonthOfYear {
  return month === 1 ? { month: 12, year: year - 1 } : { month: month - 1, year }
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

// ── Carry-forward (SPEC §11; #87, #168) ─────────────────────────────────────
//
// One walk through the later months, for a change in an open month (it carries
// at once) and for a close or re-lock.

type CarryRegister = Pick<
  DbRegister,
  | 'id'
  | 'month'
  | 'year'
  | 'opening_balance'
  | 'month_status'
  | 'is_locked'
  | 'is_manual_opening'
  | 'last_closed_type'
>

/** The month a carry starts from. For a close or re-lock: as it is once that is saved. */
export type CarrySource = Pick<DbRegister, 'month' | 'year' | 'month_status' | 'is_locked'>

/** A later month, with the rows that make up its closing balance. */
export interface CarryForwardMonth<R extends CarryRegister = CarryRegister> {
  register: R
  transactions: DbTransaction[]
}

/** One opening balance a carry changes. */
export interface OpeningUpdate {
  registerId: string
  month: number
  year: number
  before: number
  after: number
}

/**
 * Why a close or re-lock stops at a month: its opening was entered by hand; it
 * was closed before and is open now; or it is closed, and the month right
 * before it has no register.
 */
export type CarryStopReason = 'manual' | 'reopened' | 'gap'

export interface CarryForward {
  /** Openings to update, in month order. */
  updates: OpeningUpdate[]
  /** The month it stopped at without changing it, although its opening differs. */
  stoppedAt: { registerId: string; month: number; year: number; reason: CarryStopReason } | null
}

/** What carries: a change in an open month, Close & Archive, or a re-lock. */
export type CarryStep = 'change' | 'close' | 'relock'

/** Closed for now: archived, or locked by itself. Only closing or re-locking carries from it. */
export function isCommitted(reg: Pick<DbRegister, 'month_status' | 'is_locked'>): boolean {
  return isArchived(reg) || reg.is_locked
}

/**
 * Does this month's opening follow an open month before it without asking? Only
 * for a genuinely fresh open month: not archived, not locked, never closed
 * before, not entered by hand. SPEC §2: nothing changes without user knowledge.
 * The others go through the mismatch prompt, or wait until the month before
 * them is closed.
 */
export function followsByItself(
  reg: Pick<DbRegister, 'month_status' | 'is_locked' | 'is_manual_opening' | 'last_closed_type'>,
): boolean {
  return !isCommitted(reg) && !reg.is_manual_opening && reg.last_closed_type === null
}

/** Does a change in this month carry at once? Until it is closed or locked; after that, closing or re-locking carries it. */
export function carriesAtOnce(reg: Pick<DbRegister, 'month_status' | 'is_locked'>): boolean {
  return !isCommitted(reg)
}

/**
 * How far a carry from `source` gets (SPEC §11). `laterMonths` are all registers
 * after it, in order; a month without a register is skipped, as in auto-create.
 * What a month does to the one after it depends on the month itself:
 * - an open month changes only a month that follows by itself;
 * - a closed one changes the month after it also when that one is closed,
 *   because the user's close or re-lock is what carries it, and every change is
 *   named. Never an opening entered by hand. Not a month that was closed before
 *   and is open now, except on a re-lock (#87). And not a closed month when a
 *   month is missing in between: the database accepts a new opening in a locked
 *   month only from the closed month right before it (migration 012).
 */
export function carryReach<R extends CarryRegister>(
  step: CarryStep,
  source: CarrySource,
  laterMonths: R[],
): { months: R[]; stoppedAt: { register: R; reason: CarryStopReason } | null } {
  const months: R[] = []
  let from: CarrySource = source
  for (const register of laterMonths) {
    if (isCommitted(from)) {
      if (register.is_manual_opening) return { months, stoppedAt: { register, reason: 'manual' } }
      const isReopened = !isCommitted(register) && register.last_closed_type !== null
      if (isReopened && step !== 'relock') return { months, stoppedAt: { register, reason: 'reopened' } }
      const next = nextMonthOf(from)
      const isRightAfter = register.month === next.month && register.year === next.year
      if (isCommitted(register) && !isRightAfter) return { months, stoppedAt: { register, reason: 'gap' } }
    } else if (!followsByItself(register)) {
      break
    }
    months.push(register)
    from = register
  }
  return { months, stoppedAt: null }
}

/**
 * The openings that change when `source` ends at `closingBalance`: each month
 * carryReach gets to opens at the closing balance of the one before it, under
 * that month's new opening.
 * An opening that already matches (currencyEq) is left as is, and doesn't end the
 * carry: a later month may still be stale (a carry that failed part-way), and
 * carrying on lets the next one repair it.
 */
export function carryForward(
  step: CarryStep,
  source: CarrySource,
  closingBalance: number,
  laterMonths: CarryForwardMonth[],
): CarryForward {
  const { months, stoppedAt } = carryReach(step, source, laterMonths.map(({ register }) => register))
  const updates: OpeningUpdate[] = []
  let carried = closingBalance

  months.forEach((register, i) => {
    if (!currencyEq(carried, register.opening_balance)) {
      updates.push({
        registerId: register.id,
        month: register.month,
        year: register.year,
        before: register.opening_balance,
        after: carried,
      })
    }
    carried = computeClosingBalance(carried, laterMonths[i].transactions)
  })

  if (!stoppedAt || currencyEq(carried, stoppedAt.register.opening_balance)) return { updates, stoppedAt: null }
  const { id, month, year } = stoppedAt.register
  return { updates, stoppedAt: { registerId: id, month, year, reason: stoppedAt.reason } }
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
  /** An entry or an opening balance is still being saved, in whatever month. */
  isSaving: boolean
}

/**
 * Should a missing register be created now, seeded from the carry source?
 * Only once everything has loaded, when this month has no register and a
 * prior register exists. With no prior register the Initialize form is shown
 * instead (first-ever register or backfill). Not while something is still
 * being saved: that can change the closing balance the month starts from, also
 * through the months in between (#169).
 */
export function shouldAutoCreateRegister({
  regLoading,
  register,
  carrySourceLoading,
  carrySource,
  isSaving,
}: AutoCreateInput): boolean {
  if (regLoading || register) return false
  if (carrySourceLoading || !carrySource) return false
  return !isSaving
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
 * when there is no next month, next month is archived (closing carries into it,
 * #168), the balances already match, or the user chose "Keep" with a reason.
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
 * What the ready-to-close prompt says about next month's opening. It is up to
 * date, or it stays as it is (the user chose "Keep", or it was entered by hand
 * and that month is closed), or closing changes it: a closed month gets its new
 * opening when the month before it closes (SPEC §11; #168). Null without a next
 * month, or while the closing balance is still loading.
 */
export function closePromptNote({
  nextMonthReg,
  closingBalance,
}: {
  nextMonthReg: Pick<DbRegister, 'opening_balance' | 'month_status' | 'is_manual_opening'> | null | undefined
  closingBalance: number | null
}): 'up-to-date' | 'stays' | 'changes' | null {
  if (!nextMonthReg || closingBalance == null) return null
  if (currencyEq(closingBalance, nextMonthReg.opening_balance)) return 'up-to-date'
  return isArchived(nextMonthReg) && !nextMonthReg.is_manual_opening ? 'changes' : 'stays'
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
 * closed, with an opening not entered by hand (followsByItself). It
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
 * ready_to_close). ready_to_close once every row is cleared or void (and there
 * is at least one, #179); back to open as soon as that no longer holds.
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
 * Which note about next month's opening is shown while this month is open or
 * ready_to_close, has pending rows, and next month exists:
 * - 'live': "next month's opening auto-carries … N transactions still pending";
 * - 'on-close': next month is closed already, so its opening changes when this
 *   month closes (#168). Null when it was entered by hand, because then it never
 *   does, and in a month unlocked for editing, which has the re-lock carry note.
 */
export function autoCarryNote(
  register: Pick<DbRegister, 'month_status' | 'is_locked' | 'last_closed_type'>,
  pendingCount: number,
  nextMonthReg: Pick<DbRegister, 'month_status' | 'is_manual_opening'> | null | undefined,
): 'live' | 'on-close' | null {
  if (isArchived(register) || pendingCount === 0 || !nextMonthReg) return null
  if (!isArchived(nextMonthReg)) return 'live'
  return nextMonthReg.is_manual_opening || isEditingClosedRegister(register) ? null : 'on-close'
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
