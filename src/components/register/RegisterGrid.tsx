// ============================================================
// RegisterGrid — the register's rows as a spreadsheet (#127, ADR 0001 option A)
//
// Entries in register order, then blank rows to type into. One cell is active at a time
// (a roving tab stop: Tab enters the grid once, on that cell). Typing starts editing.
//   Tab / Shift+Tab   next / previous cell, with the smart skips, then on to the next row
//   Enter             saves the cell, or opens it when it isn't being edited
//   Escape            puts the cell back as it was; pressed again, lets Tab leave the grid
//   Arrow keys        move between cells when none is being edited
//   Leaving a cell    saves it; a new row is stored on Enter or when focus leaves the row
// Whole rows (#128): a click on a row number or Shift+Space selects the row; Ctrl+X, Ctrl+C and
// Ctrl+V, or the right-click menu, cut, copy and paste it within its date.
// Sorted (#129): the same entries in another order, without the blank rows; rows can't be moved.
// Filtered (#151): only the entries that match, by the same rules, on its own or with a sort.
// The rules are in gridModel.ts, rowClipboard.ts, sortView.ts and filterView.ts, and the saves in
// rowSaver.ts; all five are unit-tested.
// ============================================================

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { invalidateSuggestionCache } from '@/hooks/useSuggestions'
import { computeRunningBalance } from '@/lib/balance'
import type { DbRegister, DbTransaction, Transaction, TransactionStatus } from '@/types'
import type { FinishKey, TypedValue } from './CellEditor'
import { matchesFilters, type ColumnFilters } from './filterView'
import {
  COLUMN_ORDER,
  DEBIT_CREDIT_MESSAGE,
  DEFAULT_DISPLAY_ROWS,
  GROW_BY,
  blankRowCount,
  editText,
  growDisplayRows,
  isBlankAgain,
  parseCell,
  startingDate,
  tabField,
  valuesOf,
  type EditField,
  type GridField,
  type RowValues,
} from './gridModel'
import { todayIso } from './landingRow'
import {
  commandResult,
  copiedValues,
  liveClip,
  pasteRow,
  rowCommands,
  rowShortcut,
  viewRefusal,
  type PasteHandlers,
  type RowClip,
  type RowCommand,
} from './rowClipboard'
import { RowMenu } from './RowMenu'
import { RowSaver, type SaveHandlers } from './rowSaver'
import { visibleRowIds, type ColumnSort } from './sortView'
import { TransactionRow, type RowActions } from './TransactionRow'

export interface RegisterGridProps {
  register: DbRegister
  /** In register order: date, then row_order (useTransactions) */
  transactions: DbTransaction[]
  /** Read-only: the month is locked, or is being closed or re-locked (monthLock.ts, #155) */
  isLocked: boolean
  showBlankRows: boolean
  /** Null: register order */
  sort: ColumnSort | null
  /** The columns filtered now. Null: every entry. */
  filters: ColumnFilters | null
  /** An empty month doesn't take the focus yet: it is being read again, so it may turn out to hold
   *  entries, or a dialog is open over it (#140) */
  focusWaits: boolean
  onCreate: SaveHandlers['onCreate']
  onSave: SaveHandlers['onSave']
  onVoid: (id: string) => void
  /** Saves new places for rows of one date: every change, or none (#128) */
  onReorder: PasteHandlers<DbTransaction>['reorder']
  /** True from the moment a row is sent until the register shows it */
  onSavingChange: (saving: boolean) => void
}

interface Cell {
  rowId: string
  field: GridField
}

const NOTICE_MS = 4000
/** How long a message stays once the user has left its cell (SPEC §16) */
const MESSAGE_MS = 5000
const newIds = (count: number) => Array.from({ length: count }, () => crypto.randomUUID())

