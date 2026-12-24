// Throwaway: the planted bugs for the CUJ-02 grid specs. Lives only on agent/cuj-02-specs-proof; never merged.
const GRID = 'src/components/register/RegisterGrid.tsx'
const TABLE = 'src/components/register/TransactionTable.tsx'
const CLIP = 'src/components/register/rowClipboard.ts'
const SORT = 'src/components/register/sortView.ts'
const VIEW = 'src/components/register/RegisterView.tsx'
const SAVER = 'src/components/register/rowSaver.ts'
const ORDER = 'src/lib/rowOrder.ts'
const BALANCE = 'src/lib/balance.ts'
const HOOK = 'src/hooks/useTransactions.ts'
const MOVES = 'e2e/02-dates-cut-paste.spec.ts'
const SORTS = 'e2e/02-sort-view.spec.ts'

const m = (line, name, ...edits) => ({ line, name, spec: line[0] === 'S' ? SORTS : MOVES, edits })

export const mutants = [
  m('D1', 'a new entry goes first on its date, not last',
    [SAVER, 'onCreate({ id, row_order: this.takeRowOrder(), ...values })', 'onCreate({ id, row_order: 0, ...values })']),
  m('D1', 'a new entry jumps to its date before you leave its row',
    [GRID, "if (!entry || 'date' in changes) setHeld(", "if (entry && 'date' in changes) setHeld("]),
  m('D1', 'the register ignores dates and lists rows as they were entered',
    [ORDER, 'if (a.date !== b.date) return a.date < b.date ? -1 : 1', '']),
  m('D2', 'a changed Date keeps the old place in the day (first, not last)',
    [ORDER, 'return moved === null ? changes : { ...changes, row_order: moved }', 'void moved\n  return changes']),
  m('C1', 'a cut row lands below the row you paste on',
    [ORDER, 'wanted.splice(wanted.indexOf(targetId), 0, rowId)', 'wanted.splice(wanted.indexOf(targetId) + 1, 0, rowId)']),
  m('C1', 'a move shows on screen but is never saved',
    [HOOK, "    mutationFn: async ({ register_id, changes }: { register_id: string; changes: RowOrderChange[] }) => {\n",
      "    mutationFn: async ({ register_id, changes }: { register_id: string; changes: RowOrderChange[] }) => {\n      queryClient.setQueryData(['transactions', register_id], (rows: DbTransaction[]) => sortRegisterRows(rows.map((r) => ({ ...r, row_order: changes.find((c) => c.id === r.id)?.to ?? r.row_order }))))\n      if (register_id) return\n"],
    [HOOK, "    onSettled: (_data, _error, { register_id }) =>\n      queryClient.invalidateQueries({ queryKey: ['transactions', register_id] }),", '']),
  m('C1', 'pasting in a cell you clicked into does nothing',
    [CLIP, "if (key === 'v') return 'paste'", "if (key === 'v') return document.activeElement?.tagName === 'INPUT' ? null : 'paste'"]),
  m('C2', "running balances aren't worked out again after a move",
    [GRID, '() => new Map(computeRunningBalance(register.opening_balance, transactions).map((t) => [t.id, t])),',
      `() => {
      const seen = ((window as unknown as { seen?: Record<string, Map<string, number | null>> }).seen ??= {})
      const now = computeRunningBalance(register.opening_balance, transactions)
      const old = (seen[now.map((t) => t.id + t.date + t.debit).sort().join()] ??= new Map(now.map((t) => [t.id, t.balance ?? null])))
      return new Map(now.map((t) => [t.id, { ...t, balance: old.get(t.id) ?? null }]))
    },`]),
  m('C2', 'a move takes 1 off Actual Balance',
    [BALANCE, 'const actual_balance = current_balance  // same formula, different UI label',
      "const actual_balance = transactions.some((t, i) => i > 0 && t.date === transactions[i - 1].date && t.date === transactions[i + 1]?.date && t.created_at < transactions[i - 1].created_at) ? current_balance - 1 : current_balance"]),
  m('C2', "next month's opening is the balance of the row last in row_order (the old SPEC wording)",
    [BALANCE, 'return computeCurrentBalance(openingBalance, nonVoid)',
      'const last = nonVoid.reduce((a, b) => (b.row_order > a.row_order ? b : a))\n  return computeRunningBalance(openingBalance, transactions).find((t) => t.id === last.id)!.balance!']),
  m('P1', 'a copy keeps the status of its original',
    [CLIP, '    notes: source.notes,\n', '    notes: source.notes,\n    status: source.status,\n']),
  m('P1', 'a copied row is moved instead of copied',
    [CLIP, "const isCopy = clip.mode === 'copy'", "const isCopy = clip.mode === 'copy' && !source"]),
  m('P1', 'a copy lands below the row you paste on',
    [ORDER, 'wanted.splice(wanted.indexOf(targetId), 0, rowId)', 'wanted.splice(wanted.indexOf(targetId) + (moving ? 0 : 1), 0, rowId)']),
  m('P1', "copying resets the original's status",
    [GRID, "        justPasted.current = true\n", "        justPasted.current = true\n        if (from.mode === 'copy') saver.edit(from.id, { status: 'recorded' })\n"]),
  m('P2', 'a paste on another date is refused without a message',
    [GRID, "else if (result !== 'failed') setMessage({ ...cell, text: result.refused })", '']),
  m('P2', "a paste on another date gives the row that date",
    [GRID, "      const result = await pasteRow(transactions, from, cell.rowId, {",
      "      const to = entries.get(cell.rowId)?.date\n      if (to && to !== entries.get(from.id)?.date) {\n        setMessage({ ...cell, text: 'Rows move only within the same date.' })\n        saver.edit(from.id, { date: to })\n        return\n      }\n      const result = await pasteRow(transactions, from, cell.rowId, {"]),
  m('P3', 'the row stays on the clipboard after a paste',
    [GRID, 'setClip((now) => (now === from ? null : now)) // unless another was cut meanwhile', '']),
  m('S1', 'the header clicks are unhooked (BACKLOG)',
    [TABLE, 'onClick={() => changeSort(nextSort(sort, field))}', 'onClick={() => {}}']),
  m('S1', 'the second click clears the sort',
    [SORT, "return sort.direction === 'ascending' ? { field, direction: 'descending' } : null", 'return null']),
  m('S1', 'the third click leaves the register scrolled',
    [TABLE, '    scrollRef.current!.scrollTop = 0\n', '    if (next) scrollRef.current!.scrollTop = 0\n']),
  m('S2', 'running balances are worked out in sorted order',
    [GRID, 'computeRunningBalance(register.opening_balance, transactions)',
      "computeRunningBalance(register.opening_balance, sort ? [...transactions].sort((a, b) => (sort.direction === 'ascending' ? 1 : -1) * ((a.debit ?? 0) - (b.debit ?? 0))) : transactions)"],
    [GRID, '    [register.opening_balance, transactions],\n', '    [register.opening_balance, transactions, sort],\n']),
  m('S3', 'cut, copy and paste still work while sorted (BACKLOG)',
    [GRID, 'isSorted: !!sort', 'isSorted: false']),
  m('S3', 'a paste while sorted shows the message but still moves the row',
    [GRID, '      setMessage({ ...cell, text: result.refused })\n      return true', "      if (command === 'paste' && clip) void pasteRow(transactions, clip, cell.rowId, { reorder: onReorder, insertCopy: async () => true, takeRowOrder: () => saver.takeRowOrder() })\n      setMessage({ ...cell, text: result.refused })\n      return true"]),
  m('S3', 'a refused cut, copy or paste says nothing',
    [GRID, '      setMessage({ ...cell, text: result.refused })\n      return true', '      return true']),
  m('S3', 'blank rows stay while sorted',
    [SORT, '...blankIds.filter(isStarted)', '...blankIds']),
  m('S3', 'blank rows stay hidden after the sort is cleared',
    [GRID, 'const blankIds = showBlankRows\n', "const w = window as unknown as { sorted?: boolean }\n    if (sort) w.sorted = true\n    const blankIds = showBlankRows && !w.sorted\n"]),
  m('S3', 'cut, copy and paste stay refused after the sort is cleared',
    [GRID, 'isSorted: !!sort', 'isSorted: ((window as unknown as { sorted?: boolean }).sorted ||= !!sort)']),
  m('S4', 'the sort is remembered across a reload',
    [TABLE, 'useState<ColumnSort | null>(null)', "useState<ColumnSort | null>(() => JSON.parse(localStorage.getItem('sort') ?? 'null'))"],
    [TABLE, '    setSort(next)\n', "    setSort(next)\n    localStorage.setItem('sort', JSON.stringify(next))\n"]),
  m('S4', 'the sorted order is saved as the register order',
    [TABLE, '    setSort(next)\n', "    setSort(next)\n    if (next) {\n      const sorted = [...transactions].sort((a, b) => (next.direction === 'ascending' ? 1 : -1) * ((a.debit ?? 0) - (b.debit ?? 0)))\n      sessionStorage.setItem('n', String(Number(sessionStorage.getItem('n') ?? 0) + 1))\n      if (sessionStorage.getItem('n') === '3') void onReorder(sorted.map((t, i) => ({ id: t.id, from: t.row_order, to: transactions[i].row_order })).filter((c) => c.from !== c.to), sorted[0], 'cut', 1)\n    }\n"]),
  m('S5', 'an edited row moves as soon as it is saved',
    [GRID, 'if (sort) setKeptOrder((kept) => kept ?? rowIds)', '']),
  m('S5', 'rows move when you go to another row, still inside the grid',
    [GRID, '    saver.leave(rowId)\n    releaseHeld()', '    saver.leave(rowId)\n    setKeptOrder(null)\n    releaseHeld()'],
    [GRID, 'if (sort) setKeptOrder((kept) => kept ?? rowIds)', 'if (sort && !typed.current) setKeptOrder((kept) => kept ?? rowIds)']),
  m('S5', 'rows never move again after an edit, not even after a click outside',
    [GRID, "    setGridHasFocus(false)\n    setKeptOrder(null)\n", "    setGridHasFocus(false)\n"]),
]
