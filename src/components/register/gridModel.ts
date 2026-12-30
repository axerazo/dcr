// ============================================================
// gridModel — the register grid's rules, free of React (#127, ADR 0001)
//
//   Display rows   entries first, then blank rows up to 250; "Add 50 rows" grows it
//   Tab order      Check # → … → Sched. Date, with the smart skips
//   Cell parsing   what a typed value becomes, or why it is refused (SPEC §17)
//
// Kept pure so it can be unit-tested. Nothing here touches balances or saves.
// ============================================================

import { formatCurrency, parseCurrencyInput } from '@/lib/balance'
import { MONTH_NAMES, type DbTransaction, type TransactionStatus } from '@/types'

// ---- Columns ------------------------------------------------

/** The cells you can type into, in Tab order (SPEC §16 Inline Editing) */
export const EDIT_ORDER = [
  'check_number',
  'date',
  'description',
  'debit',
  'credit',
  'status',
  'notes',
  'confirmation_number',
  'scheduled_date',
] as const

export type EditField = (typeof EDIT_ORDER)[number]
/** Balance can be reached with the arrow keys but never edited (SPEC §9: computed) */
export type GridField = EditField | 'balance'

/** Screen order, left to right: what the arrow keys follow */
export const COLUMN_ORDER: readonly GridField[] = [
  'check_number',
  'date',
  'description',
  'debit',
  'credit',
  'balance',
  'status',
  'notes',
  'confirmation_number',
  'scheduled_date',
]

export const COLUMN_LABEL: Record<GridField, string> = {
  check_number: 'Check #',
  date: 'Date',
  description: 'Description',
  debit: 'Debit',
  credit: 'Credit',
  balance: 'Balance',
  status: 'Status',
  notes: 'Notes',
  confirmation_number: 'Confirmation #',
  scheduled_date: 'Sched. Date',
}

/** SPEC §7's order */
export const STATUS_ORDER: readonly TransactionStatus[] = [
  'recorded',
  'scheduled',
  'in_flight',
  'pending',
  'cleared',
  'void',
]

export const STATUS_NAME: Record<TransactionStatus, string> = {
  recorded: 'Recorded',
  scheduled: 'Scheduled',
  in_flight: 'In flight',
  pending: 'Pending',
  cleared: 'Cleared',
  void: 'Void',
}

// ---- Row values ---------------------------------------------

/** What the user can set on a row */
export interface RowValues {
  check_number: number | null
  date: string // YYYY-MM-DD, '' when not entered yet
  description: string
  status: TransactionStatus
  debit: number | null
  credit: number | null
  notes: string | null
  confirmation_number: string | null
  scheduled_date: string | null
}

export const BLANK_VALUES: RowValues = {
  check_number: null,
  date: '',
  description: '',
  status: 'recorded',
  debit: null,
  credit: null,
  notes: null,
  confirmation_number: null,
  scheduled_date: null,
}

export function valuesOf(tx: DbTransaction): RowValues {
  return {
    check_number: tx.check_number,
    date: tx.date,
    description: tx.description,
    status: tx.status,
    debit: tx.debit,
    credit: tx.credit,
    notes: tx.notes,
    confirmation_number: tx.confirmation_number ?? null,
    scheduled_date: tx.scheduled_date,
  }
}

type Amounts = Pick<RowValues, 'debit' | 'credit'>

export function hasAmount(v: Amounts): boolean {
  return v.debit != null || v.credit != null
}

/** An entry needs a Date, a Description and a Debit or Credit (SPEC §17) before it is stored */
export function isComplete(v: RowValues): boolean {
  return v.date !== '' && v.description !== '' && hasAmount(v)
}

/** What a started row still needs, in words, e.g. "a description and a debit or credit" */
export function missingText(v: RowValues): string {
  const missing: string[] = []
  if (v.date === '') missing.push('a date')
  if (v.description === '') missing.push('a description')
  if (!hasAmount(v)) missing.push('a debit or credit')
  if (missing.length < 2) return missing.join('')
  return `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`
}

/** The month a register is for */
export interface RegisterMonth {
  month: number // 1-12
  year: number
}

/** A date (YYYY-MM-DD) in the register's month. Compared as text, so no time zone shifts the day. */
export function isInMonth(date: string, { month, year }: RegisterMonth): boolean {
  return date.startsWith(`${year}-${String(month).padStart(2, '0')}-`)
}

/**
 * The date a new row starts with: today, as the old Add row did, but only in the month today
 * belongs to. In any other month today would file the entry under the wrong month, so the
 * date is left for the user to enter.
 */
export function startingDate(register: RegisterMonth, today: string): string {
  return isInMonth(today, register) ? today : ''
}

/**
 * A started row with nothing left in it but its starting date is a blank row again. `dateTyped`:
 * the user typed that date. Then it counts, though it is also the date a row starts with.
 */
export function isBlankAgain(v: RowValues, startDate: string, dateTyped: boolean): boolean {
  return (Object.keys(BLANK_VALUES) as (keyof RowValues)[]).every(
    (f) => v[f] === BLANK_VALUES[f] || (f === 'date' && v.date === startDate && !dateTyped),
  )
}

// ---- Tab order ----------------------------------------------

