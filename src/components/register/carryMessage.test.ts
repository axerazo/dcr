import { describe, it, expect } from 'vitest'
import {
  carryFailedMessage,
  closeCarryFailedMessage,
  closeSuccessMessage,
  relockCarryFailedMessage,
  relockSuccessMessage,
  successDuration,
  SUCCESS_MS,
  SUCCESS_WITH_CHANGES_MS,
  SUCCESS_PER_EXTRA_CHANGE_MS,
} from './carryMessage'

const update = (month: number, after: number) => ({
  registerId: `reg-${month}`,
  month,
  year: 2025,
  before: 0,
  after,
})
const none = { updates: [], stoppedAt: null }

describe('relockSuccessMessage (SPEC §12 step 9; #87)', () => {
  it('no change → no extra text', () => {
    expect(relockSuccessMessage('October', 2025, none)).toBe(
      'Success! October has been re-locked.',
    )
  })

  it('names each updated opening in month order', () => {
    expect(
      relockSuccessMessage('October', 2025, {
        updates: [update(11, 950), update(12, 1234.5)],
        stoppedAt: null,
      }),
    ).toBe(
      "Success! October has been re-locked. November's opening updated to $950.00. December's opening updated to $1,234.50.",
    )
  })

  it('names the year for months in a later year', () => {
    expect(
      relockSuccessMessage('November', 2025, {
        updates: [update(12, 900), { ...update(1, 950), year: 2026 }],
        stoppedAt: null,
      }),
    ).toBe(
      "Success! November has been re-locked. December's opening updated to $900.00. January 2026's opening updated to $950.00.",
    )
  })

  it('says when the cascade stopped at a hand-entered opening', () => {
    expect(
      relockSuccessMessage('October', 2025, {
        updates: [update(11, 950)],
        stoppedAt: { registerId: 'reg-12', month: 12, year: 2025, reason: 'manual' },
      }),
    ).toBe(
      "Success! October has been re-locked. November's opening updated to $950.00. December's opening was entered by hand and was not changed.",
    )
  })
})

describe('successDuration', () => {
  it('short when nothing carried forward', () => {
    expect(successDuration(none)).toBe(SUCCESS_MS)
  })

  it('longer when the message names changes', () => {
    expect(successDuration({ ...none, updates: [update(11, 950)] })).toBe(
      SUCCESS_WITH_CHANGES_MS,
    )
    expect(
      successDuration({ ...none, stoppedAt: { registerId: 'r', month: 11, year: 2025, reason: 'manual' } }),
    ).toBe(SUCCESS_WITH_CHANGES_MS)
  })
  it('a little longer for each change after the second', () => {
    const updates = [update(9, 1), update(10, 2), update(11, 3), update(12, 4)]
    expect(successDuration({ ...none, updates })).toBe(SUCCESS_WITH_CHANGES_MS + 2 * SUCCESS_PER_EXTRA_CHANGE_MS)
  })
})

describe('closeSuccessMessage (SPEC §11; #168)', () => {
  it('names each opening the close updated', () => {
    expect(closeSuccessMessage('October', 2025, { ...none, updates: [update(11, 950), { ...update(1, 900), year: 2026 }] })).toBe(
      "October is closed. November's opening updated to $950.00. January 2026's opening updated to $900.00.",
    )
  })

  it('says why a closed month after a missing one was not changed', () => {
    expect(closeSuccessMessage('October', 2025, { ...none, stoppedAt: { registerId: 'r', month: 12, year: 2025, reason: 'gap' } })).toBe(
      "October is closed. December is closed and the month before it isn't set up, so its opening was not changed.",
    )
  })

  it('says why a reopened month was not changed', () => {
    expect(closeSuccessMessage('October', 2025, { ...none, stoppedAt: { registerId: 'r', month: 12, year: 2025, reason: 'reopened' } })).toBe(
      'October is closed. December was closed before and is open now, so its opening was not changed. Check it there.',
    )
  })
})

describe('when a carry fails (#168)', () => {
  it('after a close: how to do it again depends on how the month closed', () => {
    expect(closeCarryFailedMessage('October', true)).toContain('Unlock and re-lock October to try again.')
    expect(closeCarryFailedMessage('October', false)).toContain('Reopen October and close it again to try again.')
  })

  it('after a re-lock: says that the month is locked all the same (#173)', () => {
    expect(relockCarryFailedMessage('October')).toBe(
      "October has been re-locked, but updating the following months' opening balances failed. Unlock and re-lock October to try again.",
    )
  })

  it('after a change: names the month, and the reason when there is one', () => {
    expect(carryFailedMessage('October', new Error('Failed to fetch'))).toBe(
      "October's closing balance couldn't be carried into the months after it, so their opening balances may not be up to date. Open October again to retry. Details: Failed to fetch",
    )
    expect(carryFailedMessage('October', null)).not.toContain('Details')
  })
})
