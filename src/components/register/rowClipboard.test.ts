import { describe, it, expect, vi } from 'vitest'
import { computeClosingBalance, currencyEq } from '@/lib/balance'
import { sortRegisterRows, type RowOrderChange } from '@/lib/rowOrder'
import type { DbTransaction } from '@/types'
import { valuesOf } from './gridModel'
import {
  OTHER_DATE_MESSAGE,
  VOID_TARGET_MESSAGE,
  commandResult,
  copiedValues,
  copyRefusedMessage,
  liveClip,
  pasteRow,
  rowCommands,
  rowShortcut,
  viewRefusal,
  type RowClip,
} from './rowClipboard'

// Cutting, copying and pasting whole rows (#128, SPEC §16). Where a row lands is tested in
// lib/rowOrder.test.ts.

function row(id: string, date: string, row_order: number, over: Partial<DbTransaction> = {}): DbTransaction {
  return {
    id, register_id: 'reg', row_order, check_number: null, date, description: id,
    status: 'cleared', debit: 10, credit: null, notes: null, scheduled_date: null,
    confirmation_number: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
    ...over,
  }
}

const MONTH = [
  row('rent', '2026-12-01', 1),
  row('gas', '2026-12-12', 2, {
    debit: 40, check_number: 101, notes: 'Shell', confirmation_number: 'C-1',
    scheduled_date: '2026-12-15', status: 'pending',
  }),
  row('lunch', '2026-12-12', 3, { debit: 12 }),
  row('coffee', '2026-12-12', 4, { debit: 3 }),
  row('oops', '2026-12-12', 5, { status: 'void' }),
  row('phone', '2026-12-20', 6),
]

/** A stand-in for the database: `fail` names the save that goes wrong */
function database(fail?: 'reorder' | 'insert', extra: DbTransaction[] = []) {
  let rows = [...MONTH, ...extra]
  let free = 7
  const reorder = vi.fn(async (changes: RowOrderChange[]) => {
    if (fail === 'reorder') return false
    rows = rows.map((r) => ({ ...r, row_order: changes.find((c) => c.id === r.id)?.to ?? r.row_order }))
    return true
  })
  const insertCopy = vi.fn(async (source: DbTransaction, row_order: number) => {
    if (fail === 'insert') return false
    rows = [...rows, { ...source, ...copiedValues(valuesOf(source)), id: 'copy', row_order }]
    return true
  })
  return {
    reorder,
    insertCopy,
    paste: (clip: RowClip, targetId: string) =>
      pasteRow(rows, clip, targetId, { month: 12, year: 2026 }, { reorder, insertCopy, takeRowOrder: () => free++ }),
    order: () => sortRegisterRows(rows).map((r) => r.id),
    rows: () => rows,
  }
}

const START = ['rent', 'gas', 'lunch', 'coffee', 'oops', 'phone']
const cut = (id: string): RowClip => ({ id, mode: 'cut' })
const copy = (id: string): RowClip => ({ id, mode: 'copy' })

describe('pasting a cut row', () => {
  it('moves it above the row it is pasted on, in one save', async () => {
    const db = database()
    expect(await db.paste(cut('coffee'), 'gas')).toBe('done')
    expect(db.order()).toEqual(['rent', 'coffee', 'gas', 'lunch', 'oops', 'phone'])
    expect(db.reorder).toHaveBeenCalledTimes(1)
    // What the audit entry is written from: the row as it was, and its new place
    expect(db.reorder).toHaveBeenCalledWith(expect.any(Array), MONTH[3], 'cut', 2)
    expect(db.insertCopy).not.toHaveBeenCalled()
  })

  it('changes nothing about the rows but their order', async () => {
    const db = database()
    await db.paste(cut('coffee'), 'gas')
    const withoutOrder = (rows: DbTransaction[]) => rows.map(({ row_order: _, ...rest }) => rest)
    expect(withoutOrder(db.rows())).toEqual(withoutOrder(MONTH))
    expect(currencyEq(computeClosingBalance(500, sortRegisterRows(db.rows())), computeClosingBalance(500, MONTH))).toBe(true)
  })

  it('saves nothing when it is pasted where it already is', async () => {
    const db = database()
    expect(await db.paste(cut('gas'), 'lunch')).toBe('done')
    expect(await db.paste(cut('gas'), 'gas')).toBe('done')
    expect(db.reorder).not.toHaveBeenCalled()
  })

  it('leaves the order as it was when the save fails', async () => {
    const db = database('reorder')
    expect(await db.paste(cut('coffee'), 'gas')).toBe('failed')
    expect(db.rows()).toEqual(MONTH)
  })
})

