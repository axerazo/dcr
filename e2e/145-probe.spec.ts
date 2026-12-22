import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/register'
import type { SeededAccount } from './fixtures/seed'
import { supabaseAdmin } from './fixtures/supabase-admin'
import type { RegisterPage } from './pages/RegisterPage'

// Throwaway proof for #145. Oracle: the product owner's decision on how long a red message under a cell stays, then
// SPEC §16 "Inline Editing" and "Row Numbers, Cut, Copy and Paste". Written without reading the register's source.

test.use({
    viewport: { width: 1440, height: 900 },
    launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
    actionTimeout: 15_000,
})
test.describe.configure({ timeout: 90_000 })

const BAD_AMOUNT = 'Enter an amount above 0, like 25.00.'
const BAD_CHECK_NUMBER = 'Check # must be a whole number above 0.'
const NO_DESCRIPTION = 'An entry needs a description.'
const DEBIT_OR_CREDIT = 'A transaction can only be a debit or a credit — not both. Please enter one or the other.'
const REFUSED_PASTE = /date/i      // the oracle gives no exact text; SPEC §16 says it is about the same date

// Milliseconds. "About 5 seconds" is checked from both sides, with room for a slow CI machine.
const SHOWS = 1_500         // a message comes up at once
const AT_ONCE = 1_500       // a message that is cleared goes at once
const STILL = 2_500         // after leaving: still there
const GONE = 8_000          // after leaving: gone
const STAYING = 7_000       // on the cell: longer than the message lasts once you leave
const NOW = { timeout: 100 }

// Places in SPEC §16's column order; the row number is a rowheader, so it isn't a gridcell
const COL = { checkNumber: 0, description: 2, debit: 4, credit: 5, notes: 7 } as const

const ROWS = [
    { day: 5, description: 'Paycheck', credit: 500 },
    { day: 6, description: 'Water bill', debit: 100, checkNumber: 100 },
    { day: 6, description: 'Groceries', debit: 12.5 },
    { day: 8, description: 'Rent', debit: 640, checkNumber: 9 },
    { day: 10, description: 'Bakery', debit: 9.75 },
    { day: 12, description: 'Old transfer', credit: 20 },
    { day: 14, description: 'Phone plan', debit: 45 },
]
type Name = 'Paycheck' | 'Water bill' | 'Groceries' | 'Rent' | 'Bakery' | 'Old transfer' | 'Phone plan'

type DbRow = {
    id: string; date: string; description: string; row_order: number; status: string
    check_number: number | null; debit: number | null; credit: number | null; notes: string | null
}

// As SPEC §11 orders them: by date, then row_order
async function dbRows(registerId: string): Promise<DbRow[]> {
    const { data, error } = await supabaseAdmin
        .from('transactions')
        .select('id, date, description, row_order, status, check_number, debit, credit, notes')
        .eq('register_id', registerId)
        .order('date')
        .order('row_order')
    if (error) throw new Error(`Could not read the transactions: ${error.message}`)
    return data as DbRow[]
}

type Month = {
    before: DbRow[]
    row: (name: Name) => Locator
    cell: (name: Name, column: keyof typeof COL) => Locator
    saved: (name: Name) => Promise<DbRow | undefined>
}

