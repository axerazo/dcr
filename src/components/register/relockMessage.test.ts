import { describe, it, expect } from 'vitest'
import {
  relockSuccessMessage,
  relockSuccessDuration,
  RELOCK_SUCCESS_MS,
  RELOCK_SUCCESS_WITH_CHANGES_MS,
} from './relockMessage'

const update = (month: number, after: number) => ({
  registerId: `reg-${month}`,
  month,
  year: 2025,
  before: 0,
  after,
})

describe('relockSuccessMessage (SPEC §12 step 9; #87)', () => {
  it('no change → no extra text', () => {
    expect(relockSuccessMessage('October', 2025, { updates: [], stoppedAtManual: null })).toBe(
      'Success! October has been re-locked.',
    )
  })

  it('names each updated opening in month order', () => {
    expect(
      relockSuccessMessage('October', 2025, {
        updates: [update(11, 950), update(12, 1234.5)],
        stoppedAtManual: null,
      }),
    ).toBe(
      "Success! October has been re-locked. November's opening updated to $950.00. December's opening updated to $1,234.50.",
    )
  })

  it('names the year for months in a later year', () => {
    expect(
      relockSuccessMessage('November', 2025, {
        updates: [update(12, 900), { ...update(1, 950), year: 2026 }],
        stoppedAtManual: null,
      }),
    ).toBe(
      "Success! November has been re-locked. December's opening updated to $900.00. January 2026's opening updated to $950.00.",
    )
  })

  it('says when the cascade stopped at a hand-entered opening', () => {
    expect(
      relockSuccessMessage('October', 2025, {
        updates: [update(11, 950)],
        stoppedAtManual: { registerId: 'reg-12', month: 12, year: 2025 },
      }),
    ).toBe(
      "Success! October has been re-locked. November's opening updated to $950.00. December's opening was entered by hand and was not changed.",
    )
  })
})

describe('relockSuccessDuration', () => {
  it('short when nothing carried forward', () => {
    expect(relockSuccessDuration({ updates: [], stoppedAtManual: null })).toBe(RELOCK_SUCCESS_MS)
  })

  it('longer when the message names changes', () => {
    expect(relockSuccessDuration({ updates: [update(11, 950)], stoppedAtManual: null })).toBe(
      RELOCK_SUCCESS_WITH_CHANGES_MS,
    )
    expect(
      relockSuccessDuration({ updates: [], stoppedAtManual: { registerId: 'r', month: 11, year: 2025 } }),
    ).toBe(RELOCK_SUCCESS_WITH_CHANGES_MS)
  })
})
