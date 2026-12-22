import { describe, it, expect, vi } from 'vitest'
import type { DbTransaction } from '@/types'
import { BLANK_VALUES } from './gridModel'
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
  const onSave = vi.fn((before: DbTransaction, changes: Partial<DbTransaction>) =>
    answer(() => {
      db = db.map((r) => (r.id === before.id ? { ...r, ...changes, updated_at: stamp() } : r))
      return db.find((r) => r.id === before.id)!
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

const GAS = { description: 'Gas', date: '2026-12-21', debit: 40 }

describe('a blank row becoming an entry', () => {
  it('stores nothing until it has a date, a description and an amount', () => {
    const { saver, onCreate } = setup()
    saver.edit('b1', { description: 'Gas', date: '2026-12-21' })
    saver.submit('b1')
    saver.leave('b1')
    expect(onCreate).not.toHaveBeenCalled()
    expect(saver.valuesOf('b1').description).toBe('Gas')
  })

  it('goes out as one insert when focus leaves the row, whatever order it was typed in', () => {
    const { saver, onCreate, onSave } = setup()
    saver.edit('b1', { description: 'Gas', date: '2026-12-21', status: 'pending' })
    saver.edit('b1', { debit: 40 })
    saver.edit('b1', { notes: 'Shell' })
    saver.edit('b1', { scheduled_date: '2027-01-05' })
    expect(onCreate).not.toHaveBeenCalled()
    saver.leave('b1')
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(onCreate).toHaveBeenCalledWith({
      id: 'b1', row_order: 1, date: '2026-12-21', description: 'Gas', status: 'pending', debit: 40, credit: null,
      check_number: null, notes: 'Shell', confirmation_number: null, scheduled_date: '2027-01-05',
    })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('is stored by Enter, and what is typed meanwhile goes out as an edit of the stored row', async () => {
    const t = setup()
    t.saver.edit('b1', GAS)
    t.saver.submit('b1')
    t.saver.edit('b1', { notes: 'Shell' })
    expect(t.onSave).not.toHaveBeenCalled()
    await t.respond()
    // Sent without waiting for the register to reload, so leaving the month can't lose it
    expect(t.onSave).toHaveBeenCalledTimes(1)
    expect(t.onSave.mock.calls[0]).toMatchObject([{ id: 'b1', notes: null }, { notes: 'Shell', description: 'Gas' }])
    await t.respond()
    expect(t.stored()[0]).toMatchObject({ notes: 'Shell', debit: 40 })
    // Still shown from here until the register loads it
    expect(t.saver.isSaving('b1')).toBe(true)
    expect(t.saver.editsOf('b1')).toMatchObject({ description: 'Gas', debit: 40, notes: 'Shell' })
    t.reload()
    expect(t.saver.isSaving('b1')).toBe(false)
    expect(t.saver.editsOf('b1')).toBeUndefined()
  })

  it('is done when the register reloads before the save answers', async () => {
    const t = setup()
    t.saver.edit('b1', GAS)
    t.saver.submit('b1')
    const row = entry({ ...GAS, id: 'b1', updated_at: '2030-01-01T00:00:00Z' })
    t.saver.setEntries([row])
    expect(t.saver.isSaving('b1')).toBe(true)
    await t.respond()
    expect(t.saver.isSaving('b1')).toBe(false)
    expect(t.saver.editsOf('b1')).toBeUndefined()
    expect(t.onCreate).toHaveBeenCalledTimes(1)
    expect(t.onSave).not.toHaveBeenCalled()
  })

  it('gives two rows created before a reload different places', () => {
    const { saver, onCreate } = setup([entry({ row_order: 7 })])
    saver.edit('b1', GAS)
    saver.leave('b1')
    saver.edit('b2', { ...GAS, description: 'Lunch' })
    saver.leave('b2')
    expect(onCreate.mock.calls.map(([e]) => e.row_order)).toEqual([8, 9])
  })

  it('keeps what was typed when the save fails, and tries again when submitted again', async () => {
    const t = setup()
    t.saver.edit('b1', GAS)
    t.saver.leave('b1')
    await t.respond({ failed: true })
    expect(t.saver.valuesOf('b1')).toMatchObject({ description: 'Gas', debit: 40 })
    expect(t.saver.isSaving('b1')).toBe(false)
    expect(t.onCreate).toHaveBeenCalledTimes(1)
    t.saver.submit('b1')
    expect(t.onCreate).toHaveBeenCalledTimes(2)
    expect(t.onCreate.mock.calls[1][0].id).toBe('b1')
  })

  it('saves the rest as an edit when a failed insert turns out to be stored', async () => {
    const t = setup()
    t.saver.edit('b1', GAS)
    t.saver.leave('b1')
    await t.respond({ failed: true })
    t.saver.edit('b1', { debit: 45 })
    t.saver.setEntries([entry({ ...GAS, id: 'b1' })])
    expect(t.onSave).toHaveBeenCalledTimes(1)
    expect(t.onSave.mock.calls[0][1]).toMatchObject({ debit: 45 })
  })

  it('takes the amount back if it was cleared while the row was being stored', async () => {
    const t = setup()
    t.saver.edit('b1', GAS)
    t.saver.submit('b1')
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
    saver.leave('b1')
    expect(saver.editsOf('b1')).toBeUndefined()
    expect(onCreate).not.toHaveBeenCalled()
  })
})

describe('editing an entry', () => {
  it('saves every field but status, so the status that follows from Sched. Date is worked out as before', () => {
    const { saver, onSave } = setup([entry({ status: 'scheduled', scheduled_date: '2027-01-05' })])
    saver.edit('e1', { description: 'Rent Dec' })
    expect(onSave.mock.calls[0][1]).toEqual({
      check_number: null, date: '2026-12-10', description: 'Rent Dec', debit: 100, credit: null,
      notes: null, confirmation_number: null, scheduled_date: '2027-01-05',
    })
  })

  it('saves a status change on its own', () => {
    const { saver, onSave } = setup([entry()])
    saver.edit('e1', { status: 'cleared' })
    expect(onSave.mock.calls[0]).toMatchObject([{ id: 'e1' }, { status: 'cleared' }])
    expect(onSave.mock.calls[0][1]).toEqual({ status: 'cleared' })
  })

  it('sends one save at a time, each compared with the row the last one stored', async () => {
    const t = setup([entry()])
    t.saver.edit('e1', { description: 'Rent Dec' })
    t.saver.edit('e1', { notes: 'paid late' })
    t.saver.edit('e1', { status: 'cleared' })
    expect(t.onSave).toHaveBeenCalledTimes(1)
    await t.respond()
    // `before` already has the first change, so the audit log won't record it twice
    expect(t.onSave.mock.calls[1]).toMatchObject([
      { description: 'Rent Dec', notes: null },
      { description: 'Rent Dec', notes: 'paid late' },
    ])
    await t.respond()
    expect(t.onSave.mock.calls[2]).toMatchObject([{ notes: 'paid late', status: 'recorded' }, { status: 'cleared' }])
    await t.respond()
    t.reload()
    expect(t.onSave).toHaveBeenCalledTimes(3)
    expect(t.stored()[0]).toMatchObject({ description: 'Rent Dec', notes: 'paid late', status: 'cleared' })
    expect(t.saver.editsOf('e1')).toBeUndefined()
  })

  it('sends nothing when the value is what is already stored', () => {
    const { saver, onSave } = setup([entry()])
    saver.edit('e1', { description: 'Rent' })
    expect(onSave).not.toHaveBeenCalled()
    expect(saver.editsOf('e1')).toBeUndefined()
  })

  it('goes back to the saved values when the save fails, but still sends what was typed since', async () => {
    const t = setup([entry()])
    t.saver.edit('e1', { debit: 999 })
    t.saver.edit('e1', { notes: 'x' })
    await t.respond({ failed: true })
    expect(t.saver.valuesOf('e1')).toMatchObject({ debit: 100, notes: 'x' })
    expect(t.onSave.mock.calls[1][1]).toMatchObject({ debit: 100, notes: 'x' })
    await t.respond({ failed: true })
    expect(t.saver.editsOf('e1')).toBeUndefined()
    expect(t.onSave).toHaveBeenCalledTimes(2)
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

  it('says it is saving until the register shows the saved row', async () => {
    const t = setup([entry()])
    expect(t.saver.anySaving()).toBe(false)
    t.saver.edit('e1', { notes: 'x' })
    expect(t.saver.anySaving()).toBe(true)
    await t.respond()
    expect(t.saver.anySaving()).toBe(true)
    t.reload()
    expect(t.saver.anySaving()).toBe(false)
  })
})

describe('storing a pasted copy (#128)', () => {
  const COPY = { ...BLANK_VALUES, ...GAS }

  it('goes out at once at the place it is given, and counts as saving until the register shows it', async () => {
    const t = setup([entry()])
    const saved = t.saver.insert('c1', COPY, 7)
    expect(t.onCreate).toHaveBeenCalledWith({ id: 'c1', row_order: 7, ...COPY })
    expect(t.saver.anySaving()).toBe(true)
    await t.respond()
    expect(await saved).toBe(true)
    expect(t.saver.anySaving()).toBe(true) // stored, not on screen yet
    t.reload()
    expect(t.saver.anySaving()).toBe(false)
    expect(t.saver.editsOf('c1')).toBeUndefined()
  })

  it('leaves nothing behind when the save fails', async () => {
    const t = setup([entry()])
    const saved = t.saver.insert('c1', COPY, 7)
    await t.respond({ failed: true })
    expect(await saved).toBe(false)
    expect(t.saver.anySaving()).toBe(false)
    expect(t.saver.editsOf('c1')).toBeUndefined()
  })

  it('never gives a row_order to two rows', () => {
    const t = setup([entry({ row_order: 3 })])
    expect(t.saver.takeRowOrder()).toBe(4)
    t.saver.edit('b1', GAS)
    t.saver.submit('b1')
    expect(t.onCreate).toHaveBeenCalledWith(expect.objectContaining({ row_order: 5 }))
    expect(t.saver.takeRowOrder()).toBe(6)
  })
})