// Rows are found by their stored id, so an emptied or changed description can't lose one
async function seedMonth(page: Page, register: RegisterPage, seed: SeededAccount): Promise<Month> {
    const inserted = await seed.insertTransactions(ROWS.map(({ day, ...row }) => ({
        ...row,
        date: `${seed.year}-${String(seed.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    })))
    await page.reload()     // the register fixture loaded the page before the rows existed
    await register.entryRows.nth(ROWS.length - 1).waitFor()

    const idOf = (name: Name) => inserted[ROWS.findIndex((r) => r.description === name)].id
    const row = (name: Name) => register.registerScroll.locator(`tbody tr[data-tx-id="${idOf(name)}"]`)
    return {
        before: await dbRows(seed.registerId),
        row,
        cell: (name, column) => row(name).getByRole('gridcell').nth(COL[column]),
        saved: async (name) => (await dbRows(seed.registerId)).find((r) => r.id === idOf(name)),
    }
}

// Only messages inside the register, by their text: the app has other alerts, such as the one for a failed save
const message = (register: RegisterPage, text: string | RegExp) =>
    register.registerScroll.getByRole('alert').filter({ hasText: text })

const editorIn = (cell: Locator) =>
    cell.getByRole('textbox').or(cell.getByRole('combobox')).or(cell.getByRole('spinbutton'))

const hasFocus = (page: Page, cell: Locator) => cell.and(page.locator(':focus-within'))

// A click opens the cell with its text; select all, so what is typed replaces it
async function typeOver(page: Page, cell: Locator, text: string): Promise<void> {
    await cell.click()
    await editorIn(cell).waitFor()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type(text)
}

// Clicking a cell opens it; Escape then leaves the focus on the cell with nothing being edited
async function focusCell(page: Page, register: RegisterPage, cell: Locator): Promise<void> {
    await cell.click()
    await editorIn(cell).waitFor()
    await register.cancelTyping()
    await hasFocus(page, cell).waitFor()
}

// Clicks the row's number and waits until the row is selected, so the next keys reach it
async function selectRow(page: Page, row: Locator): Promise<void> {
    await row.getByRole('rowheader').click()
    await row.and(page.locator('[aria-selected="true"]')).waitFor()
}

// Plain text above the register. A click on it leaves the grid and puts the focus nowhere else. Nothing is waited
// for here: each test checks what follows on its own lines. Answers when the grid was left.
async function clickOutside(page: Page): Promise<number> {
    await page.getByText('Actual Balance', { exact: true }).click()
    return Date.now()
}

// Real time, measured here in Node: the seed fixture fixes the page's Date, but its timers run
const waitUntil = (page: Page, from: number, ms: number) => page.waitForTimeout(Math.max(0, from + ms - Date.now()))
const by = (from: number, ms: number) => ({ timeout: Math.max(500, from + ms - Date.now()) })

// Whether the one message is at this cell: across its width, and at or just below it. Never waits.
async function isAtCell(shown: Locator, cell: Locator): Promise<boolean> {
    const rects = (l: Locator) => l.evaluateAll((els) => els.map((el) => {
        const { left, right, top, bottom } = el.getBoundingClientRect()
        return { left, right, top, bottom }
    }))
    const [m, ...otherMessages] = await rects(shown)
    const [c] = await rects(cell)
    if (!m || !c || otherMessages.length > 0) return false
    return m.left < c.right && m.right > c.left && m.top >= c.top - 1 && m.top <= c.bottom + 30
}

test.describe('#145 probe: a message under a cell goes by itself after you leave the cell', () => {
    test('P1: a value refused with Enter: the message stays, then goes about 5 seconds after a click outside', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const debit = month.cell('Groceries', 'debit')
        const shown = message(register, BAD_AMOUNT)
        await expect(shown).toHaveCount(0)  // P1: no message to start with

        await typeOver(page, debit, 'abc')
        await page.keyboard.press('Enter')
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P1: Enter on a refused value shows the message
        await expect(editorIn(debit)).toHaveCount(1)  // P1: and the cell stays open

        const left = await clickOutside(page)
        await expect(shown).toBeVisible({ timeout: 500 })  // P1: right after leaving, the message is still there
        await expect(register.cellEditors).toHaveCount(0, { timeout: 1_000 })  // P1: the cell is closed
        await expect(debit).toContainText('12.50', { timeout: 500 })  // P1: with its old amount
        await waitUntil(page, left, STILL)
        await expect(shown).toBeVisible(NOW)  // P1: about 2.5 s after leaving, still there
        await expect(shown).toBeHidden(by(left, GONE))  // P1: gone by about 8 s, with no further input
        await expect(debit).toHaveText(/12\.50/)  // P1: the cell still shows its old amount
        await expect(debit).not.toContainText('abc')  // P1: and nothing of what was typed
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P1: the database is unchanged
    })

    test('P2: a value refused by clicking straight outside: the message shows, then goes about 5 seconds later', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const debit = month.cell('Groceries', 'debit')
        const shown = message(register, BAD_AMOUNT)
        await typeOver(page, debit, 'abc')
        const left = await clickOutside(page)
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P2: leaving the cell shows the message
        await expect(register.cellEditors).toHaveCount(0, { timeout: 1_000 })  // P2: the cell is closed
        await expect(debit).toContainText('12.50', { timeout: 500 })  // P2: with its old amount
        await waitUntil(page, left, STILL)
        await expect(shown).toBeVisible(NOW)  // P2: about 2.5 s after leaving, still there
        await expect(shown).toBeHidden(by(left, GONE))  // P2: gone by about 8 s, with no further input
        await expect(debit).toContainText('12.50')  // P2: the cell still shows its old amount
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P2: the database is unchanged
    })

    test('P3: the message stays as long as the cell is open, and a valid value clears it and is saved', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const debit = month.cell('Groceries', 'debit')
        const shown = message(register, BAD_AMOUNT)
        await typeOver(page, debit, 'abc')
        await page.keyboard.press('Enter')
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P3: the refused value shows the message

        await page.waitForTimeout(STAYING)
        await expect(shown).toBeVisible(NOW)  // P3: still there after 7 s on the cell
        await expect(editorIn(debit)).toHaveCount(1)  // P3: and the cell is still open
        await expect(hasFocus(page, debit)).toHaveCount(1)  // P3: with the focus in it

        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.type('33.25')
        await page.keyboard.press('Enter')
        await expect(shown).toBeHidden({ timeout: AT_ONCE })  // P3: a valid value clears the message at once
        await expect.poll(async () => (await month.saved('Groceries'))?.debit).toBe(33.25)  // P3: and is saved
        await expect(debit).toContainText('33.25')  // P3: and shown
        await expect(shown).toHaveCount(0)  // P3: the message didn't come back
    })

    test('P3b: Escape clears the message at once and brings the old value back', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const debit = month.cell('Groceries', 'debit')
        const shown = message(register, BAD_AMOUNT)
        await typeOver(page, debit, 'abc')
        await page.keyboard.press('Enter')
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P3b: the refused value shows the message
        await expect(editorIn(debit)).toHaveCount(1)  // P3b: with the cell open

        await page.keyboard.press('Escape')
        await expect(shown).toBeHidden({ timeout: AT_ONCE })  // P3b: Escape clears the message at once
        await expect(register.cellEditors).toHaveCount(0)  // P3b: closes the cell
        await expect(debit).toContainText('12.50')  // P3b: and brings the old amount back
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P3b: the database is unchanged
    })

    test('P4: after leaving the grid, a click on another cell clears the message at once', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const shown = message(register, BAD_AMOUNT)
        await typeOver(page, month.cell('Bakery', 'debit'), 'abc')
        await clickOutside(page)
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P4: the refused value shows the message

        // Three rows up, so the message can't be in the way of the click
        const notes = month.cell('Water bill', 'notes')
        await notes.click()  // P4: the click on another cell
        await expect(shown).toBeHidden({ timeout: AT_ONCE })  // P4: clears the message at once
        await expect(editorIn(notes)).toHaveCount(1)  // P4: and opens that cell as usual
        await expect(month.cell('Bakery', 'debit')).toContainText('9.75')  // P4: the refused cell shows its old amount
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P4: the database is unchanged
    })

    test('P5: a key press in the grid clears the message at once', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const debit = month.cell('Groceries', 'debit')
        const credit = month.cell('Groceries', 'credit')
        const shown = message(register, DEBIT_OR_CREDIT)
        await focusCell(page, register, debit)
        await page.keyboard.press('ArrowRight')
        await expect(hasFocus(page, credit)).toHaveCount(1)  // P5: the arrow key goes to Credit
        await expect(shown).toHaveCount(0)  // P5: which shows no message by itself

        await page.keyboard.type('5')
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P5: typing in Credit on a row with a Debit is refused
        await expect(register.cellEditors).toHaveCount(0)  // P5: and doesn't open the cell

        await page.keyboard.press('ArrowLeft')
        await expect(shown).toBeHidden({ timeout: AT_ONCE })  // P5: the next key press clears the message at once
        await expect(hasFocus(page, debit)).toHaveCount(1)  // P5: and still moves to the next cell
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P5: the database is unchanged
    })

    test('P6: a click straight on another cell: the message goes by itself while you stay in the grid', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const debit = month.cell('Bakery', 'debit')
        const notes = month.cell('Water bill', 'notes')
        const shown = message(register, BAD_AMOUNT)
        await typeOver(page, debit, 'abc')
        await notes.click()  // P6: straight to another cell, three rows up
        const left = Date.now()
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P6: the message shows
        expect(await isAtCell(shown, debit)).toBe(true)  // P6: under the cell that was left
        await expect(debit).toContainText('9.75', { timeout: 500 })  // P6: which shows its old amount
        await expect(editorIn(notes)).toHaveCount(1, { timeout: 500 })  // P6: the click opened the other cell
        await waitUntil(page, left, STILL)
        await expect(shown).toBeVisible(NOW)  // P6: about 2.5 s after leaving, still there
        await expect(shown).toBeHidden(by(left, GONE))  // P6: gone by about 8 s, with the user still in the grid

        await expect(editorIn(notes)).toHaveCount(1)  // P6: the other cell is still open
        await expect(hasFocus(page, notes)).toHaveCount(1)  // P6: with the focus in it
        await page.keyboard.type('Paid online')
        await expect(editorIn(notes)).toHaveValue('Paid online')  // P6: typing there works
        await page.keyboard.press('Enter')
        await expect.poll(async () => (await month.saved('Water bill'))?.notes).toBe('Paid online')  // P6: and saves
        expect((await month.saved('Bakery'))?.debit).toBe(9.75)  // P6: the refused value was never saved
    })

    test('P7: the debit-or-credit message stays while you stay, and goes about 5 seconds after you leave', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const shown = message(register, DEBIT_OR_CREDIT)
        // Credit is off on this row (SPEC §7). A user can still click there, but Playwright would wait for an aria-disabled cell.
        await month.cell('Groceries', 'credit').click({ force: true })
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P7: clicking Credit on a row with a Debit shows the message
        await page.waitForTimeout(STAYING)
        await expect(shown).toBeVisible(NOW)  // P7: still there after 7 s on the cell

        const left = await clickOutside(page)
        await expect(shown).toBeVisible({ timeout: 500 })  // P7: right after leaving, still there
        await waitUntil(page, left, STILL)
        await expect(shown).toBeVisible(NOW)  // P7: about 2.5 s after leaving, still there
        await expect(shown).toBeHidden(by(left, GONE))  // P7: gone by about 8 s
        await expect(month.cell('Groceries', 'debit')).toContainText('12.50')  // P7: the debit is as it was
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P7: the database is unchanged
    })

    test('P8: the message of a refused row paste stays while you stay, and goes about 5 seconds after you leave', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const shown = message(register, REFUSED_PASTE)
        await selectRow(page, month.row('Water bill'))
        await page.keyboard.press('Control+c')
        await selectRow(page, month.row('Bakery'))
        await expect(shown).toHaveCount(0)  // P8: no message before the paste

        await page.keyboard.press('Control+v')
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P8: a paste on a row with another date is refused
        await page.waitForTimeout(STAYING)
        await expect(shown).toBeVisible(NOW)  // P8: still there after 7 s on the row

        const left = await clickOutside(page)
        await expect(shown).toBeVisible({ timeout: 500 })  // P8: right after leaving, still there
        await waitUntil(page, left, STILL)
        await expect(shown).toBeVisible(NOW)  // P8: about 2.5 s after leaving, still there
        await expect(shown).toBeHidden(by(left, GONE))  // P8: gone by about 8 s
        await expect(register.entryRows).toHaveText(ROWS.map((r) => new RegExp(r.description)))  // P8: same rows on screen, same order
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P8: same entries and row order in the database
    })

    test('P9: the messages of a refused Description and a refused Check # go by themselves too', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)

        const description = month.cell('Bakery', 'description')
        const needsDescription = message(register, NO_DESCRIPTION)
        await description.click()
        await editorIn(description).waitFor()
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.press('Delete')
        await expect(editorIn(description)).toHaveValue('')  // P9: the Description is emptied
        const leftDescription = await clickOutside(page)
        await expect(needsDescription).toBeVisible({ timeout: SHOWS })  // P9: leaving it shows the message
        await waitUntil(page, leftDescription, STILL)
        await expect(needsDescription).toBeVisible(NOW)  // P9: about 2.5 s after leaving, still there
        await expect(needsDescription).toBeHidden(by(leftDescription, GONE))  // P9: gone by about 8 s
        await expect(description).toContainText('Bakery')  // P9: the old Description is back
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P9: and kept in the database

        const checkNumber = month.cell('Rent', 'checkNumber')
        const badCheckNumber = message(register, BAD_CHECK_NUMBER)
        await typeOver(page, checkNumber, 'abc')
        const leftCheckNumber = await clickOutside(page)
        await expect(badCheckNumber).toBeVisible({ timeout: SHOWS })  // P9: leaving a refused Check # shows its message
        await waitUntil(page, leftCheckNumber, STILL)
        await expect(badCheckNumber).toBeVisible(NOW)  // P9: about 2.5 s after leaving, still there
        await expect(badCheckNumber).toBeHidden(by(leftCheckNumber, GONE))  // P9: gone by about 8 s
        await expect(checkNumber).toHaveText('9')  // P9: the old Check # is back
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P9: and kept in the database
    })

    test('P10: a value refused in a blank row: the message goes by itself and no entry is stored', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const debit = register.firstBlankCell('debit')
        const shown = message(register, BAD_AMOUNT)
        await typeOver(page, debit, 'abc')
        const left = await clickOutside(page)
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P10: leaving the cell shows the message
        await waitUntil(page, left, STILL)
        await expect(shown).toBeVisible(NOW)  // P10: about 2.5 s after leaving, still there
        await expect(shown).toBeHidden(by(left, GONE))  // P10: gone by about 8 s
        await expect(debit).toHaveText('')  // P10: the cell is empty again
        await expect(register.entryRows).toHaveCount(ROWS.length)  // P10: no new entry on screen
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P10: nor in the database
    })

    test('P11: a second message gets its own full time, not what was left of the first', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const shown = message(register, BAD_AMOUNT)     // the same words both times, the harder case to tell apart
        await typeOver(page, month.cell('Bakery', 'debit'), 'abc')
        const leftFirst = await clickOutside(page)
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P11: the first message shows
        await waitUntil(page, leftFirst, 3_000)

        await typeOver(page, month.cell('Water bill', 'debit'), 'xyz')  // P11: another cell, three rows up
        const leftSecond = await clickOutside(page)
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P11: the second message shows
        await waitUntil(page, leftSecond, 3_500)
        await expect(shown).toBeVisible(NOW)  // P11: 3.5 s after its own leaving, still there, though the first one's time is up
        await expect(shown).toBeHidden(by(leftSecond, GONE))  // P11: gone by about 8 s after its own leaving
        await expect(month.cell('Bakery', 'debit')).toContainText('9.75')  // P11: the first cell shows its old amount
        await expect(month.cell('Water bill', 'debit')).toContainText('100')  // P11: and so does the second
        expect(await dbRows(seed.registerId)).toEqual(month.before)  // P11: the database is unchanged
    })

    test('P12: a message counting down does not disturb typing in another cell', async ({ page, register, seed }) => {
        const month = await seedMonth(page, register, seed)
        const description = month.cell('Water bill', 'description')
        const editor = editorIn(description)
        const shown = message(register, BAD_AMOUNT)
        await typeOver(page, month.cell('Bakery', 'debit'), 'abc')
        await description.click()  // P12: straight to another cell, three rows up
        await expect(shown).toBeVisible({ timeout: SHOWS })  // P12: the message shows and is counting down
        await expect(editor).toHaveCount(1)  // P12: the other cell is open

        // Typed with the keyboard, not into a locator, which would give a lost focus back
        await page.keyboard.press('ControlOrMeta+a')
        const started = Date.now()
        let typed = ''
        for (const part of ['Quarterly furnace ', 'service and filter ', 'change, both floors']) {
            await page.keyboard.type(part, { delay: 130 })
            typed += part
            await expect(editor).toHaveValue(typed, { timeout: 1_000 })  // P12: every letter so far is kept
            await expect(editor).toBeFocused({ timeout: 500 })  // P12: the cell is still open, with the focus in it
        }
        expect(Date.now() - started).toBeGreaterThan(6_000)  // P12: the typing outlasted the message's 5 s
        await expect(shown).toBeHidden({ timeout: 2_000 })  // P12: which is gone by now

        await page.keyboard.press('Enter')
        await expect.poll(async () => (await month.saved('Water bill'))?.description).toBe(typed)  // P12: Enter saves the full text
        await expect(description).toContainText(typed)  // P12: and shows it
        expect((await month.saved('Bakery'))?.debit).toBe(9.75)  // P12: the refused value was never saved
    })
})
