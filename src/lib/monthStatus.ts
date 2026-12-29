// ============================================================
// Month lifecycle helpers — SPEC §11
//
// NOTE (Phase 1.5, 2026-07): the former computeLastClearedRunningBalance
// ("last-cleared" carry-forward rule) was retired. Empirical validation
// against the Excel oracle (LOOKUP(9.99E+307, PRIOR!$H:$H) over a
// status-blind balance column) confirmed the true carry-forward rule is
// the balance of the last amount-bearing, non-void row — which is
// computeClosingBalance in balance.ts (SPEC §9 Formulas C/E).
// ============================================================

import type { DbTransaction } from '@/types'

/**
 * Count of non-void, non-cleared transactions (still "in flight" for carry-forward).
 */
export function pendingTransactionCount(transactions: DbTransaction[]): number {
  return transactions.filter(
    (tx) => tx.status !== 'void' && tx.status !== 'cleared',
  ).length
}

/**
 * True when every transaction is cleared or void, and there is at least one.
 * This is the condition that triggers ready_to_close. Void counts as resolved,
 * as it does for a re-lock, so a month with only void entries can be closed; a
 * month without entries can't (SPEC §11; #179).
 */
export function allTransactionsCleared(transactions: DbTransaction[]): boolean {
  return transactions.length > 0 && pendingTransactionCount(transactions) === 0
}
