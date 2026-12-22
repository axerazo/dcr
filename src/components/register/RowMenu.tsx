// ============================================================
// RowMenu — the right-click menu on a register row: Cut row, Copy row, Paste above this row (#128)
// Drawn outside the table (a menu can't live between table rows) and kept inside the window.
// ============================================================

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RowCommand } from './rowClipboard'

const LABEL: Record<RowCommand, string> = {
  cut: 'Cut row',
  copy: 'Copy row',
  paste: 'Paste above this row',
}
const SHORTCUT: Record<RowCommand, string> = { cut: 'Ctrl+X', copy: 'Ctrl+C', paste: 'Ctrl+V' }
const EDGE_PX = 8

interface RowMenuProps {
  /** Where the pointer was, in window pixels */
  x: number
  y: number
  /** Accessible name, e.g. "Row 3" */
  label: string
  commands: { command: RowCommand; enabled: boolean }[]
  onCommand: (command: RowCommand) => void
  onClose: () => void
}

export function RowMenu({ x, y, label, commands, onCommand, onClose }: RowMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ left: x, top: y })

  // Before paint, so the menu never flashes past the window's edge
  useLayoutEffect(() => {
    const menu = menuRef.current!
    setAt({
      left: Math.max(EDGE_PX, Math.min(x, window.innerWidth - menu.offsetWidth - EDGE_PX)),
      top: Math.max(EDGE_PX, Math.min(y, window.innerHeight - menu.offsetHeight - EDGE_PX)),
    })
    menu.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
  }, [x, y])

  useEffect(() => {
    const onOutside = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('mousedown', onOutside, true)
    window.addEventListener('scroll', onOutside, true)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('mousedown', onOutside, true)
      window.removeEventListener('scroll', onOutside, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      onClose()
      return
    }
    const items = [...menuRef.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')]
    const now = items.indexOf(document.activeElement as HTMLElement)
    const next =
      e.key === 'ArrowDown' ? now + 1
      : e.key === 'ArrowUp' ? now - 1
      : e.key === 'Home' ? 0
      : e.key === 'End' ? items.length - 1
      : null
    if (next === null) return
    e.preventDefault()
    items[(next + items.length) % items.length]?.focus()
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      style={at}
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 bg-white shadow-xl rounded-lg border border-slate-200 py-1 min-w-[200px]"
    >
      {commands.map(({ command, enabled }) => (
        <button
          key={command}
          type="button"
          role="menuitem"
          tabIndex={-1}
          disabled={!enabled}
          onClick={() => onCommand(command)}
          className="flex items-center gap-6 px-3 py-2 w-full text-left text-xs text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-2 focus:-outline-offset-2 focus:outline-blue-600 disabled:text-slate-400 disabled:hover:bg-transparent"
        >
          {LABEL[command]}
          <span aria-hidden="true" className={`ml-auto ${enabled ? 'text-slate-500' : ''}`}>
            {SHORTCUT[command]}
          </span>
        </button>
      ))}
    </div>,
    document.body,
  )
}
