// ============================================================
// OpenEntriesNote — the line above the register that names what is still open in the two months
// before (SPEC §11, §16; #177). It has no dismiss button: it goes once nothing is open there.
// ============================================================

import { openEntriesText, openMonthName, type MonthOfYear, type OpenEntries } from './openEntries'

interface OpenEntriesNoteProps {
  /** In calendar order; nothing shows when it is empty */
  months: OpenEntries[]
  shownYear: number
  onGoTo: (month: MonthOfYear) => void
}

export function OpenEntriesNote({ months, shownYear, onGoTo }: OpenEntriesNoteProps) {
  if (months.length === 0) return null
  return (
    <div
      role="note"
      aria-label="Open entries in earlier months"
      className="px-4 py-1.5 bg-amber-50 border-b border-amber-200 text-sm text-amber-800 flex flex-wrap gap-x-6"
    >
      {months.map((open) => (
        <span key={`${open.year}-${open.month}`}>
          <button
            type="button"
            onClick={() => onGoTo({ month: open.month, year: open.year })}
            className="font-medium underline hover:text-amber-950"
          >
            {openMonthName(open, shownYear)}
          </button>{' '}
          {openEntriesText(open)}
        </span>
      ))}
    </div>
  )
}
