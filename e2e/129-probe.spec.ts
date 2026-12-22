import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/register'
import type { SeededAccount, SeedTransactionInput } from './fixtures/seed'
import { supabaseAdmin } from './fixtures/supabase-admin'
import type { RegisterPage } from './pages/RegisterPage'
import { money } from './support/money'

// Throwaway proof for #129. Oracle: the issue's acceptance criteria, then SPEC §16 "Sorting by Column", §11, §9 Formula D, §7.

// Headless Chromium hides scrollbars, so a scrollbar that comes or goes would move nothing here. A user's takes room.
test.use({ viewport: { width: 1440, height: 900 }, launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })
test.describe.configure({ timeout: 90_000 })

const COLUMNS = [
    'Check #', 'Date', 'Description', 'Status', 'Debit (–)', 'Credit (+)', 'Balance', 'Notes', 'Confirmation #', 'Sched. Date',
] as const
type ColumnName = (typeof COLUMNS)[number]
const DEBIT: ColumnName = 'Debit (–)'
const CREDIT: ColumnName = 'Credit (+)'

// The month seedMonth makes, in register order
const START = ['Paycheck', 'water bill', 'Groceries', 'apple store', 'Voided dup', 'Rent check', 'Bakery', 'Old transfer']
const DEBIT_ASC = ['Groceries', 'Bakery', 'apple store', 'Voided dup', 'water bill', 'Rent check', 'Paycheck', 'Old transfer']
const DEBIT_DESC = ['water bill', 'Rent check', 'Voided dup', 'apple store', 'Groceries', 'Bakery', 'Paycheck', 'Old transfer']

// Formula D by hand, over register order: opening 1000, +500, -100, -9, -12.50, void, -100, -9, +20
const BALANCES = {
    'Paycheck': money(1500),
    'water bill': money(1400),
    'Groceries': money(1391),
    'apple store': money(1378.5),
    'Voided dup': '—',
    'Rent check': money(1278.5),
    'Bakery': money(1269.5),
    'Old transfer': money(1289.5),
}
const ACTUAL = 1289.5
const AVAILABLE = 1400      // cleared only: 1000 + 500 - 100

type DbRow = {
    id: string; date: string; description: string; row_order: number; status: string
    debit: number | null; credit: number | null; notes: string | null
}

const iso = (year: number, month: number, day: number) =>
    `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`

const inOrder = (descriptions: string[]) => descriptions.map((d) => new RegExp(d))

