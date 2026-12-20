// Prototype A: today's hand-built <table>, extended into a spreadsheet-style grid.
// TanStack Table (headless, MIT) supplies only the sort and filter view; the markup,
// keyboard model and editing are our own code, as they are today.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  createSortedRowModel,
  filterFn_includesString,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import type { ColumnFiltersState, SortingState } from '@tanstack/react-table'
import { formatCurrency } from '@/lib/balance'
import type { DbTransaction } from '@/types'
import { COLUMNS, STATUS_LABEL } from '../shared/columns'
import {
  EDIT_ORDER, isEditable, nextField, parseField,
  type DisplayRow, type Field, type RegisterStore,
} from '../shared/registerStore'

type TxRow = DbTransaction & { balance: number | null }

const features = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  filterFns: { includesString: filterFn_includesString },
  sortFns: { alphanumeric: sortFn_alphanumeric, basic: sortFn_basic },
})
const helper = createColumnHelper<typeof features, TxRow>()
const columns = helper.columns(
  COLUMNS.map((c) =>
    helper.accessor((r: TxRow) => {
      const v = c.field === 'balance' ? r.balance : r[c.field]
      return v == null ? '' : v
    }, {
      id: c.field,
      header: c.label,
      sortFn: c.numeric ? 'basic' : 'alphanumeric',
      filterFn: 'includesString',
    }),
  ),
)

type Active = { rowId: string; field: Field }

