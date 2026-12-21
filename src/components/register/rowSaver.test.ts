import { describe, it, expect, vi } from 'vitest'
import type { DbTransaction } from '@/types'
import { RowSaver, type NewEntry } from './rowSaver'

// What reaches onCreate and onSave, and when (#127). The fake database below answers only when
// told to, so each test can type while a save is on its way.

function setup(stored: DbTransaction[] = []) {
  let db = [...stored]
  let clock = 0
  const waiting: (() => void)[] = []
  const answer = (run: () => DbTransaction, fail: () => boolean) =>
    new Promise<DbTransaction | null>((resolve) => {
      waiting.push(() => resolve(fail() ? null : run()))
    })
  let failNext = false
  const fail = () => {
    const f = failNext
    failNext = false
    return f
  }
  const stamp = () => new Date(Date.UTC(2026, 11, 21, 0, 0, ++clock)).toISOString()

  const onCreate = vi.fn((e: NewEntry) =>
    answer(() => {
      const row: DbTransaction = { register_id: 'reg', created_at: stamp(), updated_at: stamp(), ...e }
      db = [...db, row]
      return row
    }, fail),
  )
  const onSave = vi.fn((id: string, changes: Partial<DbTransaction>) =>
    answer(() => {
      db = db.map((r) => (r.id === id ? { ...r, ...changes, updated_at: stamp() } : r))
      return db.find((r) => r.id === id)!
    }, fail),
  )
  const saver = new RowSaver({ onCreate, onSave })
  saver.setEntries(db)
  return {
    saver, onCreate, onSave,
    /** The database answers the oldest save */
    async respond({ failed = false } = {}) {
      failNext = failed
      waiting.shift()!()
      await new Promise((r) => setTimeout(r))
    },
    /** The register loads its rows again */
    reload: () => saver.setEntries(db),
    stored: () => db,
  }
}

function entry(over: Partial<DbTransaction> = {}): DbTransaction {
  return {
    id: 'e1', register_id: 'reg', row_order: 1, check_number: null, date: '2026-12-10',
    description: 'Rent', status: 'recorded', debit: 100, credit: null, notes: null,
    scheduled_date: null, confirmation_number: null,
    created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z', ...over,
  }
}

describe('a blank row becoming an entry', () => {
  it('stores nothing until it has a date, a description and an amount', () => {
    const { saver, onCreate } = setup()
    saver.edit('b1', { description: 'Gas', date: '2026-12-21' })
    saver.edit('b1', { notes: 'Shell' })
    expect(onCreate).not.toHaveBeenCalled()
    saver.edit('b1', { debit: 40 })
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(onCreate.mock.calls[0][0]).toMatchObject({
      id: 'b1', row_order: 1, date: '2026-12-21', description: 'Gas', debit: 40, credit: null, notes: 'Shell', status: 'recorded',
    })
  })

  it('holds what is typed while it is being stored, then saves it as an edit', async () => {
    const t = setup()
    t.saver.edit('b1', { description: 'Gas', date: '2026-12-21', debit: 40 })
    t.saver.edit('b1', { notes: 'Shell' })
    expect(t.onSave).not.toHaveBeenCalled()
    await t.respond()
    expect(t.onSave).not.toHaveBeenCalled() // stored, but the register hasn't loaded it yet
    expect(t.saver.valuesOf('b1').notes).toBe('Shell')
    t.reload()
    expect(t.onCreate).toHaveBeenCalledTimes(1)
    expect(t.onSave).toHaveBeenCalledTimes(1)
    expect(t.onSave.mock.calls[0]).toMatchObject(['b1', { notes: 'Shell', description: 'Gas' }])
    await t.respond()
    t.reload()
    expect(t.saver.editsOf('b1')).toBeUndefined()
    expect(t.stored()[0]).toMatchObject({ notes: 'Shell', debit: 40 })
  })

  it('works when the register reloads before the save answers', async () => {
    const t = setup()
    t.saver.edit('b1', { description: 'Gas', date: '2026-12-21', debit: 40 })
    await t.respond()
    t.reload()
    t.reload()
    expect(t.saver.editsOf('b1')).toBeUndefined()
    expect(t.saver.isSaving('b1')).toBe(false)
  })

  it('gives two rows created before a reload different places', () => {
    const { saver, onCreate } = setup([entry({ row_order: 7 })])
    saver.edit('b1', { description: 'Gas', date: '2026-12-21', debit: 40 })
    saver.edit('b2', { description: 'Lunch', date: '2026-12-21', debit: 12 })
    expect(onCreate.mock.calls.map(([e]) => e.row_order)).toEqual([8, 9])
  })

  it('keeps what was typed when the save fails, and tries again on the next one', async () => {
    const t = setup()
    t.saver.edit('b1', { description: 'Gas', date: '2026-12-21', debit: 40 })
    await t.respond({ failed: true })
    expect(t.saver.valuesOf('b1')).toMatchObject({ description: 'Gas', debit: 40 })
    expect(t.saver.isSaving('b1')).toBe(false)
    t.saver.edit('b1', { debit: 40 })
    expect(t.onCreate).toHaveBeenCalledTimes(2)
    expect(t.onCreate.mock.calls[1][0].id).toBe('b1')
  })

  it('takes the amount back if it was cleared while the row was being stored', async () => {
    const t = setup()
    t.saver.edit('b1', { description: 'Gas', date: '2026-12-21', debit: 40 })
    t.saver.edit('b1', { debit: null })
    t.saver.leave('b1')
    await t.respond()
    t.reload()
    expect(t.onSave).not.toHaveBeenCalled()
    expect(t.saver.valuesOf('b1').debit).toBe(40)
  })

  it('can be emptied before it is stored', () => {
    const { saver, onCreate } = setup()
    saver.edit('b1', { description: 'Gas' })
    saver.discard('b1')
    expect(saver.editsOf('b1')).toBeUndefined()
    expect(onCreate).not.toHaveBeenCalled()
  })
})

