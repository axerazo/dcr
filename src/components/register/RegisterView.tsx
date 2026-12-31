// ============================================================
// RegisterView — top-level register page for one account
// Runs the month_status lifecycle: open → ready_to_close
// → soft_closed → hard_closed. Auto-creates missing registers from
// the most recent prior month (SPEC §11 auto-carry) and silently
// carries the closing balance forward on every transaction change,
// through every later month it reaches (#168, useCarryForward).
// Carry-forward rule = computeClosingBalance (last amount-bearing
// non-void row, status-blind) — SPEC §9 Formulas C/E, settled
// against the Excel oracle 2026-07. The roll-over and month-status
// decisions live in src/lib/rollover.ts (#40, #64); this component owns
// the effects, mutations and rendering only.
// ============================================================

import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useRegister, useCreateRegister, useUpdateRegister, useMostRecentRegisterBefore } from '@/hooks/useRegister'
import { useTransactions, useAddTransaction, useUpdateTransaction, useUpdateTransactionStatus, useDeleteTransaction, useReorderTransactions } from '@/hooks/useTransactions'
import { computeBalanceSummary, computeClosingBalance, currencyEq, formatCurrency, parseAmount } from '@/lib/balance'
import { withRowOrderForDateChange, type RowOrderChange } from '@/lib/rowOrder'
import { pendingTransactionCount } from '@/lib/monthStatus'
import {
  autoCreateOpeningBalance,
  nextMonthOf,
  prevMonthOf,
  carriesAtOnce,
  isCommitted,
  shouldShowMismatchPrompt,
  carryForward,
  shouldAutoCreateRegister,
  autoCarryApplies as autoCarryAppliesFor,
  shouldRearmMismatchPrompt,
  mismatchUpdateBlocked,
  shouldShowClosePrompt,
  isHappyClose as isHappyCloseFor,
  closePromptNote,
  closeUpdatesNextOpening,
  shouldPromoteToHardClosed,
  readyToCloseTransition,
  isCorruptArchived,
  isEditingClosedRegister as isEditingClosedRegisterFor,
  statusAfterUnlock,
  relockBlocked,
  statusAfterRelock,
  autoCarryNote,
  shouldShowRelockCarryNote,
  monthChanged,
  neighbourChanged,
  type CarryForward,
  type CarryStep,
} from '@/lib/rollover'
import { fetchCarryForwardMonths, fetchNewMonthSource } from '@/hooks/carryForwardData'
import { useCarryForward } from '@/hooks/useCarryForward'
import { useOpenEntriesBefore } from '@/hooks/useOpenEntriesBefore'
import { useUnderWay } from '@/hooks/useUnderWay'
import { fetchStoredMonth, showStoredMonth } from '@/hooks/storedMonth'
import { holdsChanges, saveMonth, type MonthChanges } from '@/hooks/saveMonth'
import { OPENING_MESSAGE } from './gridModel'
import { OpenEntriesNote } from './OpenEntriesNote'
import { monthEditing, withStoredLock } from './monthLock'
import { checkFailedMessage, outOfDateMessage, type CheckedStep } from './outOfDate'
import { isSettled, isUnread, notCreatedMessage, notSetUpMessage, outdatedMessage, readFailed, unreadMessage } from './monthRead'
import { carryFailedMessage, closeCarryFailedMessage, closeSuccessMessage, relockCarryFailedMessage, relockSuccessMessage, successDuration } from './carryMessage'
import { writeAuditEntry } from '@/lib/audit'
import { buildMoveAuditEntries, buildTransactionAuditEntries, isAuditedEditRegister } from '@/lib/transactionAudit'
import { buildReconciliationContext } from '@/lib/reconciliation/buildContext'
import { runReconciliationSession } from '@/lib/reconciliation/reconciliationService'
import { useAuthStore } from '@/store/authStore'
import { useSessionStore } from '@/store/sessionStore'
import { RegisterHeader } from './RegisterHeader'
import { TransactionTable } from './TransactionTable'
import { MonthNav } from './MonthNav'
import { YearlySummary, YearlySummaryLoading } from './YearlySummary'
import { ReconciliationPanel } from '@/components/reconciliation/ReconciliationPanel'
import { MONTH_NAMES } from '@/types'
import type { DbAccount, DbRegister, DbTransaction } from '@/types'
import type { ReconciliationResult, ReconciliationSuggestion } from '@/types/reconciliation'
import { ReconciliationParseError } from '@/types/reconciliation'
import { describeHardCloseError, describeMonthStepError, describeSaveError, type MonthStep } from '@/lib/saveError'

interface RegisterViewProps {
  account: DbAccount
  /** A dialog of the page is open over the register */
  isCovered: boolean
}

/** The user's answer to a mismatch prompt: it counts for this month, at this closing balance */
interface MismatchAnswer {
  registerId: string
  balance: number
}

/** As in useRegister */
function registerKey({ account_id, month, year }: DbRegister) {
  return ['register', account_id, month, year]
}
const NOT_READ_YET: DbTransaction[] = []
const NO_CARRY: CarryForward = { updates: [], stoppedAt: null }
const HARD_CLOSED: MonthChanges = { month_status: 'hard_closed', last_closed_type: 'hard' }

/** A red message about something that wasn't saved, or wasn't done */
interface SaveError {
  key: string
  message: string
  /** Set when it can come after the user went to another account (#173) */
  accountId?: string
}

/** A close, unlock, reopen, re-lock or hard close that failed. It can turn out to be stored all the same (#173). */
interface FailedStep {
  registerId: string
  /** Of its red message */
  key: string
  changes: MonthChanges
  /** What to say then: that the openings it carries weren't updated. Null when there were none to update. */
  ifStored: string | null
}

/**
 * Is that step stored after all? For a close or a re-lock the lock alone says so: the month can be
 * hard closed by now, and the next step saved from here forgets the failed one.
 */
const isStoredAfterAll = (month: DbRegister, { changes }: FailedStep) =>
  changes.is_locked ? month.is_locked : holdsChanges(month, changes)

/** A carry into later months that failed: after a change in an open month, or after a close or re-lock */
interface FailedCarry {
  registerId: string
  accountId: string
  after: 'change' | 'close'
  message: string
}