export function RegisterGrid({ register, transactions, isLocked, showBlankRows, sort, filters, focusWaits, onCreate, onSave, onVoid, onReorder, onSavingChange }: RegisterGridProps) {
  const bodyRef = useRef<HTMLTableSectionElement>(null)

  // ---- Saves ----
  const [saver] = useState(() => new RowSaver({ onCreate, onSave }))
  const savesVersion = useSyncExternalStore(saver.subscribe, saver.getVersion)
  useLayoutEffect(() => saver.setHandlers({ onCreate, onSave }), [saver, onCreate, onSave])
  useLayoutEffect(() => saver.setEntries(transactions), [saver, transactions])
  const [pasting, setPasting] = useState(false)
  const anySaving = saver.anySaving() || pasting
  useLayoutEffect(() => {
    onSavingChange(anySaving)
    return () => onSavingChange(false)
  }, [anySaving, onSavingChange])

  // ---- Rows ----
  const [displayRows, setDisplayRows] = useState(DEFAULT_DISPLAY_ROWS)
  // Each blank row carries the id its entry will be stored with, so it stays the same row
  const [blankPool, setBlankPool] = useState(() => newIds(DEFAULT_DISPLAY_ROWS))
  // The row being typed into, kept in place until focus leaves it
  const [held, setHeld] = useState<{ id: string; index: number } | null>(null)
  // While sorted or filtered: the rows shown and their places, kept until focus leaves the grid.
  // One save can change where many rows belong, or which ones match, and none of them may move or
  // go under the user (#129, #151).
  const [keptOrder, setKeptOrder] = useState<string[] | null>(null)

  const entries = useMemo(
    () => new Map(computeRunningBalance(register.opening_balance, transactions).map((t) => [t.id, t])),
    [register.opening_balance, transactions],
  )
  const rowIds = useMemo(() => {
    const blankIds = showBlankRows
      ? blankPool.filter((id) => !entries.has(id)).slice(0, blankRowCount(displayRows, entries.size))
      : [] // a locked month shows its entries only (SPEC §11)
    // What the cells show: typed values count before they are stored, but a status only once it is
    const shown = (row: Transaction): Transaction => ({ ...row, ...saver.editsOf(row.id), status: row.status })
    const matches = filters && ((row: Transaction) => matchesFilters(shown(row), filters))
    return visibleRowIds([...entries.values()], blankIds, sort, matches, (id) => saver.editsOf(id) !== undefined, held, keptOrder)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- savesVersion: which rows are started
  }, [entries, blankPool, displayRows, showBlankRows, sort, filters, held, keptOrder, saver, savesVersion])

  function addRows() {
    setDisplayRows(growDisplayRows(displayRows, transactions.length))
    setBlankPool((pool) => [...pool, ...newIds(growDisplayRows(displayRows, transactions.length) - displayRows)])
  }

  // ---- Active cell and editor ----
  const [activeCell, setActiveCell] = useState<Cell | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [message, setMessage] = useState<(Cell & { text: string }) | null>(null)
  const [notice, setNotice] = useState<{ rowId: string; text: string } | null>(null)
  // A new sort or filter, or none, puts every row in its place, and a refusal about the old one is
  // out of date
  const refusal = viewRefusal(!!sort, !!filters)
  const [drawn, setDrawn] = useState({ sort, filters, refusal })
  if (drawn.sort !== sort || drawn.filters !== filters) {
    setDrawn({ sort, filters, refusal })
    setHeld(null)
    setKeptOrder(null)
    setMessage((m) => (m?.text === drawn.refusal ? null : m))
  }
  // The active cell's whole row is selected (row number, Shift+Space, cut, copy)
  const [rowSelected, setRowSelected] = useState(false)
  const [heldClip, setClip] = useState<RowClip | null>(null)
  const clip = liveClip(heldClip, heldClip ? entries.get(heldClip.id) : undefined, isLocked)
  // The month was locked, possibly in another window: an open cell closes as Escape does (#155)
  useLayoutEffect(() => {
    if (!isLocked) return
    setClip(null)
    setMenu(null)
    setEditing(null)
    typed.current = null
  }, [isLocked])
  // A row was just pasted: Ctrl+V pressed again must not paste old text over the cell
  const justPasted = useRef(false)
  const [menu, setMenu] = useState<{ rowId: string; x: number; y: number } | null>(null)
  const typed = useRef<TypedValue | null>(null) // null: no editor open
  // The Date cell's text was changed since it opened, even if back to what it was
  const dateTouched = useRef(false)
  // New rows whose Date was typed: today's date is then the user's, not just the starting one
  const typedDates = useRef(new Set<string>())
  // New rows whose Date was refused: today's date doesn't take its place, so they wait for one (#157)
  const refusedDates = useRef(new Set<string>())
  const focusWanted = useRef(false)
  const focusInGrid = useRef(false) // read in the same event that changes it
  const [gridHasFocus, setGridHasFocus] = useState(false) // the same, for drawing
  const tabLeavesGrid = useRef(false)
  const pointerDown = useRef(false)

  // Where Tab lands when the user hasn't been in the grid: the first blank row's Date
  const active: Cell | null =
    activeCell && rowIds.includes(activeCell.rowId)
      ? activeCell
      : rowIds.length > 0
        ? { rowId: rowIds.find((id) => !entries.has(id)) ?? rowIds[0], field: 'date' }
        : null

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  // A message stays while the user is on its cell. Once they leave, nothing there is left to
  // fix, so it goes by itself (#145).
  const onMessageCell =
    gridHasFocus && !!message && active?.rowId === message.rowId && active.field === message.field
  useEffect(() => {
    if (!message || onMessageCell) return
    const timer = setTimeout(() => setMessage(null), MESSAGE_MS)
    return () => clearTimeout(timer)
  }, [message, onMessageCell])

  // An empty month opens ready to type: row 1's Date has the focus (SPEC §11; #140). Once per
  // opening, because every month opened gets a fresh grid (TransactionTable's key).
  const opened = useRef(false)
  useLayoutEffect(() => {
    if (opened.current || focusWaits) return
    opened.current = true
    if (transactions.length > 0) return
    // The user didn't wait for it, and is already in a cell or another field
    if (document.activeElement?.closest('[data-register-scroll], input, textarea')) return
    // A locked month has no blank row to find. No scrolling: TransactionTable places the month.
    bodyRef.current?.querySelector<HTMLElement>('td[data-cell="date"]')?.focus({ preventScroll: true })
  })

  // Runs on every render, before paint: put the focus where the keyboard asked for it, and
  // back on the active cell when a redraw removed the element that had it.
  useLayoutEffect(() => {
    if (menu) return // it has the focus until it closes
    const focused = document.activeElement
    // A new row was stored while the user was on its Status: the cell now holds a button, and
    // Enter opens the menu only from there
    if (!focusWanted.current && focused?.matches('td[data-cell]')) {
      focused.querySelector<HTMLElement>('[data-cell-focus]')?.focus({ preventScroll: true })
      return
    }
    const lost = focusInGrid.current && focused === document.body
    if (!focusWanted.current && !lost) return
    focusWanted.current = false
    if (!active || typed.current) return
    const cell = bodyRef.current?.querySelector<HTMLElement>(
      `td[data-row-id="${active.rowId}"][data-cell="${active.field}"]`,
    )
    ;(cell?.querySelector<HTMLElement>('[data-cell-focus]') ?? cell)?.focus()
  })

  // ---- Leaving a row ----
  // Rows move only once the mouse button is up, or the click that left the row would land on
  // whatever slid under the pointer.
  function releaseHeld() {
    if (!pointerDown.current) setHeld(null)
  }
  useEffect(() => {
    // mouseup comes before click, so wait for the click to be delivered
    const onUp = () => {
      if (!pointerDown.current) return
      pointerDown.current = false
      setTimeout(() => {
        const rowId = document.activeElement?.closest<HTMLElement>('td[data-row-id]')?.dataset.rowId
        setHeld((h) => (h && h.id !== rowId ? null : h))
      }, 0)
    }
    const onDown = () => { pointerDown.current = true }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('mouseup', onUp, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('mouseup', onUp, true)
    }
  }, [])

  function isBlank(rowId: string, values: RowValues): boolean {
    return isBlankAgain(values, startingDate(register, todayIso()), typedDates.current.has(rowId))
  }

  function leaveRow(rowId: string) {
    // Only looked at: opening a blank row's Date and moving on doesn't start an entry
    if (!entries.has(rowId) && isBlank(rowId, saver.valuesOf(rowId))) {
      saver.discard(rowId)
      refusedDates.current.delete(rowId)
    }
    saver.leave(rowId)
    releaseHeld()
  }

  function moveTo(cell: Cell) {
    if (active && active.rowId !== cell.rowId) leaveRow(active.rowId)
    setActiveCell(cell)
    setRowSelected(false)
    setEditing(null)
    typed.current = null
    focusWanted.current = true
  }

  function selectRow(cell: Cell) {
    getSelection()?.removeAllRanges() // marked text would keep Ctrl+X and Ctrl+C for itself
    moveTo(cell)
    setRowSelected(true)
  }

  // ---- Cut, copy and paste a row (#128) ----
  /** False when the row has nothing to cut, copy or paste, so the browser may handle the key */
  function runCommand(command: RowCommand, cell: Cell): boolean {
    const entry = entries.get(cell.rowId) ?? null
    const result = commandResult(command, entry, clip, { isLocked, refusal })
    setMessage(null)
    if (result === 'none') return command === 'paste' && justPasted.current
    if (result !== 'run') {
      setMessage({ ...cell, text: result.refused })
      return true
    }
    if (command === 'paste') {
      moveTo(cell)
      void paste(clip!, cell)
      return true
    }
    setClip({ id: cell.rowId, mode: command })
    selectRow(cell)
    return true
  }

  async function paste(from: RowClip, cell: Cell) {
    if (pasting) return // the same key, pressed twice
    // Places are worked out from the loaded rows, so they have to be up to date
    if (anySaving) {
      setMessage({ ...cell, text: 'Still saving the last change. Try again in a moment.' })
      return
    }
    setHeld(null)
    setPasting(true)
    try {
      const result = await pasteRow(transactions, from, cell.rowId, register, {
        reorder: onReorder,
        insertCopy: (row, rowOrder) => saver.insert(crypto.randomUUID(), copiedValues(valuesOf(row)), rowOrder),
        takeRowOrder: () => saver.takeRowOrder(),
      })
      if (result === 'done') {
        justPasted.current = true
        setClip((now) => (now === from ? null : now)) // unless another was cut meanwhile
      } else if (result !== 'failed') setMessage({ ...cell, text: result.refused })
    } finally {
      setPasting(false)
    }
  }

  function closeMenu() {
    setMenu(null)
    focusWanted.current = true
  }

  function handleContextMenu(e: React.MouseEvent) {
    const target = e.target as HTMLElement
    const td = target.closest<HTMLElement>('[data-row-id]')
    if (!td || target.closest('input, select')) return // an open cell keeps the browser's menu
    const rowId = td.dataset.rowId!
    if (refusal || rowCommands(entries.get(rowId) ?? null, !!clip, isLocked).length === 0) return
    e.preventDefault()
    justPasted.current = false
    setMessage(null)
    commitEditor(false)
    selectRow({ rowId, field: (td.dataset.cell as GridField | undefined) ?? COLUMN_ORDER[0] })
    setMenu({ rowId, x: e.clientX, y: e.clientY })
  }

  // ---- Editing ----
  function canType(cell: Cell): cell is Cell & { field: EditField } {
    if (isLocked || cell.field === 'balance') return false
    const entry = entries.get(cell.rowId)
    return !entry || (entry.status !== 'void' && cell.field !== 'status')
  }

  /**
   * `text`: what the editor opens with; left out, the cell's current value.
   * `clear`: open it empty (Delete), dates included.
   */
  function startEdit(cell: Cell, text?: string, clear = false) {
    if (!canType(cell)) return
    const values = saver.valuesOf(cell.rowId)
    if ((cell.field === 'debit' && values.credit != null) || (cell.field === 'credit' && values.debit != null)) {
      setMessage({ ...cell, text: DEBIT_CREDIT_MESSAGE })
      return
    }
    // Typing replaces a cell's text, but a date is typed over part by part and a status is
    // picked, so those open with their value. A new row's Date opens on its starting date.
    const keepsValue = !clear && ['date', 'scheduled_date', 'status'].includes(cell.field)
    let initial = keepsValue || text === undefined ? editText(cell.field, values) : text
    if (cell.field === 'date' && initial === '' && !clear && !refusedDates.current.has(cell.rowId)) {
      initial = startingDate(register, todayIso())
    }
    typed.current = { text: initial, incomplete: false }
    dateTouched.current = false
    setRowSelected(false)
    setEditing(initial)
  }

  /** Saves the open editor's value. False when the value is refused and the editor stays open. */
  function commitEditor(keepOpenIfRefused: boolean): boolean {
    const value = typed.current
    if (!value || !active || active.field === 'balance') return true
    const { rowId, field } = active
    const isEntry = entries.has(rowId) || saver.isSaving(rowId)
    const parsed = value.incomplete
      ? { ok: false as const, message: 'Enter a full date, or press Escape to undo.' }
      : parseCell(field, value.text, { isEntry, date: saver.valuesOf(rowId).date, register })
    if (!parsed.ok) {
      setMessage({ rowId, field, text: parsed.message })
      if (keepOpenIfRefused) return false
      if (field === 'date' && !isEntry && !value.incomplete) {
        saveCell(rowId, { date: '' })
        refusedDates.current.add(rowId)
      }
    } else {
      setMessage(null)
      saveCell(rowId, parsed.changes)
    }
    typed.current = null
    setEditing(null)
    return true
  }

  function saveCell(rowId: string, changes: Partial<RowValues>) {
    const before = saver.valuesOf(rowId)
    const after = { ...before, ...changes }
    const entry = entries.get(rowId)
    const startDate = startingDate(register, todayIso())

    if (changes.date === '') typedDates.current.delete(rowId)
    else if (changes.date && dateTouched.current) typedDates.current.add(rowId)
    if ((Object.keys(changes) as (keyof RowValues)[]).every((f) => after[f] === before[f])) return
    if (!entry && !changes.date && isBlank(rowId, after)) {
      saver.discard(rowId)
      return
    }

    if (!entry || 'date' in changes) setHeld({ id: rowId, index: rowIds.indexOf(rowId) })
    if (!entry && after.date === '' && !('date' in changes) && !refusedDates.current.has(rowId)) {
      changes = { ...changes, date: startDate }
    }
    if (
      entry && changes.scheduled_date === null && before.scheduled_date &&
      (entry.status === 'scheduled' || entry.status === 'in_flight')
    ) {
      setNotice({ rowId, text: 'Scheduled date removed — status reset to recorded' })
    }
    saver.edit(rowId, changes)
    invalidateSuggestionCache(register.account_id)
  }

  // ---- Keyboard ----
  /** Tab from a cell. False when there is nowhere left to go, so Tab leaves the grid. */
  function tabFrom(cell: Cell, direction: 1 | -1): boolean {
    const field = tabField(cell.field, direction, saver.valuesOf(cell.rowId))
    if (field) {
      moveTo({ rowId: cell.rowId, field })
      return true
    }
    for (let i = rowIds.indexOf(cell.rowId) + direction; rowIds[i]; i += direction) {
      if (entries.get(rowIds[i])?.status === 'void') continue // takes no typing
      moveTo({ rowId: rowIds[i], field: direction > 0 ? COLUMN_ORDER[0] : COLUMN_ORDER[COLUMN_ORDER.length - 1] })
      return true
    }
    return false
  }

  function finish(how: FinishKey): boolean {
    if (!active || !typed.current) return false // already closed (e.g. the blur after a Tab)
    if (how === 'escape') {
      setMessage(null)
      moveTo(active)
      return true
    }
    if (!commitEditor(how !== 'blur')) return true
    if (how === 'enter') {
      saver.submit(active.rowId) // Enter stores a new row without leaving it, as the Add row did
      moveTo(active)
    }
    if (how === 'tab') return tabFrom(active, 1)
    if (how === 'shift-tab') return tabFrom(active, -1)
    return true
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    const target = e.target as HTMLElement
    const td = target.closest<HTMLElement>('td[data-cell]')
    if (!active || !td) return
    const input = target instanceof HTMLInputElement ? target : null
    const command = rowShortcut(e, {
      textChanged: !!typed.current && (typed.current.incomplete || typed.current.text !== editing),
      textMarked: input ? input.selectionStart !== input.selectionEnd : getSelection()?.isCollapsed === false,
    })
    if (command) {
      if (runCommand(command, active)) e.preventDefault()
      return
    }
    // The editor handles its own keys
    if (target.matches('input, select')) return
    if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'Shift') return

    const mayLeave = tabLeavesGrid.current
    tabLeavesGrid.current = false
    justPasted.current = false
    setMessage(null)
    const row = rowIds.indexOf(active.rowId)
    const col = COLUMN_ORDER.indexOf(active.field)

    switch (e.key) {
      case 'Tab':
        if (!mayLeave && tabFrom(active, e.shiftKey ? -1 : 1)) e.preventDefault()
        return
      case 'ArrowUp':
      case 'ArrowDown': {
        const rowId = rowIds[row + (e.key === 'ArrowDown' ? 1 : -1)]
        if (rowId) moveTo({ ...active, rowId })
        e.preventDefault()
        return
      }
      case 'ArrowLeft':
      case 'ArrowRight': {
        const field = COLUMN_ORDER[col + (e.key === 'ArrowRight' ? 1 : -1)]
        if (field) moveTo({ ...active, field })
        e.preventDefault()
        return
      }
      case 'Escape':
        setClip(null)
        setRowSelected(false)
        tabLeavesGrid.current = true
        return
      case ' ':
        if (!e.shiftKey) return // on a status button, Space opens its menu
        selectRow(active)
        e.preventDefault()
        return
      case 'Enter':
      case 'F2':
        if (!canType(active)) return // on a status button, Enter opens its menu
        startEdit(active)
        e.preventDefault()
        return
      case 'Delete':
      case 'Backspace':
        // With the row selected it would empty one cell of it, which nobody means
        if (active.field !== 'status' && !rowSelected) startEdit(active, '', true)
        e.preventDefault()
        return
      default:
        // Typing starts editing. The editor has to be on screen and focused before this event
        // ends, because the browser then puts the typed character into it.
        if (e.key.length === 1 && canType(active)) flushSync(() => startEdit(active, ''))
    }
  }

  // Pasting into a cell that isn't open yet types the text over it. A date has to be typed or
  // picked. (With a row on the clipboard, Ctrl+V pastes that instead: handleKeyDown.)
  function handlePaste(e: React.ClipboardEvent) {
    if (!active || typed.current || !canType(active)) return
    if (['date', 'scheduled_date', 'status'].includes(active.field)) return
    const text = e.clipboardData.getData('text/plain').trim().replace(/\s+/g, ' ')
    if (!text) return
    e.preventDefault()
    setMessage(null)
    startEdit(active, text)
  }

  // ---- Mouse and focus ----
  function handleMouseDown(e: React.MouseEvent) {
    justPasted.current = false
    const target = e.target as HTMLElement
    const header = target.closest<HTMLElement>('th[data-row-id]')
    if (e.button === 0 && header) {
      e.preventDefault()
      setMessage(null)
      commitEditor(false)
      selectRow({ rowId: header.dataset.rowId!, field: COLUMN_ORDER[0] })
      return
    }
    const td = target.closest<HTMLElement>('td[data-cell]')
    if (e.button !== 0 || !td || target.closest('input, select, button, ul')) return
    const cell = { rowId: td.dataset.rowId!, field: td.dataset.cell as GridField }
    if (!canType(cell)) return // the browser moves the focus, and handleFocus follows it
    // Open the cell on the way down: saving the cell being left can move rows, and a click
    // that starts on one row and ends on another is no click at all
    e.preventDefault()
    if (typed.current && active?.rowId === cell.rowId && active.field === cell.field) return
    setMessage(null)
    commitEditor(false)
    moveTo(cell)
    startEdit(cell)
  }

  function handleFocus(e: React.FocusEvent) {
    focusInGrid.current = true
    setGridHasFocus(true)
    if (sort || filters) setKeptOrder((kept) => kept ?? rowIds)
    const td = (e.target as HTMLElement).closest<HTMLElement>('td[data-cell]')
    if (!td) return
    const cell = { rowId: td.dataset.rowId!, field: td.dataset.cell as GridField }
    // `active` may only stand in for a cell whose row is hidden. That row can come back, so the
    // cell with the focus has to become the active one, or what is typed would follow the other row.
    if (active === activeCell && active?.rowId === cell.rowId && active.field === cell.field) return
    if (active && active.rowId !== cell.rowId) leaveRow(active.rowId)
    setActiveCell(cell)
    setRowSelected(false)
  }

  function handleBlur(e: React.FocusEvent) {
    const next = e.relatedTarget as HTMLElement | null
    if (next && bodyRef.current?.contains(next)) return // still in the grid
    if (!document.hasFocus()) {
      justPasted.current = false // the clipboard may hold something new
      return // the window lost focus, not the cell
    }
    focusInGrid.current = false
    setGridHasFocus(false)
    setKeptOrder(null)
    tabLeavesGrid.current = false
    if (active) leaveRow(active.rowId)
  }

  function changeStatus(id: string, status: TransactionStatus) {
    if (status === 'void') onVoid(id)
    else saver.edit(id, { status })
  }

  // One object for the life of the grid, always calling the latest functions above, so a row
  // redraws only when its own data changes
  const latest = useRef<RowActions>(null!)
  useLayoutEffect(() => {
    latest.current = {
      type: (value) => {
        if (value.text !== typed.current?.text) dateTouched.current = true
        typed.current = value
      },
      finish,
      changeStatus,
    }
  })
  const [actions] = useState<RowActions>(() => ({
    type: (value) => latest.current.type(value),
    finish: (how) => latest.current.finish(how),
    changeStatus: (id, status) => latest.current.changeStatus(id, status),
  }))

  const canAddRows = showBlankRows && !sort && !filters
  const noMatch = !!filters && !rowIds.some((id) => entries.has(id))

  return (
    <>
      <tbody
        ref={bodyRef}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onMouseDown={handleMouseDown}
        onContextMenu={handleContextMenu}
        onFocus={handleFocus}
        onBlur={handleBlur}
      >
        {rowIds.map((id, i) => {
          const isActive = active?.rowId === id
          return (
            <TransactionRow
              key={id}
              id={id}
              entry={entries.get(id) ?? null}
              edits={saver.editsOf(id)}
              rowNumber={i + 1}
              isLocked={isLocked}
              isSelected={isActive && rowSelected && active === activeCell}
              clip={clip?.id === id ? clip.mode : null}
              isSaving={saver.isSaving(id)}
              accountId={register.account_id}
              activeField={isActive ? active.field : null}
              hasFocus={isActive && gridHasFocus}
              editing={isActive ? editing : null}
              message={message?.rowId === id ? message : null}
              notice={notice?.rowId === id ? notice.text : null}
              actions={actions}
            />
          )
        })}
      </tbody>
      <tfoot>
        <tr>
          <td colSpan={COLUMN_ORDER.length + 1} className={noMatch || canAddRows ? 'px-4 py-2' : 'p-0'}>
            {/* Always there, so a screen reader announces it when its text changes */}
            <p aria-live="polite" className="text-sm text-slate-700">{noMatch && 'No entries match.'}</p>
            {canAddRows && (
              <button
                type="button"
                onClick={addRows}
                className="text-sm text-slate-600 hover:text-blue-700 transition-colors"
              >
                Add {GROW_BY} rows
              </button>
            )}
          </td>
        </tr>
      </tfoot>
      {menu && (
        <RowMenu
          x={menu.x}
          y={menu.y}
          label={`Row ${rowIds.indexOf(menu.rowId) + 1}`}
          commands={rowCommands(entries.get(menu.rowId) ?? null, !!clip, isLocked)}
          onCommand={(command) => {
            closeMenu()
            if (active) runCommand(command, active)
          }}
          onClose={closeMenu}
        />
      )}
    </>
  )
}
