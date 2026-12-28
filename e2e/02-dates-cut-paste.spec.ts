import { test, expect } from './fixtures/register'
import { money } from './support/money'

test.describe('CUJ-02: Date order, cut and paste (#126, #128)', () => {

    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
    // Preconditions: The current month is open, with entries on three dates and at least three entries on the middle date. Next month's register
    // exists and its opening is auto-carried.
    //
    // Path: Add an entry dated on the middle date and leave its row → change another entry's Date to the middle date → cut an entry and paste it on
    // another entry of the same date → reload → check next month's opening → copy an entry and paste it on the same date → paste again → cut an entry
    // and paste it on another date.
    //
    // Oracle: TEST_PLAN §4 CUJ-02 "Date order, cut and paste" D1–D2, C1–C2 and P1–P3; each expect below is tagged with the line it proves.
    //
    // Out of scope: Which fields a copy keeps and void rows (unit tests cover those), and today's date in a blank row (#142).
    //
    // Traceability: SPEC §11 Row Behavior, §16 Row Numbers, Cut, Copy and Paste.
    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

    // SPEC §16: "the paste is refused with a message: rows move only within the same date"
    const OTHER_DATE_REFUSED = /only within the same date/

    test('Entries keep date order; a row can be cut, copied and pasted within its date', async ({ page, register, seed }) => {
        const { month, year } = seed                        // 1-based month, from the pinned `now`
        const thisMonth = new Date(year, month - 1, 1)      // local midnight
        const followingMonth = new Date(year, month, 1)     // rolls Dec → Jan of year+1
        const mm = String(month).padStart(2, '0')
        const isoDay = (day: string) => `${year}-${mm}-${day}`
        const shownDay = (day: string) => `${mm}/${day}/${year}`
        const [EARLY, MIDDLE, LATE] = ['05', '15', '25']

        // Rent has the lowest row_order and the latest date, so register order can't come from row_order alone. Groceries is Cleared, so a copy
        // of it has to turn Recorded to pass P1.
        await seed.insertTransactions([
            { date: isoDay(LATE), description: 'Rent', debit: 100 },
            { date: isoDay(EARLY), description: 'Water bill', debit: 10 },
            { date: isoDay(EARLY), description: 'Phone bill', debit: 20 },
            { date: isoDay(MIDDLE), description: 'Groceries', debit: 30, status: 'cleared' },
            { date: isoDay(MIDDLE), description: 'Pharmacy', debit: 40 },
            { date: isoDay(MIDDLE), description: 'Haircut', debit: 50 },
            { date: isoDay(LATE), description: 'Paycheck', credit: 500 },
        ])
        await page.reload()     // the register fixture loaded the page before the rows existed

        // Going to next month creates its register, with this month's closing balance as its opening (CUJ-04)
        await register.row('Paycheck').locator.waitFor()
        await register.goToMonth(followingMonth)
        await register.openingBalance.filter({ hasText: money(1250) }).waitFor()    // precondition: 1000 opening − 250 + 500
        await register.goToMonth(thisMonth)

        const descriptions = register.entryColumn('description')
        const dates = register.entryColumn('date')
        const balances = register.entryColumn('balance')

        await test.step('D1: a new entry with an earlier date', async () => {
            await register.storeNewRow({ transactionDate: new Date(year, month - 1, 15), description: 'Dry cleaning', debit: 5 })

            // Stored, but the row hasn't been left yet: it is still where it was typed
            await expect(descriptions).toHaveText([                                     // oracle: CUJ-02 D1
                'Water bill', 'Phone bill', 'Groceries', 'Pharmacy', 'Haircut', 'Rent', 'Paycheck', 'Dry cleaning',
            ])

            await register.clickOutsideGrid()

            await expect(descriptions).toHaveText([                                     // oracle: CUJ-02 D1
                'Water bill', 'Phone bill', 'Groceries', 'Pharmacy', 'Haircut', 'Dry cleaning', 'Rent', 'Paycheck',
            ])
        })

        await test.step('D2: changing an entry\'s Date', async () => {
            await register.editCell('Water bill', 'date', isoDay(MIDDLE))
            await register.clickOutsideGrid()

            await expect(descriptions).toHaveText([                                     // oracle: CUJ-02 D2
                'Phone bill', 'Groceries', 'Pharmacy', 'Haircut', 'Dry cleaning', 'Water bill', 'Rent', 'Paycheck',
            ])
            await expect(dates).toHaveText([EARLY, MIDDLE, MIDDLE, MIDDLE, MIDDLE, MIDDLE, LATE, LATE].map(shownDay))   // oracle: CUJ-02 D2
        })

        await test.step('C1, C2: cutting a row and pasting it on the same date', async () => {
            await register.waitForSaves()
            await expect(balances).toHaveText([980, 950, 910, 860, 855, 845, 745, 1245].map(money))     // oracle: CUJ-02 C2 (before the move)
            await expect(register.actualBalance).toHaveText(money(1245))                                // oracle: CUJ-02 C2 (before the move)

            // Cut from the row number, then paste in a cell that was clicked into: both are ways SPEC §16 gives
            await register.pressOnRow('Dry cleaning', 'Control+x')
            await register.cell('Pharmacy', 'debit').click()
            await page.keyboard.press('Control+v')

            const AFTER_MOVE = ['Phone bill', 'Groceries', 'Dry cleaning', 'Pharmacy', 'Haircut', 'Water bill', 'Rent', 'Paycheck']
            await expect(descriptions).toHaveText(AFTER_MOVE)                           // oracle: CUJ-02 C1
            // Dry cleaning, Pharmacy and Haircut change; the rows above and below them, and Actual Balance, don't
            await expect(balances).toHaveText([980, 950, 945, 905, 855, 845, 745, 1245].map(money))     // oracle: CUJ-02 C2
            await expect(register.actualBalance).toHaveText(money(1245))                                // oracle: CUJ-02 C2

            await register.waitForSaves()
            await page.reload()

            await expect(descriptions).toHaveText(AFTER_MOVE)                           // oracle: CUJ-02 C1
            await expect(balances).toHaveText([980, 950, 945, 905, 855, 845, 745, 1245].map(money))     // oracle: CUJ-02 C2
            await expect(register.actualBalance).toHaveText(money(1245))                                // oracle: CUJ-02 C2

            await register.goToMonth(followingMonth)
            await register.waitForSaves()
            await expect(register.openingBalance).toHaveText(money(1245))                               // oracle: CUJ-02 C2
            await register.goToMonth(thisMonth)
        })

        const WITH_COPY = ['Phone bill', 'Groceries', 'Dry cleaning', 'Pharmacy', 'Groceries', 'Haircut', 'Water bill', 'Rent', 'Paycheck']

        await test.step('P1: copying a row and pasting it on the same date', async () => {
            const original = register.entryRows.nth(1)
            const copy = register.entryRows.nth(4)
            await original.filter({ hasText: 'Groceries' }).waitFor()
            const originalText = await original.innerText()     // the whole row: its number, every cell and the status icon

            await register.copyRowFromMenu('Groceries')
            await register.pressOnRow('Haircut', 'Control+v')

            await expect(descriptions).toHaveText(WITH_COPY)                            // oracle: CUJ-02 P1
            await register.waitForSaves()       // "unchanged" holds only once everything is saved and shown
            await expect(copy.getByTitle(/^Status: recorded /)).toBeVisible()           // oracle: CUJ-02 P1
            await expect(original.getByTitle(/^Status: cleared /)).toBeVisible()        // oracle: CUJ-02 P1
            await expect(original).toHaveText(originalText, { useInnerText: true })     // oracle: CUJ-02 P1
        })

        await test.step('P3: pasting again', async () => {
            await register.row('Haircut').locator.locator(':focus').waitFor()   // precondition: still on the row just pasted on
            await page.keyboard.press('Control+v')
            await register.waitForSaves()

            await expect(descriptions).toHaveText(WITH_COPY)                            // oracle: CUJ-02 P3
        })

        await test.step('P2: pasting on another date', async () => {
            const datesBefore = [EARLY, MIDDLE, MIDDLE, MIDDLE, MIDDLE, MIDDLE, MIDDLE, LATE, LATE].map(shownDay)

            await register.pressOnRow('Dry cleaning', 'Control+x')
            await register.pressOnRow('Rent', 'Control+v')

            await expect(register.rowMessage('Rent')).toHaveText(OTHER_DATE_REFUSED)    // oracle: CUJ-02 P2
            await register.waitForSaves()
            await expect(descriptions).toHaveText(WITH_COPY)                            // oracle: CUJ-02 P2
            await expect(dates).toHaveText(datesBefore)                                 // oracle: CUJ-02 P2
        })
    })
})
