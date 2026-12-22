import type { Locator, Page } from '@playwright/test'
import { test, expect as baseExpect } from './fixtures/register'
import type { SeededAccount } from './fixtures/seed'
import { supabaseAdmin } from './fixtures/supabase-admin'
import { RegisterPage } from './pages/RegisterPage'
import { money } from './support/money'

// Throwaway proof for #148. Oracle: the issue with the product owner's two decisions (more than 2 decimals is refused;
// both opening-balance fields follow the same rule), then SPEC §16 and §17. Written without reading the app's source.

const expect = baseExpect.configure({ timeout: 10_000 })
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.describe.configure({ timeout: 90_000 })

/* ---------- What is typed ---------- */
// The issue's table
const ISSUE_TYPOS = ['1o0', '10abc', '12.5.0', '1-2', '25,00']
// SPEC §17: a comma only separates thousands
const BAD_COMMAS = ['25,00', '1,23', '1,2345', '12,34.50', '1,234,56', ',500']
// Decision 1: more than 2 decimals is refused, never rounded or cut
const TOO_MANY_DECIMALS = ['12.345', '12.344', '0.001', '.005', '$1,234.567', '25.500']
// SPEC §17: anything else in the text is refused. Number() or parseFloat() would take some of these.
const OTHER_JUNK = ['1e3', '0x10', 'Infinity', '1 0', '5%', '$$5', '1.2.3', '25-', '-', '.', '$', 'abc']
const ZERO_OR_NEGATIVE = ['0', '0.00', '$0', '-5', '-25.00']
// No two neighbours are the same amount, so each save has to change what is stored
const GOOD: [string, number][] = [
    ['25', 25], ['25.5', 25.5], ['25', 25], ['25.50', 25.5], ['.50', 0.5], ['$25', 25], ['$1,234.50', 1234.5], ['0.01', 0.01],
    ['1234.50', 1234.5], ['  25.50', 25.5], ['25  ', 25], [' $1,234.50 ', 1234.5],
]
const quote = (text: string) => JSON.stringify(text)

/* ---------- What is on screen ---------- */
const editorIn = (scope: Locator) => scope.getByRole('textbox').or(scope.getByRole('spinbutton'))
const messageIn = (scope: Page | Locator) => scope.getByRole('alert').filter({ hasText: /\S/ })

// Whether it gets there in time. These never throw, so a broken app fails on the check itself and shows what it did.
const comes = (locator: Locator) => locator.waitFor({ timeout: 5_000 }).then(() => true, () => false)
const goes = (locator: Locator) => locator.waitFor({ state: 'hidden', timeout: 3_000 }).then(() => true, () => false)

// The amount shown, whatever its format ("$1,000.00", "1,000.00", "-$25.00"), or the text itself if it isn't only an amount
async function shown(locator: Locator): Promise<number | string> {
    const text = (await locator.innerText({ timeout: 3_000 }).catch(() => '(not there)')).trim()
    const match = /^\(?([-−]?)\$?([-−]?)([\d,]+(?:\.\d+)?)\)?$/.exec(text)
    if (!match) return text
    const amount = Number(match[3].replace(/,/g, ''))
    return match[1] || match[2] || text.startsWith('(') ? -amount : amount
}

const fieldText = (editor: Locator) => editor.inputValue({ timeout: 1_000 }).catch(() => '(field closed)')

// Plain text above the register: a click on it leaves the grid
const clickOutside = (page: Page) => page.getByText('Actual Balance', { exact: true }).click()

/* ---------- What is stored and sent ---------- */
type Amounts = { debit: number | null; credit: number | null }
const debit = (n: number): Amounts => ({ debit: n, credit: null })
const credit = (n: number): Amounts => ({ debit: null, credit: n })

async function storedAmounts(id: string): Promise<Amounts> {
    const { data, error } = await supabaseAdmin.from('transactions').select('debit, credit').eq('id', id).single()
    if (error) throw new Error(`Could not read the entry: ${error.message}`)
    return data as Amounts
}

async function storedEntries(seed: SeededAccount, description: string): Promise<Amounts[]> {
    const { data, error } = await supabaseAdmin.from('transactions')
        .select('debit, credit').eq('register_id', seed.registerId).eq('description', description)
    if (error) throw new Error(`Could not read the entries: ${error.message}`)
    return data as Amounts[]
}

// The opening balance of every register the account has: one in most tests, none before Initialize
async function storedOpenings(seed: SeededAccount): Promise<number[]> {
    const { data, error } = await supabaseAdmin.from('registers').select('opening_balance').eq('account_id', seed.accountId)
    if (error) throw new Error(`Could not read the registers: ${error.message}`)
    return data.map((register) => register.opening_balance as number)
}