/**
 * The next (or previous) cell for Tab (or Shift+Tab) within a row, or null at the row's end.
 * Smart skips, both ways: a row with a Credit skips Debit and Credit (Description ↔ Status); a
 * row with a Debit skips Credit (Debit ↔ Status).
 */
export function tabField(from: GridField, direction: 1 | -1, amounts: Amounts): EditField | null {
  const skipped = (f: GridField) =>
    f === 'balance' ||
    (amounts.credit != null && (f === 'debit' || f === 'credit')) ||
    (amounts.debit != null && f === 'credit')
  for (let i = COLUMN_ORDER.indexOf(from) + direction; COLUMN_ORDER[i]; i += direction) {
    const f = COLUMN_ORDER[i]
    if (!skipped(f)) return f as EditField
  }
  return null
}

// ---- Display rows -------------------------------------------

export const DEFAULT_DISPLAY_ROWS = 250
export const GROW_BY = 50

/** Blank rows to show under the entries. A month may hold more entries than display rows. */
export function blankRowCount(displayRows: number, entryCount: number): number {
  return Math.max(0, displayRows - entryCount)
}

/** The display-row total after "Add 50 rows": always 50 more blank rows than before. */
export function growDisplayRows(displayRows: number, entryCount: number): number {
  return Math.max(displayRows, entryCount) + GROW_BY
}

/**
 * The ids of the rows on screen, top to bottom: entries in register order, then blank rows.
 * `held` keeps the row being worked on where it was typed, so a new date never moves it from
 * under the user; it takes its place by date once focus leaves it (#127 planning comment).
 */
export function displayOrder(
  entryIds: readonly string[],
  blankIds: readonly string[],
  held: { id: string; index: number } | null,
): string[] {
  const rows = [...entryIds, ...blankIds]
  if (!held || !rows.includes(held.id)) return rows
  const rest = rows.filter((id) => id !== held.id)
  rest.splice(held.index, 0, held.id)
  return rest
}

// ---- Cell text and parsing ----------------------------------

export function formatDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-')
  return `${m}/${d}/${y}`
}

/** What a cell shows when it isn't being edited */
export function cellText(field: Exclude<EditField, 'status'>, v: RowValues): string {
  switch (field) {
    case 'debit':
    case 'credit':
      return formatCurrency(v[field])
    case 'date':
    case 'scheduled_date':
      return v[field] ? formatDate(v[field]) : ''
    default:
      return v[field] == null ? '' : String(v[field])
  }
}

/** The text an editor opens with */
export function editText(field: EditField, v: RowValues): string {
  return v[field] == null ? '' : String(v[field])
}

export const DEBIT_CREDIT_MESSAGE =
  'A transaction can only be a debit or a credit — not both. Please enter one or the other.'

/** Debit and Credit (SPEC §17) */
export const AMOUNT_MESSAGE = 'Enter an amount above 0 with up to 2 decimals, like 25.00 or 1,234.50.'
/** The opening balance, which can be 0 or below (SPEC §17) */
export const OPENING_MESSAGE = 'Enter an amount with up to 2 decimals, like 1,234.50 or -25.00.'

/** A Date outside the register's month (SPEC §17, #157) */
export function otherMonthMessage(date: string, { month, year }: RegisterMonth): string {
  return `${formatDate(date)} belongs to another month. Enter a date in ${MONTH_NAMES[month - 1]} ${year}.`
}

/** What parseCell has to know about the cell's row */
export interface CellRow {
  /** A stored entry can't lose its Date or Description; a blank row can */
  isEntry: boolean
  /** The row's Date now, '' when it has none */
  date: string
  register: RegisterMonth
}

export type ParsedCell =
  | { ok: true; changes: Partial<RowValues> }
  | { ok: false; message: string }

/** Turns typed text into the value to save, or says why it can't be saved (SPEC §17) */
export function parseCell(field: EditField, raw: string, { isEntry, date, register }: CellRow): ParsedCell {
  const text = raw.trim()
  const refuse = (message: string): ParsedCell => ({ ok: false, message })
  switch (field) {
    case 'check_number': {
      if (text === '') return { ok: true, changes: { check_number: null } }
      const n = Number(text)
      // The column is a 4-byte integer, so a longer number would fail to save
      if (!/^\d+$/.test(text) || n < 1 || n > 2147483647) {
        return refuse('Check # must be a whole number above 0.')
      }
      return { ok: true, changes: { check_number: n } }
    }
    case 'debit':
    case 'credit': {
      if (text === '') return { ok: true, changes: { [field]: null } }
      const n = parseCurrencyInput(text)
      if (n === null) return refuse(AMOUNT_MESSAGE)
      return { ok: true, changes: { [field]: n } }
    }
    case 'date':
      if (text === '' && isEntry) return refuse('An entry needs a date.')
      // An entry stored with such a date before this rule keeps it: closing its cell unchanged is fine
      if (text !== '' && text !== date && !isInMonth(text, register)) {
        return refuse(otherMonthMessage(text, register))
      }
      return { ok: true, changes: { date: text } }
    case 'description':
      if (text === '' && isEntry) return refuse('An entry needs a description.')
      return { ok: true, changes: { description: text } }
    case 'status':
      return { ok: true, changes: { status: text as TransactionStatus } }
    default:
      return { ok: true, changes: { [field]: text || null } }
  }
}
