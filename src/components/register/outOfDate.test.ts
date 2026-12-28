import { describe, expect, it } from 'vitest'
import { checkFailedMessage, outOfDateMessage } from './outOfDate'

const MONTHS = { month: 'November', nextMonth: 'December' }
const changed = { month: 'November', isLocked: false }

describe('outOfDateMessage (SPEC §11; #162)', () => {
  it('says what was not done, why, and to check before trying again', () => {
    expect(outOfDateMessage('close', MONTHS, changed)).toBe(
      "November wasn't closed, because this window was out of date. November now shows its current entries and balance. Check them before you try again.",
    )
  })

  it('names the re-lock and the two choices about the next opening', () => {
    expect(outOfDateMessage('relock', MONTHS, changed)).toMatch(/^November wasn't re-locked, because /)
    expect(outOfDateMessage('use', MONTHS, changed)).toMatch(/^December's opening balance wasn't changed, because /)
    expect(outOfDateMessage('keep', MONTHS, changed)).toMatch(/^Your choice to keep December's opening balance wasn't saved, because /)
  })

  it("doesn't suggest trying again on a month that is locked by now", () => {
    expect(outOfDateMessage('close', MONTHS, { month: 'November', isLocked: true })).toBe(
      "November wasn't closed, because this window was out of date. November is already locked, and now shows as it was saved.",
    )
  })

  it('names the month that changed when it is the one before or after', () => {
    expect(outOfDateMessage('close', MONTHS, { month: 'December', isLocked: false })).toBe(
      "November wasn't closed, because this window was out of date. December has changed. The page is up to date now, so check the amounts before you try again.",
    )
  })
})

describe('checkFailedMessage (SPEC §11; #162)', () => {
  it('says that nothing was done, with the reason when there is one', () => {
    const lead = "November wasn't closed, because this window couldn't check that November is up to date. Try again."
    expect(checkFailedMessage('close', MONTHS, new Error('Failed to fetch'))).toBe(`${lead} Details: Failed to fetch`)
    expect(checkFailedMessage('close', MONTHS, undefined)).toBe(lead)
  })
})
