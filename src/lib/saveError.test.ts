import { describe, expect, it } from 'vitest'
import { describeHardCloseError, describeMonthStepError, describeSaveError, errorDetail } from './saveError'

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

describe('describeMonthStepError (#173)', () => {
  const err = new Error('x')

  it('says what was not done, and that the month is as it was', () => {
    expect(describeMonthStepError('close', 'October', err, { is_locked: false })).toBe(
      "October wasn't closed, because the change couldn't be saved. It is still open. Try again. Details: x",
    )
    expect(describeMonthStepError('unlock', 'October', err, { is_locked: true })).toBe(
      "October wasn't unlocked, because the change couldn't be saved. It is still locked. Try again. Details: x",
    )
    expect(describeMonthStepError('reopen', 'October', err, { is_locked: true })).toBe(
      "October wasn't reopened, because the change couldn't be saved. It is still closed. Try again. Details: x",
    )
    expect(describeMonthStepError('relock', 'October', err, { is_locked: false })).toBe(
      "October wasn't re-locked, because the change couldn't be saved. It is still unlocked. Try again. Details: x",
    )
  })

  it("doesn't say how the month is stored when that couldn't be read, or isn't as it was", () => {
    const lead = "October wasn't closed, because the change couldn't be saved. Check your connection, then try again."
    expect(describeMonthStepError('close', 'October', err, null)).toBe(`${lead} Details: x`)
    expect(describeMonthStepError('close', 'October', {}, { is_locked: true })).toBe(lead)
  })
})

describe('describeHardCloseError (#173)', () => {
  it('says that the month is closed all the same', () => {
    expect(describeHardCloseError('September', new Error('x'))).toBe(
      "September is closed, but it couldn't be marked as fully closed. Open September again to retry. Details: x",
    )
    expect(describeHardCloseError('September', null)).toBe(
      "September is closed, but it couldn't be marked as fully closed. Open September again to retry.",
    )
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
