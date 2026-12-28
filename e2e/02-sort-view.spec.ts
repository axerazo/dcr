import { test, expect } from './fixtures/register'
import { money } from './support/money'

// Fixed viewport, so the entries always overflow the register and "row 1 in view" can fail
test.use({ viewport: { width: 1280, height: 720 } })

type Entry = { name: string; debit: number; balance: number }

const names = (entries: Entry[]) => entries.map((entry) => entry.name)
const balances = (entries: Entry[]) => entries.map((entry) => money(entry.balance))
// Lists the entries by name, each with the debit and running balance it has in register order
const pick = (from: Entry[], ...order: string[]) => order.map((name) => from.find((entry) => entry.name === name)!)

test.describe('CUJ-02: Sorting is only a view (#129)', () => {

    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
    // Preconditions: An open month with several entries whose register order differs from their order by amount.
    //
    // Path: Cut a row → click the Debit header → try to cut, copy and paste → edit a Debit → click outside the grid → click the header again, then a
    // third time → sort again → reload.
    //
    // Oracle: TEST_PLAN §4 CUJ-02 "Sorting is only a view" S1–S5; each expect below is tagged with the line it proves.
    //
    // Between the third click and "sort again" the test pastes, copies and cuts, because S3 says that clearing the sort brings them all back.
    //
    // Out of scope: The sort order of each column and where empty cells go (unit tests).
    //
    // Traceability: SPEC §16 Sorting by Column.
    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

    // SPEC §16: "While a sort is on, rows can't be cut, copied or pasted"
    const SORTED_REFUSED = /can't be cut, copied or pasted/

    // In register order. Balance: the running balance from an opening of 1000 (Formula D).
    const ENTRIES: Entry[] = [
        { name: 'Rent', debit: 300, balance: 700 },
        { name: 'Groceries', debit: 85, balance: 615 },
        { name: 'Phone', debit: 40, balance: 575 },
        { name: 'Internet', debit: 60, balance: 515 },
        { name: 'Water', debit: 25, balance: 490 },
        { name: 'Electric', debit: 90, balance: 400 },
        { name: 'Pharmacy', debit: 15, balance: 385 },
        { name: 'Parking', debit: 10, balance: 375 },
        { name: 'Haircut', debit: 35, balance: 340 },
        { name: 'Books', debit: 20, balance: 320 },
        { name: 'Dentist', debit: 120, balance: 200 },
        { name: 'Coffee', debit: 5, balance: 195 },
    ]
    // The same after Parking goes from 10 to 150: from its row down, every balance is 140 lower
    const EDITED: Entry[] = [
        ...ENTRIES.slice(0, 7),
        { name: 'Parking', debit: 150, balance: 235 },
        { name: 'Haircut', debit: 35, balance: 200 },
        { name: 'Books', debit: 20, balance: 180 },
        { name: 'Dentist', debit: 120, balance: 60 },
        { name: 'Coffee', debit: 5, balance: 55 },
    ]
    const LOWEST_FIRST = [
        'Coffee', 'Parking', 'Pharmacy', 'Books', 'Water', 'Haircut', 'Phone', 'Internet', 'Groceries', 'Electric', 'Dentist', 'Rent',
    ]
    const EDITED_LOWEST_FIRST = [
        'Coffee', 'Pharmacy', 'Books', 'Water', 'Haircut', 'Phone', 'Internet', 'Groceries', 'Electric', 'Dentist', 'Parking', 'Rent',
    ]
    const EDITED_HIGHEST_FIRST = [
        'Rent', 'Parking', 'Dentist', 'Electric', 'Groceries', 'Internet', 'Phone', 'Haircut', 'Water', 'Books', 'Pharmacy', 'Coffee',
    ]

    test('Sorting by Debit changes no balance and no saved order, and clearing it brings the register back', async ({ page, register, seed }) => {
        // All on the 1st, so any row could be pasted on any other. Two are Cleared, so Available Balance has something to show.
        const date = `${seed.year}-${String(seed.month).padStart(2, '0')}-01`
        await seed.insertTransactions(
            ENTRIES.map(({ name, debit }) => ({
                date,
                description: name,
                debit,
                status: name === 'Rent' || name === 'Groceries' ? 'cleared' : 'recorded',
            })),
        )
        await page.reload()     // the register fixture loaded the page before the rows existed

        const descriptionColumn = register.entryColumn('description')
        const balanceColumn = register.entryColumn('balance')
        const AVAILABLE = money(1000 - 300 - 85)

        // Before sorting
        await expect(descriptionColumn).toHaveText(names(ENTRIES))                      // oracle: CUJ-02 S1 (register order to start from)
        await expect(balanceColumn).toHaveText(balances(ENTRIES))                       // oracle: CUJ-02 S2 (before the sort)
        await expect(register.actualBalance).toHaveText(money(195))                     // oracle: CUJ-02 S2 (before the sort)
        await expect(register.availableBalance).toHaveText(AVAILABLE)                   // oracle: CUJ-02 S2 (before the sort)
        const blankRowsBefore = await register.blankRows.count()
        if (blankRowsBefore === 0) throw new Error('Precondition failed: the month shows no blank rows, so S3 has none to hide')

        // Cut before sorting. With nothing cut or copied, Ctrl+V while sorted would have no row to paste, so nothing to refuse.
        await register.pressOnRow('Phone', 'Control+x')
        await register.debitHeader.click()

        await test.step('S1, S2: the first click sorts lowest first', async () => {
            await expect(descriptionColumn).toHaveText(LOWEST_FIRST)                    // oracle: CUJ-02 S1
            await expect(balanceColumn).toHaveText(balances(pick(ENTRIES, ...LOWEST_FIRST)))    // oracle: CUJ-02 S2
            await expect(register.actualBalance).toHaveText(money(195))                 // oracle: CUJ-02 S2
            await expect(register.availableBalance).toHaveText(AVAILABLE)               // oracle: CUJ-02 S2
        })

        await test.step('S3: no blank rows, and no cut, copy or paste, while sorted', async () => {
            await expect(register.blankRows).toHaveCount(0)                             // oracle: CUJ-02 S3

            // Each on a row of its own, so a message left over from the one before can't count
            await register.pressOnRow('Books', 'Control+x')
            await expect(register.rowMessage('Books')).toHaveText(SORTED_REFUSED)       // oracle: CUJ-02 S3
            await register.pressOnRow('Water', 'Control+c')
            await expect(register.rowMessage('Water')).toHaveText(SORTED_REFUSED)       // oracle: CUJ-02 S3
            await register.pressOnRow('Electric', 'Control+v')      // not Internet: Phone is already directly above it
            await expect(register.rowMessage('Electric')).toHaveText(SORTED_REFUSED)    // oracle: CUJ-02 S3

            // Refused means nothing moved: with Phone above Electric, the balances of Internet, Water and Phone would change
            await register.waitForSaves()
            await expect(descriptionColumn).toHaveText(LOWEST_FIRST)                    // oracle: CUJ-02 S3
            await expect(balanceColumn).toHaveText(balances(pick(ENTRIES, ...LOWEST_FIRST)))    // oracle: CUJ-02 S3
        })

        await test.step('S5: an edit while sorted moves no row until a click outside the grid', async () => {
            // By its new amount, Parking belongs between Dentist and Rent
            await register.editCell('Parking', 'debit', '150')
            await register.waitForSaves()
            await expect(register.cell('Parking', 'balance')).toHaveText(money(235))    // oracle: CUJ-02 S5 (the edit is saved)
            await expect(descriptionColumn).toHaveText(LOWEST_FIRST)                    // oracle: CUJ-02 S5

            // Another row is still inside the grid
            await register.cell('Internet', 'notes').click()
            await register.waitForSaves()
            await expect(descriptionColumn).toHaveText(LOWEST_FIRST)                    // oracle: CUJ-02 S5

            await register.clickOutsideGrid()
            await expect(descriptionColumn).toHaveText(EDITED_LOWEST_FIRST)             // oracle: CUJ-02 S5
        })

        await test.step('S1, S2: the second click sorts highest first', async () => {
            await register.debitHeader.click()

            await expect(descriptionColumn).toHaveText(EDITED_HIGHEST_FIRST)            // oracle: CUJ-02 S1
            await expect(balanceColumn).toHaveText(balances(pick(EDITED, ...EDITED_HIGHEST_FIRST)))     // oracle: CUJ-02 S2
            await expect(register.actualBalance).toHaveText(money(55))                  // oracle: CUJ-02 S2
            await expect(register.availableBalance).toHaveText(AVAILABLE)               // oracle: CUJ-02 S2
        })

        await test.step('S1, S2: the third click brings back register order, from row 1', async () => {
            await register.scrollRowToBottomEdge('Coffee')      // the last row
            if (await register.isRowInView(0)) throw new Error('Precondition failed: row 1 is in view before the click, so S1 can\'t fail')
            await register.debitHeader.click()

            await expect(descriptionColumn).toHaveText(names(EDITED))                   // oracle: CUJ-02 S1
            await expect.poll(() => register.isRowInView(0)).toBe(true)                 // oracle: CUJ-02 S1
            await expect(balanceColumn).toHaveText(balances(EDITED))                    // oracle: CUJ-02 S2
            await expect(register.actualBalance).toHaveText(money(55))                  // oracle: CUJ-02 S2
            await expect(register.availableBalance).toHaveText(AVAILABLE)               // oracle: CUJ-02 S2
        })

        // Register order once S3 has moved Phone, copied Water and moved Dentist
        const REARRANGED = [
            'Rent', 'Dentist', 'Groceries', 'Internet', 'Water', 'Electric', 'Pharmacy', 'Parking', 'Phone', 'Haircut', 'Water', 'Books', 'Coffee',
        ]

        await test.step('S3: clearing the sort brings back the blank rows, and paste, copy and cut', async () => {
            await expect(register.blankRows).toHaveCount(blankRowsBefore)               // oracle: CUJ-02 S3

            // Paste: Phone, cut before the sort, is still the row on the clipboard (SPEC §16)
            await register.pressOnRow('Haircut', 'Control+v')
            await expect(descriptionColumn).toHaveText([                                // oracle: CUJ-02 S3
                'Rent', 'Groceries', 'Internet', 'Water', 'Electric', 'Pharmacy', 'Parking', 'Phone', 'Haircut', 'Books', 'Dentist', 'Coffee',
            ])
            await register.waitForSaves()

            // Copy
            await register.pressOnRow('Water', 'Control+c')
            await register.pressOnRow('Books', 'Control+v')
            await expect(descriptionColumn).toHaveText([                                // oracle: CUJ-02 S3
                'Rent', 'Groceries', 'Internet', 'Water', 'Electric', 'Pharmacy', 'Parking', 'Phone', 'Haircut', 'Water', 'Books', 'Dentist', 'Coffee',
            ])
            await register.waitForSaves()

            // Cut
            await register.pressOnRow('Dentist', 'Control+x')
            await register.pressOnRow('Groceries', 'Control+v')
            await expect(descriptionColumn).toHaveText(REARRANGED)                      // oracle: CUJ-02 S3
            await register.waitForSaves()
        })

        await test.step('S4: a reload shows register order', async () => {
            await register.debitHeader.click()
            await expect(descriptionColumn).toHaveText([                                // oracle: CUJ-02 S1
                'Coffee', 'Pharmacy', 'Books', 'Water', 'Water', 'Haircut', 'Phone', 'Internet', 'Groceries', 'Electric', 'Dentist', 'Parking', 'Rent',
            ])

            await register.waitForSaves()       // sorting saves nothing; if it did, the save would be in before the reload
            await page.reload()
            await expect(descriptionColumn).toHaveText(REARRANGED)                      // oracle: CUJ-02 S4
        })
    })
})
