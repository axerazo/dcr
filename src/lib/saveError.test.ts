import { describe, expect, it } from 'vitest'
import { describeSaveError, errorDetail } from './saveError'

describe('describeSaveError (#119)', () => {
  it('names the transaction and says the row kept its last saved values on a failed edit', () => {
    expect(describeSaveError('edit', new Error('boom'), 'Pizza Place')).toBe(
      'Your change to "Pizza Place" wasn\'t saved, so the row still shows the last saved values. Details: boom',
    )
  })

  it('includes the database message for a Supabase-style error object', () => {
    const pgError = {
      code: 'PGRST204',
      message: "Could not find the 'confirmation_number' column of 'transactions' in the schema cache",
    }
    expect(describeSaveError('edit', pgError, 'Pizza Place')).toContain(
      "Details: Could not find the 'confirmation_number' column",
    )
  })

  it('covers a failed add and a failed void', () => {
    expect(describeSaveError('add', new Error('x'), 'Rent')).toBe(
      'The new transaction "Rent" wasn\'t saved. Details: x',
    )
    expect(describeSaveError('void', new Error('x'), 'Rent')).toBe('"Rent" wasn\'t marked void. Details: x')
  })

  it('says the order is unchanged on a failed move (#128)', () => {
    expect(describeSaveError('move', new Error('x'), 'Rent')).toBe(
      '"Rent" wasn\'t moved, so the rows are still in the last saved order. Details: x',
    )
  })

  it('names the month on a failed opening balance (#154)', () => {
    expect(describeSaveError('opening', new Error('x'), 'December')).toBe(
      "December's new opening balance wasn't saved, so the register still shows the last saved one. Details: x",
    )
    expect(describeSaveError('opening', {})).toBe(
      "The new opening balance wasn't saved, so the register still shows the last saved one.",
    )
  })

  it('still gives a message with no description and no error detail', () => {
    expect(describeSaveError('edit', undefined, '  ')).toBe(
      "Your change wasn't saved, so the row still shows the last saved values.",
    )
    expect(describeSaveError('add', {}, null)).toBe("The new transaction wasn't saved.")
  })
})

describe('errorDetail', () => {
  it('reads strings and trims long messages', () => {
    expect(errorDetail('  plain  ')).toBe('plain')
    const long = 'a'.repeat(500)
    const out = errorDetail(new Error(long))
    expect(out.length).toBe(200)
    expect(out.endsWith('…')).toBe(true)
  })

  it('ignores values with no usable message', () => {
    expect(errorDetail(null)).toBe('')
    expect(errorDetail({ message: 42 })).toBe('')
  })
})
