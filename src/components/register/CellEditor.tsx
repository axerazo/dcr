// ============================================================
// CellEditor — the input inside the one grid cell being edited (#127)
// Keeps the typed text in its own state, so a keystroke redraws this cell, not the register.
// ============================================================

import { useRef, useState } from 'react'
import { AutocompleteInput } from '@/components/ui/AutocompleteInput'
import { useSuggestions } from '@/hooks/useSuggestions'
import type { EditField } from './gridModel'

export type FinishKey = 'enter' | 'escape' | 'tab' | 'shift-tab' | 'blur'

/** What the editor holds. `incomplete`: a date with only some of its parts typed. */
export interface TypedValue {
  text: string
  incomplete: boolean
}

interface CellEditorProps {
  field: EditField
  accountId: string
  /** The text to open with */
  initial: string
  /** Accessible name: column and row */
  label: string
  onType: (value: TypedValue) => void
  /** Returns true when the grid has dealt with the key, so the browser shouldn't */
  onFinish: (how: FinishKey) => boolean
}

const INPUT = 'w-full bg-transparent border-b border-blue-600 outline-hidden'
const DATE = `${INPUT} text-xs`
const AMOUNT = `${INPUT} text-right tabular-nums`

export function CellEditor({ field, accountId, initial, label, onType, onFinish }: CellEditorProps) {
  const [text, setText] = useState(initial)
  const dateRef = useRef<HTMLInputElement>(null)
  const suggestField = field === 'notes' ? 'notes' : 'description'
  const suggests = field === 'description' || field === 'notes'
  const suggestions = useSuggestions(accountId, suggestField, suggests ? text : '')

  function type(value: string) {
    setText(value)
    onType({ text: value, incomplete: dateRef.current?.validity.badInput ?? false })
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return // Enter that ends an IME composition isn't ours
    const how: FinishKey | null =
      e.key === 'Enter' ? 'enter'
      : e.key === 'Escape' ? 'escape'
      : e.key === 'Tab' ? (e.shiftKey ? 'shift-tab' : 'tab')
      : null
    if (!how) return
    // A date with only some parts typed fires no change event, so read it here
    const incomplete = dateRef.current?.validity.badInput ?? false
    // Tab goes on to the date's next part (the browser does that) until the date is whole
    if (incomplete && e.key === 'Tab') return
    onType({ text, incomplete })
    if (onFinish(how)) e.preventDefault()
  }

  function onBlur() {
    // Another window took the focus. The browser gives it back to this input, so keep typing.
    if (!document.hasFocus()) return
    onType({ text, incomplete: dateRef.current?.validity.badInput ?? false })
    onFinish('blur')
  }

  const common = { 'aria-label': label, onKeyDown, onBlur, autoFocus: true, value: text }

  switch (field) {
    case 'date':
      return <input ref={dateRef} type="date" {...common} onChange={(e) => type(e.target.value)} className={DATE} />
    case 'scheduled_date':
      return (
        <div className="flex items-center gap-1">
          <input ref={dateRef} type="date" {...common} onChange={(e) => type(e.target.value)} className={DATE} />
          {text && (
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => {
                e.preventDefault() // keep focus in the date input, so nothing saves yet
                type('')
              }}
              className="text-slate-600 hover:text-red-700 text-base leading-none shrink-0"
              title="Clear scheduled date"
            >
              ×
            </button>
          )}
        </div>
      )
    case 'status':
      // A new row's status: the browser's own dropdown, as in the old Add row. No Void here.
      return (
        <select {...common} onChange={(e) => type(e.target.value)} className={`${INPUT} text-xs text-slate-700`}>
          <option value="recorded">Recorded</option>
          <option value="pending">Pending</option>
          <option value="cleared">Cleared</option>
        </select>
      )
    case 'description':
    case 'notes':
      return (
        <AutocompleteInput
          type="text"
          {...common}
          onChange={(e) => type(e.target.value)}
          suggestions={suggestions}
          onAccept={(value) => {
            type(value)
            onFinish('tab')
          }}
          className={`${INPUT} ${field === 'notes' ? 'text-xs' : ''}`}
          maxLength={field === 'description' ? 255 : undefined}
        />
      )
    default:
      return (
        <input
          type="text"
          {...common}
          onChange={(e) => type(e.target.value)}
          inputMode={field === 'debit' || field === 'credit' ? 'decimal' : undefined}
          maxLength={field === 'check_number' ? 10 : undefined}
          className={
            field === 'check_number' ? `${INPUT} text-center`
            : field === 'confirmation_number' ? `${INPUT} text-xs`
            : AMOUNT
          }
        />
      )
  }
}