// Every request that would write an entry or an opening balance, from now on. The database refuses some amounts by
// itself (0, negatives), so the stored value alone can't show that the app refused them.
function watchWrites(page: Page): string[] {
    const sent: string[] = []
    page.on('request', (request) => {
        const { pathname } = new URL(request.url())
        const method = request.method()
        if (!pathname.includes('/rest/v1/') || ['GET', 'HEAD', 'OPTIONS'].includes(method)) return
        const body = request.postData() ?? ''
        if (pathname.endsWith('/transactions') || body.includes('opening_balance')) sent.push(`${method} ${pathname} ${body}`)
    })
    return sent
}

/* ---------- Start ---------- */
const BILL = 'Water bill'       // debit 100
const PAY = 'Paycheck'          // credit 50
const FOOD = 'Groceries'        // debit 25
type Ids = { bill: string; pay: string }

async function openWithEntries(page: Page, seed: SeededAccount): Promise<{ register: RegisterPage; ids: Ids; sent: string[] }> {
    const date = `${seed.year}-${String(seed.month).padStart(2, '0')}-01`
    const [bill, pay] = await seed.insertTransactions([
        { date, description: BILL, debit: 100 },
        { date, description: PAY, credit: 50 },
        { date, description: FOOD, debit: 25 },
    ])
    const sent = watchWrites(page)
    const register = await openRegister(page)
    await register.row(FOOD).locator.waitFor()
    return { register, ids: { bill: bill.id, pay: pay.id }, sent }
}

async function openRegister(page: Page): Promise<RegisterPage> {
    await page.goto('/')
    const register = new RegisterPage(page)
    await register.blankRows.first().waitFor()
    return register
}

/* ---------- Typing in a cell ---------- */
// Replaces what the field holds, key by key like a user
async function typeOver(page: Page, editor: Locator, text: string): Promise<void> {
    await editor.waitFor()
    await editor.selectText()
    if (text === '') await page.keyboard.press('Backspace')
    else await page.keyboard.type(text)
    await expect(editor).toHaveValue(text)      // setup: the keys went into this field
}

async function typeIn(page: Page, cell: Locator, text: string): Promise<void> {
    if (!(await editorIn(cell).isVisible())) await cell.click()
    await typeOver(page, editorIn(cell), text)
}

// Whether Enter closes the cell isn't settled by the SPEC, so the tests leave it before they read the amount it shows
async function enter(page: Page, cell: Locator, text: string): Promise<void> {
    await typeIn(page, cell, text)
    await page.keyboard.press('Enter')
}

// The stored entry, with no save on its way
const saved = (page: Page, register: RegisterPage, description: string) =>
    register.row(description).locator.and(page.locator('[data-tx-id]:not([aria-busy="true"])')).waitFor()

type CellResult = { message: boolean; messageGoneAfterEscape: boolean; stored: Amounts; sent: string[]; onScreen: number | string }

// Types the text, presses Enter, looks, then presses Escape and looks at the cell again. After Escape no message is
// left (SPEC §16), so the next one can't be mistaken for this one.
async function tryAmount(page: Page, cell: Locator, id: string, text: string, sent: string[]): Promise<CellResult> {
    if (await messageIn(cell).count() > 0) throw new Error('Precondition failed: the cell already shows a message')
    const before = sent.length
    await enter(page, cell, text)
    const message = await comes(messageIn(cell))
    await page.keyboard.press('Escape')
    const messageGoneAfterEscape = await goes(messageIn(cell))
    await goes(editorIn(cell))
    const onScreen = await shown(cell)
    return { message, messageGoneAfterEscape, stored: await storedAmounts(id), sent: sent.slice(before), onScreen }
}

const refused = (stored: Amounts): CellResult =>
    ({ message: true, messageGoneAfterEscape: true, stored, sent: [], onScreen: stored.debit ?? stored.credit ?? '' })

// Types a description in the first blank row (its Date starts as today, SPEC §11) and opens its Debit
async function startEntry(page: Page, register: RegisterPage, description: string): Promise<Locator> {
    const descriptionCell = register.firstBlankCell('description')
    const blankDebit = register.firstBlankCell('debit')
    await descriptionCell.click()
    await descriptionCell.getByRole('textbox').or(descriptionCell.getByRole('combobox')).waitFor()
    await page.keyboard.type(description)
    await blankDebit.click()
    await editorIn(blankDebit).waitFor()
    await expect(descriptionCell).toContainText(description)        // setup
    return register.cell(description, 'debit')
}

/* ---------- The opening balance in the register ---------- */
const openingRow = (page: Page) => page.getByRole('row').filter({ hasText: 'Opening Balance' })