describe('editing an entry', () => {
  it('saves every field but status, so the status that follows from Sched. Date is worked out as before', () => {
    const { saver, onSave } = setup([entry({ status: 'scheduled', scheduled_date: '2027-01-05' })])
    saver.edit('e1', { description: 'Rent Dec' })
    expect(onSave).toHaveBeenCalledWith('e1', {
      check_number: null, date: '2026-12-10', description: 'Rent Dec', debit: 100, credit: null,
      notes: null, confirmation_number: null, scheduled_date: '2027-01-05',
    })
  })

  it('saves a status change on its own', () => {
    const { saver, onSave } = setup([entry()])
    saver.edit('e1', { status: 'cleared' })
    expect(onSave).toHaveBeenCalledWith('e1', { status: 'cleared' })
  })

  it('sends one save at a time, each built on the one before', async () => {
    const t = setup([entry()])
    t.saver.edit('e1', { description: 'Rent Dec' })
    t.saver.edit('e1', { notes: 'paid late' })
    t.saver.edit('e1', { status: 'cleared' })
    expect(t.onSave).toHaveBeenCalledTimes(1)
    await t.respond()
    t.reload()
    expect(t.onSave).toHaveBeenCalledTimes(2)
    expect(t.onSave.mock.calls[1][1]).toMatchObject({ description: 'Rent Dec', notes: 'paid late' })
    await t.respond()
    t.reload()
    expect(t.onSave.mock.calls[2]).toEqual(['e1', { status: 'cleared' }])
    await t.respond()
    t.reload()
    expect(t.stored()[0]).toMatchObject({ description: 'Rent Dec', notes: 'paid late', status: 'cleared' })
    expect(t.saver.editsOf('e1')).toBeUndefined()
  })

  it('sends nothing when the value is what is already stored', () => {
    const { saver, onSave } = setup([entry()])
    saver.edit('e1', { description: 'Rent' })
    expect(onSave).not.toHaveBeenCalled()
    expect(saver.editsOf('e1')).toBeUndefined()
  })

  it('goes back to the saved values when the save fails', async () => {
    const t = setup([entry()])
    t.saver.edit('e1', { debit: 999 })
    await t.respond({ failed: true })
    expect(t.saver.valuesOf('e1').debit).toBe(100)
    expect(t.saver.editsOf('e1')).toBeUndefined()
  })

  it('moves an amount from Debit to Credit in one save', () => {
    const { saver, onSave } = setup([entry()])
    saver.edit('e1', { debit: null })
    expect(onSave).not.toHaveBeenCalled()
    saver.edit('e1', { credit: 100 })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][1]).toMatchObject({ debit: null, credit: 100 })
  })

  it('gives the amount back when the row is left without one', () => {
    const { saver, onSave } = setup([entry()])
    saver.edit('e1', { debit: null })
    saver.leave('e1')
    expect(saver.valuesOf('e1').debit).toBe(100)
    expect(onSave).not.toHaveBeenCalled()
  })
})