describe('pasting a copied row', () => {
  it('adds a new row above the row it is pasted on', async () => {
    const db = database()
    expect(await db.paste(copy('gas'), 'coffee')).toBe('done')
    expect(db.order()).toEqual(['rent', 'gas', 'lunch', 'copy', 'coffee', 'oops', 'phone'])
  })

  it('can go above the row it was copied from', async () => {
    const db = database()
    await db.paste(copy('gas'), 'gas')
    expect(db.order()).toEqual(['rent', 'copy', 'gas', 'lunch', 'coffee', 'oops', 'phone'])
  })

  it('keeps date, description, amounts and notes, and starts as Recorded with the rest empty', () => {
    expect(copiedValues(valuesOf(MONTH[1]))).toEqual({
      date: '2026-12-12', description: 'gas', debit: 40, credit: null, notes: 'Shell',
      status: 'recorded', check_number: null, confirmation_number: null, scheduled_date: null,
    })
    expect(copiedValues(valuesOf(row('pay', '2026-12-12', 1, { debit: null, credit: 900 })))).toMatchObject({
      debit: null, credit: 900,
    })
  })

  it('stores no copy when making room for it fails', async () => {
    const db = database('reorder')
    expect(await db.paste(copy('gas'), 'coffee')).toBe('failed')
    expect(db.insertCopy).not.toHaveBeenCalled()
    expect(db.rows()).toEqual(MONTH)
  })

  it('leaves the rows in the same order when storing the copy fails', async () => {
    const db = database('insert')
    expect(await db.paste(copy('gas'), 'coffee')).toBe('failed')
    expect(db.order()).toEqual(START)
  })
})

describe('refused pastes', () => {
  it.each([
    ['a cut row, on another date', cut('gas'), 'phone', OTHER_DATE_MESSAGE],
    ['a copied row, on another date', copy('gas'), 'rent', OTHER_DATE_MESSAGE],
    ['on a blank row, which has no date', cut('gas'), 'blank-1', OTHER_DATE_MESSAGE],
    ['on a void row', cut('gas'), 'oops', VOID_TARGET_MESSAGE],
  ])('%s: says why, and leaves the order and every date unchanged', async (_name, clip, target, message) => {
    const db = database()
    expect(await db.paste(clip, target)).toEqual({ refused: message })
    expect(db.reorder).not.toHaveBeenCalled()
    expect(db.insertCopy).not.toHaveBeenCalled()
    expect(db.rows()).toEqual(MONTH)
  })
})

describe('entries stored outside the month before that was refused (#157)', () => {
  const stray = [row('jan-a', '2027-01-05', 7), row('jan-b', '2027-01-05', 8)]

  it('refuses a copy, which would be a new entry, and says why', async () => {
    const db = database(undefined, stray)
    for (const target of ['jan-a', 'jan-b']) {
      expect(await db.paste(copy('jan-a'), target)).toEqual({ refused: copyRefusedMessage('2027-01-05') })
    }
    expect(copyRefusedMessage('2027-01-05')).toBe("The copy isn't added: 01/05/2027 belongs to another month.")
    expect(db.reorder).not.toHaveBeenCalled()
    expect(db.insertCopy).not.toHaveBeenCalled()
  })

  it('still moves one within its date, which changes no date', async () => {
    const db = database(undefined, stray)
    expect(await db.paste(cut('jan-b'), 'jan-a')).toBe('done')
    expect(db.order()).toEqual([...START, 'jan-b', 'jan-a'])
  })
})

describe('what a row offers', () => {
  const offered = (...args: Parameters<typeof rowCommands>) =>
    rowCommands(...args).filter((c) => c.enabled).map((c) => c.command)

  it('an entry: cut and copy, and paste once a row is on the clipboard', () => {
    expect(rowCommands(MONTH[1], false, false).map((c) => c.command)).toEqual(['cut', 'copy', 'paste'])
    expect(offered(MONTH[1], false, false)).toEqual(['cut', 'copy'])
    expect(offered(MONTH[1], true, false)).toEqual(['cut', 'copy', 'paste'])
  })

  it('a void row: no cut or paste', () => {
    expect(rowCommands(MONTH[4], true, false).map((c) => c.command)).toEqual(['copy'])
  })

  it('a locked month: nothing', () => {
    expect(rowCommands(MONTH[1], true, true)).toEqual([])
    expect(rowCommands(null, true, true)).toEqual([])
  })

  it('a blank row: nothing to cut or copy', () => {
    expect(offered(null, false, false)).toEqual([])
    expect(offered(null, true, false)).toEqual(['paste'])
  })
})