async function openPencil(page: Page): Promise<Locator> {
    await page.getByRole('button', { name: 'Edit opening balance' }).click()
    const editor = openingRow(page).getByRole('textbox')
    await editor.waitFor()
    return editor
}

const pencilButton = (page: Page, sign: '✓' | '✕') => openingRow(page).getByRole('button').filter({ hasText: sign })

type SaveWith = 'Enter' | '✓'
const save = (page: Page, how: SaveWith) => (how === 'Enter' ? page.keyboard.press('Enter') : pencilButton(page, how).click())

type OpeningResult = { message: boolean; field: string; stored: number[]; sent: string[]; onScreen: number | string }

async function tryOpening(page: Page, register: RegisterPage, seed: SeededAccount, text: string, how: SaveWith, sent: string[]): Promise<OpeningResult> {
    const editor = await openPencil(page)
    if (await messageIn(openingRow(page)).count() > 0) throw new Error('Precondition failed: the opening balance already shows a message')
    const before = sent.length
    await typeOver(page, editor, text)
    await save(page, how)
    const message = await comes(messageIn(openingRow(page)))
    const field = await fieldText(editor)
    if (await editor.isVisible()) await editor.press('Escape')
    await goes(editor)
    const onScreen = await shown(register.openingBalance)
    return { message, field, stored: await storedOpenings(seed), sent: sent.slice(before), onScreen }
}

// SPEC §17: not saved, a message by the field, and the field stays open with its text
const openingRefused = (seed: SeededAccount, text: string): OpeningResult =>
    ({ message: true, field: text, stored: [seed.openingBalance], sent: [], onScreen: seed.openingBalance })

async function saveOpening(page: Page, text: string, how: SaveWith = 'Enter'): Promise<void> {
    await typeOver(page, await openPencil(page), text)
    await save(page, how)
}

/* ---------- The Initialize form ---------- */
async function openInitialize(page: Page): Promise<RegisterPage> {
    await page.goto('/')
    const register = new RegisterPage(page)
    await register.initializeContainer.waitFor()
    return register
}

// The form shows only for an account without a register, so the seeded one goes first, before the page is loaded
async function startWithoutRegister(page: Page, seed: SeededAccount): Promise<RegisterPage> {
    const { error } = await supabaseAdmin.from('registers').delete().eq('id', seed.registerId)
    if (error) throw new Error(`Could not delete the seeded register: ${error.message}`)
    return openInitialize(page)
}

const initializeField = (page: Page) => page.getByPlaceholder('$0.00')

async function create(page: Page, text: string): Promise<void> {
    await typeOver(page, initializeField(page), text)
    await page.getByRole('button', { name: 'Create Register' }).click()
}

type InitializeResult = { message: boolean; field: string; stored: number[]; sent: string[] }

async function tryInitialize(page: Page, seed: SeededAccount, text: string, sent: string[]): Promise<InitializeResult> {
    await openInitialize(page)      // loaded anew, so no earlier message is left
    if (await messageIn(page).count() > 0) throw new Error('Precondition failed: the form already shows a message')
    const before = sent.length
    await create(page, text)
    const message = await comes(messageIn(page).first())
    return { message, field: await fieldText(initializeField(page)), stored: await storedOpenings(seed), sent: sent.slice(before) }
}

