// ============================================================
// rowSaver — holds what the user typed until the register shows it (#127)
//
// Cells save one at a time, faster than a save makes the round trip. For each row this keeps
// the values typed but not yet back from the database, and sends one save at a time:
//
//   Blank row   Nothing is sent until it has a Date, a Description and a Debit or Credit.
//               Then onCreate, with the row's own id, so it stays the same row on screen.
//   Entry       Each changed cell goes through onSave.
//   Meanwhile   Anything typed while a save is on its way waits, and goes out as the next
//               save once the register has the first one. So no save is built from old values,
//               and an edit in an unlocked month is never logged twice.
//   Failure     An entry goes back to its saved values. A new row keeps what was typed, so
//               nothing is lost, and tries again on the next save.
//
// Kept free of React and Supabase so it can be unit-tested.
// ============================================================

import { nextRowOrder } from '@/lib/rowOrder'
import type { DbTransaction, TransactionStatus } from '@/types'
import { BLANK_VALUES, hasAmount, isComplete, valuesOf, type RowValues } from './gridModel'

export type NewEntry = Omit<RowValues, 'status'> & {
  id: string
  row_order: number
  status: TransactionStatus
}

export interface SaveHandlers {
  /** Resolves to the stored row, or null when the save failed */
  onCreate: (entry: NewEntry) => Promise<DbTransaction | null>
  onSave: (id: string, changes: Partial<DbTransaction>) => Promise<DbTransaction | null>
}

interface RowWork {
  /** Typed values the register doesn't show yet */
  edits: Partial<RowValues>
  /** The part of `edits` on its way to the database, or null when nothing is */
  sent: Partial<RowValues> | null
  /** updated_at of the stored row, once the save came back */
  savedAt: string | null
}

const FIELDS = Object.keys(BLANK_VALUES) as (keyof RowValues)[]

function pick(source: Partial<RowValues>, keep: (f: keyof RowValues) => boolean): Partial<RowValues> {
  return Object.fromEntries(Object.entries(source).filter(([f]) => keep(f as keyof RowValues)))
}

export class RowSaver {
  private work = new Map<string, RowWork>()
  private entries = new Map<string, DbTransaction>()
  private lastRowOrder = 0
  private version = 0
  private listeners = new Set<() => void>()

  constructor(private handlers: SaveHandlers) {}

  // ---- React glue (useSyncExternalStore) ----
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  getVersion = () => this.version
  private changed() {
    this.version++
    this.listeners.forEach((l) => l())
  }

  setHandlers(handlers: SaveHandlers) {
    this.handlers = handlers
  }

  /** The register's rows, whenever they are loaded again */
  setEntries(rows: readonly DbTransaction[]) {
    this.entries = new Map(rows.map((r) => [r.id, r]))
    if (this.work.size === 0) return
    for (const id of [...this.work.keys()]) this.settle(id)
    this.changed()
  }

  /** Typed values not in the register yet; undefined when there are none */
  editsOf(id: string): Partial<RowValues> | undefined {
    return this.work.get(id)?.edits
  }

  isSaving(id: string): boolean {
    return this.work.get(id)?.sent != null
  }

  /** The row as the user sees it: stored values with the typed ones on top */
  valuesOf(id: string): RowValues {
    const stored = this.entries.get(id)
    return { ...(stored ? valuesOf(stored) : BLANK_VALUES), ...this.work.get(id)?.edits }
  }

  /** The user finished a cell. Saves the row if it can be saved. */
  edit(id: string, changes: Partial<RowValues>) {
    const row = this.work.get(id) ?? { edits: {}, sent: null, savedAt: null }
    row.edits = { ...row.edits, ...changes }
    this.work.set(id, row)
    this.flush(id)
    this.changed()
  }

  /** Forget a new row that was never sent (the user emptied it) */
  discard(id: string) {
    if (this.isSaving(id) || this.entries.has(id)) return
    if (this.work.delete(id)) this.changed()
  }

  /**
   * Focus left the row. An entry whose only amount was cleared and not replaced gets it back:
   * an entry always has a debit or a credit (SPEC §17).
   */
  leave(id: string) {
    const row = this.work.get(id)
    if (!row || hasAmount(this.valuesOf(id))) return
    if (this.entries.has(id)) {
      row.edits = pick(row.edits, (f) => f !== 'debit' && f !== 'credit')
      this.flush(id)
    } else if (row.sent) {
      row.edits = { ...row.edits, debit: row.sent.debit ?? null, credit: row.sent.credit ?? null }
    } else return // a new row still being filled in
    this.changed()
  }

  private flush(id: string) {
    const row = this.work.get(id)
    if (!row || row.sent) return
    const stored = this.entries.get(id)
    const values = this.valuesOf(id)

    if (!stored) {
      if (!isComplete(values)) return
      row.sent = { ...row.edits }
      // Two rows can be created before the register reloads; never give both the same place
      this.lastRowOrder = Math.max(nextRowOrder([...this.entries.values()]), this.lastRowOrder + 1)
      this.track(id, this.handlers.onCreate({ id, row_order: this.lastRowOrder, ...values }))
      return
    }

    const before = valuesOf(stored)
    row.edits = pick(row.edits, (f) => row.edits[f] !== before[f])
    const changed = FIELDS.filter((f) => f in row.edits)
    if (changed.length === 0) {
      this.work.delete(id)
      return
    }
    if (!hasAmount(values)) return // cleared one amount, hasn't typed the other yet

    if (changed.length === 1 && changed[0] === 'status') {
      row.sent = { status: values.status }
      this.track(id, this.handlers.onSave(id, { status: values.status }))
      return
    }
    // Every field but status, as the row has always saved: the status that follows from
    // Sched. Date is worked out on each save (useUpdateTransaction), and the audit log
    // records only the fields that really changed.
    const { status: _status, ...fields } = values
    row.sent = pick(row.edits, (f) => f !== 'status')
    this.track(id, this.handlers.onSave(id, fields))
  }

  private track(id: string, save: Promise<DbTransaction | null>) {
    save.catch(() => null).then((stored) => {
      const row = this.work.get(id)
      if (!row) return
      if (stored) {
        row.savedAt = stored.updated_at
        this.settle(id)
      } else {
        // An entry drops the values that failed (typing done since still goes out)
        const failed = row.sent ?? {}
        row.sent = null
        if (this.entries.has(id)) {
          row.edits = pick(row.edits, (f) => !(f in failed) || row.edits[f] !== failed[f])
          this.flush(id)
        }
      }
      this.changed()
    })
  }

  /** Once the register shows a finished save, drop those values and send what was typed since */
  private settle(id: string) {
    const row = this.work.get(id)
    const stored = this.entries.get(id)
    if (!row?.sent || !row.savedAt || !stored) return
    if (Date.parse(stored.updated_at) < Date.parse(row.savedAt)) return
    const sent = row.sent
    row.edits = pick(row.edits, (f) => !(f in sent) || row.edits[f] !== sent[f])
    row.sent = null
    row.savedAt = null
    if (Object.keys(row.edits).length === 0) this.work.delete(id)
    else this.flush(id)
  }
}
