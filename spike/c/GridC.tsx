// Prototype C: AG Grid Community (MIT). Only Community modules are registered; anything in
// the paid Enterprise tier (clipboard, cell ranges, context menu) is left out on purpose.
// readOnlyEdit means the grid never changes data itself: every edit arrives in
// onCellEditRequest and goes to onSave / onVoid / onCreate, as today.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { AgGridReact } from 'ag-grid-react'
import {
  ClientSideRowModelModule, ModuleRegistry, NumberFilterModule, PinnedRowModule, RowDragModule,
  RowStyleModule, SelectEditorModule, TextEditorModule, TextFilterModule, CellStyleModule,
  RowApiModule, ScrollApiModule, themeQuartz,
} from 'ag-grid-community'
import type {
  CellEditRequestEvent, CellKeyDownEvent, ColDef, GridApi, GridReadyEvent, RowDragEndEvent,
  RowClassParams, TabToNextCellParams, CellPosition, EditableCallbackParams,
} from 'ag-grid-community'
import { formatCurrency } from '@/lib/balance'
import type { DbTransaction } from '@/types'
import { COLUMNS, STATUS_LABEL } from '../shared/columns'
import { EDIT_ORDER, isEditable, nextField, parseField, type DisplayRow, type Field, type RegisterStore } from '../shared/registerStore'

ModuleRegistry.registerModules([
  ClientSideRowModelModule, TextEditorModule, SelectEditorModule, TextFilterModule,
  NumberFilterModule, RowDragModule, PinnedRowModule, RowStyleModule, CellStyleModule,
  // Only for the probe's scroll hook (getRowNode, ensureNodeVisible); AG Grid splits its API by module
  RowApiModule, ScrollApiModule,
])

type GridRow = DisplayRow & { opening?: true }

function valueOf(row: GridRow, field: Field | 'balance'): unknown {
  if (row.kind !== 'tx') return null
  return field === 'balance' ? row.balance : row.tx[field]
}

