import { test, expect } from './fixtures/register'
import type { SeededAccount } from './fixtures/seed'
import type { RegisterPage } from './pages/RegisterPage'
import { money } from './support/money'
import type { Page } from '@playwright/test'

test.describe('CUJ-08: Opening-balance mismatch prompt — "Use closing balance" resolves; "Keep" requires a reason', () => {

    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
    // Goal: The SPEC §2 guarantee — nothing changes without user knowledge — for the one case where silent carry is forbidden: after a backfill, the
    // month before the first register.
    //
    // Preconditions: The later month (e.g. March) is the account's first register, with an opening typed in by hand. The earlier month (e.g. February)
    // was then added by backfill, is open, and has cleared rows. Its closing balance differs from March's opening by a known amount. The prompt
    // appears on February.
    //
    // Path A: Choose "Use [Month]'s closing balance" → prompt resolves, opening updates.
    //
    // Path B: Type a reason → choose "Keep [Next Month]'s opening balance" → prompt dismisses, opening intact → go to another month and return.
    //
    // Oracle: TEST_PLAN §4 CUJ-08 L1–L5; each expect that proves a line is tagged with it.
    //
    // Out of scope: Explain the difference (Phase 2), the close prompt in ready_to_close, the closed-before trigger, a next month that's archived,
    // audit rows (§6), whether a reason of only spaces counts, and the body wording of the prompt.
    //
    // Traceability: SPEC §2, §11 carry-forward propagation, §11 "When the Initialize modal appears" (backfill), §11 "Unhappy Path Prompt Suppression
    // Rule" (for L5), and §11 "Close & Archive Flow" (for the button labels).
    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

    // The earlier month: 1500 opening − 200 + 45 − 115.50. The last one is not cleared, or the month would move on to ready_to_close by itself.
    const EARLIER_OPENING = 1500
    const EARLIER_ROWS = [
        { day: '05', description: 'Backfilled Cleared Debit', status: 'cleared', debit: 200 },
        { day: '10', description: 'Backfilled Cleared Credit', status: 'cleared', credit: 45 },
        { day: '15', description: 'Backfilled Recorded Debit', status: 'recorded', debit: 115.5 },
    ] as const
    const CLOSING = 1229.5
    const NEXT_OPENING = 1250       // typed in by hand; not the seeded 1000, so the change shows that it was stored
    const DIFFERENCE = 20.5

    // The seeded current month is the later month. Leaves the app on the earlier one.
    async function openEarlierMonth(page: Page, register: RegisterPage, seed: SeededAccount) {
        const { month, year } = seed                        // 1-based month, from the pinned `now`
        const laterMonth = new Date(year, month - 1, 1)     // local midnight
        const earlierMonth = new Date(year, month - 2, 1)   // rolls Jan → Dec of year-1
        const earlierName = earlierMonth.toLocaleString('en-US', { month: 'long' })
        const laterName = laterMonth.toLocaleString('en-US', { month: 'long' })
        // Prompts that name the month after the one being viewed add the year when that month is January, e.g. "January 2027". Decided by Alex
        // 2026-12-02 (docs/BACKLOG.md).
        const laterLabel = laterMonth.getMonth() === 0 ? `${laterName} ${year}` : laterName

        // The account's first and only register so far: type its opening in by hand
        await register.typeOpeningBalance(NEXT_OPENING)
        await register.openingBalance.filter({ hasText: money(NEXT_OPENING) }).waitFor()

        // Then the backfill. The Initialize form (CUJ-10) stores a typed opening too, so this month's is manual as well.
        const earlierId = await seed.createRegister({ month: earlierMonth.getMonth() + 1, year: earlierMonth.getFullYear(), openingBalance: EARLIER_OPENING, isManualOpening: true })
        const isoDay = (day: string) => `${earlierMonth.getFullYear()}-${String(earlierMonth.getMonth() + 1).padStart(2, '0')}-${day}`
        await seed.insertTransactions(EARLIER_ROWS.map(({ day, ...row }) => ({ date: isoDay(day), ...row })), { registerId: earlierId })
        await page.reload()     // the page was loaded before the earlier month existed

        await register.goToMonth(earlierMonth)
        await register.actualBalance.filter({ hasText: money(CLOSING) }).waitFor()      // precondition: the known closing balance

        return {
            earlierMonth,
            laterMonth,
            useLabel: `Use ${earlierName}'s closing balance — ${money(CLOSING)}`,
            keepLabel: `Keep ${laterLabel}'s opening balance — ${money(NEXT_OPENING)}`,
        }
    }

    // The amounts in the prompt's text: these three and no other, in any order
    const ALL_AMOUNTS = new Set([money(CLOSING), money(NEXT_OPENING), money(DIFFERENCE)])

    test('Path A: "Use" sets next month\'s opening to this month\'s closing balance', async ({ page, register, seed }) => {
        const { laterMonth, useLabel, keepLabel } = await openEarlierMonth(page, register, seed)

        // L1: both amounts, the difference and the two buttons
        await expect(register.mismatchPrompt).toBeVisible()                                     // oracle: CUJ-08 L1
        await expect.poll(async () => new Set(await register.mismatchAmounts())).toEqual(ALL_AMOUNTS) // oracle: CUJ-08 L1
        await expect(register.useClosingButton).toHaveText(useLabel)                            // oracle: CUJ-08 L1
        await expect(register.keepOpeningButton).toHaveText(keepLabel)                          // oracle: CUJ-08 L1

        await register.useClosingButton.click()
        await register.waitForSaves()       // the prompt has to stay away, not only blink

        // L3: the prompt goes away, and next month opens at this month's closing balance
        await expect(register.mismatchPrompt).toBeHidden()                                      // oracle: CUJ-08 L3
        await register.goToMonth(laterMonth)
        await expect(register.openingBalance).toHaveText(money(CLOSING))                        // oracle: CUJ-08 L3

        // Stored, not only shown. A reload opens the current month, which is the later one.
        await register.waitForSaves()
        await page.reload()
        await expect(register.openingBalance).toHaveText(money(CLOSING))                        // oracle: CUJ-08 L3
    })

    test('Path B: "Keep" needs a reason, leaves next month\'s opening alone, and the prompt is back on return', async ({ page, register, seed }) => {
        const { earlierMonth, laterMonth, useLabel, keepLabel } = await openEarlierMonth(page, register, seed)

        // L1: both amounts, the difference and the two buttons
        await expect(register.mismatchPrompt).toBeVisible()                                     // oracle: CUJ-08 L1
        await expect.poll(async () => new Set(await register.mismatchAmounts())).toEqual(ALL_AMOUNTS) // oracle: CUJ-08 L1
        await expect(register.useClosingButton).toHaveText(useLabel)                            // oracle: CUJ-08 L1
        await expect(register.keepOpeningButton).toHaveText(keepLabel)                          // oracle: CUJ-08 L1

        // L2: no reason, no Keep. The prompt also disables its buttons during a save, so wait until only the missing reason can hold Keep back.
        await register.waitForSaves()
        await expect(register.keepOpeningButton).toBeDisabled()                                 // oracle: CUJ-08 L2
        await register.keepReason.fill('The bank statement starts from this amount')
        await expect(register.keepOpeningButton).toBeEnabled()                                  // oracle: CUJ-08 L2

        await register.keepOpeningButton.click()
        await register.waitForSaves()       // the prompt has to stay away, not only blink

        // L4: the prompt goes away, and next month's opening is unchanged
        await expect(register.mismatchPrompt).toBeHidden()                                      // oracle: CUJ-08 L4
        await register.goToMonth(laterMonth)
        await register.waitForSaves()       // "unchanged" holds only once everything is saved and shown
        await expect(register.openingBalance).toHaveText(money(NEXT_OPENING))                   // oracle: CUJ-08 L4

        await register.goToMonth(earlierMonth)

        // L5: the same prompt again
        await expect(register.mismatchPrompt).toBeVisible()                                     // oracle: CUJ-08 L5
        await expect.poll(async () => new Set(await register.mismatchAmounts())).toEqual(ALL_AMOUNTS) // oracle: CUJ-08 L5
        await expect(register.useClosingButton).toHaveText(useLabel)                            // oracle: CUJ-08 L5
        await expect(register.keepOpeningButton).toHaveText(keepLabel)                          // oracle: CUJ-08 L5

        // Still unchanged as stored, not only as shown. A reload opens the current month, which is the later one.
        await register.waitForSaves()
        await page.reload()
        await expect(register.openingBalance).toHaveText(money(NEXT_OPENING))                   // oracle: CUJ-08 L4
    })
})
