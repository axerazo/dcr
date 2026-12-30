// ============================================================
// TransactionTable — the register: the line above it, headers, opening balance row, and the
// grid of rows. The headers sort the grid as a view (#129), and the boxes under them filter it (#151).
// SPEC §6: columns; §11: row behavior; §9: Formula D; §16: sorting and filtering
// ============================================================

import { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react'
import { formatCurrency, parseAmount } from '@/lib/balance'
import { RegisterGrid, type RegisterGridProps } from './RegisterGrid'
import { findLandingTransactionId, openingScrollTop, shouldPlaceRegister, todayIso, type Landing } from './landingRow'
import { activeFilters, type ColumnFilters } from './filterView'
import { FilterRow } from './FilterRow'
import { COLUMN_ORDER, OPENING_MESSAGE, type GridField } from './gridModel'
import type { NewEntry } from './rowSaver'
import { nextSort, viewNotice, type ColumnSort } from './sortView'
import type { DbTransaction } from '@/types'

interface TransactionTableProps extends Omit<RegisterGridProps, 'onCreate' | 'sort' | 'filters'> {
  onCreate: (payload: NewEntry & { register_id: string }) => Promise<DbTransaction | null>
  onOpeningBalanceChange: (newBalance: number) => void
}

const HEADER: Record<GridField, { text: string; className: string }> = {
  check_number: { text: 'Check #', className: 'text-center w-24' },
  date: { text: 'Date', className: 'text-left w-32' },
  description: { text: 'Description', className: 'text-left' },
  debit: { text: 'Debit (–)', className: 'text-right w-32' },
  credit: { text: 'Credit (+)', className: 'text-right w-32' },
  balance: { text: 'Balance', className: 'text-right w-36' },
  status: { text: 'Status', className: 'text-center w-20' },
  notes: { text: 'Notes', className: 'text-left w-44' },
  confirmation_number: { text: 'Confirmation #', className: 'text-left w-36' },
  scheduled_date: { text: 'Sched. Date', className: 'text-left w-32' },
}

/** The columns before Balance, the row number's included: the opening amount sits under Balance */
const BEFORE_BALANCE = COLUMN_ORDER.indexOf('balance') + 1

const VIEW_BUTTON =
  'px-3 py-0.5 text-blue-900 border border-blue-300 rounded-sm hover:bg-blue-100'

export function TransactionTable({
  register,
  transactions,
  isLocked,
  showBlankRows,
  focusWaits,
  onSave,
  onVoid,
  onReorder,
  onCreate,
  onSavingChange,
  onOpeningBalanceChange,
}: TransactionTableProps) {
  const [editingOpeningBalance, setEditingOpeningBalance] = useState(false)
  const [openingBalanceDraft, setOpeningBalanceDraft] = useState('')
  const [openingBalanceRefused, setOpeningBalanceRefused] = useState(false)
  const openingBalanceRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Where the register shown now was opened, and whether the user has done anything since
  const landedRef = useRef<Landing | null>(null)
  const usedSinceLandingRef = useRef(false)

  // ---- Sort (#129) and filter (#151): views, held here only, so a reload or another month shows
  // the whole register in its own order ----
  const [sort, setSort] = useState<ColumnSort | null>(null)
  const [filtersShown, setFiltersShown] = useState(false)
  const [typedFilters, setTypedFilters] = useState<ColumnFilters>({})
  const filters = useMemo(() => activeFilters(typedFilters), [typedFilters])
  const [shownRegisterId, setShownRegisterId] = useState(register.id)
  const monthChanged = shownRegisterId !== register.id
  if (monthChanged) {
    setShownRegisterId(register.id)
    setSort(null)
    setFiltersShown(false)
    setTypedFilters({})
  }

  // An open opening-balance field belongs to its month: leaving or locking the month cancels it,
  // as Escape does (#152, SPEC §16). During render, so the field never shows in another month.
  if (editingOpeningBalance && (monthChanged || isLocked)) setEditingOpeningBalance(false)

  /** A new order starts at its first row, and so does register order once the sort is cleared */
  function changeSort(next: ColumnSort | null) {
    setSort(next)
    scrollRef.current!.scrollTop = 0
  }

  function clearSort(field: GridField) {
    changeSort(null)
    // The Clear sort button is gone, so the keyboard carries on from the column it was about
    scrollRef.current?.querySelector<HTMLElement>(`th[data-sort="${field}"] button`)?.focus()
  }

  function changeFilters(next: ColumnFilters) {
    setTypedFilters(next)
    scrollRef.current!.scrollTop = 0
  }

  /** Hiding the boxes clears them, so no filter is ever on out of sight */
  function toggleFilters() {
    setFiltersShown(!filtersShown)
    if (filters) changeFilters({})
    else setTypedFilters({}) // nothing changes in the rows, so the view stays where it is
  }

  function clearFilters() {
    // The Clear filters button goes, so the keyboard carries on from the first box it emptied
    const first = COLUMN_ORDER.find((field) => filters?.[field] !== undefined)
    changeFilters({})
    scrollRef.current?.querySelector<HTMLElement>(`[data-filter="${first}"]`)?.focus()
  }

  useEffect(() => {
    const markUsed = () => { usedSinceLandingRef.current = true }
    // 'click' too: assistive technology can press a button without a pointer or a key
    const events = ['pointerdown', 'keydown', 'click']
    events.forEach((type) => window.addEventListener(type, markUsed, true))
    return () => events.forEach((type) => window.removeEventListener(type, markUsed, true))
  }, [])

  // Opens a register with its most recent entry dated on or before today in view (#61, #146,
  // SPEC §11). shouldPlaceRegister says when. Runs on every render, because RegisterView draws
  // the notices above the register and redraws this component with them. Before paint: no jump.
  useLayoutEffect(() => {
    const container = scrollRef.current
    if (!container) return
    const position = (): Landing => ({
      registerId: register.id,
      scrollTop: container.scrollTop,
      visibleHeight: container.clientHeight,
    })
    if (!shouldPlaceRegister(landedRef.current, position(), usedSinceLandingRef.current)) return
    // Insurance only: RegisterView shows its loading screen while a month's transactions
    // load, so the table never sees another register's rows today. Vacuous for [].
    if (transactions.some((t) => t.register_id !== register.id)) return

    const landingId = findLandingTransactionId(transactions, todayIso())
    const row = landingId
      ? container.querySelector<HTMLElement>(`tr[data-tx-id="${landingId}"]`) // ids are UUIDs
      : null
    // Setting scrollTop on the container (not scrollIntoView) never scrolls the page itself;
    // the browser clamps the value to the scrollable range.
    const rowBox = row?.getBoundingClientRect()
    container.scrollTop = rowBox
      ? openingScrollTop({
          rowTop: rowBox.top - container.getBoundingClientRect().top + container.scrollTop,
          rowHeight: rowBox.height,
          headerHeight: container.querySelector('thead')?.getBoundingClientRect().height ?? 0,
          visibleHeight: container.clientHeight,
        })
      : 0
    usedSinceLandingRef.current = false
    landedRef.current = position()
  })

  function handleOpeningBalanceSave() {
    const amount = parseAmount(openingBalanceDraft)
    setOpeningBalanceRefused(amount === null)
    if (amount === null) {
      openingBalanceRef.current?.focus() // it stays open to be fixed, also after a click on ✓
      return
    }
    onOpeningBalanceChange(amount)
    setEditingOpeningBalance(false)
  }

  const notice = viewNotice(sort, filters, isLocked)

  // data-register-scroll: StatusCell measures this container to place the status menu (#59)
  return (
    <>
    {/* One height, with room for two lines, so the headers don't move under the pointer between
        the clicks of a sort, or while you type in a filter box */}
    <div
      className={`min-h-[41px] px-4 py-1 flex items-center gap-3 text-xs border-b ${
        notice ? 'text-blue-900 bg-blue-50 border-blue-200' : 'text-slate-600 bg-slate-50 border-slate-200'
      }`}
    >
      {/* Always there, so a screen reader announces the view when its text changes */}
      <p aria-live="polite" className={notice ? '' : 'sr-only'}>{notice}</p>
      {!notice && (
        <p>
          {/* A locked month offers no cut or paste (#128) */}
          {isLocked
            ? 'To sort the register, click a column header. To look something up, click Filter.'
            : 'To move a row within its date, click its number, press Ctrl+X, then press Ctrl+V on the row it should go above. Ctrl+C copies it instead. You can also right-click a row. To sort the register, click a column header. To look something up, click Filter.'}
        </p>
      )}
      <div className="ml-auto shrink-0 flex items-center gap-2">
        {sort && (
          <button type="button" onClick={() => clearSort(sort.field)} className={`${VIEW_BUTTON} bg-white`}>
            Clear sort
          </button>
        )}
        {filters && (
          <button type="button" onClick={clearFilters} className={`${VIEW_BUTTON} bg-white`}>
            Clear filters
          </button>
        )}
        <button
          type="button"
          aria-expanded={filtersShown}
          title={filtersShown ? 'Hide the filter boxes and show every entry' : 'Show a filter box under each column'}
          onClick={toggleFilters}
          className={`${VIEW_BUTTON} ${filtersShown ? 'bg-blue-200' : 'bg-white'}`}
        >
          Filter
        </button>
      </div>
    </div>
    {/* The filter boxes make the sticky headers taller, so a row that the keyboard moves to needs
        more room above it than TransactionRow gives it */}
    <div
      ref={scrollRef}
      className={`overflow-auto flex-1 [scrollbar-gutter:stable] ${filtersShown ? '[&_tbody_td]:scroll-mt-28' : ''}`}
      data-register-scroll
    >
      <table
        role="grid"
        aria-label="Check register"
        aria-readonly={isLocked}
        className="w-full text-sm border-collapse min-w-[800px]"
      >
        <thead className="sticky top-0 z-20">
          <tr className="bg-slate-700 text-xs font-semibold text-slate-200 uppercase tracking-wider">
            <th className="px-2 py-3 text-center w-12" aria-label="Row number">#</th>
            {COLUMN_ORDER.map((field) => {
              const { text, className } = HEADER[field]
              const direction = sort?.field === field ? sort.direction : null
              return (
                <th
                  key={field}
                  scope="col"
                  data-sort={field}
                  aria-sort={direction ?? 'none'}
                  className={`relative p-0 whitespace-nowrap ${className}`}
                >
                  <button
                    type="button"
                    onClick={() => changeSort(nextSort(sort, field))}
                    className={`w-full px-3 py-3 uppercase tracking-wider [text-align:inherit] cursor-pointer hover:bg-slate-600 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white ${
                      direction ? 'bg-slate-600 text-white' : ''
                    }`}
                  >
                    {text}
                    {/* Out of the text's way, so a sort never changes a column's width */}
                    {direction && (
                      <span aria-hidden="true" className="absolute right-0.5 top-1/2 -translate-y-1/2 text-[8px]">
                        {direction === 'ascending' ? '▲' : '▼'}
                      </span>
                    )}
                  </button>
                </th>
              )
            })}
          </tr>
          {filtersShown && <FilterRow typed={typedFilters} active={filters} onChange={changeFilters} />}
          {/* Opening balance row — sticky directly below column headers */}
          <tr className="group/ob bg-slate-200 border-b border-slate-300 text-xs text-slate-600 font-medium">
            <td colSpan={BEFORE_BALANCE} className="px-3 py-1.5">
              <span className="italic">Opening Balance</span>
              {/* Pencil icon — only visible on row hover, only when the month is editable and not already editing */}
              {!isLocked && !editingOpeningBalance && (
                <button
                  onClick={() => {
                    setOpeningBalanceDraft(String(register.opening_balance))
                    setOpeningBalanceRefused(false)
                    setEditingOpeningBalance(true)
                  }}
                  className="ml-2 opacity-0 group-hover/ob:opacity-40 hover:opacity-100! transition-opacity text-slate-500 hover:text-slate-800"
                  title="Edit opening balance"
                  aria-label="Edit opening balance"
                >
                  <svg viewBox="0 0 16 16" fill="currentColor" className="inline w-3 h-3">
                    <path d="M11.013 1.427a1.75 1.75 0 0 1 2.474 0l1.086 1.086a1.75 1.75 0 0 1 0 2.474l-8.61 8.61c-.21.21-.47.364-.756.445l-3.251.93a.75.75 0 0 1-.927-.928l.929-3.25c.081-.286.235-.547.445-.758l8.61-8.61Zm1.414 1.06a.25.25 0 0 0-.354 0L10.811 3.75l1.439 1.44 1.263-1.263a.25.25 0 0 0 0-.354l-1.086-1.086ZM11.189 6.25 9.75 4.81 3.189 11.37a.25.25 0 0 0-.064.108l-.618 2.158 2.158-.618a.25.25 0 0 0 .108-.064L11.19 6.25Z"/>
                  </svg>
                </button>
              )}
            </td>
            <td className="relative px-3 py-1.5 text-right tabular-nums font-semibold text-slate-700">
              {editingOpeningBalance ? (
                <span className="flex items-center justify-end gap-1">
                  <input
                    ref={openingBalanceRef}
                    type="text"
                    value={openingBalanceDraft}
                    onChange={(e) => setOpeningBalanceDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleOpeningBalanceSave()
                      if (e.key === 'Escape') setEditingOpeningBalance(false)
                    }}
                    className="w-28 border border-blue-400 rounded-sm px-1 text-right bg-white outline-hidden"
                    autoFocus
                  />
                  <button
                    onClick={handleOpeningBalanceSave}
                    className="text-green-600 hover:text-green-800 font-bold"
                  >
                    ✓
                  </button>
                  <button
                    onClick={() => setEditingOpeningBalance(false)}
                    className="text-slate-400 hover:text-slate-600"
                  >
                    ✕
                  </button>
                </span>
              ) : (
                formatCurrency(register.opening_balance)
              )}
              {editingOpeningBalance && openingBalanceRefused && (
                <span
                  role="alert"
                  className="absolute right-0 top-full max-w-xs w-max px-2 py-1 text-left text-xs font-normal text-red-700 bg-red-50 border border-red-200 rounded-sm shadow"
                >
                  {OPENING_MESSAGE}
                </span>
              )}
            </td>
            <td colSpan={COLUMN_ORDER.length - BEFORE_BALANCE} />
          </tr>
        </thead>
        {/* key: another month starts with a fresh grid (its own blank rows, nothing half-typed) */}
        <RegisterGrid
          key={register.id}
          register={register}
          transactions={transactions}
          isLocked={isLocked}
          showBlankRows={showBlankRows}
          sort={sort}
          filters={filters}
          focusWaits={focusWaits}
          onSave={onSave}
          onVoid={onVoid}
          onReorder={onReorder}
          onSavingChange={onSavingChange}
          onCreate={(entry) => onCreate({ register_id: register.id, ...entry })}
        />
      </table>
    </div>
    </>
  )
}