describe('liveClip', () => {
  it('keeps a cut or copied row until its row is gone, the month locks, or a cut row is voided', () => {
    expect(liveClip(cut('gas'), MONTH[1], false)).toEqual(cut('gas'))
    expect(liveClip(cut('gas'), undefined, false)).toBeNull()
    expect(liveClip(cut('gas'), MONTH[1], true)).toBeNull()
    expect(liveClip(cut('oops'), MONTH[4], false)).toBeNull()
    expect(liveClip(copy('oops'), MONTH[4], false)).toEqual(copy('oops'))
    expect(liveClip(null, MONTH[1], false)).toBeNull()
  })
})

describe('rowShortcut', () => {
  const press = (key: string, over: Partial<Parameters<typeof rowShortcut>[0]> = {}) =>
    ({ key, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, ...over })
  const cell = { textChanged: false, textMarked: false }

  it('reads Ctrl+X, Ctrl+C and Ctrl+V, Caps Lock and Cmd included, in a cell or one just clicked into', () => {
    expect(['x', 'c', 'v', 'X'].map((k) => rowShortcut(press(k), cell))).toEqual(['cut', 'copy', 'paste', 'cut'])
    expect(rowShortcut(press('v', { ctrlKey: false, metaKey: true }), cell)).toBe('paste')
  })

  it('leaves the keys to the text once it has been changed', () => {
    for (const k of ['x', 'c', 'v']) expect(rowShortcut(press(k), { ...cell, textChanged: true })).toBeNull()
  })

  it('cuts and copies marked text as text, but still pastes the row', () => {
    const marked = { ...cell, textMarked: true }
    expect(['x', 'c', 'v'].map((k) => rowShortcut(press(k), marked))).toEqual([null, null, 'paste'])
  })

  it('ignores the plain letters, other keys and other combinations', () => {
    expect(rowShortcut(press('v', { ctrlKey: false }), cell)).toBeNull()
    expect(rowShortcut(press('v', { shiftKey: true }), cell)).toBeNull()
    expect(rowShortcut(press('v', { altKey: true }), cell)).toBeNull()
    expect(rowShortcut(press('a'), cell)).toBeNull()
  })
})

describe('commandResult: a sort or a filter blocks moves (#129, #151)', () => {
  const [entry, voided] = [MONTH[1], MONTH[4]]
  const cut: RowClip = { id: 'gas', mode: 'cut' }
  const views = [[true, false], [false, true], [true, true]] as const // [sorted, filtered]

  it.each(views)('refuses cut, copy and paste while sorted: %s, filtered: %s', (isSorted, isFiltered) => {
    const refusal = viewRefusal(isSorted, isFiltered)
    expect(refusal).toMatch(/^Rows can't be cut, copied or pasted while /)
    for (const command of ['cut', 'copy', 'paste'] as const) {
      expect(commandResult(command, entry, cut, { isLocked: false, refusal })).toEqual({ refused: refusal })
    }
  })

  it('runs them in the plain register', () => {
    expect(viewRefusal(false, false)).toBeNull()
    for (const command of ['cut', 'copy', 'paste'] as const) {
      expect(commandResult(command, entry, cut, { isLocked: false, refusal: null })).toBe('run')
    }
  })

  it('says what to clear', () => {
    expect(viewRefusal(true, false)).toContain('while a sort is on. Clear the sort first.')
    expect(viewRefusal(false, true)).toContain('while a filter is on. Clear the filters first.')
    expect(viewRefusal(true, true)).toContain('while a sort and a filter are on. Clear both first.')
  })

  it('leaves the keys to the browser when there is nothing to cut, copy or paste, in any view', () => {
    for (const refusal of [null, viewRefusal(true, true)]) {
      expect(commandResult('paste', entry, null, { isLocked: false, refusal })).toBe('none') // pastes text
      expect(commandResult('cut', null, cut, { isLocked: false, refusal })).toBe('none')
      expect(commandResult('cut', voided, null, { isLocked: false, refusal })).toBe('none')
      expect(commandResult('copy', entry, null, { isLocked: true, refusal })).toBe('none')
    }
  })
})