export function RegisterView({ account, isCovered }: RegisterViewProps) {
  const now = new Date()
  const { user } = useAuthStore()

  const [activeMonth, setActiveMonth] = useState(now.getMonth() + 1)
  const [activeYear, setActiveYear] = useState(now.getFullYear())
  const [showUnlockDialog, setShowUnlockDialog] = useState(false)
  // "Not Yet" in the close prompt counts for one month only, so it holds that month's register id (#167)
  const [closePromptDismissedFor, setClosePromptDismissedFor] = useState<string | null>(null)
  // What the user answered in the close prompt ("Keep") and in the mismatch prompt ("Use" or "Keep").
  // Each counts until the user leaves the month or its closing balance changes, and then the prompt
  // asks again (#170). State, not a ref: the prompt has to go away on the answer itself.
  const [closeKept, setCloseKept] = useState<MismatchAnswer | null>(null)
  const [mismatchAnswered, setMismatchAnswered] = useState<MismatchAnswer | null>(null)
  // The months whose Close & Archive or re-lock, or unlock or reopen (#173), is being saved (register ids)
  const [closing, setClosing] = useState<string[]>([])
  // The months where a click is being checked and carried out (register ids, #162)
  const [checking, setChecking] = useState<string[]>([])
  // Re-lock validation error — shown inline, cleared on navigation. It can come after the user
  // has gone to another month, so it says which register it is about.
  const [relockError, setRelockError] = useState<{ registerId: string; message: string } | null>(null)
  // Shown after a re-lock (SPEC §12 step 9), or a close that changed later openings (§11, #168):
  // which register it is about, the text (naming the carried openings) and how long to show it.
  // Cleared by a timer, or on navigation, returning to the locked bar. When the user has left by
  // then, it shows on the month they went to.
  const [closedNotice, setClosedNotice] = useState<
    { registerId: string; accountId: string; message: string; durationMs: number } | null
  >(null)
  // Red messages about carries that failed (#168). Apart from saveError, and one for each month:
  // they stay on a move to another month, until dismissed or until that carry has worked.
  const [failedCarries, setFailedCarries] = useState<FailedCarry[]>([])
  const clearFailedCarry = useCallback(
    (registerId: string, ...after: FailedCarry['after'][]) =>
      setFailedCarries((all) => all.filter((f) => f.registerId !== registerId || !after.includes(f.after))),
    [],
  )
  const showFailedCarry = useCallback(
    (failed: FailedCarry) =>
      setFailedCarries((all) => [...all.filter((f) => f.registerId !== failed.registerId), failed]),
    [],
  )
  // Set to true when a corrupt archived+uncleared state was detected and auto-corrected
  const [wasCorrupted, setWasCorrupted] = useState(false)
  // AI Reconciliation session — SPEC §13 §14
  const [isReconciling, setIsReconciling] = useState(false)
  const [reconcileError, setReconcileError] = useState<string | null>(null)
  // A failed transaction edit, add or void (#119), or opening balance (#154): shown until
  // dismissed, a later successful save of the same thing (or of a new transaction, for a
  // failed add), or a move to another month. Before #119 these failed silently. `key` is the
  // transaction id, 'add' for the new-transaction row, or 'opening:' and the register id. Also
  // shows a click that was refused because the window is out of date ('out-of-date', #162), and a
  // month that wasn't closed, unlocked, reopened or re-locked ('month:' and the register id, #173).
  const [saveError, setSaveError] = useState<SaveError | null>(null)
  // Apart from saveError, because they count until the step has worked, also once the message is gone
  const [failedSteps, setFailedSteps] = useState<FailedStep[]>([])
  const clearSaveError = useCallback(
    (key: string) => setSaveError((e) => (e?.key === key ? null : e)),
    [],
  )
  const [reconciliationResult, setReconciliationResult] = useState<ReconciliationResult | null>(null)
  const [showReconciliationPanel, setShowReconciliationPanel] = useState(false)
  // Inline message shown inside the mismatch prompt when the update is blocked
  const [mismatchArchivedBlocked, setMismatchArchivedBlocked] = useState(false)

  // Unlock state lives in a global store so it survives tab navigation within the session.
  // Keyed by register UUID so unlocking March never affects April.
  const { unlockedRegisters, removeUnlockedRegister } = useSessionStore()

  // --- Queries ---
  // `undefined` is a month that hasn't been read; `null` is one that has no register
  const registerRead = useRegister(account.id, activeMonth, activeYear)
  const register = registerRead.data
  const entriesRead = useTransactions(register?.id)
  const transactions = entriesRead.data ?? NOT_READ_YET

  const nm = nextMonthOf({ month: activeMonth, year: activeYear })
  const nextMonthRead = useRegister(account.id, nm.month, nm.year)
  const nextMonthReg = nextMonthRead.data

  // Opening a month saves nothing by itself until the month, its entries and the next month have
  // all been read, or read again after a while away (SPEC §11; #167). With only some of them in,
  // an old amount could look like a new one. Once they are, it holds until the user leaves.
  const visitKey = `${account.id}:${activeYear}-${activeMonth}`
  const [visit, setVisit] = useState({ key: visitKey, isRead: false })
  if (visit.key !== visitKey) setVisit({ key: visitKey, isRead: false })
  else if (!visit.isRead && [registerRead, entriesRead, nextMonthRead].every(isSettled))
    setVisit({ key: visitKey, isRead: true })
  const isMonthRead = visit.key === visitKey && visit.isRead

  const pm = prevMonthOf({ month: activeMonth, year: activeYear })
  const { data: priorMonthReg } = useRegister(account.id, pm.month, pm.year)

  // Auto-carry source — the most recent register strictly before this month
  // (gaps allowed, SPEC §11). Drives silent register auto-creation below.
  // Not read counts as loading, also after a failed read (#167).
  const carrySourceRead = useMostRecentRegisterBefore(account.id, activeMonth, activeYear)
  const carrySource = carrySourceRead.data
  const carrySourceLoading = carrySource === undefined
  // The months being created (visit keys): one attempt at a time for each, also in StrictMode
  const autoCreating = useRef(new Set<string>())
  // The month that couldn't be created, until the user tries again or goes to another month
  const [notCreated, setNotCreated] = useState<{ key: string; message: string } | null>(null)

  const createRegister = useCreateRegister()
  const updateRegister = useUpdateRegister()
  const addTransaction = useAddTransaction()
  const updateTransaction = useUpdateTransaction()
  const updateTransactionStatus = useUpdateTransactionStatus()
  const deleteTransaction = useDeleteTransaction()
  const reorderTransactions = useReorderTransactions()

  // --- Computed values ---
  const balances = register
    ? computeBalanceSummary(register.opening_balance, transactions)
    : null

  // null until the entries are read: without them it would be the opening balance (#167)
  const closingBalance: number | null = register && entriesRead.data
    ? computeClosingBalance(register.opening_balance, transactions)
    : null

  const pendingCount = pendingTransactionCount(transactions)

  const isClosing = !!register && closing.includes(register.id)
  const startClosing = (id: string) => setClosing((ids) => [...ids, id])
  const endClosing = (id: string) => setClosing((ids) => ids.filter((i) => i !== id))

  // --- Keeping the screen in step with a month locked here or in another window (#155) ---
  const queryClient = useQueryClient()
  const showStoredLock = (stored: DbRegister) => {
    queryClient.setQueryData<DbRegister | null>(registerKey(stored), (shown) => withStoredLock(shown, stored))
    void queryClient.invalidateQueries({ queryKey: registerKey(stored) })
  }
  const showSavedMonth = (saved: DbRegister) => {
    queryClient.setQueryData(registerKey(saved), saved)
    void queryClient.invalidateQueries({ queryKey: registerKey(saved) })
  }
  // After a refused save: the month may have been closed in another window, so show it as it is now
  const rereadMonth = useCallback(
    (month: DbRegister) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: registerKey(month) }),
        queryClient.invalidateQueries({ queryKey: ['transactions', month.id] }),
      ]),
    [queryClient],
  )

  // --- The carry into later months (SPEC §11; #168) ---
  const { carryFrom, saveOpenings, inTurn, isTurnTaken } = useCarryForward({
    onDone: useCallback((month: DbRegister) => clearFailedCarry(month.id, 'change'), [clearFailedCarry]),
    onFailed: useCallback(
      (month: DbRegister, err: unknown) =>
        showFailedCarry({
          registerId: month.id,
          accountId: month.account_id,
          after: 'change',
          message: carryFailedMessage(MONTH_NAMES[month.month - 1], err),
        }),
      [showFailedCarry],
    ),
  })

  // --- Saves still under way, also in a month the user has left ---
  const { isUnderWay: isEntrySaving, track } = useUnderWay()
  const [openingSaves, setOpeningSaves] = useState<string[]>([]) // a register id per save under way

  // What is still open in the two months before this one (SPEC §11; #177)
  const openBefore = useOpenEntriesBefore(account.id, { month: activeMonth, year: activeYear }, isEntrySaving)

  // Unlock state: true when this specific register has been unlocked this session.
  const isSessionUnlocked = register ? unlockedRegisters.has(register.id) : false

  // Number of non-void, non-cleared transactions — used for corrupt-state detection
  // and re-lock validation. Stable number prevents referential array dependencies.
  // Same count as pendingCount (monthStatus.ts, core), kept under its own name.
  const unclearedCount = pendingTransactionCount(transactions)

  const closePromptDismissed = !!register && closePromptDismissedFor === register.id
  // Decision: shouldRearmMismatchPrompt, the same rule as for the mismatch prompt.
  const closeKeepAcknowledged =
    closeKept !== null &&
    closeKept.registerId === register?.id &&
    !shouldRearmMismatchPrompt(closeKept.balance, closingBalance)

  // Is the close prompt in "happy path"? Decision: isHappyClose (rollover.ts).
  const isHappyClose = isHappyCloseFor({
    nextMonthReg,
    closingBalance,
    keepAcknowledged: closeKeepAcknowledged,
  })

  // Mismatch prompt (decision: shouldShowMismatchPrompt). Hidden while the user's answer counts.
  const showMismatchPrompt = shouldShowMismatchPrompt({
    register,
    nextMonthReg,
    closingBalance,
    dismissedForBalance:
      mismatchAnswered?.registerId === register?.id ? mismatchAnswered?.balance ?? null : null,
  })

  // Once the closing balance has moved, an answer is over for good, also if the balance comes back.
  // Decision: shouldRearmMismatchPrompt.
  useEffect(() => {
    const unlessMoved = (answer: MismatchAnswer | null) =>
      shouldRearmMismatchPrompt(answer?.balance ?? null, closingBalance) ? null : answer
    setCloseKept(unlessMoved)
    setMismatchAnswered(unlessMoved)
  }, [closingBalance])

  // --- Carry the closing balance silently into later months on every transaction change ---
  // Decisions: carriesAtOnce, carryReach, carryForward (fresh open months only; the
  // previously-closed and manually-entered cases go through the mismatch prompt, and a closed
  // month waits until this one closes). useCarryForward reads every month it needs itself.
  // Waits until the month has been read (#167).
  useEffect(() => {
    if (!isMonthRead || !register || closingBalance == null || !carriesAtOnce(register)) return
    carryFrom(register)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isMonthRead,
    closingBalance,
    nextMonthReg?.id,
    nextMonthReg?.opening_balance,
    nextMonthReg?.is_locked,
    nextMonthReg?.is_manual_opening,
    nextMonthReg?.last_closed_type,
    nextMonthReg?.month_status,
    register?.id,
    register?.month_status,
    register?.is_locked,
  ])

  // --- Register auto-creation (SPEC §11 auto-carry) ---
  // When the viewed month has no register but a prior register exists (gaps
  // allowed), silently create it seeded with the carry source's closing
  // balance (last amount-bearing non-void row — status-blind). The register
  // is created with is_manual_opening=false so the silent carry-forward
  // effect above keeps its opening live until the source month archives.
  // The Initialize modal now appears ONLY when no prior register exists
  // (first-ever register or backfill before the first month).
  // Decision: shouldAutoCreateRegister. While it is being read, or can't be, the register may well
  // exist (#167).
  const regLoading = !isSettled(registerRead)
  const isAnySaving = isEntrySaving || openingSaves.length > 0
  useEffect(() => {
    if (activeMonth === 0) return // the Yearly Summary is no month
    if (
      !shouldAutoCreateRegister({ regLoading, register, carrySourceLoading, carrySource, isSaving: isAnySaving })
    ) return
    if (notCreated?.key === visitKey || autoCreating.current.has(visitKey)) return
    autoCreating.current.add(visitKey)
    void createMonth()
      .then((failed) => failed && setNotCreated({ key: visitKey, message: failed }))
      .finally(() => autoCreating.current.delete(visitKey))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regLoading, register, carrySourceLoading, carrySource?.id, isAnySaving, notCreated, visitKey])

  // Creates the month on screen from the closing balance of the one before it. In turn with the
  // carries (#169): one asked for earlier can still change that balance, and one asked for later
  // finds the new month and updates it. Which month that is, and its balance, come from the
  // database: this window may not have read the last save, or the last new month, back yet.
  // Resolves to a message when it failed.
  async function createMonth(): Promise<string | null> {
    const newMonth = { account_id: account.id, month: activeMonth, year: activeYear }
    const name = MONTH_NAMES[activeMonth - 1]
    return inTurn(async () => {
      let opening_balance: number
      try {
        const source = await fetchNewMonthSource(newMonth)
        opening_balance = autoCreateOpeningBalance(source.register, source.transactions)
      } catch {
        return notCreatedMessage(name)
      }
      try {
        await createRegister.mutateAsync({ ...newMonth, opening_balance, is_manual_opening: false })
        return null
      } catch {
        // It may be there all the same (only the answer was lost), so look
        void queryClient.invalidateQueries({ queryKey: ['register', account.id, activeMonth, activeYear] })
        return notSetUpMessage(name)
      }
    })
  }

  // --- Ready-to-close detection ---
  // Only applies to 'open' and 'ready_to_close' states, and only for months that
  // have never been formally closed before. Previously-closed months use Re-lock
  // instead of Close & Archive, so they must never enter ready_to_close.
  // Decision: readyToCloseTransition, once the month has been read (#167).
  useEffect(() => {
    if (!register || !isMonthRead) return
    const nextStatus = readyToCloseTransition(register, transactions)
    if (nextStatus) {
      updateRegister.mutate({ id: register.id, month_status: nextStatus })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMonthRead, transactions, register?.month_status, register?.id, register?.last_closed_type])

  // Reset close-prompt state when month status changes (e.g. ready_to_close → open)
  useEffect(() => {
    setClosePromptDismissedFor(null)
    setCloseKept(null)
  }, [register?.month_status])

  // Reset navigation-scoped state when the user moves to a different month
  useEffect(() => {
    setRelockError(null)
    setClosedNotice(null)
    setSaveError(null)
    setWasCorrupted(false)
    setMismatchArchivedBlocked(false)
    setNotCreated(null)
    // The prompts come back on every visit until the month is archived (SPEC §11, Persistence behavior)
    setClosePromptDismissedFor(null)
    setCloseKept(null)
    setMismatchAnswered(null)
  }, [account.id, activeMonth, activeYear])

  // The message after a close or re-lock shows briefly, then the lock bar returns on its own (no click).
  useEffect(() => {
    if (!closedNotice) return
    const timer = setTimeout(() => setClosedNotice(null), closedNotice.durationMs)
    return () => clearTimeout(timer)
  }, [closedNotice])

  // Auto-dismiss corrupt-state banner once all transactions are cleared and
  // the status machine has transitioned to ready_to_close.
  useEffect(() => {
    if (wasCorrupted && unclearedCount === 0 && register?.month_status === 'ready_to_close') {
      setWasCorrupted(false)
    }
  }, [unclearedCount, wasCorrupted, register?.month_status])

  // --- Corrupt state detection ---
  // An archived month (soft/hard closed) must not have uncleared transactions.
  // If found, auto-correct: revert to 'open' and unlock so the user can resolve.
  // Shows a warning banner after correction.
  // Decision: isCorruptArchived.
  useEffect(() => {
    if (!register) return
    if (!isCorruptArchived(register, unclearedCount)) return
    // The rows on screen can be older than the month: another window may have cleared them and
    // closed it since. Reopen it only if they are still uncleared when read again (#155).
    let outdated = false
    const queryKey = ['transactions', register.id]
    void queryClient.refetchQueries({ queryKey }, { throwOnError: true }).then(
      () => {
        const rows = queryClient.getQueryData<DbTransaction[]>(queryKey) ?? []
        if (outdated || !isCorruptArchived(register, pendingTransactionCount(rows))) return
        // Corrupt state detected — auto-correct
        setWasCorrupted(true)
        updateRegister.mutate({ id: register.id, month_status: 'open', is_locked: false })
      },
      () => {}, // not read: nothing to go by, so leave the month as it is
    )
    return () => { outdated = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [register?.id, register?.month_status, unclearedCount])

  // --- Stale soft_closed auto-correction ---
  // A soft_closed month whose next month is already soft/hard closed should be
  // hard_closed. This can happen if a month was re-closed after being unlocked
  // while its forward month had already been archived. Corrects on mount/data change.
  // Decision: shouldPromoteToHardClosed.
  useEffect(() => {
    if (!register || !user) return
    if (!shouldPromoteToHardClosed(register, nextMonthReg)) return
    void hardClose(register).then((saved) => saved && showSavedMonth(saved))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [register?.id, register?.month_status, nextMonthReg?.month_status])

  // --- Closing, unlocking, reopening and re-locking a month, or saying that it failed (#173) ---
  // Null when it wasn't saved: the month stays as it was, and nothing after this may go on.
  // `ifStored`: see FailedStep.
  async function saveStep(
    step: MonthStep,
    month: DbRegister,
    changes: MonthChanges,
    ifStored: string | null = null,
  ): Promise<DbRegister | null> {
    const key = `month:${month.id}`
    clearSaveError(key) // so that a second failure shows as a new message
    clearSaveError(`hard-close:${month.id}`)
    setFailedSteps((all) => all.filter((f) => f.registerId !== month.id))
    const result = await saveMonth(month.id, changes)
    if (result.saved) return result.saved
    setSaveError({
      key,
      message: describeMonthStepError(step, MONTH_NAMES[month.month - 1], result.err, result.stored),
      accountId: month.account_id,
    })
    setFailedSteps((all) => [...all, { registerId: month.id, key, changes, ifStored }])
    // Couldn't be read either: read it once the connection is back
    if (result.stored) void rereadMonth(month)
    else void queryClient.invalidateQueries({ queryKey: registerKey(month), refetchType: 'none' })
    return null
  }

  // The month after this closed one is closed too. Null when it wasn't saved: the stale soft_closed
  // correction above repeats it when the month is opened.
  async function hardClose(month: DbRegister): Promise<DbRegister | null> {
    if (!user) return null
    const key = `hard-close:${month.id}`
    const result = await saveMonth(month.id, HARD_CLOSED)
    if (!result.saved) {
      setSaveError({
        key,
        message: describeHardCloseError(MONTH_NAMES[month.month - 1], result.err),
        accountId: month.account_id,
      })
      setFailedSteps((all) => [...all, { registerId: month.id, key, changes: HARD_CLOSED, ifStored: null }])
      return null
    }
    clearSaveError(key)
    await writeAuditEntry({
      user_id: user.id,
      account_id: account.id,
      register_id: month.id,
      action: 'month_hard_closed',
      field_changed: 'month_status',
      value_before: 'soft_closed',
      value_after: 'hard_closed',
    })
    return result.saved
  }

  // The month turns out to hold a step that was reported as failed: the answer was lost, or came too
  // late. So the message about it isn't true, and what comes after a close or a re-lock wasn't done.
  useEffect(() => {
    const stored = failedSteps.filter((f) => f.registerId === register?.id && isStoredAfterAll(register, f))
    if (!register || stored.length === 0) return
    setFailedSteps((all) => all.filter((f) => !stored.includes(f)))
    for (const { key, ifStored } of stored) {
      clearSaveError(key)
      if (ifStored)
        showFailedCarry({ registerId: register.id, accountId: register.account_id, after: 'close', message: ifStored })
    }
  }, [failedSteps, register, clearSaveError, showFailedCarry])

  // --- Lock state ---
  // DB is the source of truth — handleUnlockConfirm writes is_locked=false directly.
  const isLocked = !!register?.is_locked
  const isSoftClosed = register?.month_status === 'soft_closed'
  const isHardClosed = register?.month_status === 'hard_closed'
  const showClosedNotice = closedNotice !== null && closedNotice.registerId === register?.id
  // A previously hard-closed month unlocked for editing: the Relock bar is up.
  const isEditingClosedRegister = isEditingClosedRegisterFor(register)

  // --- A window that is out of date closes, re-locks and carries nothing (SPEC §11; #162) ---
  // The balance on screen is the one the user agreed to. So each button that uses it first reads
  // the month again, with the months before and after it (closing changes those too), and goes on
  // only if nothing changed since. Otherwise it shows them as they are now, and the user clicks
  // again.
  // Decisions: monthChanged, neighbourChanged.
  const isChecking = !!register && checking.includes(register.id)
  async function ifUpToDate(step: CheckedStep, carryOut: () => Promise<void>) {
    if (!register || isChecking) return
    const { id } = register
    setChecking((ids) => [...ids, id])
    try {
      // After a carry that is still under way: it can change this month's opening (#168)
      await inTurn(async () => {
        if (await isUpToDate(register, step)) await carryOut()
      })
    } finally {
      setChecking((ids) => ids.filter((i) => i !== id))
    }
  }

  async function isUpToDate(month: DbRegister, step: CheckedStep): Promise<boolean> {
    const key = 'out-of-date'
    const names = { month: MONTH_NAMES[month.month - 1], nextMonth: MONTH_NAMES[nm.month - 1] }
    const neighbours = { prior: pm, next: nm }
    clearSaveError(key)
    if (step === 'close' || step === 'relock') clearSaveError(`month:${month.id}`)
    setRelockError(null)
    try {
      const stored = await fetchStoredMonth(month, neighbours)
      const changedMonth = monthChanged({ register: month, transactions }, stored)
        ? month.month
        : neighbourChanged(nextMonthReg, stored.nextMonthReg)
          ? nm.month
          : neighbourChanged(priorMonthReg, stored.priorMonthReg)
            ? pm.month
            : null
      if (changedMonth === null) return true
      setCloseKept(null) // that choice was about the old amounts
      await showStoredMonth(queryClient, stored, neighbours)
      // This very step was stored after all (#173), and the effect above says what is missing
      if (failedSteps.some((f) => f.registerId === month.id && isStoredAfterAll(stored.register, f))) return false
      const changed = { month: MONTH_NAMES[changedMonth - 1], isLocked: stored.register.is_locked }
      setSaveError({ key, message: outOfDateMessage(step, names, changed) })
    } catch (err) {
      setSaveError({ key, message: checkFailedMessage(step, names, err) })
    }
    return false
  }

  // --- Close & Archive ---
  async function doSoftClose(updateNextMonthOpening: boolean) {
    if (!register || !user || closingBalance == null) return
    startClosing(register.id)
    let closed: DbRegister | null = null
    try {
      // Closing also sets the next month's opening. Decision: closeUpdatesNextOpening.
      const next = closeUpdatesNextOpening(updateNextMonthOpening, nextMonthReg) ? nextMonthReg ?? null : null

      // Plan the carry into the months after it (SPEC §11; #168) before closing, so a failed read
      // leaves the month open. After "Keep" next month's opening stays, so nothing carries.
      const carry = updateNextMonthOpening
        ? await planCarry('close', { ...register, month_status: 'soft_closed', is_locked: true }, closingBalance, next?.id)
        : NO_CARRY
      const planFailed = `close:${register.id}`
      if (!carry) {
        setSaveError({
          key: planFailed,
          message: `Couldn't check the months after ${MONTH_NAMES[register.month - 1]}, so ${MONTH_NAMES[register.month - 1]} wasn't closed. Try again.`,
        })
        return
      }
      clearSaveError(planFailed)

      // The first thing saved, so when it fails nothing has changed, in any month (#173)
      const month = MONTH_NAMES[register.month - 1]
      const isHard = shouldPromoteToHardClosed({ month_status: 'soft_closed' }, nextMonthReg)
      closed = await saveStep(
        'close',
        register,
        { month_status: 'soft_closed', is_locked: true, last_closed_type: 'soft' },
        carry.updates.length > 0 || next?.is_manual_opening ? closeCarryFailedMessage(month, isHard) : null,
      )
      if (!closed) return
      removeUnlockedRegister(register.id)

      await writeAuditEntry({
        user_id: user.id,
        account_id: account.id,
        register_id: register.id,
        action: 'month_soft_closed',
        field_changed: 'month_status',
        value_before: register.month_status,
        value_after: closingBalance.toFixed(2),
      })

      // Now that the month is closed, the database accepts new openings in closed months after it.
      // Before the status changes below: if one of those fails, the balances are right all the same.
      const isCarried = (next === null || (await handOver(next, closingBalance))) && (await saveCarry(carry))
      if (!isCarried) {
        showFailedCarry({
          registerId: register.id,
          accountId: account.id,
          after: 'close',
          message: closeCarryFailedMessage(month, isHard),
        })
      } else {
        if (updateNextMonthOpening) clearFailedCarry(register.id, 'change', 'close')
        if (carry.updates.length > 0 || carry.stoppedAt) {
          setClosedNotice({
            registerId: register.id,
            accountId: account.id,
            message: closeSuccessMessage(month, register.year, carry),
            durationMs: successDuration(carry),
          })
        }
      }

      // Direction A: hard-close the prior month if it's also soft_closed
      // (prior month's "next" is now this newly soft_closed month)
      // Decision: shouldPromoteToHardClosed(prior month, the month just soft closed).
      if (shouldPromoteToHardClosed(priorMonthReg, { month_status: 'soft_closed' }) && priorMonthReg) {
        const prior = await hardClose(priorMonthReg)
        if (prior) showSavedMonth(prior)
      }

      // Direction B: hard-close THIS month immediately if its next month is already
      // soft/hard closed (covers re-close-after-unlock scenarios where the forward
      // month was archived while this month was open for editing).
      // Decision: shouldPromoteToHardClosed(the month just soft closed, next month).
      if (isHard) {
        closed = (await hardClose(closed)) ?? closed
      }
    } finally {
      // Together, so the month never looks open in between. At the end, because the stale
      // soft_closed correction above would repeat the hard close.
      if (closed) showStoredLock(closed)
      endClosing(register.id)
    }
  }

  // What closing or re-locking `closed` carries into the months after it, or null when they
  // couldn't be read. Decision: carryForward.
  async function planCarry(
    step: CarryStep,
    closed: DbRegister,
    closingBalance: number,
    handedOver?: string, // see fetchCarryForwardMonths
  ): Promise<CarryForward | null> {
    try {
      return carryForward(step, closed, closingBalance, await fetchCarryForwardMonths(step, closed, handedOver))
    } catch {
      return null
    }
  }

  // Saves those openings, each audited. False when one of them failed.
  async function saveCarry(carry: CarryForward): Promise<boolean> {
    if (!user) return false
    try {
      await saveOpenings(carry.updates, (update, stored) =>
        writeAuditEntry({
          user_id: user.id,
          account_id: account.id,
          register_id: update.registerId,
          action: 'opening_balance_updated',
          field_changed: 'opening_balance',
          value_before: String(update.before),
          value_after: String(stored.opening_balance),
        }),
      )
      return true
    } catch {
      return false
    }
  }

  // After a close: the next month's opening follows this month from now on, also if the same amount
  // was entered by hand. False when that wasn't saved.
  async function handOver(next: DbRegister, opening: number): Promise<boolean> {
    const { saved } = await saveMonth(next.id, { opening_balance: opening, is_manual_opening: false })
    if (!saved) return false
    clearSaveError(`opening:${next.id}`)
    showSavedMonth(saved)
    return true
  }

  // Sets the next month's opening to this month's closing balance. False when that failed: it
  // can have been closed in another window (#155).
  async function carryIntoNextMonth(next: DbRegister, opening: number): Promise<boolean> {
    const key = `opening:${next.id}`
    try {
      const stored = await updateRegister.mutateAsync({ id: next.id, opening_balance: opening, is_manual_opening: false })
      // Shown at once, so that a second click doesn't take it for a change made somewhere else
      queryClient.setQueryData(registerKey(stored), stored)
    } catch (err) {
      setSaveError({ key, message: describeSaveError('opening', err, MONTH_NAMES[next.month - 1]) })
      void rereadMonth(next)
      return false
    }
    clearSaveError(key)
    return true
  }

  // --- Closing and re-locking wait for what is still saving (#127, #154) ---
  // Clicking Relock straight from a cell saves that cell first. handleRelock has to count it,
  // so it runs once the saved row is back. (Close & Archive is disabled meanwhile instead.)
  // The same goes for a new opening balance: both carry a closing balance that starts from it.
  const [gridSaving, setGridSaving] = useState(false)
  const isSaving = gridSaving || (!!register && openingSaves.includes(register.id))
  const [relockAfterSaves, setRelockAfterSaves] = useState<string | null>(null) // register id
  useEffect(() => {
    if (!relockAfterSaves || isSaving) return
    setRelockAfterSaves(null)
    // Another id: the user has gone to another month
    if (relockAfterSaves === register?.id) {
      void ifUpToDate('relock', handleRelock).finally(() => endClosing(relockAfterSaves))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relockAfterSaves, isSaving])

  const relockWaits = isSaving && relockAfterSaves === register?.id
  const { isReadOnly, showBlankRows } = monthEditing({ isLocked, isClosing, relockWaits, isChecking })

  // Its suggestions change entries, so the reconciliation panel closes with the month (#155).
  // Not during a check, because the click can still be refused (#162).
  const isMonthClosing = isLocked || isClosing || relockWaits
  useEffect(() => {
    if (!isMonthClosing || !showReconciliationPanel) return
    setShowReconciliationPanel(false)
    setReconciliationResult(null)
  }, [isMonthClosing, showReconciliationPanel])

  // --- Mismatch prompt: Use this month's closing balance ---
  async function handleMismatchUseClosing() {
    if (!register || !nextMonthReg || !user || closingBalance == null) return

    // Block update if next month is archived — show inline message, keep prompt open.
    // Decision: mismatchUpdateBlocked.
    if (mismatchUpdateBlocked(nextMonthReg)) {
      setMismatchArchivedBlocked(true)
      return
    }

    setMismatchArchivedBlocked(false)
    const oldOpening = nextMonthReg.opening_balance
    if (!(await carryIntoNextMonth(nextMonthReg, closingBalance))) return
    await writeAuditEntry({
      user_id: user.id,
      account_id: account.id,
      register_id: nextMonthReg.id,
      action: 'opening_balance_updated',
      field_changed: 'opening_balance',
      value_before: String(oldOpening),
      value_after: String(closingBalance),
    })
    carryFrom(nextMonthReg) // its own closing balance changed with it (#168)
    // The two amounts match now, so the prompt is gone already. This keeps it away if the next
    // month's old opening is read back late.
    setMismatchAnswered({ registerId: register.id, balance: closingBalance })
  }

  // --- Mismatch prompt: Keep next month's manually-entered opening ---
  // Logs the choice. It isn't stored: the prompt is back on the next visit, or when this month's
  // closing balance changes (SPEC §11, Persistence behavior).
  async function handleMismatchKeepOpening(reason: string) {
    if (!register || !nextMonthReg || !user || closingBalance == null) return
    await writeAuditEntry({
      user_id: user.id,
      account_id: account.id,
      register_id: nextMonthReg.id,
      action: 'opening_balance_mismatch_kept',
      field_changed: 'opening_balance',
      value_before: String(closingBalance),
      value_after: String(nextMonthReg.opening_balance),
      reason,
    })
    setMismatchAnswered({ registerId: register.id, balance: closingBalance })
  }

  // --- Close unhappy path: Use this month's closing balance for next month's opening ---
  // Resolves the discrepancy only — does NOT archive. User still clicks "Close & Archive".
  async function handleCloseUnhappyUseClosing() {
    if (!nextMonthReg || !user || closingBalance == null) return
    const oldOpening = nextMonthReg.opening_balance
    if (!(await carryIntoNextMonth(nextMonthReg, closingBalance))) return
    await writeAuditEntry({
      user_id: user.id,
      account_id: account.id,
      register_id: nextMonthReg.id,
      action: 'opening_balance_updated',
      field_changed: 'opening_balance',
      value_before: String(oldOpening),
      value_after: String(closingBalance),
    })
    carryFrom(nextMonthReg) // its own closing balance changed with it (#168)
    // isHappyClose will become true naturally once nextMonthReg.opening_balance updates
  }

  // --- Close unhappy path: Keep next month's opening balance (with required reason) ---
  // Records acknowledgement only — does NOT archive. User still clicks "Close & Archive".
  // It holds until the user leaves the month or its closing balance changes: after that the prompt
  // asks again (SPEC §11, Persistence behavior).
  async function handleCloseUnhappyKeepOpening(reason: string) {
    if (!register || !nextMonthReg || !user || closingBalance == null) return
    await writeAuditEntry({
      user_id: user.id,
      account_id: account.id,
      register_id: nextMonthReg.id,
      action: 'opening_balance_mismatch_kept',
      field_changed: 'opening_balance',
      value_before: String(closingBalance),
      value_after: String(nextMonthReg.opening_balance),
      reason,
    })
    setCloseKept({ registerId: register.id, balance: closingBalance })
    // isHappyClose becomes true via closeKeepAcknowledged; doSoftClose(false) skips
    // updating next month's opening (user explicitly chose to keep it as-is).
  }

  // --- Unlock confirmation (hard_closed or generic locked) ---
  // Writes is_locked=false (and month_status='open' for archived months) directly to
  // the DB so the editing banner is driven by data, not session state.
  async function handleUnlockConfirm() {
    if (!register || !user) return
    setShowUnlockDialog(false)
    // Decision: statusAfterUnlock.
    const unlockStatus = statusAfterUnlock(register)
    startClosing(register.id)
    const unlocked = await saveStep('unlock', register, {
      is_locked: false,
      ...(unlockStatus ? { month_status: unlockStatus } : {}),
    })
    if (unlocked) showSavedMonth(unlocked)
    endClosing(register.id)
    if (!unlocked) return
    await writeAuditEntry({
      user_id: user.id,
      account_id: account.id,
      register_id: register.id,
      action: 'unlocked',
      field_changed: 'is_locked',
      value_before: 'true',
      value_after: 'false',
    })
  }

  // --- Re-lock (session-unlocked months only) ---
  // Validates that all non-void transactions are cleared before allowing re-lock.
  async function handleRelock() {
    if (!register || !user) return
    // Decision: relockBlocked.
    if (relockBlocked(unclearedCount)) {
      setRelockError({
        registerId: register.id,
        message:
          'Cannot re-lock while uncleared transactions exist. Please clear or void all transactions before re-locking.',
      })
      return
    }
    startClosing(register.id)
    setRelockError(null)
    const monthName = MONTH_NAMES[activeMonth - 1]

    // Plan the carry-forward (SPEC §11 re-lock exception) before locking, so a failed
    // read leaves the month unlocked and the user can simply try again.
    // Decision: statusAfterRelock.
    const relockStatus = statusAfterRelock(register)
    const lock = { is_locked: true, ...(relockStatus ? { month_status: relockStatus } : {}) }
    const carry = closingBalance == null ? NO_CARRY : await planCarry('relock', { ...register, ...lock }, closingBalance)
    if (!carry) {
      setRelockError({
        registerId: register.id,
        message: `Couldn't check the months after ${monthName}. ${monthName} is still unlocked; try re-locking again.`,
      })
      return
    }

    // Previously-closed months return to soft_closed; the stale soft_closed correction
    // effect will immediately promote to hard_closed if the next month is already archived.
    const relocked = await saveStep(
      'relock',
      register,
      lock,
      carry.updates.length > 0 ? relockCarryFailedMessage(monthName) : null,
    )
    if (!relocked) return
    removeUnlockedRegister(register.id)
    showStoredLock(relocked)
    await writeAuditEntry({
      user_id: user.id,
      account_id: account.id,
      register_id: register.id,
      action: 're-locked',
      field_changed: 'is_locked',
      value_before: 'false',
      value_after: 'true',
    })

    // Apply the carried-forward openings, each audited and named in the success message.
    if (!(await saveCarry(carry))) {
      showFailedCarry({
        registerId: register.id,
        accountId: account.id,
        after: 'close',
        message: relockCarryFailedMessage(monthName),
      })
      return
    }

    clearFailedCarry(register.id, 'change', 'close')
    setClosedNotice({
      registerId: register.id,
      accountId: account.id,
      message: relockSuccessMessage(monthName, activeYear, carry),
      durationMs: successDuration(carry),
    })
  }

  // --- Reopen (soft_closed only — no confirmation, no audit) ---
  async function handleReopen() {
    if (!register) return
    startClosing(register.id)
    const reopened = await saveStep('reopen', register, { month_status: 'open', is_locked: false })
    if (reopened) {
      removeUnlockedRegister(register.id)
      showSavedMonth(reopened)
    }
    endClosing(register.id)
  }

  // --- Month navigation ---
  // Do NOT clear unlock state here — it is keyed by register ID in the session store,
  // so unlocking March does not affect April and survives navigation back to March.
  function handleNavigate(month: number) {
    setActiveMonth(month)
  }
  function handleYearChange(delta: number) {
    setActiveYear((y) => y + delta)
  }

  // --- Register initialization ---
  async function handleInitRegister(openingBalance: number) {
    if (!account.id) return
    await createRegister.mutateAsync({
      account_id: account.id,
      month: activeMonth,
      year: activeYear,
      opening_balance: openingBalance,
      is_manual_opening: true,
    })
  }

  // Bank balance update removed — current_bank_bal / available_bank_bal are
  // reserved for Phase 3 bank sync and not written from the UI in Phase 1.

  // --- AI Reconciliation session — SPEC §13 §14 ---

  async function handleReconcileClick() {
    if (!register || !user) return
    setIsReconciling(true)
    setReconcileError(null)

    await writeAuditEntry({
      user_id: user.id,
      account_id: account.id,
      register_id: register.id,
      action: 'reconciliation_session_started',
    })

    try {
      const context = buildReconciliationContext(
        register,
        account.nickname,
        transactions,
        new Date(),
      )
      const result = await runReconciliationSession(context)
      setReconciliationResult(result)
      setShowReconciliationPanel(true)
    } catch (err) {
      const msg =
        err instanceof ReconciliationParseError
          ? 'Unable to parse AI response. Please try again.'
          : err instanceof Error
            ? err.message
            : 'Unknown error. Please try again.'
      setReconcileError(msg)
    } finally {
      setIsReconciling(false)
    }
  }

  const handleAcceptSuggestion = useCallback(
    async (suggestion: ReconciliationSuggestion) => {
      if (!register || !user) return
      if (suggestion.suggested_status && suggestion.transaction_id) {
        const tx = transactions.find((t) => t.id === suggestion.transaction_id)
        if (tx) {
          try {
            await updateTransactionStatus.mutateAsync({
              id: tx.id,
              register_id: register.id,
              status: suggestion.suggested_status,
            })
          } catch (err) {
            setSaveError({ key: tx.id, message: describeSaveError('edit', err, tx.description) })
            void rereadMonth(register)
            throw err // so the panel doesn't show it as accepted
          }
          clearSaveError(tx.id)
          await writeAuditEntry({
            user_id: user.id,
            account_id: account.id,
            register_id: register.id,
            transaction_id: tx.id,
            action: 'ai_suggestion_accepted',
            field_changed: 'status',
            value_before: tx.status,
            value_after: suggestion.suggested_status,
            reason: suggestion.reasoning,
          })
        }
      }
      // No-op accept for informational / no-status suggestions
    },
    [register, user, account.id, transactions, updateTransactionStatus, clearSaveError, rereadMonth],
  )

  const handleIgnoreSuggestion = useCallback(
    async (suggestion: ReconciliationSuggestion) => {
      if (!register || !user) return
      await writeAuditEntry({
        user_id: user.id,
        account_id: account.id,
        register_id: register.id,
        transaction_id: suggestion.transaction_id ?? undefined,
        action: 'ai_suggestion_ignored',
        reason: `${suggestion.id}: ${suggestion.type}`,
      })
    },
    [register, user, account.id],
  )

  const handleCloseReconciliationPanel = useCallback(
    async (stats: { accepted: number; ignored: number }) => {
      if (register && user) {
        await writeAuditEntry({
          user_id: user.id,
          account_id: account.id,
          register_id: register.id,
          action: 'reconciliation_session_completed',
          value_after: JSON.stringify({
            accepted: stats.accepted,
            ignored: stats.ignored,
            status: reconciliationResult?.summary.status ?? 'unknown',
          }),
        })
      }
      setShowReconciliationPanel(false)
      setReconciliationResult(null)
    },
    [register, user, account.id, reconciliationResult],
  )

  // --- Transaction handlers ---
  // Audit runs only after the write succeeds, so a failed save leaves no entry.
  // Status transitions are always audited; field edits only in an unlocked
  // closed month (SPEC §10, §12; see transactionAudit.ts).
  const auditTransactionSave = useCallback(
    async (before: DbTransaction, after: DbTransaction) => {
      if (!register || !user) return
      const entries = buildTransactionAuditEntries(before, after, {
        user_id: user.id,
        account_id: account.id,
        auditEdits: isAuditedEditRegister(register),
      })
      for (const entry of entries) await writeAuditEntry(entry)
    },
    [register, user, account.id],
  )

  // handleSave and handleCreate hand back the stored row, or null when the save failed: the
  // grid keeps showing what was typed until then (rowSaver, #127). `tx` is the row as last
  // stored, which can be newer than `transactions`, so the audit log compares the right two.
  const handleSave = useCallback(
    async (tx: DbTransaction, changes: Partial<DbTransaction>): Promise<DbTransaction | null> => {
      if (!register) return null
      const id = tx.id
      let updated: DbTransaction
      try {
        updated = await updateTransaction.mutateAsync({
          id,
          register_id: register.id,
          currentStatus: tx.status,
          // A changed Date moves the row to the last place on its new date, in the same
          // save (SPEC §11, #126).
          ...withRowOrderForDateChange(tx, changes, [...transactions, tx]),
        })
      } catch (err) {
        // Nothing to audit; tell the user instead of failing silently (#119).
        setSaveError({ key: id, message: describeSaveError('edit', err, tx.description) })
        setRelockAfterSaves(null)
        void rereadMonth(register)
        return null
      }
      clearSaveError(id)
      // Asked for here too, because the user may leave before the month shows its new balance
      if (!currencyEq(computeClosingBalance(0, [tx]), computeClosingBalance(0, [updated]))) carryFrom(register)
      await auditTransactionSave(tx, updated)
      return updated
    },
    [register, transactions, updateTransaction, auditTransactionSave, clearSaveError, rereadMonth, carryFrom],
  )

  const handleVoid = useCallback(
    async (id: string) => {
      if (!register) return
      const tx = transactions.find((t) => t.id === id)
      if (!tx) return
      if (
        !window.confirm(
          'Mark this transaction as void? It will be excluded from all calculations.',
        )
      )
        return
      let voided: DbTransaction
      try {
        voided = await deleteTransaction.mutateAsync({ id, register_id: register.id })
      } catch (err) {
        setSaveError({ key: id, message: describeSaveError('void', err, tx.description) })
        void rereadMonth(register)
        return
      }
      clearSaveError(id)
      carryFrom(register)
      await auditTransactionSave(tx, voided)
    },
    [register, transactions, deleteTransaction, auditTransactionSave, clearSaveError, rereadMonth, carryFrom],
  )

  const handleCreate = useCallback(
    async (payload: Parameters<typeof addTransaction.mutate>[0]): Promise<DbTransaction | null> => {
      let created: DbTransaction
      // mutateAsync, not mutate with per-call callbacks: TanStack only runs those for the
      // latest call, so a failed add followed quickly by another could lose its message.
      try {
        created = await addTransaction.mutateAsync(payload)
      } catch (err) {
        setSaveError({ key: 'add', message: describeSaveError('add', err, payload.description) })
        setRelockAfterSaves(null)
        if (register) void rereadMonth(register)
        return null
      }
      clearSaveError('add')
      if (register) carryFrom(register)
      return created
    },
    [register, addTransaction, clearSaveError, rereadMonth, carryFrom],
  )

  // A pasted row (#128). Resolves to false when nothing was saved. For a copy this makes room
  // before the insert (handleCreate); only a move is an edit of an entry, so only a move is
  // audited, once, for the row that moved (SPEC §12).
  const handleReorder = useCallback(
    async (
      changes: RowOrderChange[],
      row: DbTransaction,
      mode: 'cut' | 'copy',
      rowOrder: number,
    ): Promise<boolean> => {
      if (!register || !user) return false
      try {
        await reorderTransactions.mutateAsync({ register_id: register.id, changes })
      } catch (err) {
        setSaveError({
          key: 'move',
          message: describeSaveError(mode === 'cut' ? 'move' : 'add', err, row.description),
        })
        setRelockAfterSaves(null)
        void rereadMonth(register)
        return false
      }
      clearSaveError('move')
      if (mode === 'cut') {
        const entries = buildMoveAuditEntries(row, rowOrder, {
          user_id: user.id,
          account_id: account.id,
          auditEdits: isAuditedEditRegister(register),
        })
        for (const entry of entries) await writeAuditEntry(entry)
      }
      return true
    },
    [register, user, account.id, reorderTransactions, clearSaveError, rereadMonth],
  )

  // What the register calls: a new month waits for these (#169)
  const trackedSave = useMemo(() => track(handleSave), [track, handleSave])
  const trackedVoid = useMemo(() => track(handleVoid), [track, handleVoid])
  const trackedCreate = useMemo(() => track(handleCreate), [track, handleCreate])
  const trackedReorder = useMemo(() => track(handleReorder), [track, handleReorder])

  const lastOpeningSave = useRef(Promise.resolve())
  const handleOpeningBalanceChange = useCallback(
    (newBalance: number) => {
      if (!register) return
      const { id, month } = register
      setOpeningSaves((ids) => [...ids, id])
      // One at a time, so the amount entered last is the one that stays
      lastOpeningSave.current = lastOpeningSave.current.then(async () => {
        try {
          // Mark as manually entered so the auto-update carry-forward effect
          // does not silently overwrite this value. SPEC §2: nothing changes silently.
          const { opening_balance, is_manual_opening } = await updateRegister.mutateAsync({
            id,
            opening_balance: newBalance,
            is_manual_opening: true,
          })
          // Shown before the wait ends, because the closing balance follows from it. The read
          // that comes after a save can be slow, or fail.
          queryClient.setQueryData<DbRegister | null>(
            registerKey(register),
            (shown) => shown && { ...shown, opening_balance, is_manual_opening },
          )
          clearSaveError(`opening:${id}`)
          carryFrom(register)
        } catch (err) {
          setRelockAfterSaves((waiting) => (waiting === id ? null : waiting))
          setSaveError({ key: `opening:${id}`, message: describeSaveError('opening', err, MONTH_NAMES[month - 1]) })
          // It may have been stored all the same (only the answer was lost), so read it again
          await rereadMonth(register)
        }
        setOpeningSaves((ids) => ids.filter((_, i) => i !== ids.indexOf(id)))
      })
    },
    [register, updateRegister, queryClient, clearSaveError, rereadMonth, carryFrom],
  )

  // --- Render ---
  const monthLabel =
    activeMonth === 0
      ? `${activeYear} — Yearly Summary`
      : `${MONTH_NAMES[activeMonth - 1]} ${activeYear}`

  // Also shown on a month that isn't set up or can't be read, and on the Yearly Summary, because a
  // carry can end after the user left (#168)
  const notices = (
    <>
      {/* Failed carries into later months (#168) */}
      {failedCarries.filter((f) => f.accountId === account.id).map((failed) => (
        <div
          key={failed.registerId}
          role="alert"
          className="px-4 py-2 bg-red-50 border-b border-red-300 flex items-center gap-3"
        >
          <span className="text-sm text-red-700">⚠️ {failed.message}</span>
          <button
            type="button"
            onClick={() => clearFailedCarry(failed.registerId, failed.after)}
            className="ml-auto text-xs text-red-700 underline"
          >
            Dismiss
          </button>
        </div>
      ))}

      {/* Failed transaction (#119) or opening balance (#154) save */}
      {saveError && (saveError.accountId ?? account.id) === account.id && (
        <div
          role="alert"
          className="px-4 py-2 bg-red-50 border-b border-red-300 flex items-center gap-3"
        >
          <span className="text-sm text-red-700">⚠️ {saveError.message}</span>
          <button
            type="button"
            onClick={() => setSaveError(null)}
            className="ml-auto text-xs text-red-700 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* After a re-lock (SPEC §12 step 9) or a close that changed openings (§11) — takes the lock
          bar's place briefly, then the locked bar returns on its own. */}
      {closedNotice?.accountId === account.id && (
        <div
          role="status"
          className="px-4 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center gap-3"
        >
          <span className="text-sm text-emerald-700">{closedNotice.message}</span>
        </div>
      )}
    </>
  )

  if (activeMonth === 0) {
    return (
      <div className="flex flex-col h-full">
        <div className="bg-slate-900 text-white px-4 py-3 border-b border-slate-700">
          <h1 className="text-base font-semibold">{account.nickname}</h1>
          <p className="text-xs text-slate-400 mt-0.5">{monthLabel}</p>
        </div>
        {notices}
        {/* Read once every change, and its carry into later months, is stored (#172) */}
        {isAnySaving || isTurnTaken || createRegister.isPending ? (
          <YearlySummaryLoading />
        ) : (
          <YearlySummary accountId={account.id} year={activeYear} />
        )}
        <MonthNav
          activeMonth={activeMonth}
          activeYear={activeYear}
          currentMonth={now.getMonth() + 1}
          currentYear={now.getFullYear()}
          onNavigate={handleNavigate}
          onYearChange={handleYearChange}
        />
      </div>
    )
  }

  // The month couldn't be read, so there is nothing true to show or to edit (SPEC §11; #167). A
  // month with no register is new, and starts from the month before: that one is needed then.
  const monthReads = [registerRead, entriesRead]
  const unreadMonth = monthReads.filter(isUnread)
  const unreadSource = register === null ? [carrySourceRead].filter(isUnread) : []
  const failedCreate = register === null && notCreated?.key === visitKey ? notCreated : null
  if (unreadMonth.length > 0 || unreadSource.length > 0 || failedCreate) {
    const name = MONTH_NAMES[activeMonth - 1]
    return (
      <div className="flex flex-col h-full">
        <div className="bg-slate-900 text-white px-4 py-3 border-b border-slate-700">
          <h1 className="text-base font-semibold">{account.nickname}</h1>
          <p className="text-xs text-slate-400 mt-0.5">{monthLabel}</p>
        </div>
        <ReadFailed
          message={unreadMonth.length > 0 ? unreadMessage(name) : failedCreate?.message ?? notCreatedMessage(name)}
          onRetry={() => {
            setNotCreated(null)
            const reads = failedCreate ? [registerRead] : [...unreadMonth, ...unreadSource]
            ;[...reads, ...[nextMonthRead].filter(readFailed)].forEach((read) => void read.refetch())
          }}
        />
        {notices}
        <div className="flex-1" />
        <MonthNav
          activeMonth={activeMonth}
          activeYear={activeYear}
          currentMonth={now.getMonth() + 1}
          currentYear={now.getFullYear()}
          onNavigate={handleNavigate}
          onYearChange={handleYearChange}
        />
      </div>
    )
  }

  if (register === undefined || (register && !entriesRead.data)) {
    return (
      <div className="flex-1 flex items-center justify-center text-slate-400">
        Loading register…
      </div>
    )
  }

  if (!register) {
    // Auto-carry applies whenever a prior register exists (SPEC §11) — the
    // effect above is creating this month, or waits for a save first (#169), so show a transient
    // state instead of the Initialize form. The form appears only when there
    // is genuinely nothing to carry from (first-ever register / backfill).
    // Decision: autoCarryApplies.
    const autoCarryApplies = autoCarryAppliesFor(carrySourceLoading, carrySource)
    return (
      <div className="flex flex-col h-full">
        <div className="bg-slate-900 text-white px-4 py-3 border-b border-slate-700">
          <h1 className="text-base font-semibold">{account.nickname}</h1>
          <p className="text-xs text-slate-400 mt-0.5">{monthLabel}</p>
        </div>
        {notices}
        <div className="flex-1 flex items-center justify-center">
          {autoCarryApplies ? (
            <div className="text-sm text-slate-400">
              Preparing {monthLabel} — carrying forward the closing balance…
            </div>
          ) : (
            <InitRegisterForm
              month={activeMonth}
              year={activeYear}
              accountId={account.id}
              onInit={handleInitRegister}
              isLoading={createRegister.isPending}
            />
          )}
        </div>
        <MonthNav
          activeMonth={activeMonth}
          activeYear={activeYear}
          currentMonth={now.getMonth() + 1}
          currentYear={now.getFullYear()}
          onNavigate={handleNavigate}
          onYearChange={handleYearChange}
        />
      </div>
    )
  }

  const nextMonthLabel =
    nm.month === 1 ? `${MONTH_NAMES[0]} ${nm.year}` : MONTH_NAMES[nm.month - 1]

  const failedReads = [...monthReads, nextMonthRead].filter(readFailed)

  const carryNote = autoCarryNote(register, pendingCount, nextMonthReg)

  // Decision: shouldShowClosePrompt.
  const showClosePrompt = shouldShowClosePrompt(register, closePromptDismissed)

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <RegisterHeader
        balances={balances!}
        accountNickname={account.nickname}
        monthLabel={monthLabel}
        isLocked={isLocked}
        monthStatus={register.month_status}
        isReconciling={isReconciling}
        reconcileError={reconcileError}
        onReconcileClick={handleReconcileClick}
      />

      {/* Informational carry-forward line — visible while open/ready with pending txns.
          Decision: autoCarryNote. */}
      {carryNote && (
          <div className="px-4 py-1.5 bg-slate-800 border-b border-slate-700 text-xs text-slate-400">
            {carryNote === 'live'
              ? `${nextMonthLabel}'s opening balance auto-carries ${MONTH_NAMES[activeMonth - 1]}'s closing balance and updates live until ${MONTH_NAMES[activeMonth - 1]} is archived.`
              : `${nextMonthLabel} is closed. Its opening balance is updated when you close ${MONTH_NAMES[activeMonth - 1]}.`}{' '}
            <span className="text-slate-300 font-medium">{pendingCount}</span>{' '}
            {pendingCount === 1 ? 'transaction' : 'transactions'} still pending in{' '}
            {MONTH_NAMES[activeMonth - 1]}.
          </div>
        )}

      {/* What is still open in the two months before, on an open month only (SPEC §11; #177).
          Decision: isCommitted. */}
      {!isCommitted(register) && (
        <OpenEntriesNote
          months={openBefore}
          shownYear={activeYear}
          onGoTo={({ month, year }) => {
            setActiveMonth(month)
            setActiveYear(year)
          }}
        />
      )}

      {/* Archived next month note — live carry-forward is blocked because next month is
          soft/hard closed; re-lock carries the change instead (SPEC §11 re-lock exception).
          Shown only while this month is unlocked for editing (the Relock bar is up) and
          next month's opening isn't hand-entered, the only case where the note is true.
          Derived from data so it survives navigation. */}
      {shouldShowRelockCarryNote(register, nextMonthReg) && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-300 text-sm text-amber-800">
          ⚠️ Changes to {MONTH_NAMES[activeMonth - 1]}'s closing balance will carry into{' '}
          {nextMonthLabel}'s opening when you re-lock {MONTH_NAMES[activeMonth - 1]}.
        </div>
      )}

      {/* Mismatch prompt — fires when next month has a manually-entered opening that
          differs from this month's closing balance. Shown only in 'open' state
          so it doesn't compete with the ready-to-close prompt. */}
      {showMismatchPrompt && nextMonthReg && closingBalance != null && (
        <MismatchPrompt
          monthLabel={MONTH_NAMES[activeMonth - 1]}
          nextMonthLabel={nextMonthLabel}
          closingBalance={closingBalance}
          nextOpeningBalance={nextMonthReg.opening_balance}
          onUseCleared={() => ifUpToDate('use', handleMismatchUseClosing)}
          onKeepOpening={(reason) => ifUpToDate('keep', () => handleMismatchKeepOpening(reason))}
          isBusy={isSaving || isChecking}
          archivedBlocked={mismatchArchivedBlocked}
        />
      )}

      {/* Ready-to-close prompt */}
      {showClosePrompt &&
        (isHappyClose ? (
          <ClosePromptHappy
            monthLabel={MONTH_NAMES[activeMonth - 1]}
            nextMonthLabel={nextMonthLabel}
            closingBalance={closingBalance!}
            nextOpening={closePromptNote({ nextMonthReg, closingBalance })}
            isClosing={isClosing || isChecking}
            // The month is about to change under the prompt: a row or the opening balance is
            // saving, or a row has just saved and moves the month out of ready_to_close
            // (decision: readyToCloseTransition)
            isStale={isSaving || readyToCloseTransition(register, transactions) !== null}
            onClose={() => ifUpToDate('close', () => doSoftClose(!closeKeepAcknowledged))}
            onDismiss={() => setClosePromptDismissedFor(register.id)}
          />
        ) : (
          <ClosePromptUnhappy
            monthLabel={MONTH_NAMES[activeMonth - 1]}
            nextMonthLabel={nextMonthLabel}
            closingBalance={closingBalance!}
            nextOpeningBalance={nextMonthReg!.opening_balance}
            onUseClosing={() => ifUpToDate('use', handleCloseUnhappyUseClosing)}
            onKeepOpening={(reason) => ifUpToDate('keep', () => handleCloseUnhappyKeepOpening(reason))}
            isBusy={isSaving || isChecking}
          />
        ))}

      {/* Editing-closed-register indicator — shown whenever a previously-closed month
          is open for editing. Driven purely by DB state so it survives navigation and
          manual DB corrections. Always rendered before other status bars so Re-lock
          is never hidden behind mismatch or close prompts. */}
      {!showClosedNotice && isEditingClosedRegister && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 flex flex-col gap-1">
          <div className="flex items-center gap-3">
            <span className="text-sm text-amber-700">
              ⚠️ Editing a closed register. All changes are logged.
            </span>
            <button
              onClick={() => setRelockAfterSaves(register.id)}
              disabled={isChecking}
              className="px-3 py-1 text-xs bg-amber-100 border border-amber-300 rounded-sm hover:bg-amber-200 text-amber-800 disabled:opacity-50"
            >
              {'Relock Register'}
            </button>
          </div>
          {relockError?.registerId === register.id && (
            <p className="text-xs text-red-600">{relockError.message}</p>
          )}
        </div>
      )}

      {/* Corrupt state warning — shown after auto-correction of archived+uncleared state */}
      {wasCorrupted && (
        <div className="px-4 py-2 bg-red-50 border-b border-red-300 flex items-center gap-3">
          <span className="text-sm text-red-700">
            ⚠️ This register was re-opened because it contained uncleared transactions.
            Please resolve all transactions before closing again.
          </span>
        </div>
      )}

      {/* On screen from an earlier read, or the next month couldn't be read (#167) */}
      {failedReads.length > 0 && (
        <ReadFailed
          message={outdatedMessage(MONTH_NAMES[activeMonth - 1], nextMonthLabel)}
          onRetry={() => failedReads.forEach((read) => void read.refetch())}
        />
      )}

      {notices}

      {/* Soft-closed: Reopen button */}
      {!showClosedNotice && isSoftClosed && !isSessionUnlocked && (
        <div className="px-4 py-2 bg-blue-950 border-b border-blue-800 flex items-center gap-3">
          <span className="text-sm text-blue-300">
            📦 {MONTH_NAMES[activeMonth - 1]} is archived — read-only.
          </span>
          <button
            onClick={handleReopen}
            disabled={isClosing} // the close is still finishing
            className="px-3 py-1 text-xs bg-blue-700 text-white rounded-sm hover:bg-blue-600 disabled:opacity-50"
          >
            Reopen {MONTH_NAMES[activeMonth - 1]}
          </button>
        </div>
      )}

      {/* Hard-closed: Locked indicator (SPEC §11, §12 step 2) */}
      {!showClosedNotice && isHardClosed && !isSessionUnlocked && (
        <div className="px-4 py-2 bg-slate-800 border-b border-slate-700 flex items-center gap-3">
          <span className="text-sm text-slate-400">
            🔒 Locked — This register is closed
          </span>
          <button
            onClick={() => setShowUnlockDialog(true)}
            disabled={isClosing} // the close or re-lock is still finishing
            className="px-3 py-1 text-xs bg-white border border-slate-400 rounded-sm hover:bg-slate-50 text-slate-700 disabled:opacity-50"
          >
            Unlock to Edit
          </button>
        </div>
      )}

      {/* Generic locked indicator (manually locked past months, not via status machine) */}
      {isLocked && !isSoftClosed && !isHardClosed && (
        <div className="px-4 py-2 bg-slate-100 border-b border-slate-200 flex items-center gap-3">
          <span className="text-sm text-slate-600">
            🔒 This register is closed — all entries are read-only.
          </span>
          <button
            onClick={() => setShowUnlockDialog(true)}
            disabled={isClosing}
            className="px-3 py-1 text-xs bg-white border border-slate-300 rounded-sm hover:bg-slate-50 text-slate-700 disabled:opacity-50"
          >
            Unlock to Edit
          </button>
        </div>
      )}

      {/* Unlock confirmation dialog (for hard_closed or generic locked) */}
      {showUnlockDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white rounded-lg shadow-xl p-6 max-w-sm mx-4">
            <h2 className="text-base font-semibold text-slate-800 mb-2">
              Unlock Closed Register?
            </h2>
            <p className="text-sm text-slate-600 mb-4">
              You are about to edit a closed register. All changes will be logged with a
              timestamp. Continue?
            </p>
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setShowUnlockDialog(false)}
                className="px-4 py-2 text-sm bg-slate-100 rounded-sm hover:bg-slate-200 text-slate-700"
              >
                Cancel
              </button>
              <button
                onClick={handleUnlockConfirm}
                className="px-4 py-2 text-sm bg-blue-600 text-white rounded-sm hover:bg-blue-700"
              >
                Unlock & Edit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transaction table */}
      <TransactionTable
        register={register}
        transactions={transactions}
        isLocked={isReadOnly}
        showBlankRows={showBlankRows}
        focusWaits={isCovered || showUnlockDialog || entriesRead.fetchStatus === 'fetching'}
        onSave={trackedSave}
        onVoid={trackedVoid}
        onCreate={trackedCreate}
        onReorder={trackedReorder}
        onSavingChange={setGridSaving}
        onOpeningBalanceChange={handleOpeningBalanceChange}
      />

      {/* Month navigation */}
      <MonthNav
        activeMonth={activeMonth}
        activeYear={activeYear}
        currentMonth={now.getMonth() + 1}
        currentYear={now.getFullYear()}
        onNavigate={handleNavigate}
        onYearChange={handleYearChange}
      />

      {/* AI Reconciliation panel — slide-in from right */}
      {showReconciliationPanel && reconciliationResult && balances && (
        <ReconciliationPanel
          monthLabel={monthLabel}
          accountNickname={account.nickname}
          result={reconciliationResult}
          transactions={transactions}
          gap={balances.gap}
          onAccept={handleAcceptSuggestion}
          onIgnore={handleIgnoreSuggestion}
          onClose={handleCloseReconciliationPanel}
        />
      )}
    </div>
  )
}

// ============================================================
// ReadFailed — a month couldn't be read (SPEC §11; #167)
// ============================================================

function ReadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="px-4 py-2 bg-red-50 border-b border-red-300 flex items-center gap-3">
      <span className="text-sm text-red-700">⚠️ {message}</span>
      <button type="button" onClick={onRetry} className="ml-auto text-xs text-red-700 underline whitespace-nowrap">
        Try again
      </button>
    </div>
  )
}

