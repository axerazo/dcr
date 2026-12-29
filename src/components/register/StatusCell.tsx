// ============================================================
// StatusCell — an entry's status icon and its click-to-change menu (SPEC §7, §10)
// Moved out of TransactionRow unchanged for #127, plus keyboard support: the grid owns the
// arrow keys and Tab, so the open menu needs its own.
// ============================================================

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { StatusIcon } from '@/components/ui/StatusIcon'
import type { TransactionStatus } from '@/types'
import { chooseMenuPlacement, type MenuPlacement } from './menuPlacement'

// Matches the menu's mt-1 / mb-1
const STATUS_MENU_GAP_PX = 4

const BASE_STATUS_OPTIONS: { value: TransactionStatus; label: string }[] = [
  { value: 'recorded', label: 'Recorded' },
  { value: 'pending', label: 'Pending' },
  { value: 'cleared', label: 'Cleared' },
  { value: 'void', label: 'Void' },
]

interface StatusCellProps {
  status: TransactionStatus
  /** The Scheduled option appears only when the row has a Sched. Date */
  hasScheduledDate: boolean
  /** Sched. Date is being typed: show the scheduled icon before the save (SPEC §16) */
  previewScheduled: boolean
  /** Locked or void: just the icon */
  readOnly: boolean
  tabStop: boolean
  onOpenChange: (open: boolean) => void
  onChange: (status: TransactionStatus) => void
}

export function StatusCell({
  status,
  hasScheduledDate,
  previewScheduled,
  readOnly,
  tabStop,
  onOpenChange,
  onChange,
}: StatusCellProps) {
  const [open, setOpenState] = useState(false)
  const [placement, setPlacement] = useState<MenuPlacement>('down')
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  function setOpen(next: boolean) {
    setOpenState(next)
    onOpenChange(next)
  }

  // #59: open the status menu upward when it would overflow the bottom of the register's
  // scroll container (that overflow grew the page on the last rows). Runs before paint,
  // so the menu never flashes in the wrong place.
  useLayoutEffect(() => {
    if (!open) return
    const wrapper = wrapperRef.current
    const menu = menuRef.current
    if (!wrapper || !menu) return
    const container = wrapper.closest<HTMLElement>('[data-register-scroll]')
    const containerRect = container?.getBoundingClientRect()
    const headerBottom = container?.querySelector('thead')?.getBoundingClientRect().bottom ?? 0
    const triggerRect = wrapper.getBoundingClientRect()
    setPlacement(chooseMenuPlacement({
      triggerTop: triggerRect.top,
      triggerBottom: triggerRect.bottom,
      menuHeight: menu.offsetHeight,
      containerTop: Math.max(containerRect?.top ?? 0, headerBottom, 0),
      containerBottom: Math.min(containerRect?.bottom ?? window.innerHeight, window.innerHeight),
      gap: STATUS_MENU_GAP_PX,
    }))
  }, [open])

  // Close the menu when clicking outside
  useEffect(() => {
    if (!open) return
    function handleOutsideClick(e: MouseEvent) {
      if (!wrapperRef.current?.contains(e.target as Node)) {
        setOpenState(false)
        onOpenChange(false)
      }
    }
    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [open, onOpenChange])

  const icon = previewScheduled ? 'scheduled' : status

  if (readOnly) {
    return (
      <span className="inline-flex items-center justify-center w-8 h-8 align-middle">
        <StatusIcon status={icon} className="w-5 h-5" />
      </span>
    )
  }

  const options = hasScheduledDate
    ? [
        BASE_STATUS_OPTIONS[0],
        { value: 'scheduled' as TransactionStatus, label: 'Scheduled' },
        ...BASE_STATUS_OPTIONS.slice(1),
      ]
    : BASE_STATUS_OPTIONS

  // While the menu is open: arrows move between options, Escape closes. Enter and Space press
  // the focused button as usual. Tab closes the menu and lets the grid move on.
  function handleKeyDown(e: React.KeyboardEvent) {
    if (!open) return
    if (e.key === 'Tab') {
      setOpen(false)
      return
    }
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const items = [...(menuRef.current?.querySelectorAll('button') ?? [])]
      const at = items.indexOf(document.activeElement as HTMLButtonElement)
      const step = e.key === 'ArrowDown' ? 1 : -1
      items[at < 0 && step < 0 ? items.length - 1 : (at + step + items.length) % items.length]?.focus()
    }
  }

  return (
    <div ref={wrapperRef} className="relative inline-block align-middle" onKeyDown={handleKeyDown}>
      {/* Clickable trigger — always present, even for 'recorded' (no icon) */}
      <button
        ref={triggerRef}
        type="button"
        data-cell-focus
        tabIndex={tabStop ? 0 : -1}
        onClick={() => setOpen(!open)}
        className={`
          flex items-center justify-center w-8 h-8 rounded transition-colors outline-hidden
          ${open ? 'bg-slate-200' : 'hover:bg-slate-100'}
          ${status === 'recorded' ? 'border border-dashed border-slate-300' : ''}
        `}
        title={`Status: ${status} — click to change`}
      >
        {icon === 'recorded' ? (
          <span className="text-slate-300 text-xs leading-none">○</span>
        ) : (
          <StatusIcon status={icon} className="w-5 h-5" />
        )}
      </button>

      {/* Dropdown menu — click-triggered, stays open until selection or outside click */}
      {open && (
        <div
          ref={menuRef}
          data-placement={placement}
          className={`absolute left-1/2 -translate-x-1/2 ${
            placement === 'up' ? 'bottom-full mb-1' : 'top-full mt-1'
          } z-50 bg-white shadow-xl rounded-lg border border-slate-200 py-1 min-w-[140px]`}
        >
          {options.map((opt) => (
            <button
              key={opt.value}
              type="button"
              tabIndex={-1}
              className={`
                flex items-center gap-2 px-3 py-2 w-full text-left text-xs transition-colors
                hover:bg-slate-50 active:bg-slate-100
                ${status === opt.value ? 'bg-blue-50 text-blue-700 font-medium' : 'text-slate-700'}
              `}
              onClick={() => {
                setOpen(false)
                triggerRef.current?.focus()
                onChange(opt.value)
              }}
            >
              <StatusIcon status={opt.value} className="w-4 h-4 shrink-0" />
              {opt.label}
              {status === opt.value && <span className="ml-auto text-blue-500">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
