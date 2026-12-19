// Fabricated register for the #65 spike. Every payee and amount is made up (Hard rule 3).
import type { DbRegister, DbTransaction } from '@/types'

export const REGISTER: DbRegister = {
  id: 'reg-spike',
  account_id: 'acct-spike',
  month: 12,
  year: 2026,
  opening_balance: 1500,
  current_bank_bal: null,
  available_bank_bal: null,
  is_locked: false,
  is_manual_opening: false,
  month_status: 'open',
  last_closed_type: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
}

const PAYEES = [
  'Corner Grocery', 'City Water', 'Payroll Deposit', 'Gas Station', 'Pharmacy',
  'Streaming Service', 'Hardware Store', 'Coffee Shop', 'Electric Co', 'Book Shop',
  'Transfer from Savings', 'Bakery', 'Phone Bill', 'Car Wash', 'Pet Supplies',
]

// Deterministic pseudo-random so every run sees the same rows
function seeded(seed: number) {
  let s = seed
  return () => {
    s = (s * 9301 + 49297) % 233280
    return s / 233280
  }
}

export function makeTransactions(count: number): DbTransaction[] {
  const rand = seeded(65)
  const rows: DbTransaction[] = []
  for (let i = 0; i < count; i++) {
    const day = Math.min(28, 1 + Math.floor((i / count) * 28))
    const payee = PAYEES[Math.floor(rand() * PAYEES.length)]
    const isCredit = payee.startsWith('Payroll') || payee.startsWith('Transfer')
    const amount = Math.round((5 + rand() * (isCredit ? 1200 : 180)) * 100) / 100
    const status = rand() < 0.6 ? 'cleared' : rand() < 0.5 ? 'pending' : 'recorded'
    rows.push({
      id: `tx-${i + 1}`,
      register_id: REGISTER.id,
      row_order: i + 1,
      check_number: rand() < 0.1 ? 1000 + i : null,
      date: `2026-12-${String(day).padStart(2, '0')}`,
      description: payee,
      status: i === 7 ? 'void' : status,
      debit: isCredit ? null : amount,
      credit: isCredit ? amount : null,
      notes: null,
      scheduled_date: null,
      confirmation_number: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    })
  }
  return rows
}