// ============================================================
// InitRegisterForm — shown when no register exists for month/year
// ============================================================

interface InitRegisterFormProps {
  month: number
  year: number
  accountId: string
  onInit: (openingBalance: number) => void
  isLoading: boolean
}

function InitRegisterForm({ month, year, onInit, isLoading }: InitRegisterFormProps) {
  const [value, setValue] = useState('')
  const [refused, setRefused] = useState(false)
  const monthName = MONTH_NAMES[month - 1]

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const amount = parseAmount(value)
    setRefused(amount === null)
    if (amount !== null) onInit(amount)
  }

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-6 max-w-sm mx-auto shadow-xs">
      <h2 className="text-base font-semibold text-slate-800 mb-1">
        Initialize {monthName} {year}
      </h2>
      <p className="text-sm text-slate-500 mb-4">
        Enter the starting balance for this register. This only happens once — every later
        month, including January across year boundaries, auto-carries from the prior month.
      </p>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">
            Opening Balance
          </label>
          <input
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="$0.00"
            className="w-full border border-slate-300 rounded-sm px-3 py-2 text-sm focus:outline-hidden focus:border-blue-400"
            autoFocus
          />
          {refused && <p role="alert" className="mt-1 text-xs text-red-700">{OPENING_MESSAGE}</p>}
        </div>
        <button
          type="submit"
          disabled={isLoading || !value.trim()}
          className="w-full py-2 bg-blue-600 text-white text-sm rounded-sm hover:bg-blue-700 disabled:opacity-50"
        >
          {isLoading ? 'Creating…' : 'Create Register'}
        </button>
      </form>
    </div>
  )
}

