// ============================================================
// rowSaver — holds what the user typed until the register shows it (#127)
//
// Cells save faster than a save makes the round trip. For each row this keeps the values typed
// but not on the loaded register yet, and sends one save at a time:
//
//   New row     Stored in one insert, on Enter or when focus leaves the row, once it has a
//               Date, a Description and a Debit or Credit. So filling in a new row is never
//               logged as edits, and its status follows from its Sched. Date in any typing order.
//   Entry       Each changed cell goes through onSave.
//   Meanwhile   Anything typed while a save is on its way goes out as the next one, built on the
//               row the database returned. It doesn't need the grid, so it survives a month change.
//   Failure     An entry goes back to its saved values. A new row keeps what was typed and is
//               tried again the next time it is submitted.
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
  /** `before`: the row as last stored */
  onSave: (before: DbTransaction, changes: Partial<DbTransaction>) => Promise<DbTransaction | null>
}

interface RowWork {
  /** Typed values not stored yet */
  edits: Partial<RowValues>
  /** The part of `edits` on its way to the database, or null when nothing is */
  sent: Partial<RowValues> | null
  /** The row as the database last returned it, until the loaded register has caught up */
  stored: DbTransaction | null
  /** What the row shows on top of the loaded register. Kept, so an unchanged row isn't redrawn. */
  overlay: Partial<RowValues>
}

const FIELDS = Object.keys(BLANK_VALUES) as (keyof RowValues)[]

function pick(source: Partial<RowValues>, keep: (f: keyof RowValues) => boolean): Partial<RowValues> {
  return Object.fromEntries(Object.entries(source).filter(([f]) => keep(f as keyof RowValues)))
}

export class RowSaver {
  private work = new Map<string, RowWork>()
  private loaded = new Map<string, DbTransaction>()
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

  /** Tidies up after any change to a row, then redraws */
  private changed(id: string) {
    const row = this.work.get(id)
    if (row) {
      const loaded = this.loaded.get(id)
      if (row.stored && loaded && Date.parse(loaded.updated_at) >= Date.parse(row.stored.updated_at)) {
        row.stored = null
      }
      if (!row.sent && !row.stored && Object.keys(row.edits).length === 0) this.work.delete(id)
      else {
        const base = loaded ? valuesOf(loaded) : BLANK_VALUES
        const shown = { ...(row.stored ? valuesOf(row.stored) : {}), ...row.edits }
        row.overlay = pick(shown, (f) => shown[f] !== base[f])
      }
    }
    this.version++
    this.listeners.forEach((l) => l())
  }

  setHandlers(handlers: SaveHandlers) {
    this.handlers = handlers
  }

  /** The register's rows, whenever they are loaded again */
  setEntries(rows: readonly DbTransaction[]) {
    const known = this.loaded
    this.loaded = new Map(rows.map((r) => [r.id, r]))
    for (const [id, row] of [...this.work]) {
      // An insert that looked failed but did reach the database: the rest is an edit now
      if (!row.sent && !row.stored && !known.has(id) && this.loaded.has(id)) this.flush(id)
      this.changed(id)
    }
  }

  /** The row as last stored: undefined for a blank or unsaved row */
  private latest(id: string): DbTransaction | undefined {
    return this.work.get(id)?.stored ?? this.loaded.get(id)
  }

  /** What the row shows on top of the loaded register; undefined when there is nothing */
  editsOf(id: string): Partial<RowValues> | undefined {
    return this.work.get(id)?.overlay
  }

  /** On its way to the database, or stored but not on the loaded register yet */
  isSaving(id: string): boolean {
    const row = this.work.get(id)
    return !!row && (row.sent !== null || row.stored !== null)
  }

  anySaving(): boolean {
    return [...this.work.keys()].some((id) => this.isSaving(id))
  }

  /** The row as the user sees it: stored values with the typed ones on top */
  valuesOf(id: string): RowValues {
    const stored = this.latest(id)
    return { ...(stored ? valuesOf(stored) : BLANK_VALUES), ...this.work.get(id)?.edits }
  }

