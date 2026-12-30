import { describe, it, expect } from 'vitest'
import {
  AMOUNT_MESSAGE,
  BLANK_VALUES,
  COLUMN_ORDER,
  EDIT_ORDER,
  blankRowCount,
  cellText,
  displayOrder,
  growDisplayRows,
  isBlankAgain,
  isComplete,
  isInMonth,
  missingText,
  otherMonthMessage,
  parseCell,
  startingDate,
  tabField,
  type EditField,
} from './gridModel'

// The register grid's rules (SPEC §11, §16, §17; #127)

const NONE = { debit: null, credit: null }
const WITH_DEBIT = { debit: 25, credit: null }
const WITH_CREDIT = { debit: null, credit: 25 }

function walk(from: EditField, direction: 1 | -1, amounts: typeof NONE | typeof WITH_DEBIT | typeof WITH_CREDIT) {
  const path: EditField[] = [from]
  for (let f = tabField(from, direction, amounts); f; f = tabField(f, direction, amounts)) path.push(f)
  return path
}

describe('tabField (#127)', () => {
  it('visits every cell in SPEC §16’s order when the row has no amount, and stops at the end', () => {
    expect(walk('check_number', 1, NONE)).toEqual([
      'check_number', 'date', 'description', 'debit', 'credit', 'status', 'notes', 'confirmation_number', 'scheduled_date',
    ])
    expect(walk('check_number', 1, NONE)).toEqual([...EDIT_ORDER])
  })

  it('goes from Debit to Status when Debit has a value', () => {
    expect(tabField('description', 1, WITH_DEBIT)).toBe('debit')
    expect(tabField('debit', 1, WITH_DEBIT)).toBe('status')
  })

  it('goes from Description to Status when Credit is filled', () => {
    expect(tabField('description', 1, WITH_CREDIT)).toBe('status')
    expect(tabField('credit', 1, WITH_CREDIT)).toBe('status')
  })

  it.each([['no amount', NONE], ['a debit', WITH_DEBIT], ['a credit', WITH_CREDIT]])(
    'Shift+Tab walks the same cells backwards with %s',
    (_name, amounts) => {
      const forward = walk('check_number', 1, amounts)
      expect(walk('scheduled_date', -1, amounts)).toEqual(forward.reverse())
    },
  )

  it('never stops on Balance', () => {
    expect(tabField('credit', 1, NONE)).toBe('status')
    expect(tabField('status', -1, NONE)).toBe('credit')
    expect(tabField('balance', 1, NONE)).toBe('status')
  })

  it('returns null past either end of the row', () => {
    expect(tabField('scheduled_date', 1, NONE)).toBeNull()
    expect(tabField('check_number', -1, NONE)).toBeNull()
  })
})

describe('screen order', () => {
  // SPEC §6: Debit, Credit and Balance side by side, then Status
  it('shows Status right after Balance', () => {
    expect(COLUMN_ORDER).toEqual([
      'check_number', 'date', 'description', 'debit', 'credit', 'balance', 'status', 'notes', 'confirmation_number', 'scheduled_date',
    ])
  })
})

describe('display rows (#127)', () => {
  it('fills an open month up to 250 rows', () => {
    expect(blankRowCount(250, 0)).toBe(250)
    expect(blankRowCount(250, 30)).toBe(220)
  })

  it('adds 50 blank rows each time', () => {
    const grown = growDisplayRows(250, 30)
    expect(grown).toBe(300)
    expect(blankRowCount(grown, 30)).toBe(270)
    expect(growDisplayRows(grown, 30)).toBe(350)
  })

  it('has no cap: a month past 250 entries shows them all and still grows by 50 blank rows', () => {
    expect(blankRowCount(250, 251)).toBe(0)
    expect(blankRowCount(growDisplayRows(250, 251), 251)).toBe(50)
    expect(displayOrder(Array.from({ length: 251 }, (_, i) => `e${i}`), [], null)).toHaveLength(251)
  })
})