// ============================================================
// MismatchPrompt — fires during 'open' state when next month's
// opening balance was manually entered and differs from this
// month's closing balance (last amount-bearing non-void row).
// SPEC §2: nothing changes without user knowledge.
// ============================================================

interface MismatchPromptProps {
  monthLabel: string
  nextMonthLabel: string
  closingBalance: number
  nextOpeningBalance: number
  onUseCleared: () => void
  onKeepOpening: (reason: string) => void
  archivedBlocked?: boolean
  /** A save or a click is still under way, so the balance shown may be about to change */
  isBusy: boolean
}

function MismatchPrompt({
  monthLabel,
  nextMonthLabel,
  closingBalance,
  nextOpeningBalance,
  onUseCleared,
  onKeepOpening,
  archivedBlocked,
  isBusy,
}: MismatchPromptProps) {
  const [explainVisible, setExplainVisible] = useState(false)
  const [keepReason, setKeepReason] = useState('')
  const diff = Math.abs(closingBalance - nextOpeningBalance)

  return (
    <div className="mx-4 my-2 bg-amber-50 border border-amber-300 rounded-lg p-4 shadow-xs">
      <p className="text-sm text-amber-800 mb-1">
        <span className="font-semibold">⚠️ Opening balance mismatch</span>
      </p>
      <p className="text-sm text-amber-700 mb-3">
        {monthLabel}'s closing balance is{' '}
        <span className="font-semibold tabular-nums">{formatCurrency(closingBalance)}</span>,
        but {nextMonthLabel}'s opening balance (manually entered) is{' '}
        <span className="font-semibold tabular-nums">{formatCurrency(nextOpeningBalance)}</span> —
        a <span className="font-semibold tabular-nums">{formatCurrency(diff)}</span> difference.
      </p>
      {archivedBlocked && (
        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-sm px-3 py-2 mb-2">
          {nextMonthLabel} is archived and cannot be updated. Reopen {nextMonthLabel} first,
          then apply this change.
        </p>
      )}
      <div className="flex flex-col gap-2">
        <button
          onClick={onUseCleared}
          disabled={isBusy}
          className="px-4 py-2 text-sm bg-blue-600 text-white rounded-sm hover:bg-blue-700 font-medium text-left disabled:opacity-50"
        >
          Use {monthLabel}'s closing balance — {formatCurrency(closingBalance)}
        </button>
        <div className="flex flex-col gap-1">
          <button
            onClick={() => onKeepOpening(keepReason.trim())}
            disabled={isBusy || !keepReason.trim()}
            className="px-4 py-2 text-sm bg-white border border-amber-400 text-amber-800 rounded-sm hover:bg-amber-50 disabled:opacity-40 disabled:cursor-not-allowed text-left"
          >
            Keep {nextMonthLabel}'s opening balance — {formatCurrency(nextOpeningBalance)}
          </button>
          <label className="text-xs font-medium text-amber-800 mt-1">
            Reason for keeping {nextMonthLabel}'s opening balance (required)
          </label>
          <textarea
            value={keepReason}
            onChange={(e) => setKeepReason(e.target.value)}
            placeholder="Explain why the opening balance differs…"
            rows={2}
            className="w-full text-sm border border-amber-300 rounded-sm px-3 py-1.5 bg-white focus:outline-hidden focus:border-amber-500 resize-none"
          />
        </div>
        <button
          onClick={() => setExplainVisible((v) => !v)}
          className="px-4 py-2 text-sm bg-white border border-slate-200 text-slate-500 rounded-sm hover:bg-slate-50 text-left"
        >
          Explain the difference
        </button>
        {explainVisible && (
          <p className="text-xs text-slate-500 px-1">
            AI gap explanation is coming in Phase 2. For now: the difference of{' '}
            {formatCurrency(diff)} is the gap between {monthLabel}'s running balance at the last
            cleared transaction and the opening balance you manually set for {nextMonthLabel}.
          </p>
        )}
      </div>
    </div>
  )
}