export function GridA({ store }: { store: RegisterStore }) {
  const [sorting, setSorting] = useState<SortingState>([])
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([])
  const [active, setActive] = useState<Active | null>(null)
  const [editing, setEditing] = useState<{ value: string } | null>(null)
  const gridRef = useRef<HTMLTableElement>(null)
  // One commit per edit: Tab/Enter unmount the input, and its blur must not save a second time
  const editDone = useRef(false)

  const txRows: TxRow[] = useMemo(
    () => store.displayRows.filter((r) => r.kind === 'tx').map((r) => ({ ...(r as Extract<DisplayRow, { kind: 'tx' }>).tx, balance: (r as Extract<DisplayRow, { kind: 'tx' }>).balance })),
    [store.displayRows],
  )
  const table = useTable({
    features, columns, data: txRows,
    getRowId: (r: TxRow) => r.id,
    state: { sorting, columnFilters },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
  })

  const viewActive = sorting.length > 0 || columnFilters.length > 0
  const { setViewActive } = store
  useEffect(() => setViewActive(viewActive), [viewActive, setViewActive])

  // The visible rows: the table's (sorted/filtered) model, plus blank display rows
  const byId = useMemo(() => new Map(store.displayRows.map((r) => [r.id, r])), [store.displayRows])
  const visible: DisplayRow[] = useMemo(() => {
    const txs = table.getRowModel().rows.map((r) => byId.get(r.id)).filter(Boolean) as DisplayRow[]
    if (viewActive) return txs
    const blanks = store.displayRows.filter((r) => r.kind === 'blank')
    return store.order === 'newest' ? [...blanks, ...txs] : [...txs, ...blanks]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, txRows, sorting, columnFilters, byId, viewActive, store.displayRows, store.order])

  const rowIndex = (id: string) => visible.findIndex((r) => r.id === id)

  // Excel-style row selection: click a row number (or press Shift+Space) to select the whole
  // row. Clicking a cell selects just that cell again.
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null)

  function focusCell(a: Active | null) {
    setActive(a)
    setEditing(null)
    setSelectedRowId(null)
  }

  function selectRow(row: DisplayRow) {
    const first = EDIT_ORDER.find((f) => isEditable(row, f, store.locked)) ?? 'date'
    setActive({ rowId: row.id, field: first })
    setEditing(null)
    setSelectedRowId(row.id)
  }

  // Keep DOM focus on the active cell so the keyboard keeps working after each re-render
  useLayoutEffect(() => {
    if (!active || editing) return
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-cell="${active.rowId}:${active.field}"]`)
    // Only take focus back when it is already in the grid's rows (or nowhere). A filter box, the
    // toolbar or any other control keeps its focus, so typing there stays there.
    const current = document.activeElement
    const focusIsFree = !current || current === document.body || !!current.closest('table.grid tbody')
    if (el && current !== el && focusIsFree) el.focus()
  }, [active, editing, visible])

  // A just-created row replaces the blank it was typed into: move the active cell onto it
  const pendingCreate = useRef<{ id: string; field: Field } | null>(null)
  useEffect(() => {
    const p = pendingCreate.current
    if (p && byId.has(p.id)) {
      pendingCreate.current = null
      setActive({ rowId: p.id, field: p.field })
    }
  }, [byId])

  function rowValues(row: DisplayRow) {
    return row.kind === 'tx' ? { debit: row.tx.debit, credit: row.tx.credit } : { debit: null, credit: null }
  }

  function firstEditable(row: DisplayRow): Field | null {
    return EDIT_ORDER.find((f) => isEditable(row, f, store.locked)) ?? null
  }

  // Tab: next editable field with today's smart skips; past the last field, the next row
  function tabTarget(from: Active, values: { debit: number | null; credit: number | null }): Active | null {
    const row = byId.get(from.rowId)
    if (!row) return null
    let f: Field | null = from.field
    while ((f = nextField(f, values))) {
      if (isEditable(row, f, store.locked)) return { rowId: row.id, field: f }
    }
    const i = rowIndex(row.id)
    for (let j = i + 1; j < visible.length; j++) {
      const first = firstEditable(visible[j])
      if (first) return { rowId: visible[j].id, field: first }
    }
    return null
  }

  function commit(a: Active, raw: string): { values: { debit: number | null; credit: number | null }; createdId?: string } {
    const row = byId.get(a.rowId)
    if (!row) return { values: { debit: null, credit: null } }
    if (row.kind === 'tx') {
      if (a.field === 'status') {
        if (raw === 'void') store.onVoid(row.id)
        else if (raw !== row.tx.status) store.onSave(row.id, { status: raw as DbTransaction['status'] })
        return { values: rowValues(row) }
      }
      const changes = parseField(a.field, raw)
      const before = row.tx[a.field]
      const after = changes[a.field as keyof DbTransaction]
      if ((before ?? null) !== (after ?? null)) store.onSave(row.id, changes)
      return { values: { ...rowValues(row), ...(changes as object) } as { debit: number | null; credit: number | null } }
    }
    // Blank display row: typing a value creates the transaction (nothing is stored until then)
    if (raw.trim() === '') return { values: { debit: null, credit: null } }
    const changes = parseField(a.field, raw)
    const createdId = store.onCreate(changes)
    return { values: { debit: null, credit: null, ...(changes as object) } as { debit: number | null; credit: number | null }, createdId }
  }

  function startEdit(initial?: string) {
    if (!active) return
    const row = byId.get(active.rowId)
    if (!row || !isEditable(row, active.field, store.locked)) return
    const current = row.kind === 'tx' ? row.tx[active.field] : null
    editDone.current = false
    setEditing({ value: initial ?? (current == null ? '' : String(current)) })
  }

  function finishEdit(how: 'enter' | 'tab' | 'blur' | 'escape') {
    if (!active || !editing || editDone.current) return
    editDone.current = true
    if (how === 'escape') { setEditing(null); return }
    const { values, createdId } = commit(active, editing.value)
    setEditing(null)
    const from = createdId ? { rowId: createdId, field: active.field } : active
    if (how === 'tab') {
      if (createdId) {
        const nf = nextField(active.field, values)
        pendingCreate.current = { id: createdId, field: nf ?? active.field }
        return
      }
      const t = tabTarget(from, values)
      if (t) setActive(t)
    } else if (how === 'enter') {
      if (createdId) { pendingCreate.current = { id: createdId, field: active.field }; return }
      moveVertical(1)
    }
  }

  function moveVertical(delta: number) {
    if (!active) return
    setSelectedRowId(null)
    const i = rowIndex(active.rowId)
    const next = visible[Math.min(visible.length - 1, Math.max(0, i + delta))]
    if (next) setActive({ rowId: next.id, field: active.field })
  }

  function moveHorizontal(delta: number) {
    if (!active) return
    setSelectedRowId(null)
    const i = EDIT_ORDER.indexOf(active.field)
    const f = EDIT_ORDER[Math.min(EDIT_ORDER.length - 1, Math.max(0, i + delta))]
    setActive({ rowId: active.rowId, field: f })
  }

  // Where a paste lands: above the target row on screen. Newest first shows register order
  // upside down, so "above" there means "after" in register order.
  function beforeIdFor(targetId: string | null, excludeId: string | null): string | null {
    if (store.order === 'newest' && targetId) {
      const ordered = store.transactions.filter((t) => t.id !== excludeId)
      const k = ordered.findIndex((t) => t.id === targetId)
      return ordered[k + 1]?.id ?? null
    }
    return targetId
  }

  function paste(targetRow: DisplayRow | undefined) {
    if (viewActive || store.locked) return
    const target = targetRow?.kind === 'tx' ? targetRow.id : null
    if (store.cutId) {
      store.moveRow(store.cutId, beforeIdFor(target, store.cutId))
      store.setCutId(null)
    } else if (store.copyId) {
      store.pasteCopy(store.copyId, beforeIdFor(target, null))
    }
  }

  const [menu, setMenu] = useState<{ x: number; y: number; row: DisplayRow } | null>(null)
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [menu])

  function onKeyDown(e: React.KeyboardEvent) {
    // Keys typed in the filter boxes belong to the filters, not to the grid
    if ((e.target as HTMLElement).closest('thead')) return
    if (!active || editing) return
    const row = byId.get(active.rowId)
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 'x') {
      if (row?.kind === 'tx' && !viewActive && !store.locked) { store.setCutId(row.id); setSelectedRowId(row.id); e.preventDefault() }
      return
    }
    if (ctrl && e.key.toLowerCase() === 'c') {
      if (row?.kind === 'tx' && !viewActive && !store.locked) { store.setCopyId(row.id); setSelectedRowId(row.id); e.preventDefault() }
      return
    }
    if (ctrl && e.key.toLowerCase() === 'v') {
      if (store.cutId || store.copyId) { paste(row); setSelectedRowId(null); e.preventDefault() }
      return
    }
    if (e.key === ' ' && e.shiftKey && row) { selectRow(row); e.preventDefault(); return }
    switch (e.key) {
      case 'ArrowDown': moveVertical(1); e.preventDefault(); return
      case 'ArrowUp': moveVertical(-1); e.preventDefault(); return
      case 'ArrowRight': moveHorizontal(1); e.preventDefault(); return
      case 'ArrowLeft': moveHorizontal(-1); e.preventDefault(); return
      case 'Escape': store.setCutId(null); store.setCopyId(null); setSelectedRowId(null); return
      case 'Enter': case 'F2': startEdit(); e.preventDefault(); return
      case 'Tab': {
        if (e.shiftKey) return
        const t = tabTarget(active, row ? rowValues(row) : { debit: null, credit: null })
        if (t) { setActive(t); e.preventDefault() }
        return
      }
    }
    if (e.key.length === 1 && !ctrl && !e.altKey && active.field !== 'status') {
      startEdit(e.key)
      e.preventDefault()
    }
  }

  const filterValue = (id: string) => (columnFilters.find((f) => f.id === id)?.value as string) ?? ''
  function setFilter(id: string, value: string) {
    setColumnFilters((fs) => {
      const rest = fs.filter((f) => f.id !== id)
      return value.trim() ? [...rest, { id, value }] : rest
    })
  }

  const openingRow = (
    <tr className="opening" key="opening" data-row="opening">
      <th scope="row" className="gutter" aria-hidden="true" />
      <td colSpan={6}>Opening Balance</td>
      <td className="num">{formatCurrency(store.register.opening_balance)}</td>
      <td colSpan={3} />
    </tr>
  )

  return (
    <div className="scroll">
      <table className="grid" role="grid" aria-label="Register" ref={gridRef} onKeyDown={onKeyDown}>
        <thead>
          <tr>
            <th className="gutter" aria-label="Row number">#</th>
            {table.getHeaderGroups()[0].headers.map((h) => {
              const dir = h.column.getIsSorted()
              return (
                <th key={h.id} style={{ width: COLUMNS.find((c) => c.field === h.id)?.width }}
                  aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'}>
                  <button type="button" className="sort" onClick={h.column.getToggleSortingHandler()}>
                    {String(h.column.columnDef.header)} {dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : ''}
                  </button>
                </th>
              )
            })}
          </tr>
          <tr className="filters">
            <th className="gutter" />
            {COLUMNS.map((c) => (
              <th key={c.field}>
                <input aria-label={`Filter ${c.label}`} value={filterValue(c.field)} onChange={(e) => setFilter(c.field, e.target.value)} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {store.order === 'oldest' && !viewActive && openingRow}
          {visible.map((row, i) => {
            const isVoid = row.kind === 'tx' && row.tx.status === 'void'
            const clip = row.id === store.cutId ? 'cut' : row.id === store.copyId ? 'copied' : ''
            return (
              <tr key={row.id} data-row={row.id} className={`${isVoid ? 'void' : ''} ${clip} ${row.id === selectedRowId ? 'selected' : ''}`}
                aria-selected={row.id === selectedRowId || undefined}
                aria-label={row.kind === 'blank' ? 'Blank row' : undefined}
                onContextMenu={(e) => {
                  if (store.locked) return
                  e.preventDefault()
                  setMenu({ x: e.clientX, y: e.clientY, row })
                }}>
                <th scope="row" role="rowheader" className="gutter">
                  <button type="button" tabIndex={-1} aria-label={`Select row ${i + 1}`}
                    onMouseDown={(e) => { e.preventDefault(); selectRow(row) }}>{i + 1}</button>
                </th>
                {COLUMNS.map((c) => {
                  if (c.field === 'balance') {
                    const b = row.kind === 'tx' ? row.balance : null
                    return <td key="balance" role="gridcell" data-col="balance" className="num readonly" aria-readonly="true">{b == null ? '' : formatCurrency(b)}</td>
                  }
                  const field = c.field
                  const isActive = active?.rowId === row.id && active.field === field
                  const editable = isEditable(row, field, store.locked)
                  const raw = row.kind === 'tx' ? row.tx[field] : null
                  let text = raw == null ? '' : String(raw)
                  if (field === 'status' && row.kind === 'tx') text = STATUS_LABEL[row.tx.status]
                  if ((field === 'debit' || field === 'credit') && typeof raw === 'number') text = formatCurrency(raw)
                  return (
                    <td key={field} role="gridcell" data-col={field} data-cell={`${row.id}:${field}`}
                      tabIndex={isActive ? 0 : -1}
                      aria-readonly={!editable || undefined}
                      className={`${c.numeric ? 'num' : ''} ${isActive ? 'active' : ''} ${editable ? '' : 'readonly'}`}
                      onMouseDown={() => { if (!isActive) focusCell({ rowId: row.id, field }) }}
                      onDoubleClick={() => startEdit()}>
                      {isActive && editing ? (
                        field === 'status' ? (
                          <select autoFocus aria-label="Status" value={editing.value}
                            onChange={(e) => setEditing({ value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') { e.preventDefault(); finishEdit('enter') }
                              if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); finishEdit('tab') }
                              if (e.key === 'Escape') { e.preventDefault(); finishEdit('escape') }
                              e.stopPropagation()
                            }}
                            onBlur={() => finishEdit('blur')}>
                            <option value="recorded">Recorded</option>
                            <option value="pending">Pending</option>
                            <option value="cleared">Cleared</option>
                            <option value="void">Void</option>
                          </select>
                        ) : (
                          <input autoFocus aria-label={c.label} value={editing.value}
                            onChange={(e) => setEditing({ value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') { e.preventDefault(); finishEdit('enter') }
                              if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); finishEdit('tab') }
                              if (e.key === 'Escape') { e.preventDefault(); finishEdit('escape') }
                              e.stopPropagation()
                            }}
                            onBlur={() => finishEdit('blur')} />
                        )
                      ) : text}
                    </td>
                  )
                })}
              </tr>
            )
          })}
          {store.order === 'newest' && !viewActive && openingRow}
        </tbody>
      </table>
      {menu && (
        <div className="rowmenu" role="menu" aria-label="Row actions" style={{ left: menu.x, top: menu.y }}>
          <button type="button" role="menuitem" disabled={menu.row.kind !== 'tx' || viewActive}
            onClick={() => { store.setCutId(menu.row.id); setSelectedRowId(menu.row.id) }}>Cut row</button>
          <button type="button" role="menuitem" disabled={menu.row.kind !== 'tx' || viewActive}
            onClick={() => { store.setCopyId(menu.row.id); setSelectedRowId(menu.row.id) }}>Copy row</button>
          <button type="button" role="menuitem" disabled={!(store.cutId || store.copyId) || viewActive}
            onClick={() => paste(menu.row)}>Paste above this row</button>
        </div>
      )}
    </div>
  )
}
