import { describe, expect, it } from 'vitest'
import type { DbRegister } from '@/types'
import { monthEditing, withStoredLock } from './monthLock'

const OPEN = { isLocked: false, isClosing: false, relockWaits: false, isChecking: false }

describe('monthEditing (#155)', () => {
  it('leaves an open month editable, blank rows included', () => {
    expect(monthEditing(OPEN)).toEqual({ isReadOnly: false, showBlankRows: true })
  })

  it('makes a month read-only, without blank rows, from the close or re-lock until it shows as locked', () => {
    const readOnly = { isReadOnly: true, showBlankRows: false }
    expect(monthEditing({ ...OPEN, isClosing: true })).toEqual(readOnly)
    expect(monthEditing({ ...OPEN, isLocked: true, isClosing: true })).toEqual(readOnly)
    expect(monthEditing({ ...OPEN, isLocked: true })).toEqual(readOnly)
  })

  it('takes no typing while a re-lock waits for a save, but keeps the rows in place', () => {
    expect(monthEditing({ ...OPEN, relockWaits: true })).toEqual({ isReadOnly: true, showBlankRows: true })
  })

  it('takes no typing while a click is checked against the stored month, but keeps the rows in place (#162)', () => {
    expect(monthEditing({ ...OPEN, isChecking: true })).toEqual({ isReadOnly: true, showBlankRows: true })
    expect(monthEditing({ ...OPEN, isChecking: true, isClosing: true })).toEqual({ isReadOnly: true, showBlankRows: false })
  })
})

describe('withStoredLock (#155)', () => {
  const register = (over: Partial<DbRegister>) => ({ id: 'nov', is_locked: false, month_status: 'open', ...over }) as DbRegister
  const stored = register({ is_locked: true, month_status: 'soft_closed' })

  it('shows the stored lock while the month still looks open', () => {
    expect(withStoredLock(register({}), stored)).toBe(stored)
  })

  it('keeps a month that already shows as locked, which may be newer', () => {
    const newer = register({ is_locked: true, month_status: 'hard_closed' })
    expect(withStoredLock(newer, stored)).toBe(newer)
  })

  it('adds nothing for a month that is not on screen', () => {
    expect(withStoredLock(undefined, stored)).toBeUndefined()
    expect(withStoredLock(null, stored)).toBeNull()
  })
})
