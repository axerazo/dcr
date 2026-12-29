import { describe, it, expect } from 'vitest'
import { isSettled, isUnread, notCreatedMessage, notSetUpMessage, outdatedMessage, readFailed, unreadMessage } from './monthRead'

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
    ['there was no register, and reading it again failed', read(null, 'error', 'idle'), false, true, true],
    ['there was no register, and no connection now', read(null, 'success', 'paused'), false, true, true],
  ])('%s', (_what, month, settled, failed, unread) => {
    expect(isSettled(month)).toBe(settled)
    expect(readFailed(month)).toBe(failed)
    expect(isUnread(month)).toBe(unread)
  })

  it('says that a month that was never read isn\'t shown', () => {
    expect(unreadMessage('November')).toBe(
      "November couldn't be read, so its entries and balances aren't shown. Check your connection, then try again.",
    )
  })

  it('says why a new month is not created', () => {
    expect(notCreatedMessage('December')).toBe(
      "December isn't set up yet, and the month before it couldn't be read, so it has no opening balance to start from. Check your connection, then try again.",
    )
  })

  it('says that a new month could not be saved', () => {
    expect(notSetUpMessage('December')).toBe("December couldn't be set up. Check your connection, then try again.")
  })

  it('names both months when the month on screen may be old', () => {
    expect(outdatedMessage('November', 'December')).toBe(
      "The latest changes couldn't be read, so November may not be up to date here, and December's opening balance may not be updated. Check your connection, then try again.",
    )
  })
})
