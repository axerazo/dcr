import { test, expect } from './fixtures/register'
import { money } from './support/money'

test.describe('CUJ-06: Close & Archive — ready-to-close prompt, soft close, lock banner, prior-month hard-close cascade', () => {

    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
    // Goal: User closes a fully reconciled month; the register locks and the lifecycle cascades.
    //
    // Preconditions: Register with all transactions cleared (ready_to_close); next-month register exists. The previous month is soft closed.
    //
    // Path: Accept the close prompt → Close & Archive → click an entry's cell and type → go to next month → go back to the previous month.
    //
    // Oracle: TEST_PLAN §4 CUJ-06 L1–L5, with L3 proved by "Read-only month" R1–R4; each expect that proves a line is tagged with it.
    //
    // Traceability: SPEC §11–§12 close flow.
    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

    test('Reconciliation - Close & Archive Monthly Register', async ({ page, register, seed }) => {
        const startingBalance = seed.openingBalance
        const { month, year } = seed                        // 1-based month, from the pinned `now`
        const priorMonth = new Date(year, month - 2, 1)
        const thisMonth = new Date(year, month - 1, 1)      // local midnight
        const followingMonth = new Date(year, month, 1)     // rolls Dec → Jan of year+1
        const monthName = thisMonth.toLocaleString('en-US', { month: 'long' })
        const previousMonthName = priorMonth.toLocaleString('en-US', { month: 'long' })
        const nextMonthName = followingMonth.toLocaleString('en-US', { month: 'long' })
        // Banners that name the month after the one being viewed add the year when that month is January
        // (the year boundary), e.g. "January 2027". Decided by Alex 2026-12-02 (docs/BACKLOG.md).
        const withYearIfJanuary = (d: Date, name: string) => (d.getMonth() === 0 ? `${name} ${d.getFullYear()}` : name)
        const nextMonthLabel = withYearIfJanuary(followingMonth, nextMonthName)   // seen from this month

        await seed.createRegister({ month: priorMonth.getMonth() + 1, year: priorMonth.getFullYear(), openingBalance: startingBalance, monthStatus: 'soft_closed', isLocked: true })
        await seed.createRegister({ month: followingMonth.getMonth() + 1, year: followingMonth.getFullYear(), openingBalance: startingBalance })
        await page.reload()

        await register.goToMonth(priorMonth)

        await expect(register.openingBalance).toHaveText(money(startingBalance))
        await expect(register.actualBalance).toHaveText(money(startingBalance))
        await expect(register.availableBalance).toHaveText(money(startingBalance))

        await expect(register.registerClosedBanner).toBeVisible()

        await expect(register.archiveBanner).toBeVisible()
        await expect(register.archiveBanner).toHaveText(`📦 ${previousMonthName} is archived — read-only.`)

        await expect(register.reopenMonthButton).toBeVisible()
        await expect(register.reopenMonthButton).toHaveText(`Reopen ${previousMonthName}`)

        await register.goToMonth(thisMonth)

        await expect(register.openingBalance).toHaveText(money(startingBalance))
        await expect(register.actualBalance).toHaveText(money(startingBalance))
        await expect(register.availableBalance).toHaveText(money(startingBalance))

        const debit = [100, 75]
        const credit = 50

        await register.addTransaction({ transactionDate: new Date(year, month - 1, 21), description: 'Cleared Debit 1', status: 'Cleared', debit: debit[0] })
        await register.addTransaction({ transactionDate: new Date(year, month - 1, 22), description: 'Cleared Debit 2', status: 'Cleared', debit: debit[1] })
        await register.addTransaction({ transactionDate: new Date(year, month - 1, 24), description: 'Cleared Credit 1', status: 'Cleared', credit: credit })

        const currentActualBalance = startingBalance - debit[0] - debit[1] + credit
        const currentAvailableBalance = currentActualBalance

        await expect(register.actualBalance).toHaveText(money(currentActualBalance))
        await expect(register.availableBalance).toHaveText(money(currentAvailableBalance))

        await expect(register.fullyReconciledBanner).toBeVisible()

        await expect(register.transactionsCleared).toBeVisible()  // oracle: CUJ-06 L1
        await expect(register.transactionsCleared).toHaveText(`✅ All ${monthName} transactions are cleared.`)  // oracle: CUJ-06 L1

        await expect(register.finalBalance).toBeVisible()  // oracle: CUJ-06 L1
        await expect(register.finalBalance).toHaveText(`${monthName}'s final balance is ${money(currentActualBalance)}.`)  // oracle: CUJ-06 L1

        await expect(register.nextOpeningBalanceBanner).toBeVisible()
        await expect(register.nextOpeningBalanceBanner).toHaveText(`${nextMonthLabel}'s opening balance is already up to date.`)

        await expect(register.readyToCloseQuestion).toBeVisible()
        await expect(register.readyToCloseQuestion).toHaveText(`Ready to close ${monthName}?`)

        await expect(register.notYetButton).toBeVisible()  // oracle: CUJ-06 L1
        await expect(register.notYetButton).toHaveText('Not Yet')  // oracle: CUJ-06 L1

        await expect(register.closeArchiveButton).toBeVisible()  // oracle: CUJ-06 L1
        await expect(register.closeArchiveButton).toHaveText(`Close & Archive ${monthName}`)  // oracle: CUJ-06 L1

        await register.closeArchiveButton.click()

        await expect(register.registerClosedBanner).toBeVisible()

        await expect(register.archiveBanner).toBeVisible()  // oracle: CUJ-06 L2
        await expect(register.archiveBanner).toHaveText(`📦 ${monthName} is archived — read-only.`)  // oracle: CUJ-06 L2

        await expect(register.reopenMonthButton).toBeVisible()  // oracle: CUJ-06 L2
        await expect(register.reopenMonthButton).toHaveText(`Reopen ${monthName}`)  // oracle: CUJ-06 L2

        // The whole month, top to bottom: a missing entry or a single blank row fails it
        await expect(register.bodyRows).toHaveText([/Cleared Debit 1/, /Cleared Debit 2/, /Cleared Credit 1/])  // oracle: CUJ-06 L3 R1

        const lockedCell = register.cell('Cleared Debit 2', 'description')

        await register.clickAndType(lockedCell, 'Changed')
        await expect(register.cellEditors).toHaveCount(0)  // oracle: CUJ-06 L3 R2
        await expect(lockedCell).toHaveText('Cleared Debit 2')  // oracle: CUJ-06 L3 R2

        await expect(register.statusButtons).toHaveCount(0)  // oracle: CUJ-06 L3 R3
        await expect(register.openingBalanceControls).toHaveCount(0)  // oracle: CUJ-06 L3 R4

        await register.goToMonth(followingMonth)

        await expect(register.openingBalance).toHaveText(money(currentActualBalance))  // oracle: CUJ-06 L4
        await expect(register.actualBalance).toHaveText(money(currentActualBalance))
        await expect(register.availableBalance).toHaveText(money(currentAvailableBalance))

        await register.goToMonth(priorMonth)

        await expect(register.registerClosedBanner).toBeVisible()
        await expect(register.permanentlyClosedMessage).toBeVisible()  // oracle: CUJ-06 L5
        await expect(register.archiveBanner).toHaveCount(0)  // oracle: CUJ-06 L5 (soft-closed state is gone: promoted, not just relabelled)
        await expect(register.reopenMonthButton).toHaveCount(0)  // oracle: CUJ-06 L5
        await expect(register.unlockEdit).toBeVisible()  // oracle: CUJ-06 L5
        await expect(register.unlockEdit).toHaveText('Unlock to Edit')  // oracle: CUJ-06 L5
    })
})
