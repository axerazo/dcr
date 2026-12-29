import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { computeBalanceSummary, computeRunningBalance } from '@/lib/balance'
import type { DbTransaction } from '@/types'
import { RegisterHeader } from './RegisterHeader'
import { TransactionRow } from './TransactionRow'
import { YearlySummary } from './YearlySummary'

vi.mock('@/lib/supabase', () => ({ supabase: {} })) // the summary's figures are handed to it below

// A balance of zero looks like zero: no minus, no red, no gap (#171, SPEC §16). The components are
// drawn to plain HTML, which needs no browser.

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

describe('the Yearly Summary', () => {
  /** The Net Change cells, the month's and the year's, in a year with only this month */
  function netChanges(net_change: number): string[] {
    const client = new QueryClient()
    const month = { month: 12, opening_balance: 0.3, total_credits: 0, total_debits: 0.3, net_change, closing_balance: 0 }
    client.setQueryData(['yearly-summary', 'account', 2026], [month])
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <YearlySummary accountId="account" year={2026} />
      </QueryClientProvider>,
    )
    return [...html.matchAll(/<td class="[^"]*text-(green|red)-700">([^<]*)</g)]
      .map(([, color, text]) => `${color} ${text}`)
      .filter((_, i) => i % 3 === 2) // after Credits and Debits
  }

  it("doesn't show a net change of zero as a loss, for the month or the year", () => {
    expect(netChanges(0.3 - 0.1 - 0.2)).toEqual(['green +$0.00', 'green +$0.00'])
  })

  it('still shows one cent below zero as a loss', () => {
    expect(netChanges(-0.01)).toEqual(['red -$0.01', 'red -$0.01'])
  })
})
