import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { OpenEntriesNote } from './OpenEntriesNote'
import type { OpenEntries } from './openEntries'

// Drawn to plain HTML, which needs no browser (SPEC §16, #177)

const NOVEMBER: OpenEntries = { month: 11, year: 2026, count: 2, moneyIn: 200, moneyOut: 40 }
const DECEMBER: OpenEntries = { month: 12, year: 2026, count: 1, moneyIn: 0, moneyOut: 15 }

const draw = (months: OpenEntries[], shownYear = 2026) =>
  renderToStaticMarkup(<OpenEntriesNote months={months} shownYear={shownYear} onGoTo={() => {}} />)
const words = (html: string) => html.replace(/<\/span>/g, ' ').replace(/<[^>]+>/g, '').trim()

describe('OpenEntriesNote', () => {
  it('draws nothing when no month has open entries', () => {
    expect(draw([])).toBe('')
  })

  it('names the month in a link and says what is open', () => {
    const html = draw([NOVEMBER])
    expect(words(html)).toBe('November still has 2 open entries: $200.00 coming in, $40.00 going out')
    expect(html.match(/<button[^>]*>([^<]*)<\/button>/)?.[1]).toBe('November')
  })

  it('draws two months in one note, with the year in the next year, and no dismiss button', () => {
    const html = draw([NOVEMBER, DECEMBER], 2027)
    expect(words(html)).toBe(
      'November 2026 still has 2 open entries: $200.00 coming in, $40.00 going out ' +
        'December 2026 still has 1 open entry: $15.00 going out',
    )
    expect(html.match(/role="note"/g)).toHaveLength(1)
    expect(html.match(/<button/g)).toHaveLength(2)
  })
})
