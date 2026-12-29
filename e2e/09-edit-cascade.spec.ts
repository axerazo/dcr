import { test, expect } from './fixtures/register'
import { money } from './support/money'

test.describe('CUJ-09: Edits carry forward — through the month and into the months after it; closing a month late carries through closed months', () => {

    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
    // Goal: A change in one month reaches every balance that depends on it: at once in open months, and at Close & Archive when a later month is
    // closed already.
    //
    // Preconditions: Three months in a row (e.g. October, November and December), all openings carried, none typed in by hand.
    // Part 1: All three are open. Part 2: October is open, with a cleared credit and an uncleared debit; November is closed; December is open.
    //
    // Path, Part 1: Edit the amount of October's middle entry → go to December, without opening November → go to November → refresh → all three months.
    // Path, Part 2: Void October's uncleared debit → look at November and December → go back to October → Close & Archive → November and December.
    //
    // Oracle: TEST_PLAN §4 CUJ-09 L1–L7; each expect that proves a line is tagged with it.
    //
    // Out of scope: A second open window (#175), an opening entered by hand (CUJ-08), unlock and re-lock (CUJ-07), a month with only voided entries
    // (#179), and audit rows (§6).
    //
    // Traceability: SPEC §9 Formulas D and E, §11 "Opening Balance Carry-Forward Rule" and "Close & Archive Flow", §12 step 9 (the message's sentences).
    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

    // Three months in a row, from the pinned `now`. The last one is the current month, so whatever day the test runs, the entries lie in past months.
    function threeMonths({ month, year }: { month: number; year: number }) {
        const monthAt = (back: number) => {
            const first = new Date(year, month - 1 - back, 1)       // local midnight; rolls into year-1 for Jan and Feb
            const mm = String(first.getMonth() + 1).padStart(2, '0')
            return {
                first,
                name: first.toLocaleString('en-US', { month: 'long' }),
                key: { month: first.getMonth() + 1, year: first.getFullYear() },
                isoDay: (day: string) => `${first.getFullYear()}-${mm}-${day}`,
            }
        }
        return { october: monthAt(2), november: monthAt(1), december: monthAt(0) }      // the example's names, for reading only
    }

    // L2 and L3 say "cleared or not", so Part 1 runs once for each: the last entries of October and November have this status
    for (const { status, title } of [
        { status: 'recorded', title: 'last entries not cleared' },
        { status: 'cleared', title: 'last entries cleared' },
    ] as const) {
        test(`Part 1: an edited amount carries into the next two months (${title})`, async ({ page, register, seed }) => {
            const { october, november, december } = threeMonths(seed)

            // October: 1000 − 100 − 50 + 200, so 900, 850, 1050. Its middle entry stays uncleared, or it could become ready to close.
            const octoberId = await seed.createRegister({ ...october.key, openingBalance: 1000 })
            await seed.insertTransactions([
                { date: october.isoDay('05'), description: 'First Debit', status: 'cleared', debit: 100 },
                { date: october.isoDay('10'), description: 'Edited Debit', status: 'recorded', debit: 50 },
                { date: october.isoDay('15'), description: 'Last Credit', status, credit: 200 },
            ], { registerId: octoberId })
            const novemberId = await seed.createRegister({ ...november.key, openingBalance: 1050 })
            await seed.insertTransactions([
                { date: november.isoDay('12'), description: 'November Debit', status, debit: 50 },
            ], { registerId: novemberId })
            await seed.setOpeningBalance(1000)      // December, the seeded current month: what November ends with before the edit

            // "with no prompt": neither a Use/Keep question on the page nor a browser dialog
            const dialogs: string[] = []
            page.on('dialog', (dialog) => {
                dialogs.push(dialog.message())
                void dialog.dismiss()
            })

            await page.reload()     // the page was loaded before the other months existed
            await register.openingBalance.filter({ hasText: money(1000) }).waitFor()        // precondition: December before the edit
            await register.goToMonth(october.first)
            await register.actualBalance.filter({ hasText: money(1050) }).waitFor()         // precondition: October before the edit

            await register.editCell('Edited Debit', 'debit', '80')

            // L1: 30 less from the edited row down; the row above it is the same
            await expect(register.entryColumn('balance')).toHaveText([money(900), money(820), money(1020)])     // oracle: CUJ-09 L1

            // L2: no prompt in October, about the opening it changes
            await register.waitForSaves()       // a prompt would show once the new amount is stored
            await expect(register.openingChoiceButtons).toHaveCount(0)                      // oracle: CUJ-09 L2
            expect(dialogs).toEqual([])                                                     // oracle: CUJ-09 L2

            // L3: December first. November hasn't been opened, neither before the edit nor after it.
            await register.goToMonth(december.first)
            await register.waitForSaves()       // read again from the database, so not only what October put on screen
            await expect(register.openingBalance).toHaveText(money(970))                    // oracle: CUJ-09 L3

            await register.goToMonth(november.first)
            await expect(register.openingBalance).toHaveText(money(1020))                   // oracle: CUJ-09 L2
            await expect(register.entryColumn('balance')).toHaveText([money(970)])          // oracle: CUJ-09 L3

            // L3: no prompt in November either, about December's opening
            await register.waitForSaves()
            await expect(register.openingChoiceButtons).toHaveCount(0)                      // oracle: CUJ-09 L3
            expect(dialogs).toEqual([])                                                     // oracle: CUJ-09 L3

            // L4: as stored. Last month first: opening a month carries its balance again, which could repair the months after it.
            await page.reload()     // opens the current month, December
            await expect(register.openingBalance).toHaveText(money(970))                    // oracle: CUJ-09 L4
            await register.goToMonth(november.first)
            await expect(register.openingBalance).toHaveText(money(1020))                   // oracle: CUJ-09 L4
            await expect(register.entryColumn('balance')).toHaveText([money(970)])          // oracle: CUJ-09 L4
            await register.goToMonth(october.first)
            await expect(register.entryColumn('balance')).toHaveText([money(900), money(820), money(1020)])     // oracle: CUJ-09 L4
        })
    }

    test('Part 2: closing a month late carries through the closed month after it', async ({ page, register, seed }) => {
        const { october, november, december } = threeMonths(seed)

        // October: 800 + 200 − 40, so it ends at 960. The cleared credit has to be there: a month with only voided entries can't be closed (#179).
        const octoberId = await seed.createRegister({ ...october.key, openingBalance: 800 })
        await seed.insertTransactions([
            { date: october.isoDay('05'), description: 'Cleared Credit', status: 'cleared', credit: 200 },
            { date: october.isoDay('10'), description: 'Uncleared Debit', status: 'recorded', debit: 40 },
        ], { registerId: octoberId })
        const novemberId = await seed.createRegister({ ...november.key, openingBalance: 960, monthStatus: 'soft_closed', isLocked: true })
        await seed.insertTransactions([
            { date: november.isoDay('12'), description: 'November Debit', status: 'cleared', debit: 50 },
        ], { registerId: novemberId })
        await seed.setOpeningBalance(910)       // December, the seeded current month: what November ends with

        await page.reload()     // the page was loaded before the other months existed
        await register.openingBalance.filter({ hasText: money(910) }).waitFor()         // precondition: December before the void
        await register.goToMonth(october.first)
        await register.actualBalance.filter({ hasText: money(960) }).waitFor()          // precondition: October before the void

        await register.voidTransaction('Uncleared Debit')

        // L5: October's own balance changes
        await expect(register.actualBalance).toHaveText(money(1000))                    // oracle: CUJ-09 L5

        // L5: the openings after it don't. "Unchanged" holds only once everything is saved, and as stored, so from a fresh page.
        await register.waitForSaves()
        await page.reload()     // opens the current month, December
        await expect(register.openingBalance).toHaveText(money(910))                    // oracle: CUJ-09 L5
        await register.goToMonth(november.first)
        await expect(register.openingBalance).toHaveText(money(960))                    // oracle: CUJ-09 L5
        await expect(register.entryColumn('balance')).toHaveText([money(910)])          // oracle: CUJ-09 L5

        await register.goToMonth(october.first)
        await expect(register.actualBalance).toHaveText(money(1000))                    // oracle: CUJ-09 L5
        await register.waitForSaves()       // so that the close starts from what is on screen
        await register.closeArchiveButton.click()

        // L7: the message. It shows for a few seconds, so it comes before L6. Nothing else is named: the text ends after December's sentence.
        // The line doesn't say whether a month in the next year gets its year, so the year is allowed and not required.
        const updated = (m: { name: string; key: { year: number } }, amount: number) =>
            `${m.name}(?: ${m.key.year})?'s opening updated to ${money(amount).replace(/[$.]/g, '\\$&')}\\.`
        await expect(register.closeSuccess).toHaveText(                                 // oracle: CUJ-09 L7
            new RegExp(`^${october.name} is closed\\. ${updated(november, 1000)} ${updated(december, 950)}$`))

        // L6: both openings and every balance in November are 40 higher, and November is still closed
        await register.waitForSaves()
        await expect(register.registerClosedBanner).toBeVisible()                       // oracle: CUJ-09 L6 ("Once October is closed")
        await register.goToMonth(november.first)
        await expect(register.openingBalance).toHaveText(money(1000))                   // oracle: CUJ-09 L6
        await expect(register.entryColumn('balance')).toHaveText([money(950)])          // oracle: CUJ-09 L6
        await expect(register.actualBalance).toHaveText(money(950))                     // oracle: CUJ-09 L6
        await expect(register.availableBalance).toHaveText(money(950))                  // oracle: CUJ-09 L6
        await expect(register.archiveBanner).toHaveText(`📦 ${november.name} is archived — read-only.`)     // oracle: CUJ-09 L6
        await expect(register.bodyRows).toHaveText([/November Debit/])                  // oracle: CUJ-09 L6 (no blank rows to type in)
        await register.goToMonth(december.first)
        await expect(register.openingBalance).toHaveText(money(950))                    // oracle: CUJ-09 L6

        // The same as stored, not only as shown
        await register.waitForSaves()
        await page.reload()     // opens the current month, December
        await expect(register.openingBalance).toHaveText(money(950))                    // oracle: CUJ-09 L6
        await register.goToMonth(november.first)
        await expect(register.openingBalance).toHaveText(money(1000))                   // oracle: CUJ-09 L6
        await expect(register.entryColumn('balance')).toHaveText([money(950)])          // oracle: CUJ-09 L6
        await expect(register.archiveBanner).toHaveText(`📦 ${november.name} is archived — read-only.`)     // oracle: CUJ-09 L6
    })
})
