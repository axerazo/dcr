// In-memory stand-in for the register's data layer. The prototypes call onSave, onVoid and
// onCreate exactly as TransactionTable does today, so every change goes through one path
// (the audit log panel shows each call). Balances come only from the engine
// (computeRunningBalance in src/lib/balance.ts, read-only here) over the rows in row_order.
import { useMemo, useState, useCallback } from 'react'
import { computeRunningBalance } from '@/lib/balance'
import type { DbTransaction } from '@/types'
import { REGISTER, makeTransactions } from './data'

export type Field =
  | 'check_number' | 'date' | 'description' | 'status' | 'debit' | 'credit'
  | 'notes' | 'confirmation_number' | 'scheduled_date'

export const EDIT_ORDER: Field[] = [
  'check_number', 'date', 'description', 'status', 'debit', 'credit',
  'notes', 'confirmation_number', 'scheduled_date',
]

export type DisplayRow =
  | { kind: 'tx'; id: string; tx: DbTransaction; balance: number | null }
  | { kind: 'blank'; id: string; slot: number }

export interface AuditEntry { at: number; call: string; detail: string }

export const DEFAULT_DISPLAY_ROWS = 250
export const GROW_BY = 50

// Smart Tab, as TransactionRow does today: Status skips to Notes when Credit is filled (so
// Debit is skipped), Debit skips Credit when it has a value, Credit flows to Notes.
// Returns the next field in Tab order, or null at the end of the row.
export function nextField(
  field: Field,
  values: { debit: number | null; credit: number | null },
): Field | null {
  if (field === 'status' && values.credit != null) return 'notes'
  if (field === 'debit' && values.debit != null) return 'notes'
  const i = EDIT_ORDER.indexOf(field)
  return EDIT_ORDER[i + 1] ?? null
}

export function isEditable(row: DisplayRow, field: Field, locked: boolean): boolean {
  if (locked) return false
  if (row.kind === 'blank') return true
  if (row.tx.status === 'void') return false
  if (field === 'debit' && row.tx.credit != null) return false
  if (field === 'credit' && row.tx.debit != null) return false
  return true
}

