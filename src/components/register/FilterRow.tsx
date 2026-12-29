// ============================================================
// FilterRow — a filter box under each column header (#151, SPEC §16)
// It only draws the boxes: TransactionTable holds what is typed, and filterView.ts has the rules.
// It sits in the table's head, outside the grid's own keyboard handling (RegisterGrid listens on
// the rows), so what is typed here never reaches a row.
// ============================================================

import type { ColumnFilters } from './filterView'
import { COLUMN_LABEL, COLUMN_ORDER, STATUS_NAME, STATUS_ORDER, type GridField } from './gridModel'

interface FilterRowProps {
  /** What is in each box */
  typed: ColumnFilters
  /** The boxes that filter now */
  active: ColumnFilters | null
  onChange: (next: ColumnFilters) => void
}

export function FilterRow({ typed, active, onChange }: FilterRowProps) {
  function box(field: GridField) {
    const common = {
      'data-filter': field,
      'aria-label': `Filter by ${COLUMN_LABEL[field]}`,
      value: typed[field] ?? '',
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
        onChange({ ...typed, [field]: e.target.value }),
      // Absolute, so a box never changes its column's width
      className: `absolute left-1 top-1 w-[calc(100%-0.5rem)] h-6 px-1 text-xs text-slate-900 placeholder:text-slate-500 border rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-white ${
        active?.[field] !== undefined ? 'bg-blue-100 border-blue-500' : 'bg-white border-slate-400'
      }`,
    }
    if (field === 'status') {
      return (
        <select {...common}>
          <option value="">All</option>
          {STATUS_ORDER.map((status) => (
            <option key={status} value={status}>{STATUS_NAME[status]}</option>
          ))}
        </select>
      )
    }
    const isDate = field === 'date' || field === 'scheduled_date'
    return <input {...common} type="search" autoComplete="off" spellCheck={false} placeholder={isDate ? '22 or 12/22' : undefined} />
  }

  return (
    // Named, or a screen reader would name the row after what is typed in it
    <tr aria-label="Filters" className="bg-slate-700">
      <td className="p-0" />
      {COLUMN_ORDER.map((field) => (
        <td key={field} className="relative h-8 p-0">{box(field)}</td>
      ))}
    </tr>
  )
}