describe('displayOrder (#127)', () => {
  it('lists entries, then blank rows', () => {
    expect(displayOrder(['e1', 'e2'], ['b1', 'b2'], null)).toEqual(['e1', 'e2', 'b1', 'b2'])
  })

  it('keeps the row being typed into where it was, though its date puts it first', () => {
    // b1 was typed in place 3 and became the earliest entry
    expect(displayOrder(['b1', 'e1', 'e2'], ['b2'], { id: 'b1', index: 2 })).toEqual(['e1', 'e2', 'b1', 'b2'])
  })

  it('puts it in its place by date once focus leaves, and the next blank row stays put', () => {
    const rows = displayOrder(['b1', 'e1', 'e2'], ['b2'], null)
    expect(rows).toEqual(['b1', 'e1', 'e2', 'b2'])
    expect(rows.indexOf('b2')).toBe(3)
  })

  it('ignores a held row that is no longer shown', () => {
    expect(displayOrder(['e1'], [], { id: 'b1', index: 1 })).toEqual(['e1'])
  })
})

describe('what a row needs before it is stored (SPEC §17)', () => {
  const full = { ...BLANK_VALUES, date: '2026-12-21', description: 'Groceries', debit: 40 }

  it('needs a date, a description and a debit or credit', () => {
    expect(isComplete(full)).toBe(true)
    expect(isComplete({ ...full, debit: null, credit: 40 })).toBe(true)
    expect(isComplete({ ...full, date: '' })).toBe(false)
    expect(isComplete({ ...full, description: '' })).toBe(false)
    expect(isComplete({ ...full, debit: null })).toBe(false)
  })

  it('says what is missing', () => {
    expect(missingText(full)).toBe('')
    expect(missingText({ ...full, debit: null })).toBe('a debit or credit')
    expect(missingText(BLANK_VALUES)).toBe('a date, a description and a debit or credit')
  })
})

describe('isInMonth (#157)', () => {
  it('takes the first and the last day, and not the days around them', () => {
    const days = ['2026-11-30', '2026-12-01', '2026-12-31', '2027-01-01']
    expect(days.map((d) => isInMonth(d, { month: 12, year: 2026 }))).toEqual([false, true, true, false])
  })

  it('knows a leap day and a one-digit month', () => {
    expect(isInMonth('2028-02-29', { month: 2, year: 2028 })).toBe(true)
    expect(isInMonth('2028-03-01', { month: 2, year: 2028 })).toBe(false)
    expect(isInMonth('2027-11-05', { month: 1, year: 2027 })).toBe(false)
  })

  it('refuses the same month of another year, a half-typed or too long year included', () => {
    for (const d of ['2025-12-05', '2027-12-05', '0002-12-05', '12026-12-05']) {
      expect(isInMonth(d, { month: 12, year: 2026 })).toBe(false)
    }
  })
})

describe('startingDate (#127)', () => {
  it('is today in the month today belongs to', () => {
    expect(startingDate({ month: 12, year: 2026 }, '2026-12-21')).toBe('2026-12-21')
    expect(startingDate({ month: 1, year: 2027 }, '2027-01-05')).toBe('2027-01-05')
  })

  it('is left for the user in any other month', () => {
    expect(startingDate({ month: 10, year: 2026 }, '2026-12-21')).toBe('')
    expect(startingDate({ month: 12, year: 2025 }, '2026-12-21')).toBe('')
  })
})

const DECEMBER = { month: 12, year: 2026 }
const NEW = { isEntry: false, date: '', register: DECEMBER }
const ENTRY = { isEntry: true, date: '2026-12-10', register: DECEMBER }

