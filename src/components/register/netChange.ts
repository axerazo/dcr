import { formatCurrency, shownAmount } from '@/lib/balance'

/**
 * How the Yearly Summary shows a Net Change: a loss in red with its minus, anything else in green
 * with a +. One that rounds to zero is not a loss (#171).
 */
export function netChangeView(amount: number): { color: string; text: string } {
  return shownAmount(amount) < 0
    ? { color: 'text-red-700', text: formatCurrency(amount) }
    : { color: 'text-green-700', text: `+${formatCurrency(amount)}` }
}
