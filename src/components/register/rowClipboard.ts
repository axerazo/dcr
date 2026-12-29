// ============================================================
// rowClipboard — the rules for cutting, copying and pasting a whole row (#128, SPEC §16)
//
//   One row at a time, either cut (paste moves it) or copied (paste adds a new row).
//   It lands directly above the row it is pasted on, and only within the same date.
//   A void row can be copied, but not cut or pasted on. A locked month offers nothing.
//   While a sort (#129) or a filter (#151) is on nothing can be cut, copied or pasted: a row's
//   place on screen isn't its place in the register.
//
// Where a row lands is worked out in lib/rowOrder.ts. Kept free of React and Supabase so it can
// be unit-tested.
// ============================================================

import { placeAbove, type RowOrderChange } from '@/lib/rowOrder'
import type { DbTransaction } from '@/types'
import { BLANK_VALUES, formatDate, isInMonth, type RegisterMonth, type RowValues } from './gridModel'

export interface RowClip {
  id: string
  mode: 'cut' | 'copy'
}

export type RowCommand = 'cut' | 'copy' | 'paste'

type ClipRow = Pick<DbTransaction, 'id' | 'date' | 'row_order' | 'status' | 'created_at'>

type Keys = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

/**
 * The row command a key press asks for, or null to leave the key to the browser. A click opens a
 * cell, so an open cell counts too, until its text is changed: from then on the keys are for its
 * text. Marked text is always cut or copied as text.
 */
export function rowShortcut(e: Keys, cell: { textChanged: boolean; textMarked: boolean }): RowCommand | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || cell.textChanged) return null
  const key = e.key.toLowerCase()
  if (key === 'v') return 'paste'
  if (cell.textMarked) return null
  return key === 'x' ? 'cut' : key === 'c' ? 'copy' : null
}

/** The clip while its row can still be pasted. It goes when a cut row is voided or the month locks. */
export function liveClip(clip: RowClip | null, row: ClipRow | undefined, isLocked: boolean): RowClip | null {
  if (!clip || !row || isLocked) return null
  return clip.mode === 'cut' && row.status === 'void' ? null : clip
}

/** What a row's right-click menu holds. Empty: the browser's own menu opens instead. */
export function rowCommands(
  row: Pick<ClipRow, 'status'> | null,
  hasClip: boolean,
  isLocked: boolean,
): { command: RowCommand; enabled: boolean }[] {
  if (isLocked) return []
  if (!row) return hasClip ? [{ command: 'paste', enabled: true }] : [] // a blank row
  if (row.status === 'void') return [{ command: 'copy', enabled: true }]
  return [
    { command: 'cut', enabled: true },
    { command: 'copy', enabled: true },
    { command: 'paste', enabled: hasClip },
  ]
}

/** Why no row can be cut, copied or pasted in this view, or null when they can */
export function viewRefusal(isSorted: boolean, isFiltered: boolean): string | null {
  if (!isSorted && !isFiltered) return null
  const [what, clear] =
    isSorted && isFiltered ? ['a sort and a filter are', 'both']
    : isSorted ? ['a sort is', 'the sort']
    : ['a filter is', 'the filters']
  return `Rows can't be cut, copied or pasted while ${what} on. Clear ${clear} first.`
}

/**
 * What pressing a row command's keys does: 'run' it, refuse it and say why, or 'none' when the row
 * has nothing to cut, copy or paste, so the keys are the browser's (e.g. to paste text).
 */
export function commandResult(
  command: RowCommand,
  row: Pick<ClipRow, 'status'> | null,
  clip: RowClip | null,
  { isLocked, refusal }: { isLocked: boolean; /** See viewRefusal */ refusal: string | null },
): 'run' | 'none' | { refused: string } {
  const applies =
    command === 'paste' ? !!clip : rowCommands(row, false, isLocked).some((c) => c.command === command)
  if (!applies) return 'none'
  return refusal ? { refused: refusal } : 'run'
}

/** A copy is a new entry: what belongs to the original payment stays with the original */
export function copiedValues(source: RowValues): RowValues {
  return {
    ...BLANK_VALUES,
    date: source.date,
    description: source.description,
    debit: source.debit,
    credit: source.credit,
    notes: source.notes,
  }
}

export const OTHER_DATE_MESSAGE =
  'Rows move only within the same date. To fix a wrong date, edit the Date cell.'
export const VOID_TARGET_MESSAGE = "A row can't be pasted above a void row."

/** A copy is a new entry, so its Date has to be in the month (SPEC §17, #157) */
export const copyRefusedMessage = (date: string) =>
  `The copy isn't added: ${formatDate(date)} belongs to another month.`

export interface PasteHandlers<T> {
  /** Saves every change or none. False when the save failed. */
  reorder: (changes: RowOrderChange[], row: T, mode: RowClip['mode'], rowOrder: number) => Promise<boolean>
  /** Stores the copy at its place. False when the save failed. */
  insertCopy: (row: T, rowOrder: number) => Promise<boolean>
  takeRowOrder: () => number
}

/**
 * Pastes the clipped row above `targetId`. Returns 'done', 'failed' (the save failed; the order is
 * as it was, and the row stays on the clipboard to try again), or why the paste is refused.
 */
export async function pasteRow<T extends ClipRow>(
  rows: readonly T[],
  clip: RowClip,
  targetId: string,
  register: RegisterMonth,
  { reorder, insertCopy, takeRowOrder }: PasteHandlers<T>,
): Promise<'done' | 'failed' | { refused: string }> {
  const source = rows.find((r) => r.id === clip.id)
  const target = rows.find((r) => r.id === targetId)
  if (!source || target?.date !== source.date) return { refused: OTHER_DATE_MESSAGE }
  if (target.status === 'void') return { refused: VOID_TARGET_MESSAGE }

  const isCopy = clip.mode === 'copy'
  if (isCopy && !isInMonth(source.date, register)) return { refused: copyRefusedMessage(source.date) }
  const place = placeAbove(rows, isCopy ? 'the copy' : source.id, targetId, takeRowOrder())
  if (!place) return { refused: OTHER_DATE_MESSAGE }

  // For a copy this only makes room: the rows keep their order, so if storing the copy fails
  // next, nothing on screen has changed.
  if (place.changes.length > 0 && !(await reorder(place.changes, source, clip.mode, place.rowOrder))) {
    return 'failed'
  }
  if (isCopy && !(await insertCopy(source, place.rowOrder))) return 'failed'
  return 'done'
}