test.describe('#148 probe: an amount that is not a proper number is refused', () => {
    /* ---------- Debit and Credit of a stored entry ---------- */

    test('P1: Debit refuses every typo in the issue\'s table', async ({ page, seed }) => {
        const { register, ids, sent } = await openWithEntries(page, seed)
        const cell = register.cell(BILL, 'debit')
        for (const text of ISSUE_TYPOS) {
            expect(await tryAmount(page, cell, ids.bill, text, sent), `P1: Debit ${quote(text)} is refused, 100 is kept`).toEqual(refused(debit(100)))
        }
        await enter(page, cell, '110')
        await expect.poll(() => storedAmounts(ids.bill), 'P1: a good Debit is saved after the typos').toEqual(debit(110))
    })

    test('P2: Credit refuses every typo in the issue\'s table', async ({ page, seed }) => {
        const { register, ids, sent } = await openWithEntries(page, seed)
        const cell = register.cell(PAY, 'credit')
        for (const text of ISSUE_TYPOS) {
            expect(await tryAmount(page, cell, ids.pay, text, sent), `P2: Credit ${quote(text)} is refused, 50 is kept`).toEqual(refused(credit(50)))
        }
        await enter(page, cell, '60')
        await expect.poll(() => storedAmounts(ids.pay), 'P2: a good Credit is saved after the typos').toEqual(credit(60))
    })

    test('P3: more than 2 decimals is refused, never rounded', async ({ page, seed }) => {
        const { register, ids, sent } = await openWithEntries(page, seed)
        const debitCell = register.cell(BILL, 'debit')
        const creditCell = register.cell(PAY, 'credit')
        for (const text of TOO_MANY_DECIMALS) {
            expect(await tryAmount(page, debitCell, ids.bill, text, sent), `P3: Debit ${quote(text)} is refused, 100 is kept`).toEqual(refused(debit(100)))
        }
        for (const text of ['12.345', '0.001']) {
            expect(await tryAmount(page, creditCell, ids.pay, text, sent), `P3: Credit ${quote(text)} is refused, 50 is kept`).toEqual(refused(credit(50)))
        }
        await enter(page, debitCell, '12.34')
        await expect.poll(() => storedAmounts(ids.bill), 'P3: "12.34", with 2 decimals, is saved').toEqual(debit(12.34))
    })

    test('P4: a comma is accepted only as a thousands separator', async ({ page, seed }) => {
        const { register, ids, sent } = await openWithEntries(page, seed)
        const debitCell = register.cell(BILL, 'debit')
        const creditCell = register.cell(PAY, 'credit')
        for (const text of BAD_COMMAS) {
            expect(await tryAmount(page, debitCell, ids.bill, text, sent), `P4: Debit ${quote(text)} is refused, 100 is kept`).toEqual(refused(debit(100)))
        }
        expect(await tryAmount(page, creditCell, ids.pay, '1,23', sent), 'P4: Credit "1,23" is refused, 50 is kept').toEqual(refused(credit(50)))

        for (const [text, amount] of [['1,234.50', 1234.5], ['2,500.00', 2500], ['1,234,567.89', 1234567.89]] as const) {
            await enter(page, debitCell, text)
            await expect.poll(() => storedAmounts(ids.bill), `P4: Debit ${quote(text)} is saved as ${amount}`).toEqual(debit(amount))
            await clickOutside(page)
            await expect.poll(() => shown(debitCell), `P4: Debit ${quote(text)} shows as ${amount}`).toBe(amount)
            await saved(page, register, BILL)
        }
    })

    test('P5: any other text that is not one whole amount is refused', async ({ page, seed }) => {
        const { register, ids, sent } = await openWithEntries(page, seed)
        const debitCell = register.cell(BILL, 'debit')
        const creditCell = register.cell(PAY, 'credit')
        for (const text of OTHER_JUNK) {
            expect(await tryAmount(page, debitCell, ids.bill, text, sent), `P5: Debit ${quote(text)} is refused, 100 is kept`).toEqual(refused(debit(100)))
        }
        for (const text of ['1e3', 'abc']) {
            expect(await tryAmount(page, creditCell, ids.pay, text, sent), `P5: Credit ${quote(text)} is refused, 50 is kept`).toEqual(refused(credit(50)))
        }
        await enter(page, debitCell, '110')
        await expect.poll(() => storedAmounts(ids.bill), 'P5: a good Debit is saved after the refused ones').toEqual(debit(110))
    })

    test('P6: normal amounts in Debit are saved exactly as typed', async ({ page, seed }) => {
        const { register, ids } = await openWithEntries(page, seed)
        const cell = register.cell(BILL, 'debit')
        for (const [text, amount] of GOOD) {
            await enter(page, cell, text)
            await expect.poll(() => storedAmounts(ids.bill), `P6: Debit ${quote(text)} is saved as ${amount}`).toEqual(debit(amount))
            await expect(messageIn(cell), `P6: Debit ${quote(text)} gets no message`).toHaveCount(0)
            await clickOutside(page)
            await expect.poll(() => shown(cell), `P6: Debit ${quote(text)} shows as ${amount}`).toBe(amount)
            await saved(page, register, BILL)
        }
    })

    test('P7: normal amounts in Credit are saved exactly as typed', async ({ page, seed }) => {
        const { register, ids } = await openWithEntries(page, seed)
        const cell = register.cell(PAY, 'credit')
        for (const [text, amount] of GOOD) {
            await enter(page, cell, text)
            await expect.poll(() => storedAmounts(ids.pay), `P7: Credit ${quote(text)} is saved as ${amount}`).toEqual(credit(amount))
            await expect(messageIn(cell), `P7: Credit ${quote(text)} gets no message`).toHaveCount(0)
            await clickOutside(page)
            await expect.poll(() => shown(cell), `P7: Credit ${quote(text)} shows as ${amount}`).toBe(amount)
            await saved(page, register, PAY)
        }
    })

    test('P8: 0 and negative amounts are refused in Debit and Credit', async ({ page, seed }) => {
        const { register, ids, sent } = await openWithEntries(page, seed)
        const debitCell = register.cell(BILL, 'debit')
        const creditCell = register.cell(PAY, 'credit')
        for (const text of ZERO_OR_NEGATIVE) {
            expect(await tryAmount(page, debitCell, ids.bill, text, sent), `P8: Debit ${quote(text)} is refused, 100 is kept`).toEqual(refused(debit(100)))
            expect(await tryAmount(page, creditCell, ids.pay, text, sent), `P8: Credit ${quote(text)} is refused, 50 is kept`).toEqual(refused(credit(50)))
        }
        await enter(page, debitCell, '0.01')
        await expect.poll(() => storedAmounts(ids.bill), 'P8: "0.01", the smallest amount, is saved').toEqual(debit(0.01))
    })

    test('P9: emptying a Debit or a Credit still clears it and frees the other one', async ({ page, seed }) => {
        const { register, ids } = await openWithEntries(page, seed)
        const [billDebit, billCredit] = [register.cell(BILL, 'debit'), register.cell(BILL, 'credit')]
        await enter(page, billDebit, '')
        await expect(messageIn(billDebit), 'P9: the emptied Debit gets no message').toHaveCount(0)
        // Stays in the row: an entry can't be left with neither amount (SPEC §17), and what then happens isn't #148's
        await billCredit.click()
        await expect(editorIn(billDebit), 'P9: leaving an emptied Debit closes the cell').toHaveCount(0)
        await expect(billDebit, 'P9: the emptied Debit shows no amount').not.toHaveText(/\d/)
        await saved(page, register, BILL)
        await billCredit.click()
        await expect(editorIn(billCredit), 'P9: Credit can be typed in once Debit is empty').toBeVisible()
        await enter(page, billCredit, '40')
        await expect.poll(() => storedAmounts(ids.bill), 'P9: the entry is now a Credit of 40 only').toEqual(credit(40))
        await expect(register.row(BILL).balance, 'P9: the running balance counts the Credit of 40').toHaveText(money(1040))
        await saved(page, register, BILL)

        const [payDebit, payCredit] = [register.cell(PAY, 'debit'), register.cell(PAY, 'credit')]
        await enter(page, payCredit, '')
        await expect(messageIn(payCredit), 'P9: the emptied Credit gets no message').toHaveCount(0)
        await payDebit.click()
        await expect(editorIn(payCredit), 'P9: leaving an emptied Credit closes the cell').toHaveCount(0)
        await expect(payCredit, 'P9: the emptied Credit shows no amount').not.toHaveText(/\d/)
        await saved(page, register, PAY)
        await payDebit.click()
        await expect(editorIn(payDebit), 'P9: Debit can be typed in once Credit is empty').toBeVisible()
        await enter(page, payDebit, '30')
        await expect.poll(() => storedAmounts(ids.pay), 'P9: the entry is now a Debit of 30 only').toEqual(debit(30))
        await expect(register.row(PAY).balance, 'P9: the running balance counts the Debit of 30').toHaveText(money(1010))
    })

    /* ---------- A new entry ---------- */

    test('P10: a new entry with a mistyped amount is not stored, and is stored once the amount is fixed', async ({ page, seed }) => {
        const sent = watchWrites(page)
        const register = await openRegister(page)
        for (const [description, typo, fixed, amount] of [
            ['Alpha store', '1o0', '100', 100], ['Bravo fuel', '25,00', '25.00', 25], ['Cobalt paint', '12.345', '12.34', 12.34],
        ] as const) {
            const before = sent.length
            const cell = await startEntry(page, register, description)
            await enter(page, cell, typo)
            await expect(messageIn(cell), `P10: a new entry's Debit ${quote(typo)} gets a message`).toBeVisible()
            expect(await storedEntries(seed, description), `P10: a new entry with Debit ${quote(typo)} is not stored`).toEqual([])
            expect(sent.slice(before), `P10: nothing is sent for a new entry with Debit ${quote(typo)}`).toEqual([])

            await enter(page, cell, fixed)
            await expect.poll(() => storedEntries(seed, description), `P10: once fixed to ${quote(fixed)} it is stored, once`).toEqual([debit(amount)])
            await expect(messageIn(cell), 'P10: the message is gone once the amount is fixed').toHaveCount(0)
            await clickOutside(page)
            await saved(page, register, description)
            await expect.poll(() => shown(cell), `P10: the stored entry shows ${amount}`).toBe(amount)
        }
        await expect(register.actualBalance, 'P10: the Actual balance counts the fixed amounts').toHaveText(money(862.66))
    })

    test('P11: leaving a new row with a mistyped amount does not store it', async ({ page, seed }) => {
        const sent = watchWrites(page)
        const register = await openRegister(page)
        const description = 'Delta tools'
        const cell = await startEntry(page, register, description)
        await typeIn(page, cell, '25,00')
        await clickOutside(page)
        await expect(messageIn(cell), 'P11: leaving the new row with "25,00" shows a message').toBeVisible()
        expect(await storedEntries(seed, description), 'P11: the new row left with "25,00" is not stored').toEqual([])
        expect(sent, 'P11: nothing is sent for the new row').toEqual([])
        await expect(messageIn(cell), 'P11: the message goes by itself').toHaveCount(0)
        await expect(cell, 'P11: the Debit is empty again').not.toHaveText(/\d/)
        await expect(register.actualBalance, 'P11: the Actual balance has not moved').toHaveText(money(1000))

        await enter(page, cell, '25')
        await expect.poll(() => storedEntries(seed, description), 'P11: with a good amount it is stored, once').toEqual([debit(25)])
    })

    /* ---------- Leaving, fixing, balances ---------- */

    test('P12: leaving a cell with a mistyped amount keeps the old value and shows the message', async ({ page, seed }) => {
        const { register, ids, sent } = await openWithEntries(page, seed)
        const cell = register.cell(BILL, 'debit')

        await typeIn(page, cell, '1o0')
        await clickOutside(page)
        await expect(messageIn(cell), 'P12: a click outside the register with "1o0" shows a message').toBeVisible()
        await expect(editorIn(cell), 'P12: the cell left with "1o0" is closed').toHaveCount(0)
        expect(await storedAmounts(ids.bill), 'P12: after leaving with "1o0", 100 is still stored').toEqual(debit(100))
        await expect.poll(() => shown(cell), 'P12: after leaving with "1o0", 100 is on screen, with no message left').toBe(100)

        await typeIn(page, cell, '12.345')
        await register.cell(BILL, 'notes').click()
        await expect(messageIn(cell), 'P12: a click on another cell with "12.345" shows a message').toBeVisible()
        expect(await storedAmounts(ids.bill), 'P12: after leaving with "12.345", 100 is still stored').toEqual(debit(100))
        await register.cancelTyping()       // closes the Notes cell
        await expect.poll(() => shown(cell), 'P12: after leaving with "12.345", 100 is on screen, with no message left').toBe(100)

        await typeIn(page, cell, '25,00')
        await page.keyboard.press('Tab')
        await expect(messageIn(cell), 'P12: Tab with "25,00" shows a message').toBeVisible()
        expect(await storedAmounts(ids.bill), 'P12: after Tab with "25,00", 100 is still stored').toEqual(debit(100))
        expect(sent, 'P12: nothing was sent').toEqual([])

        await page.reload()
        await expect.poll(() => shown(cell), 'P12: after a reload, 100 is on screen').toBe(100)
        await typeIn(page, cell, '110')
        await clickOutside(page)
        await expect.poll(() => storedAmounts(ids.bill), 'P12: leaving with a good amount saves it').toEqual(debit(110))
    })

    test('P13: a refused amount moves no running balance and not the Actual balance', async ({ page, seed }) => {
        const { register, ids, sent } = await openWithEntries(page, seed)
        const cell = register.cell(BILL, 'debit')
        await expect(register.actualBalance).toHaveText(money(925))     // setup: 1000 - 100 + 50 - 25

        for (const text of ['1o0', '25,00', '12.345']) {
            await enter(page, cell, text)
            await expect(messageIn(cell), `P13: Debit ${quote(text)} gets a message`).toBeVisible()
            await expect(register.row(BILL).balance, `P13: its own running balance stays with ${quote(text)}`).toHaveText(money(900))
            await expect(register.row(PAY).balance, `P13: the next running balance stays with ${quote(text)}`).toHaveText(money(950))
            await expect(register.row(FOOD).balance, `P13: the last running balance stays with ${quote(text)}`).toHaveText(money(925))
            await expect(register.actualBalance, `P13: the Actual balance stays with ${quote(text)}`).toHaveText(money(925))
            await page.keyboard.press('Escape')
            await expect(messageIn(cell), 'P13: Escape takes the message away').toHaveCount(0)
            await expect(register.actualBalance, `P13: the Actual balance stays after Escape from ${quote(text)}`).toHaveText(money(925))
        }
        expect(sent, 'P13: nothing was sent').toEqual([])
        await page.reload()
        await expect(register.row(BILL).balance, 'P13: its own running balance is the same after a reload').toHaveText(money(900))
        await expect(register.actualBalance, 'P13: the Actual balance is the same after a reload').toHaveText(money(925))

        await enter(page, cell, '110')
        await expect.poll(() => storedAmounts(ids.bill), 'P13: a good amount is saved').toEqual(debit(110))
        await expect(register.row(BILL).balance, 'P13: a good amount moves its own running balance').toHaveText(money(890))
        await expect(register.row(FOOD).balance, 'P13: a good amount moves the last running balance').toHaveText(money(915))
        await expect(register.actualBalance, 'P13: a good amount moves the Actual balance').toHaveText(money(915))
    })

    test('P14: a refused amount can be fixed in place, and the message goes', async ({ page, seed }) => {
        const { register, ids, sent } = await openWithEntries(page, seed)
        const cell = register.cell(BILL, 'debit')
        await enter(page, cell, '12.5.0')
        await expect(messageIn(cell), 'P14: Debit "12.5.0" gets a message').toBeVisible()
        expect(await storedAmounts(ids.bill), 'P14: with "12.5.0", 100 is still stored').toEqual(debit(100))
        expect(sent, 'P14: with "12.5.0" nothing is sent').toEqual([])
        await enter(page, cell, '12.50')
        await expect.poll(() => storedAmounts(ids.bill), 'P14: fixed to "12.50" it is saved').toEqual(debit(12.5))
        await expect(messageIn(cell), 'P14: the message is gone').toHaveCount(0)
        await clickOutside(page)
        await expect.poll(() => shown(cell), 'P14: the fixed amount is on screen').toBe(12.5)
    })

    /* ---------- The opening balance, with the pencil ---------- */

    test('P15: the opening balance refuses typos with a message and keeps the old value (Enter)', async ({ page, seed }) => {
        const sent = watchWrites(page)
        const register = await openRegister(page)
        for (const text of [...ISSUE_TYPOS, '1o00', '1,23', '12.345', '0.001', '-12.345', '-25,00', '-1o0', '--5', '1e3', 'abc']) {
            expect(await tryOpening(page, register, seed, text, 'Enter', sent), `P15: opening ${quote(text)} is refused, 1000 is kept`).toEqual(openingRefused(seed, text))
        }
        await page.reload()
        await expect.poll(() => shown(register.openingBalance), 'P15: after a reload the opening is still 1000').toBe(1000)
        await expect(register.actualBalance, 'P15: after a reload the Actual balance is still 1000').toHaveText(money(1000))
        await saveOpening(page, '1250.75')
        await expect.poll(() => storedOpenings(seed), 'P15: a good opening is saved after the typos').toEqual([1250.75])
    })

    test('P16: the opening balance\'s ✓ button refuses the same things, and saves a fixed one', async ({ page, seed }) => {
        const sent = watchWrites(page)
        const register = await openRegister(page)
        for (const text of ['1o00', '25,00', '12.345']) {
            expect(await tryOpening(page, register, seed, text, '✓', sent), `P16: opening ${quote(text)} with ✓ is refused, 1000 is kept`).toEqual(openingRefused(seed, text))
        }
        const editor = await openPencil(page)
        await typeOver(page, editor, '12.5.0')
        await save(page, '✓')
        await expect(messageIn(openingRow(page)), 'P16: opening "12.5.0" with ✓ gets a message').toBeVisible()
        await typeOver(page, editor, '1,250.75')
        await save(page, '✓')
        await expect.poll(() => storedOpenings(seed), 'P16: fixed to "1,250.75" it is saved').toEqual([1250.75])
        await expect.poll(() => shown(register.openingBalance), 'P16: the fixed opening is on screen').toBe(1250.75)
        await expect(messageIn(openingRow(page)), 'P16: the message is gone').toHaveCount(0)
    })

    test('P17: the opening balance accepts normal amounts', async ({ page, seed }) => {
        const register = await openRegister(page)
        for (const [text, amount] of [['1,234.50', 1234.5], ['25', 25], ['$2,500.00', 2500], ['.50', 0.5], ['  750.25 ', 750.25], ['1234.5', 1234.5]] as const) {
            await saveOpening(page, text)
            await expect.poll(() => storedOpenings(seed), `P17: opening ${quote(text)} is saved as ${amount}`).toEqual([amount])
            await expect.poll(() => shown(register.openingBalance), `P17: opening ${quote(text)} shows as ${amount}`).toBe(amount)
            await expect.poll(() => shown(register.actualBalance), `P17: opening ${quote(text)} moves the Actual balance to ${amount}`).toBe(amount)
            await expect(messageIn(openingRow(page)), `P17: opening ${quote(text)} gets no message`).toHaveCount(0)
        }
    })

    test('P18: the opening balance accepts 0', async ({ page, seed }) => {
        const register = await openRegister(page)
        await saveOpening(page, '0')
        await expect.poll(() => storedOpenings(seed), 'P18: opening "0" is saved').toEqual([0])
        await expect.poll(() => shown(register.openingBalance), 'P18: opening "0" is on screen').toBe(0)
        await expect.poll(() => shown(register.actualBalance), 'P18: the Actual balance is 0').toBe(0)
        await expect(messageIn(openingRow(page)), 'P18: opening "0" gets no message').toHaveCount(0)
    })

    test('P19: the opening balance accepts a negative amount', async ({ page, seed }) => {
        const register = await openRegister(page)
        for (const [text, amount] of [['-25.00', -25], ['-1,234.56', -1234.56]] as const) {
            await saveOpening(page, text)
            await expect.poll(() => storedOpenings(seed), `P19: opening ${quote(text)} is saved as ${amount}`).toEqual([amount])
            await expect.poll(() => shown(register.openingBalance), `P19: opening ${quote(text)} is on screen as ${amount}`).toBe(amount)
            await expect(messageIn(openingRow(page)), `P19: opening ${quote(text)} gets no message`).toHaveCount(0)
        }
    })

    test('P20: cancelling after a refusal keeps the old opening balance, and opening it again shows no old message', async ({ page, seed }) => {
        const sent = watchWrites(page)
        const register = await openRegister(page)
        for (const how of ['Escape', '✕'] as const) {
            const editor = await openPencil(page)
            await typeOver(page, editor, '1o00')
            await page.keyboard.press('Enter')
            await expect(messageIn(openingRow(page)), `P20: opening "1o00" gets a message (before ${how})`).toBeVisible()
            if (how === 'Escape') await editor.press('Escape')
            else await pencilButton(page, '✕').click()
            await expect(editor, `P20: ${how} closes the field`).toHaveCount(0)
            await expect.poll(() => shown(register.openingBalance), `P20: after ${how} the opening is 1000 on screen`).toBe(1000)
            expect(await storedOpenings(seed), `P20: after ${how} 1000 is still stored`).toEqual([1000])

            const again = await openPencil(page)
            // Read at once: a message that goes by itself after a while would pass a check that waits
            expect(await messageIn(openingRow(page)).count(), `P20: opened again after ${how}, no old message shows`).toBe(0)
            expect(Number((await again.inputValue()).replace(/[$,]/g, '')), `P20: opened again after ${how}, the field holds 1000`).toBe(1000)
            await again.press('Escape')
            await again.waitFor({ state: 'detached' })
        }
        expect(sent, 'P20: nothing was sent').toEqual([])
    })

    /* ---------- The opening balance, in the Initialize form ---------- */

    test('P21: the Initialize form refuses typos with a message and creates no register', async ({ page, seed }) => {
        const sent = watchWrites(page)
        const register = await startWithoutRegister(page, seed)
        for (const text of [...ISSUE_TYPOS, '1o00', '1,23', '12.345', '0.001', '-12.345', '1e3']) {
            expect(await tryInitialize(page, seed, text, sent), `P21: Initialize with ${quote(text)} is refused, no register`).toEqual({ message: true, field: text, stored: [], sent: [] })
            await expect(register.initializeContainer, `P21: with ${quote(text)} the form stays`).toBeVisible()
        }
        await create(page, '1,250.75')      // in the form that still shows the last refusal
        await expect.poll(() => storedOpenings(seed), 'P21: once fixed, one register is created with 1250.75').toEqual([1250.75])
        await expect.poll(() => shown(register.openingBalance), 'P21: the new register shows 1250.75').toBe(1250.75)
    })

    test('P22: the Initialize form accepts a normal amount', async ({ page, seed }) => {
        const register = await startWithoutRegister(page, seed)
        await create(page, ' $1,234.50 ')
        await expect.poll(() => storedOpenings(seed), 'P22: Initialize with " $1,234.50 " creates one register with 1234.5').toEqual([1234.5])
        await expect.poll(() => shown(register.openingBalance), 'P22: the new register opens with 1234.5').toBe(1234.5)
        await expect.poll(() => shown(register.actualBalance), 'P22: the Actual balance is 1234.5').toBe(1234.5)
    })

    test('P23: the Initialize form accepts 0', async ({ page, seed }) => {
        const register = await startWithoutRegister(page, seed)
        await create(page, '0')
        await expect.poll(() => storedOpenings(seed), 'P23: Initialize with "0" creates one register with 0').toEqual([0])
        await expect.poll(() => shown(register.openingBalance), 'P23: the new register opens with 0').toBe(0)
    })

    test('P24: the Initialize form accepts a negative amount', async ({ page, seed }) => {
        const register = await startWithoutRegister(page, seed)
        await create(page, '-25.00')
        await expect.poll(() => storedOpenings(seed), 'P24: Initialize with "-25.00" creates one register with -25').toEqual([-25])
        await expect.poll(() => shown(register.openingBalance), 'P24: the new register opens with -25').toBe(-25)
    })
})