describe('parseCell (SPEC §17)', () => {
  it('reads an amount exactly as typed, and an emptied cell clears it', () => {
    expect(parseCell('debit', '$1,234.56', NEW)).toEqual({ ok: true, changes: { debit: 1234.56 } })
    expect(parseCell('credit', '.50', ENTRY)).toEqual({ ok: true, changes: { credit: 0.5 } })
    expect(parseCell('debit', '', ENTRY)).toEqual({ ok: true, changes: { debit: null } })
    expect(parseCell('credit', ' ', NEW)).toEqual({ ok: true, changes: { credit: null } })
  })

  it.each([
    'abc', '0', '-5', '0.001',
    '1o0', '10abc', '12.5.0', '1-2', '25,00', '1,23', '12.345', '$1,234.567', // #148
  ])('refuses the amount "%s"', (text) => {
    expect(parseCell('debit', text, NEW)).toEqual({ ok: false, message: AMOUNT_MESSAGE })
    expect(parseCell('credit', text, ENTRY)).toEqual({ ok: false, message: AMOUNT_MESSAGE })
  })

  it('takes only whole check numbers above 0', () => {
    expect(parseCell('check_number', '1042', NEW)).toEqual({ ok: true, changes: { check_number: 1042 } })
    expect(parseCell('check_number', '', NEW)).toEqual({ ok: true, changes: { check_number: null } })
    for (const text of ['0', '-1', '10.5', '12a', '9999999999']) {
      expect(parseCell('check_number', text, NEW).ok).toBe(false)
    }
  })

  it('keeps a date and a description on a stored entry, but lets a blank row be emptied', () => {
    expect(parseCell('description', '  ', ENTRY).ok).toBe(false)
    expect(parseCell('date', '', ENTRY).ok).toBe(false)
    expect(parseCell('description', '', NEW)).toEqual({ ok: true, changes: { description: '' } })
    expect(parseCell('date', '', NEW)).toEqual({ ok: true, changes: { date: '' } })
  })

  it.each([['a new row', NEW], ['an entry', ENTRY]])(
    'takes a Date in the month only, and says why it refuses another, on %s (#157)',
    (_name, row) => {
      for (const date of ['2026-12-01', '2026-12-31']) {
        expect(parseCell('date', date, row)).toEqual({ ok: true, changes: { date } })
      }
      for (const date of ['2026-11-30', '2027-01-01', '2025-12-05', '2027-12-05']) {
        expect(parseCell('date', date, row)).toEqual({ ok: false, message: otherMonthMessage(date, DECEMBER) })
      }
    },
  )

  it('names the date typed and the month to use', () => {
    expect(otherMonthMessage('2027-01-05', DECEMBER)).toBe(
      '01/05/2027 belongs to another month. Enter a date in December 2026.',
    )
  })

  it('leaves an entry already stored outside the month as it is, but takes no other such Date (#157)', () => {
    const stray = { ...ENTRY, date: '2027-01-05' }
    expect(parseCell('date', '2027-01-05', stray)).toEqual({ ok: true, changes: { date: '2027-01-05' } })
    expect(parseCell('date', '2026-12-05', stray).ok).toBe(true)
    expect(parseCell('date', '2027-01-06', stray).ok).toBe(false)
    expect(parseCell('description', 'Gas', stray).ok).toBe(true)
  })

  it('takes a Sched. Date in any month (#157)', () => {
    const changes = { scheduled_date: '2027-01-05' }
    expect(parseCell('scheduled_date', '2027-01-05', NEW)).toEqual({ ok: true, changes })
    expect(parseCell('scheduled_date', '2027-01-05', ENTRY)).toEqual({ ok: true, changes })
  })

  it('stores empty notes, confirmation number and Sched. Date as nothing', () => {
    expect(parseCell('notes', ' ', ENTRY)).toEqual({ ok: true, changes: { notes: null } })
    expect(parseCell('confirmation_number', ' A1 ', ENTRY)).toEqual({ ok: true, changes: { confirmation_number: 'A1' } })
    expect(parseCell('scheduled_date', '', ENTRY)).toEqual({ ok: true, changes: { scheduled_date: null } })
  })
})

describe('cellText', () => {
  it('shows dates as MM/DD/YYYY without shifting the day', () => {
    expect(cellText('date', { ...BLANK_VALUES, date: '2026-12-01' })).toBe('12/01/2026')
    expect(cellText('scheduled_date', BLANK_VALUES)).toBe('')
  })

  it('shows amounts as currency and empty cells as nothing', () => {
    expect(cellText('debit', { ...BLANK_VALUES, debit: 1234.5 })).toBe('$1,234.50')
    expect(cellText('credit', BLANK_VALUES)).toBe('')
    expect(cellText('notes', BLANK_VALUES)).toBe('')
  })
})

describe('isBlankAgain', () => {
  const TODAY = '2026-12-21'

  it("keeps a row whose Date was typed, today's date included", () => {
    expect(isBlankAgain({ ...BLANK_VALUES, date: TODAY }, TODAY, true)).toBe(false)
    expect(isBlankAgain({ ...BLANK_VALUES, date: '2026-12-20' }, TODAY, true)).toBe(false)
  })

  it('is blank with nothing in it, or only the date it started with', () => {
    expect(isBlankAgain(BLANK_VALUES, TODAY, false)).toBe(true)
    expect(isBlankAgain({ ...BLANK_VALUES, date: TODAY }, TODAY, false)).toBe(true)
  })

  it('is not blank with anything else in it', () => {
    expect(isBlankAgain({ ...BLANK_VALUES, date: TODAY, description: 'Gas' }, TODAY, false)).toBe(false)
    expect(isBlankAgain({ ...BLANK_VALUES, date: '2026-12-20' }, TODAY, false)).toBe(false)
  })
})
