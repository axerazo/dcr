import { describe, it, expect } from 'vitest'
import { isSettled, isUnread, outdatedMessage, readFailed, unreadMessage } from './monthRead'

type Read = Parameters<typeof isSettled>[0]
const read = (data: unknown, status: Read['status'], fetchStatus: Read['fetchStatus']): Read => ({
  data,
  status,
  fetchStatus,
})

describe('monthRead (#167)', () => {
  // [what happened, the read, settled, failed, unread]
  it.each<[string, Read, boolean, boolean, boolean]>([
    ['read', read([], 'success', 'idle'), true, false, false],
    ['read, and there is no register', read(null, 'success', 'idle'), true, false, false],
    ['the first read is under way', read(undefined, 'pending', 'fetching'), false, false, false],
    ['not started yet', read(undefined, 'pending', 'idle'), false, false, false],
    ['being read again', read([], 'success', 'fetching'), false, false, false],
    ['the first read failed', read(undefined, 'error', 'idle'), false, true, true],
    ['no connection for the first read', read(undefined, 'pending', 'paused'), false, true, true],
    ['reading it again failed', read([], 'error', 'idle'), false, true, false],
    ['no connection to read it again', read([], 'success', 'paused'), false, true, false],
  ])('%s', (_what, month, settled, failed, unread) => {
    expect(isSettled(month)).toBe(settled)
    expect(readFailed(month)).toBe(failed)
    expect(isUnread(month)).toBe(unread)
  })

  it('says that a month that was never read shows nothing, and that nothing changed', () => {
    expect(unreadMessage('November')).toBe(
      "November couldn't be read, so its entries and balances aren't shown. Nothing was changed. Check your connection, then try again.",
    )
  })

  it('names both months when the month on screen may be old', () => {
    expect(outdatedMessage('November', 'December')).toBe(
      "The latest changes couldn't be read, so November may not be up to date here, and December's opening balance isn't updated. Check your connection, then try again.",
    )
  })
})
