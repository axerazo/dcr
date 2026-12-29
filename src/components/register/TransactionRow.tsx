// ============================================================
// TransactionRow — one row of the register grid (SPEC §6, §7, §11, §16; #127)
//
// The same component draws a stored entry and a blank row, so a blank row that becomes an
// entry stays the same row on screen and keeps the focus. It only draws: RegisterGrid owns
// the keyboard, what is being edited and the saves.
// scheduled_date column is the single source of truth for scheduling.
// ============================================================

import { memo, useCallback, useEffect, useState } from 'react'
import { StatusIcon, statusRowClass } from '@/components/ui/StatusIcon'
import { formatCurrency } from '@/lib/balance'
import type { Transaction, TransactionStatus } from '@/types'
import { CellEditor, type FinishKey, type TypedValue } from './CellEditor'
import {
  BLANK_VALUES,
  COLUMN_LABEL,
  COLUMN_ORDER,
  cellText,
  missingText,
  valuesOf,
  type GridField,
  type RowValues,
} from './gridModel'
import type { RowClip } from './rowClipboard'
import { StatusCell } from './StatusCell'

/** The grid's handlers. One stable object, so rows redraw only when their own data changes. */
export interface RowActions {
  type: (value: TypedValue) => void
  finish: (how: FinishKey) => boolean
  changeStatus: (id: string, status: TransactionStatus) => void
}

interface TransactionRowProps {
  id: string
  /** The stored entry with its engine balance, or null for a blank row */
  entry: Transaction | null
  /** Values typed but not back from the database yet */
  edits: Partial<RowValues> | undefined
  /** 1-based place on screen */
  rowNumber: number
  isLocked: boolean
  /** The whole row is selected, as in Excel */
  isSelected: boolean
  /** Cut or copied and not pasted yet */
  clip: RowClip['mode'] | null
  isSaving: boolean
  accountId: string
  /** The cell the keyboard is on (or would land on), when it is in this row */
  activeField: GridField | null
  /** The focus is in this row now */
  hasFocus: boolean
  /** The active cell's opening text while it is being edited */
  editing: string | null
  /** A refused value, shown under its cell */
  message: { field: GridField; text: string } | null
  /** A passing note at the end of the row */
  notice: string | null
  actions: RowActions
}

const CELL_CLASS: Record<GridField, string> = {
  check_number: 'w-24 text-center text-slate-500',
  date: 'w-32 text-xs tabular-nums',
  description: 'min-w-0',
  status: 'w-20 text-center',
  debit: 'w-32 text-right tabular-nums text-red-700',
  credit: 'w-32 text-right tabular-nums text-green-700',
  balance: 'w-36 text-right tabular-nums font-medium',
  notes: 'w-44 text-xs text-slate-400',
  confirmation_number: 'w-36 text-xs tabular-nums text-slate-500',
  scheduled_date: 'w-32 text-xs tabular-nums text-slate-500',
}

/** Darker text on a selected row's blue, to keep the contrast (WCAG AA) */
function selectedText(field: GridField): string {
  if (field === 'debit' || field === 'balance') return ''
  return field === 'credit' ? 'text-green-800!' : 'text-slate-700!'
}

const STATUS_NAME: Record<TransactionStatus, string> = {
  recorded: 'Recorded',
  scheduled: 'Scheduled',
  in_flight: 'In flight',
  pending: 'Pending',
  cleared: 'Cleared',
  void: 'Void',
}

