import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { computeBalanceSummary, computeRunningBalance } from '@/lib/balance'
import type { DbTransaction } from '@/types'
import { netChangeView } from './netChange'
import { RegisterHeader } from './RegisterHeader'
import { TransactionRow } from './TransactionRow'

// A balance of zero looks like zero: no minus, no red, no gap (#171, SPEC §16). The header and a row
// are drawn to plain HTML, which needs no browser.

const GREEN = { actual: '#4ade80', available: '#86efac', row: '#15803d' }
const RED = { actual: '#f87171', available: '#fca5a5', row: '#b91c1c' }

const debit = (id: string, amount: number, status: DbTransaction['status']): DbTransaction => ({
  id, register_id: 'reg', row_order: 1, check_number: null, date: '2026-12-01', description: id,
  status, debit: amount, credit: null, notes: null, scheduled_date: null, confirmation_number: null,
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
})

const header = (opening: number, entries: DbTransaction[]) =>
  renderToStaticMarkup(
    <RegisterHeader
      balances={computeBalanceSummary(opening, entries)}
      accountNickname="Checking"
      monthLabel="December 2026"
      isLocked={false}
    />,
  )

const lastRow = (opening: number, entries: DbTransaction[]) =>
  renderToStaticMarkup(
    <table>
      <tbody>
        <TransactionRow
          id="row"
          entry={computeRunningBalance(opening, entries)[entries.length - 1]}
          edits={undefined}
          rowNumber={1}
          isLocked={false}
          isSelected={false}
          clip={null}
          isSaving={false}
          accountId="account"
          activeField={null}
          hasFocus={false}
          editing={null}
          message={null}
          notice={null}
          actions={{ type: () => {}, finish: () => true, changeStatus: () => {} }}
        />
      </tbody>
    </table>,
  )

/** The amount drawn in `color`, or null when nothing is */
const drawnIn = (html: string, color: string) => new RegExp(`style="color:${color}">([^<]*)<`).exec(html)?.[1] ?? null

// Exactly zero on paper; the float sum ends at -2.8e-17
const TO_ZERO = [debit('a', 0.1, 'cleared'), debit('b', 0.2, 'cleared')]
// One cent below zero
const TO_MINUS_ONE_CENT = [debit('a', 0.1, 'cleared'), debit('b', 0.21, 'cleared')]

describe('the header', () => {
  it('shows a balance that comes to zero as $0.00, not in red', () => {
    const html = header(0.3, TO_ZERO)
    expect(drawnIn(html, GREEN.actual)).toBe('$0.00')
    expect(drawnIn(html, GREEN.available)).toBe('$0.00')
  })

  it('still shows one cent below zero with its minus, in red', () => {
    const html = header(0.3, TO_MINUS_ONE_CENT)
    expect(drawnIn(html, RED.actual)).toBe('-$0.01')
    expect(drawnIn(html, RED.available)).toBe('-$0.01')
  })

  it('shows no gap when the gap comes to zero, and shows one of a cent', () => {
    // A debit and a credit of the same size are open, so the gap is zero on paper
    const entries = [debit('a', 0.1, 'recorded'), debit('b', 0.2, 'recorded'), { ...debit('c', 0, 'recorded'), debit: null, credit: 0.3 }]
    const { gap } = computeBalanceSummary(0, entries)
    expect(gap).not.toBe(0) // the leftover this is about
    expect(header(0, entries)).toContain('Reconciliation needed')
    expect(header(0, entries)).not.toContain('Gap:')
    expect(header(100, [debit('a', 0.01, 'recorded')])).toContain('Gap: <strong>$0.01</strong>')
  })
})

describe('the running balance of an entry', () => {
  it('shows zero as $0.00, not in red', () => {
    expect(drawnIn(lastRow(0.3, TO_ZERO), GREEN.row)).toBe('$0.00')
  })

  it('still shows one cent below zero with its minus, in red', () => {
    expect(drawnIn(lastRow(0.3, TO_MINUS_ONE_CENT), RED.row)).toBe('-$0.01')
  })
})

describe("the Yearly Summary's Net Change", () => {
  it("doesn't show zero as a loss", () => {
    expect(netChangeView(0.3 - 0.1 - 0.2)).toEqual({ color: 'text-green-700', text: '+$0.00' })
    expect(netChangeView(0)).toEqual({ color: 'text-green-700', text: '+$0.00' })
  })

  it('still shows one cent below zero as a loss, and one cent above as a gain', () => {
    expect(netChangeView(-0.01)).toEqual({ color: 'text-red-700', text: '-$0.01' })
    expect(netChangeView(0.01)).toEqual({ color: 'text-green-700', text: '+$0.01' })
  })
})