// ============================================================
// ClosePromptHappy — fired once when all transactions cleared and
// closing needs no decision about next month's opening.
// ============================================================

interface ClosePromptHappyProps {
  monthLabel: string
  nextMonthLabel: string
  closingBalance: number
  /** What closing does to next month's opening (closePromptNote), or null to say nothing */
  nextOpening: ReturnType<typeof closePromptNote>
  isClosing: boolean
  isStale: boolean
  onClose: () => void
  onDismiss: () => void
}

function ClosePromptHappy({
  monthLabel,
  nextMonthLabel,
  closingBalance,
  nextOpening,
  isClosing,
  isStale,
  onClose,
  onDismiss,
}: ClosePromptHappyProps) {
  return (
    <div className="mx-4 my-2 bg-green-50 border border-green-200 rounded-lg p-4 shadow-xs">
      <p className="text-sm text-green-800 mb-1">
        <span className="font-semibold">✅ All {monthLabel} transactions are cleared.</span>
      </p>
      <p className="text-sm text-green-700 mb-0.5">
        {monthLabel}'s final balance is{' '}
        <span className="font-semibold tabular-nums">{formatCurrency(closingBalance)}</span>.
      </p>
      {nextOpening && (
        <p className="text-sm text-green-700 mb-3">
          {nextOpening === 'up-to-date' && `${nextMonthLabel}'s opening balance is already up to date.`}
          {nextOpening === 'changes' &&
            `${nextMonthLabel} is closed already. Closing ${monthLabel} updates its opening balance to ${formatCurrency(closingBalance)}.`}
          {nextOpening === 'stays' && `${nextMonthLabel}'s opening balance is different, and stays as it is.`}
        </p>
      )}
      <p className="text-sm font-medium text-green-800 mb-3">
        Ready to close {monthLabel}?
      </p>
      <div className="flex gap-2">
        <button
          onClick={onDismiss}
          disabled={isClosing}
          className="px-4 py-1.5 text-sm bg-white border border-green-300 text-green-700 rounded-sm hover:bg-green-50 disabled:opacity-50"
        >
          Not Yet
        </button>
        <button
          onClick={onClose}
          disabled={isClosing || isStale}
          className="px-4 py-1.5 text-sm bg-green-700 text-white rounded-sm hover:bg-green-800 disabled:opacity-50 font-medium"
        >
          {isClosing ? 'Archiving…' : `Close & Archive ${monthLabel}`}
        </button>
      </div>
    </div>
  )
}