const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/probe-shots/shot-${name}.png` })

async function seedMonth(page: Page, seed: SeededAccount): Promise<void> {
    const on = (day: number) => iso(seed.year, seed.month, day)
    const rows: SeedTransactionInput[] = [
        { date: on(5), description: 'Paycheck', credit: 500, status: 'cleared' },
        { date: on(6), description: 'water bill', debit: 100, checkNumber: 100 },
        { date: on(6), description: 'Groceries', debit: 9, status: 'pending', checkNumber: 12 },
        { date: on(6), description: 'apple store', debit: 12.5 },
        { date: on(6), description: 'Voided dup', debit: 50, status: 'void' },
        { date: on(8), description: 'Rent check', debit: 100, status: 'cleared', checkNumber: 9 },
        // A year away either side, so neither status can change with the day the test runs
        { date: on(10), description: 'Bakery', debit: 9, status: 'scheduled', scheduledDate: iso(seed.year + 1, seed.month, 1) },
        { date: on(12), description: 'Old transfer', credit: 20, status: 'in_flight', scheduledDate: iso(seed.year - 1, seed.month, 1) },
    ]
    await seed.insertTransactions(rows)
    await page.reload()     // the register fixture loaded the page before the rows existed
    await page.locator('tr[data-tx-id]').nth(rows.length - 1).waitFor()
}

// As SPEC §11 orders them: by date, then row_order
async function dbRows(registerId: string): Promise<DbRow[]> {
    const { data, error } = await supabaseAdmin
        .from('transactions')
        .select('id, date, description, row_order, status, debit, credit, notes')
        .eq('register_id', registerId)
        .order('date')
        .order('row_order')
    if (error) throw new Error(`Could not read the transactions: ${error.message}`)
    return data as DbRow[]
}
const dbOrder = async (registerId: string) => (await dbRows(registerId)).map((r) => r.description)
const dbRow = async (registerId: string, description: string) =>
    (await dbRows(registerId)).find((r) => r.description === description)

const headerButton = (register: RegisterPage, column: ColumnName) =>
    register.tableHeader.getByRole('button', { name: column, exact: true })
const header = (page: Page, register: RegisterPage, column: ColumnName) =>
    register.tableHeader.getByRole('columnheader').filter({ has: page.getByRole('button', { name: column, exact: true }) })
const sortedHeaders = (register: RegisterPage) =>
    register.tableHeader.locator('[aria-sort="ascending"], [aria-sort="descending"]')

const clearSort = (page: Page) => page.getByRole('button', { name: 'Clear sort' })
// The line above the grid: the nearest element that holds both the button and the text
const sortLine = (page: Page) => clearSort(page).locator('xpath=ancestor::*[contains(., "Sorted by")][1]')
const addRowsButton = (page: Page) => page.getByRole('button', { name: /Add 50 rows/ })

// What each entry shows as its balance, by description, wherever the row is on screen
const shownBalances = (register: RegisterPage): Promise<Record<string, string>> =>
    register.entryRows.evaluateAll((rows) =>
        Object.fromEntries(rows.map((row) => {
            const text = (cell: string) => row.querySelector(`[data-cell="${cell}"]`)?.textContent?.trim() ?? ''
            return [text('description'), text('balance')]
        })),
    )

// Clicks the row's number and waits until the row is selected, so the next keys reach it
async function selectRow(page: Page, row: Locator): Promise<void> {
    await row.getByRole('rowheader').click()
    await row.and(page.locator('[aria-selected="true"]')).waitFor()
}

async function pressOnRow(page: Page, row: Locator, key: string): Promise<void> {
    await selectRow(page, row)
    await page.keyboard.press(key)
}

// A click opens the cell; the key goes to it with its text unchanged
async function pressInClickedCell(page: Page, register: RegisterPage, cell: Locator, key: string): Promise<void> {
    await cell.click()
    await register.cellEditors.waitFor()
    await page.keyboard.press(key)
}

// Clicking a cell opens it; Escape then leaves the focus on the cell with nothing being edited
async function focusCell(page: Page, register: RegisterPage, cell: Locator): Promise<void> {
    await cell.click()
    await register.cellEditors.waitFor()
    await register.cancelTyping()
    await cell.and(page.locator(':focus-within')).waitFor()
}

// A click on plain text above the register, so the focus leaves the grid and goes nowhere else
async function leaveGrid(page: Page, register: RegisterPage): Promise<void> {
    await page.getByText('Actual Balance', { exact: true }).click()
    await register.registerScroll.and(page.locator(':focus-within')).waitFor({ state: 'detached' })
}

const savesDone = (page: Page) => page.locator('[data-tx-id][aria-busy]').first().waitFor({ state: 'detached' })

// Tab saves the cell being left, so text that got into it by mistake reaches the database before it is read
async function tabAway(page: Page): Promise<void> {
    await page.keyboard.press('Tab')
    await savesDone(page)
}

// Needs the test to have granted the clipboard permissions
const putOnClipboard = (page: Page, text: string) => page.evaluate((t) => navigator.clipboard.writeText(t), text)

// Lets the page draw what the last action caused, before checking that something is not there
const nextPaint = (page: Page) =>
    page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

const refusal = (page: Page) => page.getByRole('alert').filter({ hasText: /sort/i })

// Screen positions (1-based) of the rows that have a visible dashed outline
const dashedRows = (register: RegisterPage) =>
    register.bodyRows.evaluateAll((rows) =>
        rows.flatMap((row, i) => {
            const { outlineStyle, outlineWidth } = getComputedStyle(row)
            return outlineStyle === 'dashed' && parseFloat(outlineWidth) > 0 ? [i + 1] : []
        }),
    )

// Every write to the entries from here on, so "nothing was saved" doesn't rest on when the database is read
function recordWrites(page: Page): string[] {
    const writes: string[] = []
    page.on('request', (request) => {
        const { pathname } = new URL(request.url())
        if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method()) && /\/rest\/v1\/(transactions|audit_log|rpc\/)/.test(pathname)) {
            writes.push(`${request.method()} ${pathname}`)
        }
    })
    return writes
}

const rowMenuItems = (page: Page) => page.getByRole('menuitem', { name: /cut|copy|paste/i })
// The menu closes when the register scrolls, so the row is brought into view and at rest before the click
async function rightClick(register: RegisterPage, description: string): Promise<void> {
    const cell = register.cell(description, 'description')
    await cell.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await restingScrollTop(register)
    await cell.click({ button: 'right' })
}

// Presses the key until the element has the focus, as someone without a mouse would. The spec checks that it got there.
async function pressUntilFocused(page: Page, target: Locator, key: 'Tab' | 'Shift+Tab'): Promise<void> {
    for (let i = 0; i < 80; i++) {
        await page.keyboard.press(key)
        if (await target.evaluate((el) => el === document.activeElement)) return
    }
}
const focusIsLost = (page: Page) => page.evaluate(() => !document.activeElement || document.activeElement === document.body)

// 60 entries, three a day from the 1st to the 20th. Debits run 1 to 60 in mixed order: Item 60 is 1 and Item 47 is 60.
async function seedLongMonth(page: Page, seed: SeededAccount): Promise<void> {
    await seed.insertTransactions(Array.from({ length: 60 }, (_, i) => ({
        date: iso(seed.year, seed.month, 1 + Math.floor(i / 3)),
        description: `Item ${String(i + 1).padStart(2, '0')}`,
        debit: (((i + 1) * 37) % 60) + 1,
    })))
    await page.reload()
    await page.locator('tr[data-tx-id]').nth(59).waitFor()
    await page.evaluate(async () => { await document.fonts.ready })     // a late font would change the measurements
}

// The scroll position once it has been the same for 10 frames
const restingScrollTop = (register: RegisterPage) =>
    register.registerScroll.evaluate((el) => new Promise<number>((done) => {
        let last = el.scrollTop
        let same = 0
        const look = () => {
            same = el.scrollTop === last ? same + 1 : 0
            last = el.scrollTop
            if (same >= 10) done(last)
            else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
    }))

const scrollToMiddle = (register: RegisterPage) =>
    register.row('Item 30').locator.evaluate((el) => el.scrollIntoView({ block: 'center' }))

// Where the first body row is, against the sticky header's cells and the scroll area
const firstRowPlace = (register: RegisterPage) =>
    register.registerScroll.evaluate((area) => {
        const row = area.querySelector('tbody tr')!.getBoundingClientRect()
        const headBottom = Math.max(...Array.from(area.querySelectorAll('thead th, thead td'), (c) => c.getBoundingClientRect().bottom))
        if (row.top < headBottom - 1) return 'under the header'
        return row.bottom > area.getBoundingClientRect().bottom + 1 ? 'below the visible part' : 'in view'
    })

// The same, once the list has stopped scrolling, so a scroll that comes just after the click is not missed
async function settledFirstRowPlace(register: RegisterPage): Promise<string> {
    await restingScrollTop(register)
    return firstRowPlace(register)
}

const scrollToEnd = (register: RegisterPage) =>
    register.registerScroll.evaluate((el) => { el.scrollTop = el.scrollHeight })

const headerWidths = (register: RegisterPage) =>
    register.tableHeader.getByRole('columnheader').evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().width))

// Columns whose width differs by more than 1px, as "column: before -> after"
const changedWidths = (before: number[], after: number[]) =>
    before.flatMap((width, i) => (Math.abs(width - after[i]) > 1 ? [`${i}: ${width} -> ${after[i]}`] : []))

type Place = { left: number; top: number }

// Where the header cells are, once they have been in the same place for 10 frames
const headerPlaces = (register: RegisterPage) =>
    register.tableHeader.getByRole('columnheader').evaluateAll((cells) => new Promise<Place[]>((done) => {
        const measure = () => cells.map((c) => {
            const { left, top } = c.getBoundingClientRect()
            return { left, top }
        })
        let last = measure()
        let same = 0
        const look = () => {
            const now = measure()
            same = JSON.stringify(now) === JSON.stringify(last) ? same + 1 : 0
            last = now
            if (same >= 10) done(last)
            else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
    }))

// Header cells whose left or top differs by more than 1px, as "cell: before -> after"
const movedHeaders = (before: Place[], after: Place[]) =>
    before.flatMap((b, i) => {
        const a = after[i]
        const moved = !a || Math.abs(a.left - b.left) > 1 || Math.abs(a.top - b.top) > 1
        return moved ? [`${i}: ${JSON.stringify(b)} -> ${JSON.stringify(a)}`] : []
    })

const rowsOverflow = (register: RegisterPage) =>
    register.registerScroll.evaluate((el) => el.scrollHeight > el.clientHeight)
const scrollbarWidth = (register: RegisterPage) =>
    register.registerScroll.evaluate((el) => {
        const { borderLeftWidth, borderRightWidth } = getComputedStyle(el)
        return el.getBoundingClientRect().width - el.clientWidth - parseFloat(borderLeftWidth) - parseFloat(borderRightWidth)
    })

// The arrow is the aria-hidden element in the header's button; the text is every other text node there
const arrowProblems = (page: Page, register: RegisterPage, column: ColumnName) =>
    header(page, register, column).evaluate((cell) => {
        const button = cell.querySelector('button')!
        const arrow = button.querySelector('[aria-hidden="true"]')
        if (!arrow) return ['no arrow']
        const a = arrow.getBoundingClientRect()
        const c = cell.getBoundingClientRect()
        const problems: string[] = []
        if (a.width === 0 || a.height === 0 || getComputedStyle(arrow).visibility === 'hidden') problems.push('arrow not drawn')
        if (a.left < c.left - 0.5 || a.right > c.right + 0.5 || a.top < c.top - 0.5 || a.bottom > c.bottom + 0.5) problems.push('arrow outside its cell')
        const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
        let measured = 0
        while (texts.nextNode()) {
            const node = texts.currentNode
            if (!node.textContent?.trim() || node.parentElement?.closest('[aria-hidden="true"]')) continue
            const range = document.createRange()
            range.selectNodeContents(node)
            for (const t of Array.from(range.getClientRects())) {
                measured++
                const across = Math.min(a.right, t.right) - Math.max(a.left, t.left)
                const down = Math.min(a.bottom, t.bottom) - Math.max(a.top, t.top)
                if (across > 0.5 && down > 0.5) problems.push(`arrow over the text by ${across.toFixed(1)}px`)
            }
        }
        if (measured === 0) problems.push('no header text to measure')
        return problems
    })

test.describe('#129 probe: sort by column as a view', () => {
    test('S1: header clicks sort ascending, then descending, then clear, one header at a time', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S1: register order before any click
        await expect(sortedHeaders(register)).toHaveCount(0)  // S1: no header is sorted to start with
        await expect(register.tableHeader.getByRole('columnheader').getByRole('button')).toHaveCount(COLUMNS.length)  // S1: the ten columns sort, the row-number column doesn't

        await headerButton(register, DEBIT).click()
        await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'ascending')  // S1: the first click says ascending
        await expect(sortedHeaders(register)).toHaveCount(1)  // S1: on that header only
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S1: lowest first, as numbers, ties in register order, empty cells last
        await expect(register.entryRows.getByRole('rowheader')).toHaveText(START.map((_, i) => String(i + 1)))  // S1: rows are still numbered top to bottom (SPEC §11)

        await headerButton(register, DEBIT).click()
        await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'descending')  // S1: the second click says descending
        await expect(sortedHeaders(register)).toHaveCount(1)  // S1: still one header
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_DESC))  // S1: highest first, ties still in register order, empty cells still last

        await headerButton(register, DEBIT).click()
        await expect(sortedHeaders(register)).toHaveCount(0)  // S1: the third click clears aria-sort
        await expect(register.entryRows).toHaveText(inOrder(START))  // S1: and brings back register order

        // From a descending sort on one header to another header
        await headerButton(register, DEBIT).click()
        await headerButton(register, DEBIT).click()
        await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'descending')  // S1: descending before the change of header
        await headerButton(register, 'Date').click()
        await expect(header(page, register, 'Date')).toHaveAttribute('aria-sort', 'ascending')  // S1: another header starts ascending
        await expect(sortedHeaders(register)).toHaveCount(1)  // S1: and the first one is no longer sorted
        await expect(register.entryRows).toHaveText(inOrder(START))  // S1: by date ascending is register order

        await headerButton(register, 'Date').click()
        await expect(header(page, register, 'Date')).toHaveAttribute('aria-sort', 'descending')  // S1: Date descending
        const dateDesc = ['Old transfer', 'Bakery', 'Rent check', 'water bill', 'Groceries', 'apple store', 'Voided dup', 'Paycheck']
        await expect(register.entryRows).toHaveText(inOrder(dateDesc))  // S1: latest date first, rows of one date in register order
    })

    test('S1: each column sorts by its own kind of value, empty cells last both ways', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S1: register order before any click

        const orders: [ColumnName, string[], string[]][] = [
            ['Check #',     // 9, 12, 100
                ['Rent check', 'Groceries', 'water bill', 'Paycheck', 'apple store', 'Voided dup', 'Bakery', 'Old transfer'],
                ['water bill', 'Groceries', 'Rent check', 'Paycheck', 'apple store', 'Voided dup', 'Bakery', 'Old transfer']],
            ['Status',      // §7: recorded, scheduled, in flight, pending, cleared, void
                ['water bill', 'apple store', 'Bakery', 'Old transfer', 'Groceries', 'Paycheck', 'Rent check', 'Voided dup'],
                ['Voided dup', 'Paycheck', 'Rent check', 'Groceries', 'Old transfer', 'Bakery', 'water bill', 'apple store']],
            [CREDIT,
                ['Old transfer', 'Paycheck', 'water bill', 'Groceries', 'apple store', 'Voided dup', 'Rent check', 'Bakery'],
                ['Paycheck', 'Old transfer', 'water bill', 'Groceries', 'apple store', 'Voided dup', 'Rent check', 'Bakery']],
            ['Balance',     // the void row has none
                ['Bakery', 'Rent check', 'Old transfer', 'apple store', 'Groceries', 'water bill', 'Paycheck', 'Voided dup'],
                ['Paycheck', 'water bill', 'Groceries', 'apple store', 'Old transfer', 'Rent check', 'Bakery', 'Voided dup']],
            ['Sched. Date',
                ['Old transfer', 'Bakery', 'Paycheck', 'water bill', 'Groceries', 'apple store', 'Voided dup', 'Rent check'],
                ['Bakery', 'Old transfer', 'Paycheck', 'water bill', 'Groceries', 'apple store', 'Voided dup', 'Rent check']],
        ]
        for (const [column, ascending, descending] of orders) {
            await headerButton(register, column).click()
            await expect(register.entryRows, `${column} ascending`).toHaveText(inOrder(ascending))  // S1: this column lowest first
            await headerButton(register, column).click()
            await expect(register.entryRows, `${column} descending`).toHaveText(inOrder(descending))  // S1: this column highest first
        }

        // Neither the issue nor the SPEC says how capitals sort against small letters, so each kind is checked on its own
        const shownIn = async (names: string[]) => Object.keys(await shownBalances(register)).filter((d) => names.includes(d))
        const capitals = ['Bakery', 'Groceries', 'Old transfer', 'Paycheck', 'Rent check', 'Voided dup']
        const small = ['apple store', 'water bill']
        await headerButton(register, 'Description').click()
        await expect.poll(() => shownIn(capitals)).toEqual(capitals)  // S1: Description A to Z
        expect(await shownIn(small)).toEqual(small)  // S1: Description a to z
        test.info().annotations.push({ type: 'mixed capitals, not asserted', description: (await shownIn(START)).join(' | ') })
        await headerButton(register, 'Description').click()
        await expect.poll(() => shownIn(capitals)).toEqual([...capitals].reverse())  // S1: Description Z to A
        expect(await shownIn(small)).toEqual([...small].reverse())  // S1: Description z to a
    })

    test('S2: every row keeps its register-order balance, and the header balances do not change', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S2: register order before
        await expect.poll(() => shownBalances(register)).toEqual(BALANCES)  // S2: Formula D before any sort
        await expect(register.actualBalance).toHaveText(money(ACTUAL))  // S2: Actual Balance before
        await expect(register.availableBalance).toHaveText(money(AVAILABLE))  // S2: Available Balance before

        for (const column of ['Date', 'Description', 'Status', DEBIT, CREDIT, 'Balance'] as const) {
            for (const direction of ['ascending', 'descending']) {
                await headerButton(register, column).click()
                await expect(header(page, register, column)).toHaveAttribute('aria-sort', direction)  // S2: the sort is on
                await expect.poll(() => shownBalances(register), `${column} ${direction}`).toEqual(BALANCES)  // S2: each row shows its register-order balance, the void row its dash
                await expect(register.actualBalance).toHaveText(money(ACTUAL))  // S2: Actual Balance doesn't change
                await expect(register.availableBalance).toHaveText(money(AVAILABLE))  // S2: Available Balance doesn't change
            }
        }
        // The balances above are only worth something if the rows did move
        await headerButton(register, DEBIT).click()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S2: the rows are in sorted order
        expect(await shownBalances(register)).toEqual(BALANCES)  // S2: with their register-order balances
    })

    test('S3: blank rows are hidden while sorted, the notice says why rows cannot move, and Clear sort brings all back', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S3: register order before
        await expect(register.bodyRows).toHaveCount(250)  // S3: entries and blank rows fill 250 rows (SPEC §11)
        await expect(clearSort(page)).toHaveCount(0)  // S3: no sort notice to start with
        await addRowsButton(page).click()
        await expect(register.bodyRows).toHaveCount(300)  // S3: 50 more blank rows
        const blanks = await register.blankRows.count()
        await shot(page, 'unsorted')

        await headerButton(register, DEBIT).click()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S3: sorted
        await expect(register.blankRows.filter({ visible: true })).toHaveCount(0)  // S3: blank rows are hidden
        await expect(addRowsButton(page).filter({ visible: true })).toHaveCount(0)  // S3: so is "Add 50 rows"
        await expect(sortLine(page)).toBeVisible()  // S3: a notice says a sort is on
        await expect(sortLine(page)).toContainText(/Sorted by.*Debit/)  // S3: and names the column
        await expect(sortLine(page)).toContainText(/(cut|cop(y|ied)|past(e|ing)|mov(e|ing))/i)  // S3: and speaks of the rows not being movable
        const lineBox = (await sortLine(page).boundingBox())!
        const gridBox = (await register.registerScroll.boundingBox())!
        expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(gridBox.y + 1)  // S3: the notice is above the grid
        await shot(page, 'sorted-ascending')

        await headerButton(register, 'Date').click()
        await expect(sortLine(page)).toContainText(/Sorted by.*Date/)  // S3: the notice follows the column

        await clearSort(page).click()
        await expect(register.entryRows).toHaveText(inOrder(START))  // S3: register order is back
        await expect(register.blankRows).toHaveCount(blanks)  // S3: with the same number of blank rows
        await expect(addRowsButton(page)).toBeVisible()  // S3: and "Add 50 rows"
        await expect(sortedHeaders(register)).toHaveCount(0)  // S3: no header is sorted
        await expect(clearSort(page)).toHaveCount(0)  // S3: and the notice is gone

        await register.addTransaction({ transactionDate: new Date(seed.year, seed.month - 1, 15), description: 'New after sort', debit: 5 })
        await expect(register.entryRows).toHaveText(inOrder([...START, 'New after sort']))  // S3: typing into a blank row works again
        await expect(register.cell('New after sort', 'balance')).toHaveText(money(ACTUAL - 5))  // S3: with its balance
        await expect.poll(() => dbOrder(seed.registerId)).toEqual([...START, 'New after sort'])  // S3: and is saved
    })

    test('S4: cut, copy and paste are blocked while sorted, by key and by menu, and nothing is saved', async ({ page, context, register, seed }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S4: register order before
        const before = await dbRows(seed.registerId)
        const writes = recordWrites(page)
        await putOnClipboard(page, 'Stray text')     // what the clicked cell would take if the paste got through as text

        // The same right-click offers all three with no sort on, so the menu check below can't pass for want of a menu
        // First on the row the month opens at, with nothing done to the scroll position
        await register.cell('Old transfer', 'description').click({ button: 'right' })
        await expect(rowMenuItems(page)).toHaveCount(3)  // S4: control, the menu opens on a row that is in view
        await page.keyboard.press('Escape')
        await rightClick(register, 'Groceries')
        await expect(rowMenuItems(page)).toHaveCount(3)  // S4: control, Cut, Copy and Paste are in the menu of an unsorted register

        // Cut and copy. A fresh page each time, so each message is this key's own.
        for (const key of ['Control+x', 'Control+c']) {
            for (const from of ['a selected row', 'a clicked cell']) {
                await page.reload()
                await expect(register.entryRows).toHaveText(inOrder(START))  // S4: register order before the sort
                await headerButton(register, DEBIT).click()
                await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S4: sorted
                await expect(refusal(page)).toHaveCount(0)  // S4: no message yet
                if (from === 'a selected row') await pressOnRow(page, register.row('Groceries').locator, key)
                else await pressInClickedCell(page, register, register.cell('Groceries', 'description'), key)
                await expect(refusal(page), `${key} from ${from}`).toBeVisible()  // S4: a message says the sort is why
                expect(await dashedRows(register), `${key} from ${from}`).toEqual([])  // S4: no row went on the clipboard
            }
        }

        // Paste, with a row cut before the sort, on a row of the same date
        for (const from of ['a selected row', 'a clicked cell']) {
            await page.reload()
            await expect(register.entryRows).toHaveText(inOrder(START))  // S4: register order before the cut
            await pressOnRow(page, register.row('apple store').locator, 'Control+x')
            await expect.poll(() => dashedRows(register)).toEqual([4])  // S4: a row is on the clipboard
            await headerButton(register, DEBIT).click()
            await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S4: sorted
            await expect(refusal(page)).toHaveCount(0)  // S4: no message yet
            if (from === 'a selected row') await pressOnRow(page, register.row('water bill').locator, 'Control+v')
            else await pressInClickedCell(page, register, register.cell('water bill', 'description'), 'Control+v')
            await expect(refusal(page), `Control+v from ${from}`).toBeVisible()  // S4: a message says the sort is why
            if (from === 'a clicked cell') await tabAway(page)
            await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S4: no row moved on screen
        }

        await rightClick(register, 'Groceries')
        await nextPaint(page)
        await expect(rowMenuItems(page)).toHaveCount(0)  // S4: right-click offers no Cut, Copy or Paste

        expect(writes).toEqual([])  // S4: no write was sent
        expect(await dbRows(seed.registerId)).toEqual(before)  // S4: row_order and all else unchanged in the database
        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(START))  // S4: register order unchanged after a reload
    })

    test('S4: a row cut before the sort is still on the clipboard once the sort is cleared', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S4: register order before
        await pressOnRow(page, register.row('apple store').locator, 'Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([4])  // S4: cut

        await headerButton(register, DEBIT).click()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S4: sorted
        await pressOnRow(page, register.row('Groceries').locator, 'Control+x')
        await expect(refusal(page)).toBeVisible()  // S4: cutting another row is refused
        await clearSort(page).click()
        await expect(register.entryRows).toHaveText(inOrder(START))  // S4: register order is back
        await expect.poll(() => dashedRows(register)).toEqual([4])  // S4: the first row is still the one that is cut

        await pressOnRow(page, register.row('water bill').locator, 'Control+v')
        const moved = ['Paycheck', 'apple store', 'water bill', 'Groceries', 'Voided dup', 'Rent check', 'Bakery', 'Old transfer']
        await expect(register.entryRows).toHaveText(inOrder(moved))  // S4: it pastes above the target
        await expect.poll(() => dbOrder(seed.registerId)).toEqual(moved)  // S4: and the move is saved
        const balances = { ...BALANCES, 'apple store': money(1487.5), 'water bill': money(1387.5), 'Groceries': money(1378.5) }
        await expect.poll(() => shownBalances(register)).toEqual(balances)  // S4: balances follow the new register order
    })

    test('S5: a sort saves nothing; a reload or another month shows register order', async ({ page, register, seed }) => {
        const here = new Date(seed.year, seed.month - 1, 1)
        // A neighbour in the same year, so going there passes through no other month. Empty, and it opens like this month.
        const other = new Date(seed.year, seed.month === 1 ? 1 : seed.month - 2, 1)
        await seed.createRegister({ month: other.getMonth() + 1, year: other.getFullYear(), openingBalance: seed.month === 1 ? ACTUAL : 1000 })
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S5: register order before
        const before = await dbRows(seed.registerId)
        const writes = recordWrites(page)

        await headerButton(register, DEBIT).click()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S5: sorted ascending
        await clearSort(page).click()
        await expect(register.entryRows).toHaveText(inOrder(START))  // S5: cleared
        await headerButton(register, DEBIT).click()
        await headerButton(register, DEBIT).click()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_DESC))  // S5: sorted descending
        await nextPaint(page)
        expect(writes).toEqual([])  // S5: sorting and clearing send no write
        expect(await dbRows(seed.registerId)).toEqual(before)  // S5: and change nothing in the database

        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(START))  // S5: a reload shows register order
        await expect(clearSort(page)).toHaveCount(0)  // S5: with no notice
        await expect(sortedHeaders(register)).toHaveCount(0)  // S5: and no sorted header

        // Seen once already, the other month shows at once below, with no loading screen in between
        await register.goToMonth(other)
        await expect(register.entryRows).toHaveCount(0)  // S5: the other month, which is empty
        await register.goToMonth(here)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S5: and back
        await headerButton(register, DEBIT).click()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S5: sorted again
        await register.goToMonth(other)
        await expect(register.entryRows).toHaveCount(0)  // S5: the other month is shown
        await expect(register.bodyRows).toHaveCount(250)  // S5: with its blank rows
        await expect(sortedHeaders(register)).toHaveCount(0)  // S5: with no sort on it
        await expect(clearSort(page)).toHaveCount(0)  // S5: and no notice
        await register.goToMonth(here)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S5: back in the month, register order
        await expect(clearSort(page)).toHaveCount(0)  // S5: with no notice
        await expect(sortedHeaders(register)).toHaveCount(0)  // S5: and no sorted header
    })

    test('S6: the headers and Clear sort work from the keyboard alone, and the focus is not lost', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S6: register order before

        for (const column of COLUMNS) {
            await pressUntilFocused(page, headerButton(register, column), 'Tab')
            await expect(headerButton(register, column)).toBeFocused()  // S6: Tab reaches this header
        }
        await pressUntilFocused(page, headerButton(register, DEBIT), 'Shift+Tab')
        await expect(headerButton(register, DEBIT)).toBeFocused()  // S6: Shift+Tab goes back to a header

        await page.keyboard.press('Enter')
        await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'ascending')  // S6: Enter sorts
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S6: lowest first
        expect(await focusIsLost(page)).toBe(false)  // S6: the focus isn't lost by sorting
        await page.keyboard.press('Space')
        await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'descending')  // S6: Space sorts too, with no Tab in between
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_DESC))  // S6: highest first
        await page.keyboard.press('Enter')
        await expect(register.entryRows).toHaveText(inOrder(START))  // S6: the third press clears the sort
        await expect(sortedHeaders(register)).toHaveCount(0)  // S6: and aria-sort
        expect(await focusIsLost(page)).toBe(false)  // S6: the focus isn't lost by clearing from the header

        await page.keyboard.press('Space')
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S6: Space starts a sort too
        await pressUntilFocused(page, clearSort(page), 'Shift+Tab')
        await expect(clearSort(page)).toBeFocused()  // S6: Clear sort is reached from the keyboard
        await page.keyboard.press('Enter')
        await expect(register.entryRows).toHaveText(inOrder(START))  // S6: and clears the sort
        await expect(clearSort(page)).toHaveCount(0)  // S6: the notice, with the button that had the focus, is gone
        await nextPaint(page)
        expect(await focusIsLost(page)).toBe(false)  // S6: yet the focus isn't lost to the body
    })

    test('S7: no row moves while the focus is in the grid after an edit in the sorted column; leaving the grid sorts again', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await headerButton(register, DEBIT).click()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S7: sorted by Debit, Groceries (9) first

        await focusCell(page, register, register.cell('Groceries', 'debit'))
        await page.keyboard.type('60')
        await page.keyboard.press('Enter')
        await expect.poll(async () => (await dbRow(seed.registerId, 'Groceries'))?.debit).toBe(60)  // S7: the edit is saved
        await savesDone(page)
        await expect(register.cell('Groceries', 'balance')).toHaveText(money(1340))  // S7: and its balance is recomputed
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S7: the row stays put after Enter
        await page.keyboard.press('Tab')
        await register.cell('Groceries', 'notes').and(page.locator(':focus-within')).waitFor()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S7: and while the focus moves within it

        await focusCell(page, register, register.cell('Rent check', 'notes'))
        await nextPaint(page)
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S7: nor does any row move when the focus goes to another row

        await leaveGrid(page, register)
        const resorted = ['Bakery', 'apple store', 'Voided dup', 'Groceries', 'water bill', 'Rent check', 'Paycheck', 'Old transfer']
        await expect(register.entryRows).toHaveText(inOrder(resorted))  // S7: the rows are sorted again once the focus leaves the grid
        const balances = {
            'Paycheck': money(1500), 'water bill': money(1400), 'Groceries': money(1340), 'apple store': money(1327.5),
            'Voided dup': '—', 'Rent check': money(1227.5), 'Bakery': money(1218.5), 'Old transfer': money(1238.5),
        }
        await expect.poll(() => shownBalances(register)).toEqual(balances)  // S7: balances after the edit, over register order
        await expect(register.actualBalance).toHaveText(money(1238.5))  // S7: Actual Balance follows the edit
        await expect(register.availableBalance).toHaveText(money(AVAILABLE))  // S7: Available doesn't, the row is pending

        await clearSort(page).click()
        await expect(register.entryRows).toHaveText(inOrder(START))  // S7: the edit didn't change register order
        expect(await dbOrder(seed.registerId)).toEqual(START)  // S7: nor the saved order
    })

    test('S7: a status changed while sorted by Status takes its new place once the focus leaves the grid', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await headerButton(register, 'Status').click()
        const before = ['water bill', 'apple store', 'Bakery', 'Old transfer', 'Groceries', 'Paycheck', 'Rent check', 'Voided dup']
        await expect(register.entryRows).toHaveText(inOrder(before))  // S7: sorted by Status

        await register.updateTransactionStatus('water bill', 'Cleared')
        await expect.poll(async () => (await dbRow(seed.registerId, 'water bill'))?.status).toBe('cleared')  // S7: the status is saved
        await savesDone(page)
        await focusCell(page, register, register.cell('Rent check', 'notes'))
        await nextPaint(page)
        await expect(register.entryRows).toHaveText(inOrder(before))  // S7: no row moves while the focus goes to another row

        await leaveGrid(page, register)
        const after = ['apple store', 'Bakery', 'Old transfer', 'Groceries', 'Paycheck', 'water bill', 'Rent check', 'Voided dup']
        await expect(register.entryRows).toHaveText(inOrder(after))  // S7: outside the grid, the row is among the cleared ones, in register order
        await expect.poll(() => shownBalances(register)).toEqual(BALANCES)  // S7: no running balance changes with a status
        await expect(register.actualBalance).toHaveText(money(ACTUAL))  // S7: nor Actual Balance
        await expect(register.availableBalance).toHaveText(money(AVAILABLE - 100))  // S7: Available counts the newly cleared debit
    })

    test('S8: a half-typed new row stays in sight when a header is clicked, and can be finished while sorted', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S8: register order before

        await register.clickAndType(register.firstBlankCell('description'), 'Half typed')
        await expect(register.cellEditors).toHaveValue('Half typed')  // S8: typed, not yet left
        await headerButton(register, DEBIT).click()
        await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'ascending')  // S8: the click sorts
        await expect(register.bodyRows.filter({ visible: true })).toHaveText(inOrder([...DEBIT_ASC, 'Half typed']))  // S8: the new row stays at the bottom with its text, and is the only one that isn't an entry
        await expect(register.entryRows).toHaveCount(START.length)  // S8: it isn't an entry yet
        expect(await dbOrder(seed.registerId)).toEqual(START)  // S8: nor stored

        await register.firstBlankCell('debit').click()
        await register.cellEditors.waitFor()
        await page.keyboard.type('30')
        await page.keyboard.press('Enter')
        await expect.poll(async () => (await dbRow(seed.registerId, 'Half typed'))?.debit).toBe(30)  // S8: finished while sorted, it is stored
        await savesDone(page)
        await focusCell(page, register, register.cell('Groceries', 'notes'))
        await nextPaint(page)
        await expect(register.bodyRows.filter({ visible: true })).toHaveText(inOrder([...DEBIT_ASC, 'Half typed']))  // S8: stored, it stays at the bottom while the focus is in the grid
        await expect(register.entryRows).toHaveCount(START.length + 1)  // S8: as an entry now

        await leaveGrid(page, register)
        const withNew = ['Groceries', 'Bakery', 'apple store', 'Half typed', 'Voided dup', 'water bill', 'Rent check', 'Paycheck', 'Old transfer']
        await expect(register.bodyRows.filter({ visible: true })).toHaveText(inOrder(withNew))  // S8: outside the grid it takes its sorted place, once, with no unsaved row left

        await clearSort(page).click()
        await expect(register.entryRows).toHaveCount(START.length + 1)  // S8: one new entry in register order too
        await page.reload()
        await expect(register.entryRows).toHaveCount(START.length + 1)  // S8: and after a reload
        expect((await dbOrder(seed.registerId)).filter((d) => d === 'Half typed')).toHaveLength(1)  // S8: stored once
    })

    test('S9: a locked month can be sorted and stays read-only', async ({ page, register, seed }) => {
        // Last month, closed. Every row cleared and net zero, so its closing is this month's opening.
        const locked = new Date(seed.year, seed.month - 2, 1)
        const date = iso(locked.getFullYear(), locked.getMonth() + 1, 10)
        const lockedId = await seed.createRegister({ month: locked.getMonth() + 1, year: locked.getFullYear(), openingBalance: seed.openingBalance, monthStatus: 'soft_closed', isLocked: true })
        await seed.insertTransactions([
            { date, description: 'Refund', status: 'cleared', credit: 121.5 },
            { date, description: 'Fuel', status: 'cleared', debit: 100 },
            { date, description: 'Snack', status: 'cleared', debit: 9 },
            { date, description: 'Toll', status: 'cleared', debit: 12.5 },
        ], { registerId: lockedId })
        await seedMonth(page, seed)
        await register.goToMonth(locked)
        await expect(register.registerClosedBanner).toBeVisible()  // S9: the month is locked
        const start = ['Refund', 'Fuel', 'Snack', 'Toll']
        await expect(register.bodyRows).toHaveText(inOrder(start))  // S9: register order, no blank rows
        const before = await dbRows(lockedId)
        const writes = recordWrites(page)

        await headerButton(register, DEBIT).click()
        await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'ascending')  // S9: a locked month sorts
        await expect(register.bodyRows).toHaveText(inOrder(['Snack', 'Toll', 'Fuel', 'Refund']))  // S9: lowest first
        const balances = { 'Refund': money(1121.5), 'Fuel': money(1021.5), 'Snack': money(1012.5), 'Toll': money(1000) }
        await expect.poll(() => shownBalances(register)).toEqual(balances)  // S9: register-order balances
        await expect(sortLine(page)).toContainText(/Sorted by.*Debit/)  // S9: the notice names the column
        await expect(sortLine(page)).not.toContainText(/blank/i)  // S9: and says nothing of blank rows, there are none
        await expect(sortLine(page)).not.toContainText(/\b(cut|cop(y|ied)|past(e|ing)|mov(e|ed|ing))/i)  // S9: nor of moving rows, a locked month never offers it
        await shot(page, 'sorted-locked')

        await expect(register.registerClosedBanner).toBeVisible()  // S9: still locked
        for (const column of ['debit', 'notes'] as const) {
            await register.clickAndType(register.cell('Toll', column), '7')
            await nextPaint(page)
            await expect(register.cellEditors).toHaveCount(0)  // S9: typing opens no editor
        }
        await headerButton(register, DEBIT).click()
        await expect(register.bodyRows).toHaveText(inOrder(['Fuel', 'Toll', 'Snack', 'Refund']))  // S9: highest first
        await clearSort(page).click()
        await expect(register.bodyRows).toHaveText(inOrder(start))  // S9: clearing brings back register order, still no blank rows
        expect(writes).toEqual([])  // S9: nothing was saved
        expect(await dbRows(lockedId)).toEqual(before)  // S9: the month is unchanged in the database
    })

    test('S10: with no row on the clipboard, text still pastes into a cell while sorted', async ({ page, context, register, seed }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        await seedMonth(page, seed)
        await headerButton(register, DEBIT).click()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S10: sorted
        await expect.poll(() => dashedRows(register)).toEqual([])  // S10: no row on the clipboard

        await putOnClipboard(page, 'Pasted on the cell')
        await focusCell(page, register, register.cell('Bakery', 'notes'))
        await page.keyboard.press('Control+v')
        await expect(register.cellEditors).toHaveValue('Pasted on the cell')  // S10: the text goes into the cell
        await expect(refusal(page)).toHaveCount(0)  // S10: with no refusal
        await page.keyboard.press('Enter')
        await expect.poll(async () => (await dbRow(seed.registerId, 'Bakery'))?.notes).toBe('Pasted on the cell')  // S10: and is saved

        await putOnClipboard(page, 'Pasted in the open cell')
        await pressInClickedCell(page, register, register.cell('Rent check', 'notes'), 'Control+v')
        await expect(register.cellEditors).toHaveValue('Pasted in the open cell')  // S10: also in a cell clicked into
        await expect(refusal(page)).toHaveCount(0)  // S10: with no refusal
        await page.keyboard.press('Enter')
        await expect.poll(async () => (await dbRow(seed.registerId, 'Rent check'))?.notes).toBe('Pasted in the open cell')  // S10: and is saved
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S10: no row moved
    })

    test('S11: sorting from the middle of a long month shows the first sorted row; clearing shows the first row in register order', async ({ page, register, seed }) => {
        await seedLongMonth(page, seed)
        await expect(register.entryRows).toHaveCount(60)  // S11: 60 entries

        for (const [direction, first] of [['ascending', 'Item 60'], ['descending', 'Item 47']]) {
            await scrollToMiddle(register)
            await expect.poll(() => firstRowPlace(register)).toBe('under the header')  // S11: scrolled away from the top
            await headerButton(register, DEBIT).click()
            await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', direction)  // S11: sorted
            await expect(register.bodyRows.first()).toHaveText(new RegExp(first))  // S11: the first sorted row
            await expect.poll(() => firstRowPlace(register)).toBe('in view')  // S11: is beneath the sticky header, inside the register's visible part
            await expect(register.rowCells(0).nth(2)).toBeInViewport({ ratio: 0.9 })  // S11: and on screen
        }

        await scrollToMiddle(register)
        await expect.poll(() => firstRowPlace(register)).toBe('under the header')  // S11: scrolled away from the top of the sorted list
        await clearSort(page).click()
        await expect(sortedHeaders(register)).toHaveCount(0)  // S11: cleared
        await expect(register.bodyRows.first()).toHaveText(/Item 01/)  // S11: register order is back
        await expect.poll(() => restingScrollTop(register)).toBe(0)  // S11: the list is at its very top, and stays there
        await expect.poll(() => firstRowPlace(register)).toBe('in view')  // S11: so its first row is beneath the sticky header
        await expect(register.rowCells(0).nth(2)).toBeInViewport({ ratio: 0.9 })  // S11: and on screen
    })

    test('S11: the columns keep their widths, and the arrow stays in its header clear of the text', async ({ page, register, seed }) => {
        await seedLongMonth(page, seed)
        await expect(register.entryRows).toHaveCount(60)  // S11: 60 entries
        const unsorted = await headerWidths(register)

        for (const column of COLUMNS) {
            for (const direction of ['ascending', 'descending']) {
                await headerButton(register, column).click()
                await expect(header(page, register, column)).toHaveAttribute('aria-sort', direction)  // S11: sorted by this column
                await nextPaint(page)
                expect(changedWidths(unsorted, await headerWidths(register)), `${column} ${direction}`).toEqual([])  // S11: no column changes width by more than 1px
                expect(await arrowProblems(page, register, column), `${column} ${direction}`).toEqual([])  // S11: the arrow is drawn inside its cell and not over the text
            }
        }
        await clearSort(page).click()
        await expect(sortedHeaders(register)).toHaveCount(0)  // S11: cleared
        expect(changedWidths(unsorted, await headerWidths(register))).toEqual([])  // S11: same widths after clearing
    })

    test('S12: add, sort, edit, click straight to a header, void and clear; everything ends up right', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S12: register order before
        await register.addTransaction({ transactionDate: new Date(seed.year, seed.month - 1, 10), description: 'Phone plan', debit: 45 })
        const order = ['Paycheck', 'water bill', 'Groceries', 'apple store', 'Voided dup', 'Rent check', 'Bakery', 'Phone plan', 'Old transfer']
        await expect(register.entryRows).toHaveText(inOrder(order))  // S12: the new entry goes last on its date

        await headerButton(register, DEBIT).click()
        const ascending = ['Groceries', 'Bakery', 'apple store', 'Phone plan', 'Voided dup', 'water bill', 'Rent check', 'Paycheck', 'Old transfer']
        await expect(register.entryRows).toHaveText(inOrder(ascending))  // S12: sorted, the new entry in its place

        await register.clickAndType(register.cell('Phone plan', 'notes'), 'Paid online')
        await expect(register.cellEditors).toHaveValue('Paid online')  // S12: the cell is open with the typed text
        await headerButton(register, DEBIT).click()
        await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'descending')  // S12: one click from an open cell sorts
        const descending = ['water bill', 'Rent check', 'Voided dup', 'Phone plan', 'apple store', 'Groceries', 'Bakery', 'Paycheck', 'Old transfer']
        await expect(register.entryRows).toHaveText(inOrder(descending))  // S12: highest first
        await expect.poll(async () => (await dbRow(seed.registerId, 'Phone plan'))?.notes).toBe('Paid online')  // S12: and the typed text is saved
        await savesDone(page)

        await register.voidTransaction('water bill')
        await expect.poll(async () => (await dbRow(seed.registerId, 'water bill'))?.status).toBe('void')  // S12: a row can be voided while sorted
        const balances = {
            'Paycheck': money(1500), 'water bill': '—', 'Groceries': money(1491), 'apple store': money(1478.5), 'Voided dup': '—',
            'Rent check': money(1378.5), 'Bakery': money(1369.5), 'Phone plan': money(1324.5), 'Old transfer': money(1344.5),
        }
        await expect.poll(() => shownBalances(register)).toEqual(balances)  // S12: balances without the void row, while still sorted
        await savesDone(page)

        await clearSort(page).click()
        await expect(register.entryRows).toHaveText(inOrder(order))  // S12: register order after clearing
        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(order))  // S12: and after a reload
        await expect.poll(() => shownBalances(register)).toEqual(balances)  // S12: with the same balances
        await expect(register.actualBalance).toHaveText(money(1344.5))  // S12: Actual Balance
        await expect(register.availableBalance).toHaveText(money(AVAILABLE))  // S12: Available Balance
        const on = (day: number) => iso(seed.year, seed.month, day)
        const saved = (await dbRows(seed.registerId)).map((r) => [r.date, r.description, r.status, r.debit, r.credit, r.notes])
        const expected = [
            [on(5), 'Paycheck', 'cleared', null, 500, null],
            [on(6), 'water bill', 'void', 100, null, null],
            [on(6), 'Groceries', 'pending', 9, null, null],
            [on(6), 'apple store', 'recorded', 12.5, null, null],
            [on(6), 'Voided dup', 'void', 50, null, null],
            [on(8), 'Rent check', 'cleared', 100, null, null],
            [on(10), 'Bakery', 'scheduled', 9, null, null],
            [on(10), 'Phone plan', 'recorded', 45, null, 'Paid online'],
            [on(12), 'Old transfer', 'in_flight', null, 20, null],
        ]
        expect(saved).toEqual(expected)  // S12: every row in the database is as entered, in register order
    })

    for (const status of ['open', 'soft_closed'] as const) {
        test(`S13: the headers stay where they are through the clicks of a sort, in a month that is ${status}`, async ({ page, register, seed }) => {
            const isOpen = status === 'open'
            const names = ['Refund', 'Fuel', 'Snack']
            const ascending = ['Snack', 'Fuel', 'Refund']
            const descending = ['Fuel', 'Snack', 'Refund']
            // Few rows, so hiding the blank ones takes the scrollbar away. They add up to zero, so a closed month's closing is this month's opening.
            const month = isOpen ? new Date(seed.year, seed.month - 1, 1) : new Date(seed.year, seed.month - 2, 1)
            const registerId = isOpen ? seed.registerId : await seed.createRegister({
                month: month.getMonth() + 1, year: month.getFullYear(), openingBalance: seed.openingBalance, monthStatus: 'soft_closed', isLocked: true,
            })
            const common = { date: iso(month.getFullYear(), month.getMonth() + 1, 10), status: isOpen ? 'recorded' : 'cleared' } as const
            await seed.insertTransactions([
                { ...common, description: 'Refund', credit: 109 },
                { ...common, description: 'Fuel', debit: 100 },
                { ...common, description: 'Snack', debit: 9 },
            ], { registerId })
            await page.reload()
            if (!isOpen) {
                await register.goToMonth(month)
                await expect(register.registerClosedBanner).toBeVisible()  // S13: the month is locked
            }
            await expect(register.entryRows).toHaveText(inOrder(names))  // S13: register order before
            await page.evaluate(async () => { await document.fonts.ready })     // a late font would move the headers
            if (isOpen) {
                await expect.poll(() => rowsOverflow(register)).toBe(true)  // S13: control, the blank rows make the register scroll
                expect(await scrollbarWidth(register)).toBeGreaterThan(0)  // S13: control, with a scrollbar that takes room
            }
            const before = await headerPlaces(register)
            expect(before).toHaveLength(COLUMNS.length + 1)  // S13: every header cell is measured, the row-number one too

            await headerButton(register, DEBIT).click()
            await expect(register.entryRows).toHaveText(inOrder(ascending))  // S13: ascending
            await expect.poll(() => rowsOverflow(register)).toBe(false)  // S13: control, the sorted rows need no scrolling
            expect(movedHeaders(before, await headerPlaces(register))).toEqual([])  // S13: no header moved by more than 1px
            await headerButton(register, DEBIT).click()
            await expect(register.entryRows).toHaveText(inOrder(descending))  // S13: descending
            expect(movedHeaders(before, await headerPlaces(register))).toEqual([])  // S13: no header moved
            await headerButton(register, DEBIT).click()
            await expect(sortedHeaders(register)).toHaveCount(0)  // S13: cleared by the header
            await expect(register.entryRows).toHaveText(inOrder(names))  // S13: register order is back
            expect(movedHeaders(before, await headerPlaces(register))).toEqual([])  // S13: no header moved

            // What that is for: the mouse can stay where it is for all three clicks
            const box = (await header(page, register, DEBIT).boundingBox())!
            const place = before[1 + COLUMNS.indexOf(DEBIT)]
            const point = [place.left + box.width / 2, place.top + box.height / 2] as const
            await page.mouse.click(...point)
            await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'ascending')  // S13: the first click at the point sorts by Debit
            await expect(register.entryRows).toHaveText(inOrder(ascending))  // S13: lowest first
            await page.mouse.click(...point)
            await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'descending')  // S13: the second, at the same point, turns it round
            await expect(register.entryRows).toHaveText(inOrder(descending))  // S13: highest first
            await page.mouse.click(...point)
            await expect(sortedHeaders(register)).toHaveCount(0)  // S13: and the third clears it
            await expect(register.entryRows).toHaveText(inOrder(names))  // S13: register order
        })
    }

    test('S14: a new row emptied while sorted keeps the focus, and the next typing goes to it', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S14: register order before
        const before = await dbRows(seed.registerId)
        const writes = recordWrites(page)

        await register.clickAndType(register.firstBlankCell('notes'), 'Only a note')
        await expect(register.cellEditors).toHaveValue('Only a note')  // S14: a note typed in a new row
        await headerButton(register, DEBIT).click()
        const visibleRows = register.bodyRows.filter({ visible: true })
        await expect(visibleRows).toHaveText(inOrder([...DEBIT_ASC, 'Only a note']))  // S14: sorted, the new row at the bottom with its note

        // By its id from here on, so that no other row can stand in for it
        const rowId = await register.blankRows.filter({ visible: true }).getByRole('rowheader').getAttribute('data-row-id')
        const note = register.bodyRows.locator(`[data-cell="notes"][data-row-id="${rowId}"]`)
        await note.click()
        await expect(register.cellEditors).toHaveValue('Only a note')  // S14: a click opens the note
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.press('Delete')
        await expect(register.cellEditors).toHaveValue('')  // S14: the note is emptied
        await page.keyboard.press('Enter')
        await expect(register.cellEditors).toHaveCount(0)  // S14: Enter closes the cell
        await nextPaint(page)
        await expect(note).toBeFocused()  // S14: and the focus stays on it, in the same row
        await expect(register.entryRows.and(page.locator(':focus-within'))).toHaveCount(0)  // S14: not in a stored entry

        await page.keyboard.type('Second try')
        await expect(note.getByRole('textbox')).toHaveValue('Second try')  // S14: typing goes to that row
        await page.keyboard.press('Enter')
        await expect(visibleRows).toHaveText(inOrder([...DEBIT_ASC, 'Second try']))  // S14: which is still the last, under the sorted entries
        await leaveGrid(page, register)
        await savesDone(page)
        await nextPaint(page)
        await expect(visibleRows).toHaveText(inOrder([...DEBIT_ASC, 'Second try']))  // S14: and stays there, unsaved, once the focus is outside the grid
        expect(writes).toEqual([])  // S14: no write was sent
        expect(await dbRows(seed.registerId)).toEqual(before)  // S14: every stored entry is unchanged in the database
    })

    test('S15: a save that lands while another row is being typed in moves no row and loses no text', async ({ page, register, seed }) => {
        // Bravo's debit from 10 to 200 lowers every balance after it, but not Alpha's: Alpha goes from second to last
        const date = iso(seed.year, seed.month, 10)
        await seed.insertTransactions([
            { date, description: 'Alpha', debit: 100 },     // 900
            { date, description: 'Bravo', debit: 10 },      // 890, then 700
            { date, description: 'Charlie', credit: 60 },   // 950, then 760
            { date, description: 'Delta', credit: 100 },    // 1050, then 860
            { date, description: 'Echo', debit: 5 },        // 1045, then 855
        ])
        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo']))  // S15: register order before
        await headerButton(register, 'Balance').click()
        const sorted = ['Bravo', 'Alpha', 'Charlie', 'Echo', 'Delta']
        await expect(register.entryRows).toHaveText(inOrder(sorted))  // S15: sorted by Balance

        // Holds the first save until the test lets it go, so it always lands in the middle of the typing
        let held = 0
        let letGo = () => {}
        const gate = new Promise<void>((open) => { letGo = open })
        await page.route('**/rest/v1/transactions*', async (route) => {
            if (route.request().method() === 'PATCH' && held === 0) {
                held++
                await gate
            }
            await route.continue()
        })

        await focusCell(page, register, register.cell('Bravo', 'debit'))
        await page.keyboard.type('200')
        await expect(register.cellEditors).toHaveValue('200')  // S15: a new debit, not yet left
        const alpha = register.row('Alpha').locator
        const place = (await alpha.boundingBox())!
        await register.cell('Alpha', 'notes').click()
        await expect.poll(() => held).toBe(1)  // S15: leaving the cell sent the save, which is held
        await expect(register.cell('Alpha', 'notes').getByRole('textbox')).toBeFocused()  // S15: the click opened the other row's Notes
        await page.keyboard.type('Rent for ')
        await expect(register.cellEditors).toHaveValue('Rent for ')  // S15: typing while the save is on its way

        const landed = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/rest/v1/transactions'))
        letGo()
        await landed
        await savesDone(page)
        await expect(register.cell('Bravo', 'balance')).toHaveText(money(700))  // S15: the save has landed, with its new balance
        await expect(register.cell('Echo', 'balance')).toHaveText(money(855))  // S15: and those of the rows after it
        await nextPaint(page)
        await expect(register.entryRows).toHaveText(inOrder(sorted))  // S15: no row moved
        const now = (await alpha.boundingBox())!
        expect(Math.abs(now.y - place.y)).toBeLessThanOrEqual(1)  // S15: the row being typed in is at the same height on screen
        expect(Math.abs(now.x - place.x)).toBeLessThanOrEqual(1)  // S15: and not moved sideways
        await expect(register.cell('Alpha', 'notes').getByRole('textbox')).toBeFocused()  // S15: its cell is still open with the focus
        await page.keyboard.type('the office')
        await expect(register.cellEditors).toHaveValue('Rent for the office')  // S15: with all of the typed text, before and after the save

        await leaveGrid(page, register)
        await expect.poll(async () => (await dbRow(seed.registerId, 'Alpha'))?.notes).toBe('Rent for the office')  // S15: the text is saved
        await savesDone(page)
        await expect(register.entryRows).toHaveText(inOrder(['Bravo', 'Charlie', 'Echo', 'Delta', 'Alpha']))  // S15: outside the grid the rows are sorted by the new balances
        const balances = { Alpha: money(900), Bravo: money(700), Charlie: money(760), Delta: money(860), Echo: money(855) }
        await expect.poll(() => shownBalances(register)).toEqual(balances)  // S15: each the register-order balance
        const saved = (await dbRows(seed.registerId)).map((r) => [r.description, r.debit, r.credit, r.notes])
        const expected = [
            ['Alpha', 100, null, 'Rent for the office'], ['Bravo', 200, null, null], ['Charlie', null, 60, null],
            ['Delta', null, 100, null], ['Echo', 5, null, null],
        ]
        expect(saved).toEqual(expected)  // S15: both edits are in the database, on their own rows, in register order
    })

    test('S16: Clear sort takes away the message of a refused paste', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // S16: register order before
        await pressOnRow(page, register.row('apple store').locator, 'Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([4])  // S16: a row is cut before the sort
        await headerButton(register, DEBIT).click()
        await expect(register.entryRows).toHaveText(inOrder(DEBIT_ASC))  // S16: sorted
        await expect(page.getByRole('alert')).toHaveCount(0)  // S16: no message yet

        await pressOnRow(page, register.row('water bill').locator, 'Control+v')
        await expect(refusal(page)).toBeVisible()  // S16: the paste is refused, the sort is why
        await clearSort(page).click()
        await expect(register.entryRows).toHaveText(inOrder(START))  // S16: the sort is cleared, and nothing was pasted
        await expect(page.getByRole('alert')).toHaveCount(0)  // S16: the message went with it
        await expect.poll(() => dashedRows(register)).toEqual([4])  // S16: the row is still cut
    })

    test('S17: with 7 entries, every click on any header, and Clear sort, shows the list from its first row', async ({ page, register, seed }) => {
        const on = (day: number) => iso(seed.year, seed.month, day)
        // In register order, which is date order. Notes, Confirmation # and Sched. Date are empty; every other column sorts the rows differently.
        const entries: SeedTransactionInput[] = [
            { date: on(2), description: 'Market', debit: 40, checkNumber: 205 },
            { date: on(3), description: 'Salary', credit: 900, status: 'cleared' },
            { date: on(4), description: 'Cinema', debit: 15, status: 'pending', checkNumber: 201 },
            { date: on(5), description: 'Zoo trip', debit: 60 },
            { date: on(6), description: 'Books', debit: 25, status: 'cleared', checkNumber: 209 },
            { date: on(7), description: 'Refund', credit: 30 },
            { date: on(8), description: 'Haircut', debit: 20, status: 'pending' },
        ]
        const names = entries.map((e) => e.description)
        await seed.insertTransactions(entries)
        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(names))  // S17: the seven entries, in register order
        await expect(register.bodyRows).toHaveCount(250)  // S17: blank rows fill the rest (SPEC §11)

        // Information only. If the month opens with row 1 in view, a list put back to its opening place would look right too.
        const opensAt = await restingScrollTop(register)
        const opensWithRow1 = await firstRowPlace(register)
        const opening = `scrolled away from the top: ${opensAt > 0 ? 'yes' : 'no'}; scrollTop: ${opensAt}; row 1: ${opensWithRow1}`
        test.info().annotations.push({ type: 'opening position, not asserted', description: opening })
        console.log(`OPENING ${opening}`)

        for (const column of COLUMNS) {
            for (const direction of ['ascending', 'descending']) {
                await headerButton(register, column).click()
                await expect(header(page, register, column)).toHaveAttribute('aria-sort', direction)  // S17: the first click sorts ascending, the second descending
                await expect(register.bodyRows).toHaveCount(names.length)  // S17: only the seven entries are listed
                await expect.poll(() => settledFirstRowPlace(register), `${column} ${direction}`).toBe('in view')  // S17: the first sorted row is beneath the sticky header
            }
            await headerButton(register, column).click()
            await expect(sortedHeaders(register)).toHaveCount(0)  // S17: the third click clears the sort
            await expect(register.bodyRows).toHaveCount(250)  // S17: the blank rows are back
            await expect.poll(() => settledFirstRowPlace(register), `${column} cleared`).toBe('in view')  // S17: row 1 is beneath the sticky header, with no scrolling up
            await expect(register.rowCells(0).nth(2), `${column} cleared`).toBeInViewport({ ratio: 0.9 })  // S17: and on screen
            await expect(register.bodyRows.first().getByRole('rowheader')).toHaveText('1')  // S17: that row is number 1
            await expect(register.bodyRows.first()).toHaveText(new RegExp(names[0]))  // S17: and holds the first entry in register order
            await expect(register.entryRows).toHaveText(inOrder(names))  // S17: all seven are in register order
        }

        // Clear sort, with the list scrolled as far as it goes each time
        await scrollToEnd(register)
        await expect.poll(() => firstRowPlace(register)).toBe('under the header')  // S17: the blank rows let the unsorted list scroll away from row 1
        await headerButton(register, DEBIT).click()
        await expect(header(page, register, DEBIT)).toHaveAttribute('aria-sort', 'ascending')  // S17: sorted from there
        await expect.poll(() => settledFirstRowPlace(register)).toBe('in view')  // S17: the first sorted row is beneath the sticky header
        await scrollToEnd(register)     // does nothing where seven rows fit
        await clearSort(page).click()
        await expect(sortedHeaders(register)).toHaveCount(0)  // S17: Clear sort clears it
        await expect(register.bodyRows).toHaveCount(250)  // S17: the blank rows are back
        await expect.poll(() => settledFirstRowPlace(register)).toBe('in view')  // S17: row 1 is beneath the sticky header
        await expect(register.bodyRows.first().getByRole('rowheader')).toHaveText('1')  // S17: that row is number 1
        await expect(register.entryRows).toHaveText(inOrder(names))  // S17: all seven are in register order
    })
})