export function GridC({ store }: { store: RegisterStore }) {
  const apiRef = useRef<GridApi<GridRow> | null>(null)
  const { locked, viewActive } = store

  const storeRef = useRef(store)
  storeRef.current = store

  const columnDefs = useMemo<ColDef<GridRow>[]>(() => [
    {
      colId: 'drag', headerName: '', width: 36, sortable: false, filter: false,
      rowDrag: (p) => p.data?.kind === 'tx' && !storeRef.current.locked && !storeRef.current.viewActive,
    },
    ...COLUMNS.map((c): ColDef<GridRow> => ({
      colId: c.field,
      headerName: c.label,
      width: c.width,
      sortable: true,
      filter: c.numeric ? 'agNumberColumnFilter' : 'agTextColumnFilter',
      floatingFilter: true,
      type: c.numeric ? 'rightAligned' : undefined,
      valueGetter: (p) => (p.data ? valueOf(p.data, c.field) : null),
      valueFormatter: (p) => {
        if (p.value == null || p.value === '') return ''
        if (c.field === 'status') return STATUS_LABEL[String(p.value)] ?? String(p.value)
        if (c.numeric && typeof p.value === 'number') return formatCurrency(p.value)
        return String(p.value)
      },
      editable: c.field === 'balance' ? false : (p: EditableCallbackParams<GridRow>) =>
        !!p.data && !p.node.rowPinned && isEditable(p.data, c.field as Field, storeRef.current.locked),
      cellEditor: c.field === 'status' ? 'agSelectCellEditor' : 'agTextCellEditor',
      cellEditorParams: c.field === 'status' ? { values: ['recorded', 'pending', 'cleared', 'void'] } : undefined,
      cellClass: (p) => (p.data && c.field !== 'balance' && isEditable(p.data, c.field as Field, storeRef.current.locked) ? '' : 'readonly'),
    })),
  // Stable on purpose: new column definitions make the grid reapply column state, which
  // dropped an active sort or filter in an earlier run of the probe.
  ], [])

  const onCellEditRequest = useCallback((e: CellEditRequestEvent<GridRow>) => {
    const s = storeRef.current
    const row = e.data
    const field = e.column.getColId() as Field
    const raw = e.newValue == null ? '' : String(e.newValue)
    if (row.kind === 'tx') {
      if (field === 'status') {
        if (raw === 'void') s.onVoid(row.id)
        else if (raw !== row.tx.status) s.onSave(row.id, { status: raw as DbTransaction['status'] })
        return
      }
      const changes = parseField(field, raw)
      if ((row.tx[field] ?? null) !== (changes[field as keyof DbTransaction] ?? null)) s.onSave(row.id, changes)
      return
    }
    if (raw.trim() !== '') {
      s.onCreate(parseField(field, raw))
      // The new entry replaces the blank row's data and the grid redraws that row, which
      // drops keyboard focus. Put focus back on the cell the Tab or Enter moved to.
      setTimeout(() => {
        const f = e.api.getFocusedCell()
        if (f) e.api.setFocusedCell(f.rowIndex, f.column)
      }, 30)
    }
  }, [])

  // Today's smart Tab skips, and past the last field on to the next row's first field
  const tabToNextCell = useCallback((p: TabToNextCellParams<GridRow>): CellPosition | boolean => {
    if (p.backwards) return p.nextCellPosition ?? false
    const api = p.api
    const prev = p.previousCellPosition
    const node = api.getDisplayedRowAtIndex(prev.rowIndex)
    const field = prev.column.getColId() as Field
    if (!node?.data || !EDIT_ORDER.includes(field)) return p.nextCellPosition ?? false
    let row: GridRow = node.data
    // Typing into a blank row creates the entry only after this Tab, so treat a blank row
    // with a value in its editor as the new entry it is about to become
    if (row.kind === 'blank' && p.editing) {
      const typed = api.getCellEditorInstances()[0]?.getValue?.()
      if (typed != null && String(typed).trim() !== '') {
        row = { kind: 'tx', id: row.id, balance: null, tx: { status: 'recorded', debit: null, credit: null } as DbTransaction }
      }
    }
    const values = row.kind === 'tx' ? { debit: row.tx.debit, credit: row.tx.credit } : { debit: null, credit: null }
    // Tab fires before the edit is saved, so read the value still in the editor
    if (p.editing && (field === 'debit' || field === 'credit')) {
      const typed = api.getCellEditorInstances()[0]?.getValue?.() ?? (document.activeElement as HTMLInputElement | null)?.value
      values[field] = typed == null || String(typed).trim() === '' ? null : Number(String(typed).replace(/[$,]/g, ''))
    }
    let f: Field | null = field
    while ((f = nextField(f, values))) {
      if (isEditable(row, f, storeRef.current.locked)) {
        return { rowIndex: prev.rowIndex, column: api.getColumn(f)!, rowPinned: null }
      }
    }
    const count = api.getDisplayedRowCount()
    for (let i = prev.rowIndex + 1; i < count; i++) {
      const r = api.getDisplayedRowAtIndex(i)?.data
      const first = r && EDIT_ORDER.find((x) => isEditable(r, x, storeRef.current.locked))
      if (first) return { rowIndex: i, column: api.getColumn(first)!, rowPinned: null }
    }
    return false
  }, [])

  // Cut and paste a row with Ctrl+X / Ctrl+V (our own handler; the paid clipboard isn't used)
  const onCellKeyDown = useCallback((e: CellKeyDownEvent<GridRow>) => {
    const ev = e.event as KeyboardEvent | undefined
    if (!ev || e.node.rowPinned) return
    const s = storeRef.current
    const ctrl = ev.ctrlKey || ev.metaKey
    const editingNow = e.api.getEditingCells().length > 0
    if (editingNow) return
    if (ctrl && ev.key.toLowerCase() === 'x' && e.data?.kind === 'tx' && !s.viewActive && !s.locked) {
      s.setCutId(e.data.id); ev.preventDefault()
    } else if (ctrl && ev.key.toLowerCase() === 'v' && s.cutId && !s.viewActive && !s.locked) {
      const target = e.data?.kind === 'tx' ? e.data.id : null
      let beforeId: string | null = target
      if (s.order === 'newest' && target) {
        const ordered = s.transactions.filter((t) => t.id !== s.cutId)
        beforeId = ordered[ordered.findIndex((t) => t.id === target) + 1]?.id ?? null
      }
      s.moveRow(s.cutId, beforeId)
      s.setCutId(null)
      ev.preventDefault()
    } else if (ev.key === 'Escape') {
      s.setCutId(null)
    }
  }, [])

  // Drag a row by its handle. The grid only reports where it was dropped; the store moves it.
  const onRowDragEnd = useCallback((e: RowDragEndEvent<GridRow>) => {
    const s = storeRef.current
    const moving = e.node.data
    const over = e.overNode?.data
    if (!moving || moving.kind !== 'tx' || !over || over.id === moving.id) return
    const ordered = s.transactions.filter((t) => t.id !== moving.id)
    const fromIdx = s.transactions.findIndex((t) => t.id === moving.id)
    let beforeId: string | null
    if (over.kind !== 'tx') beforeId = s.order === 'newest' ? ordered[0]?.id ?? null : null
    else {
      const overIdx = s.transactions.findIndex((t) => t.id === over.id)
      const down = (s.order === 'oldest') === (overIdx > fromIdx)
      const k = ordered.findIndex((t) => t.id === over.id)
      beforeId = down ? ordered[k + 1]?.id ?? null : over.id
    }
    s.moveRow(moving.id, beforeId)
  }, [])

  const syncView = useCallback(() => {
    const api = apiRef.current
    if (!api) return
    const sorted = api.getColumnState().some((c) => c.sort)
    storeRef.current.setViewActive(sorted || api.isAnyFilterPresent())
  }, [])

  // Stable callbacks: a new function on every render makes the grid redraw its rows
  const getRowId = useCallback((p: { data: GridRow }) => p.data.id, [])
  const getRowClass = useCallback((p: RowClassParams<GridRow>) => {
    const d = p.data
    if (!d) return ''
    if (d.opening) return 'opening'
    if (d.kind === 'tx' && d.tx.status === 'void') return 'void'
    if (d.id === storeRef.current.cutId) return 'cut'
    return ''
  }, [])

  const onGridReady = useCallback((e: GridReadyEvent<GridRow>) => {
    apiRef.current = e.api
    // Test hook: lets the probe scroll a row into view the way AG Grid's own docs suggest
    ;(window as unknown as { __agGridApi?: GridApi<GridRow> }).__agGridApi = e.api
  }, [])

  useEffect(() => { apiRef.current?.refreshCells({ force: true }) }, [locked, viewActive, store.cutId])

  const opening = useMemo(() => [{ kind: 'tx', id: 'opening', opening: true,
    tx: { description: 'Opening Balance' } as DbTransaction, balance: store.register.opening_balance } as GridRow],
  [store.register.opening_balance])

  return (
    <div style={{ flex: 1, minHeight: 0 }} aria-label="Register">
      <AgGridReact<GridRow>
        theme={themeQuartz}
        rowData={store.displayRows}
        columnDefs={columnDefs}
        getRowId={getRowId}
        readOnlyEdit
        onCellEditRequest={onCellEditRequest}
        stopEditingWhenCellsLoseFocus
        enterNavigatesVertically
        enterNavigatesVerticallyAfterEdit
        tabToNextCell={tabToNextCell}
        onCellKeyDown={onCellKeyDown}
        onRowDragEnd={onRowDragEnd}
        suppressMoveWhenRowDragging
        onSortChanged={syncView}
        onFilterChanged={syncView}
        onGridReady={onGridReady}
        pinnedTopRowData={store.order === 'oldest' && !viewActive ? opening : undefined}
        pinnedBottomRowData={store.order === 'newest' && !viewActive ? opening : undefined}
        getRowClass={getRowClass}
        animateRows={false}
      />
    </div>
  )
}