// ============================================================
// ClosePromptUnhappy — balance discrepancy between closing
// and next month's opening.
// ============================================================

interface ClosePromptUnhappyProps {
  monthLabel: string
  nextMonthLabel: string
  closingBalance: number
  nextOpeningBalance: number
  onUseClosing: () => void
  onKeepOpening: (reason: string) => void
  isBusy: boolean
}

function ClosePromptUnhappy({
  monthLabel,
  nextMonthLabel,
  closingBalance,
  nextOpeningBalance,
  onUseClosing,
  onKeepOpening,
  isBusy,
}: ClosePromptUnhappyProps) {
  const [keepReason, setKeepReason] = useState('')
  const diff = Math.abs(closingBalance - nextOpeningBalance)

  return (
    <div className="mx-4 my-2 bg-amber-50 border border-amber-300 rounded-lg p-4 shadow-xs">
      <p className="text-sm text-amber-800 mb-2">
        All {monthLabel} transactions are cleared, but there's a{' '}
        <span className="font-semibold tabular-nums">{formatCurrency(diff)}</span> difference
        between {monthLabel}'s closing balance (
        <span className="font-semibold tabular-nums">{formatCurrency(closingBalance)}</span>) and{' '}
        {nextMonthLabel}'s current opening balance (
        <span className="font-semibold tabular-nums">{formatCurrency(nextOpeningBalance)}</span>).
        Resolve the discrepancy before archiving.
      </p>
      <div className="flex flex-col gap-2 mt-3">
        <button
          onClick={onUseClosing}
          disabled={isBusy}
          className="px-4 py-2 text-sm bg-blue-600 text-white rounded-sm hover:bg-blue-700 font-medium text-left disabled:opacity-50"
        >
          Use {monthLabel}'s closing balance — {formatCurrency(closingBalance)}
        </button>
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-amber-800">
            Reason for keeping {nextMonthLabel}'s opening balance (required)
          </label>
          <textarea
            value={keepReason}
            onChange={(e) => setKeepReason(e.target.value)}
            placeholder="Explain why the opening balance differs…"
            rows={2}
            className="w-full text-sm border border-amber-300 rounded-sm px-3 py-1.5 bg-white focus:outline-hidden focus:border-amber-500 resize-none"
          />
          <button
            onClick={() => onKeepOpening(keepReason.trim())}
            disabled={isBusy || !keepReason.trim()}
            className="px-4 py-2 text-sm bg-white border border-amber-400 text-amber-800 rounded-sm hover:bg-amber-50 disabled:opacity-40 disabled:cursor-not-allowed text-left"
          >
            Keep {nextMonthLabel}'s opening balance — {formatCurrency(nextOpeningBalance)}
          </button>
        </div>
        <button
          disabled
          className="px-4 py-2 text-sm bg-white border border-slate-200 text-slate-400 rounded-sm cursor-not-allowed text-left"
          title="AI gap explanation — coming in Phase 2"
        >
          Explain the difference
        </button>
      </div>
    </div>
  )
}