export function useRegisterStore(initialCount = 60) {
  const [transactions, setTransactions] = useState<DbTransaction[]>(() => makeTransactions(initialCount))
  const [locked, setLocked] = useState(false)
  const [order, setOrder] = useState<'oldest' | 'newest'>('oldest')
  // A sort or filter is a temporary view handled by the grid itself; while one is active the
  // blank display rows are hidden and rows can't be moved (moves follow register order only).
  const [viewActive, setViewActive] = useState(false)
  const [displayCount, setDisplayCount] = useState(DEFAULT_DISPLAY_ROWS)
  const [cutId, setCutIdRaw] = useState<string | null>(null)
  const [copyId, setCopyIdRaw] = useState<string | null>(null)
  // One row on the clipboard at a time, either cut (to move it) or copied (to duplicate it)
  const setCutId = useCallback((id: string | null) => { setCutIdRaw(id); if (id) setCopyIdRaw(null) }, [])
  const setCopyId = useCallback((id: string | null) => { setCopyIdRaw(id); if (id) setCutIdRaw(null) }, [])
  const [audit, setAudit] = useState<AuditEntry[]>([])
  // Each blank display row has an id it hands to the entry typed into it, so the grid keeps
  // treating that row as the same row (focus and editing stay put). In the app this would be
  // a client-generated UUID sent with the insert.
  const [createdFromBlank, setCreatedFromBlank] = useState(0)

  const log = useCallback((call: string, detail: string) => {
    setAudit((a) => [{ at: Date.now(), call, detail }, ...a].slice(0, 12))
  }, [])

  // Register order = row_order. Balances come from the engine over that order only.
  const inRowOrder = useMemo(
    () => [...transactions].sort((a, b) => a.row_order - b.row_order),
    [transactions],
  )
  const balances = useMemo(() => {
    const map = new Map<string, number | null>()
    for (const t of computeRunningBalance(REGISTER.opening_balance, inRowOrder)) map.set(t.id, t.balance)
    return map
  }, [inRowOrder])

  // Rows in register order (flipped for newest first, #62), then the blank display rows.
  const displayRows: DisplayRow[] = useMemo(() => {
    let rows: DisplayRow[] = inRowOrder.map((tx) => ({ kind: 'tx', id: tx.id, tx, balance: balances.get(tx.id) ?? null }))
    if (order === 'newest') rows = [...rows].reverse()
    if (!viewActive) {
      // Display rows are never stored. Oldest first: blank slots up to the display count, below
      // the entries, as in Excel. Newest first: one entry row on top, so the newest entries are
      // in view right away (Alex, 2026-12-19)
      const blanks = order === 'newest' ? 1 : Math.max(1, displayCount - inRowOrder.length)
      const blankRows: DisplayRow[] = Array.from({ length: blanks }, (_, i) => ({ kind: 'blank', id: `b-${createdFromBlank + i}`, slot: i }))
      rows = order === 'newest' ? [...blankRows.reverse(), ...rows] : [...rows, ...blankRows]
    }
    return rows
  }, [inRowOrder, balances, order, viewActive, displayCount, createdFromBlank])

  const onSave = useCallback((id: string, changes: Partial<DbTransaction>) => {
    setTransactions((txs) => txs.map((t) => (t.id === id ? { ...t, ...changes, updated_at: new Date().toISOString() } : t)))
    log('onSave', `${id} ${JSON.stringify(changes)}`)
  }, [log])

  const onVoid = useCallback((id: string) => {
    setTransactions((txs) => txs.map((t) => (t.id === id ? { ...t, status: 'void' } : t)))
    log('onVoid', id)
  }, [log])

  // New entries always go right after the last entry, where the first blank row is, so they
  // take that blank's id
  const onCreate = useCallback((payload: Partial<DbTransaction>): string => {
    const id = `b-${createdFromBlank}`
    setCreatedFromBlank((c) => c + 1)
    setTransactions((txs) => {
      const nextOrder = txs.length ? Math.max(...txs.map((t) => t.row_order)) + 1 : 1
      const tx: DbTransaction = {
        id, register_id: REGISTER.id, row_order: nextOrder, check_number: null,
        date: payload.date ?? `${REGISTER.year}-12-${String(new Date().getDate()).padStart(2, '0')}`,
        description: '', status: 'recorded', debit: null, credit: null, notes: null,
        scheduled_date: null, confirmation_number: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        ...payload,
      }
      return [...txs, tx]
    })
    log('onCreate', JSON.stringify(payload))
    return id
  }, [log, createdFromBlank])

  // Move a row to sit just before `beforeId` (or at the end) in register order. Renumbers
  // row_order; in the app this would save each changed row_order through onSave.
  const moveRow = useCallback((id: string, beforeId: string | null) => {
    setTransactions((txs) => {
      const ordered = [...txs].sort((a, b) => a.row_order - b.row_order)
      const moving = ordered.find((t) => t.id === id)
      if (!moving || id === beforeId) return txs
      const rest = ordered.filter((t) => t.id !== id)
      const at = beforeId ? rest.findIndex((t) => t.id === beforeId) : rest.length
      rest.splice(at < 0 ? rest.length : at, 0, moving)
      return rest.map((t, i) => ({ ...t, row_order: i + 1 }))
    })
    log('onSave (row_order)', `${id} moved before ${beforeId ?? 'end'}`)
  }, [log])

  // Paste a copy of a row just before `beforeId` (or at the end) in register order. The copy
  // keeps date, description, amounts and notes, starts as Recorded, and drops the check number,
  // confirmation number and scheduled date, which belong to the original payment. In the app this
  // is one insert through onCreate plus the row_order saves.
  const pasteCopy = useCallback((sourceId: string, beforeId: string | null): string | null => {
    const src = transactions.find((t) => t.id === sourceId)
    if (!src) return null
    const id = `copy-${Date.now()}-${Math.floor(Math.random() * 1000)}`
    setTransactions((txs) => {
      const ordered = [...txs].sort((a, b) => a.row_order - b.row_order)
      const copy: DbTransaction = {
        ...src, id, status: 'recorded', check_number: null, confirmation_number: null,
        scheduled_date: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }
      const at = beforeId ? ordered.findIndex((t) => t.id === beforeId) : ordered.length
      ordered.splice(at < 0 ? ordered.length : at, 0, copy)
      return ordered.map((t, i) => ({ ...t, row_order: i + 1 }))
    })
    log('onCreate (copy)', `${src.description} copied before ${beforeId ?? 'end'}`)
    return id
  }, [transactions, log])

  const growRows = useCallback(() => setDisplayCount((c) => c + GROW_BY), [])

  return {
    register: REGISTER, transactions: inRowOrder, balances, displayRows, viewActive,
    locked, setLocked, order, setOrder, setViewActive,
    displayCount, growRows, cutId, setCutId, copyId, setCopyId, audit,
    onSave, onVoid, onCreate, moveRow, pasteCopy,
  }
}

export type RegisterStore = ReturnType<typeof useRegisterStore>

export function parseField(field: Field, raw: string): Partial<DbTransaction> {
  const s = raw.trim()
  switch (field) {
    case 'debit':
    case 'credit': {
      const n = s === '' ? null : Number(s.replace(/[$,]/g, ''))
      return { [field]: n == null || Number.isNaN(n) ? null : Math.round(n * 100) / 100 }
    }
    case 'check_number': {
      const n = s === '' ? null : parseInt(s, 10)
      return { check_number: n == null || Number.isNaN(n) ? null : n }
    }
    case 'scheduled_date':
    case 'notes':
    case 'confirmation_number':
      return { [field]: s === '' ? null : s }
    default:
      return { [field]: s }
  }
}