  /** The user finished a cell. An entry saves; a new row waits for submit or leave. */
  edit(id: string, changes: Partial<RowValues>) {
    const row = this.work.get(id) ?? { edits: {}, sent: null, stored: null, overlay: {} }
    row.edits = { ...row.edits, ...changes }
    this.work.set(id, row)
    if (this.latest(id)) this.flush(id)
    this.changed(id)
  }

  /** Store a new row if it has all it needs */
  submit(id: string) {
    if (!this.work.has(id)) return
    this.flush(id)
    this.changed(id)
  }

  /** Forget a new row that was never sent (the user emptied it) */
  discard(id: string) {
    if (this.isSaving(id) || this.loaded.has(id)) return
    if (this.work.delete(id)) this.changed(id)
  }

  /**
   * Focus left the row: a new row is stored if it can be. An entry whose only amount was
   * cleared and not replaced gets it back: an entry always has a debit or a credit (SPEC §17).
   */
  leave(id: string) {
    const row = this.work.get(id)
    if (!row) return
    if (!hasAmount(this.valuesOf(id))) {
      const isAmount = (f: keyof RowValues) => f === 'debit' || f === 'credit'
      if (row.sent) row.edits = { ...pick(row.edits, (f) => !isAmount(f)), ...pick(row.sent, isAmount) }
      else if (this.latest(id)) row.edits = pick(row.edits, (f) => !isAmount(f))
    }
    this.flush(id)
    this.changed(id)
  }

  /** A free row_order, last in the month. Two rows can be created before the register reloads, so
   *  it never gives out the same one twice. */
  takeRowOrder(): number {
    this.lastRowOrder = Math.max(nextRowOrder([...this.loaded.values()]), this.lastRowOrder + 1)
    return this.lastRowOrder
  }

  /**
   * Stores a finished row at a given place: a pasted copy (#128). False when the save failed.
   * Unlike a typed row, a failed copy keeps nothing, because the row it came from is still there.
   */
  async insert(id: string, values: RowValues, row_order: number): Promise<boolean> {
    const row: RowWork = { edits: {}, sent: { ...values }, stored: null, overlay: {} }
    this.work.set(id, row)
    this.changed(id)
    row.stored = await this.handlers.onCreate({ id, row_order, ...values }).catch(() => null)
    row.sent = null
    const saved = row.stored !== null
    this.changed(id)
    return saved
  }

  private flush(id: string) {
    const row = this.work.get(id)
    if (!row || row.sent) return
    const stored = this.latest(id)
    const values = this.valuesOf(id)

    if (!stored) {
      if (!isComplete(values)) return
      row.sent = { ...row.edits }
      this.track(id, this.handlers.onCreate({ id, row_order: this.takeRowOrder(), ...values }))
      return
    }

    const before = valuesOf(stored)
    row.edits = pick(row.edits, (f) => row.edits[f] !== before[f])
    const changed = FIELDS.filter((f) => f in row.edits)
    if (changed.length === 0) return
    if (!hasAmount(values)) return // cleared one amount, hasn't typed the other yet

    if (changed.length === 1 && changed[0] === 'status') {
      row.sent = { status: values.status }
      this.track(id, this.handlers.onSave(stored, { status: values.status }))
      return
    }
    // Every field but status, as the row has always saved: the status that follows from
    // Sched. Date is worked out on each save (useUpdateTransaction), and the audit log
    // records only the fields that really changed.
    const { status: _status, ...fields } = values
    row.sent = pick(row.edits, (f) => f !== 'status')
    this.track(id, this.handlers.onSave(stored, fields))
  }

  private track(id: string, save: Promise<DbTransaction | null>) {
    save.catch(() => null).then((stored) => {
      const row = this.work.get(id)
      if (!row?.sent) return
      const sent = row.sent
      row.sent = null
      if (stored) row.stored = stored
      // Stored values are done with, and so are an entry's failed ones. What was typed since goes
      // out now. A new row that failed keeps everything and waits for the next submit.
      if (this.latest(id)) {
        row.edits = pick(row.edits, (f) => !(f in sent) || row.edits[f] !== sent[f])
        this.flush(id)
      }
      this.changed(id)
    })
  }
}
