import type { Field } from './registerStore'

export interface ColumnMeta { field: Field | 'balance'; label: string; numeric?: boolean; width: number }

// Same order as today's register (SPEC §6, plus Confirmation # from #63)
export const COLUMNS: ColumnMeta[] = [
  { field: 'check_number', label: 'Check #', width: 70 },
  { field: 'date', label: 'Date', width: 110 },
  { field: 'description', label: 'Description', width: 220 },
  { field: 'status', label: 'Status', width: 100 },
  { field: 'debit', label: 'Debit', numeric: true, width: 100 },
  { field: 'credit', label: 'Credit', numeric: true, width: 100 },
  { field: 'balance', label: 'Balance', numeric: true, width: 110 },
  { field: 'notes', label: 'Notes', width: 160 },
  { field: 'confirmation_number', label: 'Confirmation #', width: 130 },
  { field: 'scheduled_date', label: 'Sched. Date', width: 110 },
]

export const STATUS_LABEL: Record<string, string> = {
  recorded: 'Recorded', scheduled: 'Scheduled', in_flight: 'In flight',
  pending: 'Pending', cleared: 'Cleared', void: 'Void',
}
