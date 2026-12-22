import { describe, it, expect } from 'vitest'
import { findLandingTransactionId, openingScrollTop, shouldPlaceRegister, todayIso } from './landingRow'

const TODAY = '2026-11-15'

// In display order: date ascending, then row_order within a date
type Row = { id: string; date: string; status?: string; scheduled_date?: string | null }

describe('findLandingTransactionId (#61)', () => {
  it('picks the entry dated today', () => {
    const rows: Row[] = [
      { id: 'a', date: '2026-11-01' },
      { id: 'b', date: '2026-11-15' },
      { id: 'c', date: '2026-11-20' },
    ]
    expect(findLandingTransactionId(rows, TODAY)).toBe('b')
  })

  it('picks the latest entry before today when none is dated today', () => {
    const rows: Row[] = [
      { id: 'a', date: '2026-11-01' },
      { id: 'b', date: '2026-11-10' },
      { id: 'c', date: '2026-11-28' },
    ]
    expect(findLandingTransactionId(rows, TODAY)).toBe('b')
  })

  it('on a same-day tie picks the last row of that day (last in display order)', () => {
    const rows: Row[] = [
      { id: 'first', date: '2026-11-12' },
      { id: 'second', date: '2026-11-12' },
      { id: 'future', date: '2026-11-30' },
    ]
    expect(findLandingTransactionId(rows, TODAY)).toBe('second')
  })

  it('ignores status: a void entry can be the landing entry', () => {
    const rows: Row[] = [
      { id: 'a', date: '2026-11-01', status: 'cleared' },
      { id: 'v', date: '2026-11-14', status: 'void' },
    ]
    expect(findLandingTransactionId(rows, TODAY)).toBe('v')
  })

  it('returns the last entry when every entry is in the past (a past month)', () => {
    const rows: Row[] = [
      { id: 'a', date: '2026-10-02' },
      { id: 'b', date: '2026-10-31' },
    ]
    expect(findLandingTransactionId(rows, TODAY)).toBe('b')
  })

  it('returns null when only future-dated entries exist', () => {
    const rows: Row[] = [
      { id: 'a', date: '2026-11-16' },
      { id: 'b', date: '2026-11-30' },
    ]
    expect(findLandingTransactionId(rows, TODAY)).toBeNull()
  })

  it('returns null for an empty month', () => {
    expect(findLandingTransactionId([], TODAY)).toBeNull()
  })

  it('uses Date, not Sched. Date', () => {
    const rows: Row[] = [
      { id: 'past', date: '2026-11-05' },
      { id: 'futureDateSchedPast', date: '2026-11-25', scheduled_date: '2026-11-03' },
    ]
    expect(findLandingTransactionId(rows, TODAY)).toBe('past')
  })
})

describe('openingScrollTop (#146, SPEC §11)', () => {
  // A 500px-high register with an 80px sticky header and 40px rows: row n starts at 80 + 40(n - 1)
  const at = (rowTop: number) => openingScrollTop({ rowTop, rowHeight: 40, headerHeight: 80, visibleHeight: 500 })

  it('opens at the top when the landing row is row 1', () => {
    expect(at(80)).toBe(0)
  })

  it('opens at the top when the landing row is past the middle but fits', () => {
    expect(at(320)).toBe(0) // row 7: opened 50px down before #146
  })

  it('opens at the top when the landing row ends exactly at the bottom edge', () => {
    expect(at(460)).toBe(0)
  })

  it('scrolls when the landing row is cut off by one pixel', () => {
    expect(at(461)).toBe(191)
  })

  it('centers a landing row further down below the sticky header', () => {
    const rowTop = 80 + 40 * 49 // row 50
    const top = at(rowTop)
    expect(top).toBe(1770)
    // As much space above the row (up to the header) as below it
    expect(rowTop - top - 80).toBe(500 - (rowTop - top + 40))
  })
})

describe('shouldPlaceRegister (#61, #146, SPEC §11)', () => {
  const landed = { registerId: 'dec', scrollTop: 0, visibleHeight: 500 }

  it('places a register the first time any is shown', () => {
    expect(shouldPlaceRegister(null, landed, false)).toBe(true)
  })

  it('places another month, whatever was done in the one before', () => {
    expect(shouldPlaceRegister(landed, { ...landed, registerId: 'nov' }, true)).toBe(true)
  })

  it('leaves the view alone when only the data changed', () => {
    expect(shouldPlaceRegister(landed, landed, false)).toBe(false)
  })

  it('places again when a notice changed the height before the user did anything', () => {
    expect(shouldPlaceRegister(landed, { ...landed, visibleHeight: 440 }, false)).toBe(true)
    expect(shouldPlaceRegister(landed, { ...landed, visibleHeight: 560 }, false)).toBe(true)
  })

  it('leaves the view alone once the user has clicked or typed', () => {
    expect(shouldPlaceRegister(landed, { ...landed, visibleHeight: 440 }, true)).toBe(false)
  })

  it('leaves the view alone once the user has scrolled', () => {
    expect(shouldPlaceRegister(landed, { ...landed, scrollTop: 60, visibleHeight: 440 }, false)).toBe(false)
  })
})

describe('todayIso', () => {
  it('formats the local date with zero padding', () => {
    expect(todayIso(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })

  it('stays on the local day just after local midnight (no UTC shift)', () => {
    expect(todayIso(new Date(2026, 10, 15, 0, 1))).toBe('2026-11-15')
  })
})