export const TransactionRow = memo(function TransactionRow({
  id,
  entry,
  edits,
  rowNumber,
  isLocked,
  isSelected,
  clip,
  isSaving,
  accountId,
  activeField,
  hasFocus,
  editing,
  message,
  notice,
  actions,
}: TransactionRowProps) {
  const [statusMenuOpen, setStatusMenuOpen] = useState(false)
  // Sched. Date while it is being typed, for the status icon preview
  const [typedSchedDate, setTypedSchedDate] = useState<string | null>(null)

  const values: RowValues = { ...(entry ? valuesOf(entry) : BLANK_VALUES), ...edits }
  // An entry's status is the stored one: every other part of the app acts on that
  const status = entry ? entry.status : values.status
  const isVoid = entry?.status === 'void'
  const isStarted = !entry && edits !== undefined
  const missing = isStarted ? missingText(values) : ''
  const previewScheduled =
    (editing !== null && activeField === 'scheduled_date' && !!typedSchedDate) ||
    !!edits?.scheduled_date

  const type = useCallback(
    (value: TypedValue) => {
      if (activeField === 'scheduled_date') setTypedSchedDate(value.text)
      actions.type(value)
    },
    [actions, activeField],
  )
  useEffect(() => setTypedSchedDate(editing), [editing])

  // Zebra stripe only when no status color overrides it
  const hasStatusColor = !!entry && ['in_flight', 'pending', 'cleared', 'void'].includes(entry.status)
  const zebraClass = hasStatusColor ? '' : rowNumber % 2 === 1 ? 'bg-white' : 'bg-slate-50'

  function balanceContent() {
    if (isStarted) {
      if (isSaving) return <span className="text-xs font-normal text-slate-600">Saving…</span>
      if (missing && hasFocus) return null // still being filled in
      return (
        <span
          className="text-xs font-normal text-amber-800"
          title={missing ? `Needs ${missing}` : 'Saves when you press Enter on a cell or leave the row'}
        >
          Not saved yet
        </span>
      )
    }
    if (!entry) return null
    if (entry.balance == null) return <span className="text-slate-300">—</span>
    return (
      <span style={{ color: entry.balance < 0 ? '#b91c1c' : isSelected ? '#166534' : '#15803d' }}>
        {formatCurrency(entry.balance)}
      </span>
    )
  }

  function cellContent(field: GridField) {
    if (editing !== null && field === activeField && field !== 'balance') {
      return (
        <CellEditor
          field={field}
          accountId={accountId}
          initial={editing}
          label={`${COLUMN_LABEL[field]} row ${rowNumber}`}
          onType={type}
          onFinish={actions.finish}
        />
      )
    }
    if (field === 'balance') return balanceContent()
    if (field === 'status') {
      if (entry) {
        return (
          <StatusCell
            status={status}
            hasScheduledDate={!!values.scheduled_date}
            previewScheduled={previewScheduled}
            readOnly={isLocked || isVoid}
            tabStop={activeField === 'status'}
            onOpenChange={setStatusMenuOpen}
            onChange={(next) => actions.changeStatus(id, next)}
          />
        )
      }
      return (
        <span className="inline-flex items-center justify-center w-8 h-8 align-middle">
          {isStarted && <StatusIcon status={previewScheduled ? 'scheduled' : status} className="w-5 h-5" />}
        </span>
      )
    }
    return <span className="block truncate">{cellText(field, values)}</span>
  }

  /** What a screen reader says for the cell: its value first, then where it is */
  function cellName(field: GridField): string {
    const place = `${COLUMN_LABEL[field]} row ${rowNumber}`
    let text: string
    if (field === 'balance') {
      if (isStarted) text = isSaving ? 'Saving' : missing ? `Not saved yet, needs ${missing}` : 'Not saved yet'
      else text = entry ? (entry.balance == null ? '—' : formatCurrency(entry.balance)) : ''
    } else if (field === 'status') text = entry || isStarted ? STATUS_NAME[status] : ''
    else text = cellText(field, values)
    return text ? `${text}, ${place}` : place
  }

  return (
    <tr
      role="row"
      data-tx-id={entry ? id : undefined}
      aria-selected={isSelected}
      aria-busy={isSaving || undefined}
      className={`group border-b border-slate-200 text-sm transition-colors ${zebraClass} ${
        entry ? statusRowClass(entry.status) : ''
      } ${isSelected ? 'bg-blue-100!' : ''} ${
        // A void row is drawn at half opacity, so its outline starts from black
        clip ? `outline-2 outline-dashed -outline-offset-2 ${isVoid ? 'outline-black' : 'outline-slate-700'}` : ''
      } ${
        // Half opacity would fade the message and trap it beneath later rows
        isVoid && message ? 'opacity-100!' : ''
      } ${isVoid ? 'line-through text-slate-400' : ''} ${isLocked ? 'cursor-default' : 'cursor-text'} ${
        // No hover filter while the status menu is open or the row has the focus: a non-none
        // filter makes the row a stacking context, trapping the menu's (and the suggestion
        // list's) z-50 beneath later rows (#17)
        entry && !isLocked && !isVoid && !hasFocus && !statusMenuOpen ? 'hover:brightness-95' : ''
      }`}
    >
      {/* The row's place on screen: never stored, and not row_order (#128). The number sits in an
          inline-block so a void row's strikethrough leaves it alone. */}
      <th
        scope="row"
        role="rowheader"
        data-row-id={id}
        aria-label={clip ? `${rowNumber}, ${clip === 'cut' ? 'cut' : 'copied'}` : undefined}
        className={`w-12 px-2 py-2 text-center text-xs font-normal tabular-nums border-r border-slate-200 cursor-default select-none ${
          isSelected ? 'bg-blue-700 text-white' : 'bg-slate-100 text-slate-600'
        }`}
      >
        <span className="inline-block">{rowNumber}</span>
      </th>
      {COLUMN_ORDER.map((field) => (
        <td
          key={field}
          role="gridcell"
          data-cell={field}
          data-row-id={id}
          aria-label={cellName(field)}
          aria-readonly={field === 'balance' || isLocked || isVoid || undefined}
          tabIndex={activeField === field && !(field === 'status' && entry && !isLocked && !isVoid) ? 0 : -1}
          className={`relative px-3 py-2 scroll-mt-20 outline-hidden focus-within:outline-solid focus-within:outline-2 focus-within:-outline-offset-2 ${
            // A void row is drawn at half opacity, so its outline starts from black
            isVoid ? 'focus-within:outline-black' : 'focus-within:outline-blue-600'
          } ${CELL_CLASS[field]} ${isSelected ? selectedText(field) : ''}`}
        >
          {cellContent(field)}
          {message?.field === field && (
            <span
              role="alert"
              className="absolute left-0 top-full z-30 max-w-xs w-max px-2 py-1 text-left text-xs font-normal text-red-700 bg-red-50 border border-red-200 rounded-sm shadow"
            >
              {message.text}
            </span>
          )}
        </td>
      ))}

      {/* In-flight tooltip */}
      {entry?.status === 'in_flight' && (
        <td className={`px-2 py-1 text-xs italic ${isSelected ? 'text-amber-800' : 'text-amber-700'}`}>
          Payment date passed — awaiting bank confirmation
        </td>
      )}

      {/* Scheduled date cleared toast */}
      {notice && <td className="px-2 py-1 text-xs text-blue-700 italic">{notice}</td>}
    </tr>
  )
})
