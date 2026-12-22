import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/register'
import type { SeededAccount, SeedTransactionInput } from './fixtures/seed'
import { createAnonClient, supabaseAdmin } from './fixtures/supabase-admin'
import type { RegisterPage } from './pages/RegisterPage'
import { money } from './support/money'

// Throwaway proof for #128. Oracle: the issue's acceptance criteria as amended by its planning comment, then SPEC §11, §12, §16.

test.use({ viewport: { width: 1440, height: 900 } })

const START = ['Paycheck', 'Gas fill-up', 'Groceries', 'Lunch out', 'Coffee stop', 'Voided dup', 'Rent check']

type DbRow = {
    id: string; date: string; description: string; row_order: number; status: string
    debit: number | null; credit: number | null; notes: string | null
    check_number: number | null; confirmation_number: string | null; scheduled_date: string | null
}

const iso = (year: number, month: number, day: number) =>
    `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`

const inOrder = (descriptions: string[]) => descriptions.map((d) => new RegExp(d))

const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/probe-shots/shot-${name}.png` })

// Opening 1000. One row on the 5th, five on the 6th (the last one void), one on the 8th. Returns the ids by description.
async function seedMonth(page: Page, seed: SeededAccount): Promise<Record<string, string>> {
    const on = (day: number) => iso(seed.year, seed.month, day)
    const rows: SeedTransactionInput[] = [
        { date: on(5), description: 'Paycheck', credit: 500 },
        { date: on(6), description: 'Gas fill-up', debit: 40 },
        { date: on(6), description: 'Groceries', debit: 90 },
        { date: on(6), description: 'Lunch out', debit: 15 },
        { date: on(6), description: 'Coffee stop', debit: 5 },
        { date: on(6), description: 'Voided dup', debit: 999, status: 'void' },
        { date: on(8), description: 'Rent check', debit: 300 },
    ]
    const inserted = await seed.insertTransactions(rows)
    await page.reload()     // the register fixture loaded the page before the rows existed
    return Object.fromEntries(rows.map((row, i) => [row.description, inserted[i].id]))
}

// As SPEC §11 orders them: by date, then row_order
async function dbRows(registerId: string): Promise<DbRow[]> {
    const { data, error } = await supabaseAdmin
        .from('transactions')
        .select('id, date, description, row_order, status, debit, credit, notes, check_number, confirmation_number, scheduled_date')
        .eq('register_id', registerId)
        .order('date')
        .order('row_order')
    if (error) throw new Error(`Could not read the transactions: ${error.message}`)
    return data as DbRow[]
}
const dbOrder = async (registerId: string) => (await dbRows(registerId)).map((r) => r.description)
const datesById = (rows: DbRow[]) => Object.fromEntries(rows.map((r) => [r.id, r.date]))

// Clicks the row's number and waits until the row is selected, so the next keys reach it
async function selectRow(page: Page, row: Locator): Promise<void> {
    await row.getByRole('rowheader').click()
    await row.and(page.locator('[aria-selected="true"]')).waitFor()
}

async function pressOnRow(page: Page, row: Locator, key: string): Promise<void> {
    await selectRow(page, row)
    await page.keyboard.press(key)
}

// Clicking a cell opens it; Escape then leaves the focus on the cell with nothing being edited
async function focusCell(page: Page, register: RegisterPage, cell: Locator): Promise<void> {
    await cell.click()
    await register.cellEditors.waitFor()
    await register.cancelTyping()
    await cell.and(page.locator(':focus-within')).waitFor()
}

// Needs the test to have granted the clipboard permissions
const putOnClipboard = (page: Page, text: string) => page.evaluate((t) => navigator.clipboard.writeText(t), text)

// Tab saves the cell being left, so text that got into it by mistake reaches the database before it is read
async function tabAway(page: Page, register: RegisterPage): Promise<void> {
    await page.keyboard.press('Tab')
    await register.cellEditors.waitFor({ state: 'detached' })
    await page.locator('[data-tx-id][aria-busy]').first().waitFor({ state: 'detached' })
}

const refusal = (page: Page) => page.getByRole('alert').filter({ hasText: /same date/i })

// Screen positions (1-based) of the rows that have a visible dashed outline
const dashedRows = (register: RegisterPage) =>
    register.bodyRows.evaluateAll((rows) =>
        rows.flatMap((row, i) => {
            const { outlineStyle, outlineWidth } = getComputedStyle(row)
            return outlineStyle === 'dashed' && parseFloat(outlineWidth) > 0 ? [i + 1] : []
        }),
    )

// Every write to transactions from here on, so "nothing was saved" doesn't rest on when the database is read
function recordWrites(page: Page): string[] {
    const writes: string[] = []
    page.on('request', (request) => {
        const { pathname } = new URL(request.url())
        if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method()) && /\/rest\/v1\/(transactions|rpc\/)/.test(pathname)) {
            writes.push(`${request.method()} ${pathname}`)
        }
    })
    return writes
}

const menuItem = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true })
// "Offers" = the item is there and can be used; missing and disabled both count as not offered
const offered = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true, disabled: false })
const rightClick = (register: RegisterPage, description: string) =>
    register.cell(description, 'description').click({ button: 'right' })

test.describe('#128 probe: row numbers, cut, copy and paste', () => {
    test('P1: row numbers show the screen position; a number click or Shift+Space selects that row only', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        const selected = register.bodyRows.and(page.locator('[aria-selected="true"]'))

        await expect(register.entryRows).toHaveText(inOrder(START))  // P1: rows shown by date, then row_order
        const positions = Array.from({ length: await register.bodyRows.count() }, (_, i) => String(i + 1))
        await expect(register.bodyRows.getByRole('rowheader')).toHaveText(positions)  // P1: each row's number is its screen position

        await register.row('Groceries').locator.getByRole('rowheader').click()
        await expect(selected).toHaveText([/Groceries/])  // P1: clicking a number selects that row only
        await shot(page, 'selected')

        await focusCell(page, register, register.cell('Lunch out', 'notes'))
        await expect(selected).toHaveCount(0)  // P1: moving to another cell clears the selection (SPEC §16), so the next check can't pass on it
        await page.keyboard.press('Shift+Space')
        await expect(selected).toHaveText([/Lunch out/])  // P1: Shift+Space in a cell selects that row only
    })

    test('P2: cut and paste moves the row above the target, saved, with only the balances between changed', async ({ page, register, seed }) => {
        const next = new Date(seed.year, seed.month, 1)     // seed.month is 1-based, so this is the month after
        const closing = 1050
        await seed.createRegister({ month: next.getMonth() + 1, year: next.getFullYear(), openingBalance: closing })
        await seedMonth(page, seed)
        const balance = (description: string) => register.cell(description, 'balance')
        const before = await dbRows(seed.registerId)

        await expect(register.entryRows).toHaveText(inOrder(START))  // P2: order before the move
        for (const [description, value] of [['Paycheck', 1500], ['Gas fill-up', 1460], ['Groceries', 1370], ['Lunch out', 1355], ['Coffee stop', 1350], ['Rent check', closing]] as const) {
            await expect(balance(description)).toHaveText(money(value))  // P2: running balances before the move
        }
        await expect(register.actualBalance).toHaveText(money(closing))  // P2: Actual Balance before the move

        await pressOnRow(page, register.row('Coffee stop').locator, 'Control+x')
        await pressOnRow(page, register.row('Groceries').locator, 'Control+v')

        const moved = ['Paycheck', 'Gas fill-up', 'Coffee stop', 'Groceries', 'Lunch out', 'Voided dup', 'Rent check']
        await expect(register.entryRows).toHaveText(inOrder(moved))  // P2: the cut row is directly above the target
        await expect(register.entryRows.getByRole('rowheader')).toHaveText(moved.map((_, i) => String(i + 1)))  // P1: numbers follow the screen, not the row
        await expect.poll(() => dbOrder(seed.registerId)).toEqual(moved)  // P2: the new order is saved

        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(moved))  // P2: same order after a reload
        for (const [description, value] of [['Coffee stop', 1455], ['Groceries', 1365], ['Lunch out', 1350]] as const) {
            await expect(balance(description)).toHaveText(money(value))  // P2: balances between the old and new place follow the new order
        }
        for (const [description, value] of [['Paycheck', 1500], ['Gas fill-up', 1460], ['Rent check', closing]] as const) {
            await expect(balance(description)).toHaveText(money(value))  // P2: balances outside the two places, closing included, don't change
        }
        await expect(register.actualBalance).toHaveText(money(closing))  // P2: Actual Balance doesn't change
        expect(datesById(await dbRows(seed.registerId))).toEqual(datesById(before))  // P2: a move never changes a date

        await register.goToMonth(next)
        await expect(register.openingBalance).toHaveText(money(closing))  // P2: next month's opening doesn't change
    })

    test('P3: copy and paste adds a copy above the target and leaves the original as it was', async ({ page, register, seed }) => {
        const ids = await seedMonth(page, seed)
        const { error } = await supabaseAdmin
            .from('transactions')
            .update({ check_number: 101, confirmation_number: 'CONF-1', notes: 'Weekly shop', scheduled_date: iso(seed.year, seed.month, 20), status: 'pending' })
            .eq('id', ids['Groceries'])
        if (error) throw new Error(`Could not fill in the row to copy: ${error.message}`)
        await page.reload()
        // Its place among the rows may be renumbered to make room, so row_order is left out
        const original = async () => {
            const row = (await dbRows(seed.registerId)).find((r) => r.id === ids['Groceries'])
            return { ...row, row_order: undefined }
        }
        const originalBefore = await original()

        await pressOnRow(page, register.row('Groceries').locator, 'Control+c')
        await pressOnRow(page, register.row('Gas fill-up').locator, 'Control+v')

        const copied = ['Paycheck', 'Groceries', 'Gas fill-up', 'Groceries', 'Lunch out', 'Coffee stop', 'Voided dup', 'Rent check']
        await expect(register.entryRows).toHaveText(inOrder(copied))  // P3: the copy is directly above the target
        await expect.poll(() => dbOrder(seed.registerId)).toEqual(copied)  // P3: the copy is saved there

        const after = await dbRows(seed.registerId)
        expect(Object.values(ids)).not.toContain(after[1].id)  // P3: the row above the target is a new row
        expect(after[1]).toMatchObject({ date: iso(seed.year, seed.month, 6), description: 'Groceries', debit: 90, credit: null, notes: 'Weekly shop' })  // P3: keeps date, description, debit or credit, notes
        expect(after[1]).toMatchObject({ status: 'recorded', check_number: null, confirmation_number: null, scheduled_date: null })  // P3: starts as Recorded, without check number, confirmation number or scheduled date
        expect(after[3].id).toBe(ids['Groceries'])  // P3: the original keeps its place
        expect(await original()).toEqual(originalBefore)  // P3: the original is unchanged

        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(copied))  // P3: same order after a reload
    })

    test('P4: the right-click menu cuts and pastes; a void row offers no Cut or Paste', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        const voidRow = register.row('Voided dup').locator
        await expect(register.entryRows).toHaveText(inOrder(START))  // P4: order before

        // A void row, first with nothing on the clipboard, then with a row of its own date there
        await rightClick(register, 'Voided dup')
        await expect(page.getByRole('menu')).toBeVisible()  // P4: the menu opens on a void row, so the next line can't pass for want of one
        await expect(offered(page, 'Cut row')).toHaveCount(0)  // P4: a void row offers no Cut
        await page.keyboard.press('Escape')
        await page.getByRole('menu').waitFor({ state: 'detached' })
        await pressOnRow(page, voidRow, 'Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([])  // P4: nor by keyboard

        const writes = recordWrites(page)
        await pressOnRow(page, register.row('Gas fill-up').locator, 'Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([2])  // P4: a row of the void row's date is on the clipboard
        await pressOnRow(page, voidRow, 'Control+v')
        await rightClick(register, 'Voided dup')
        await expect(page.getByRole('menu')).toBeVisible()  // P4: the menu is open
        await expect(offered(page, 'Paste above this row')).toHaveCount(0)  // P4: a void row offers no Paste
        await page.keyboard.press('Escape')
        await page.getByRole('menu').waitFor({ state: 'detached' })
        expect(writes).toEqual([])  // P4: nor by keyboard
        expect(await dbOrder(seed.registerId)).toEqual(START)  // P4: nothing moved

        // Cut and paste by menu alone
        await rightClick(register, 'Gas fill-up')
        await expect(page.getByRole('menuitem')).toHaveCount(3)  // P4: three items
        await expect(menuItem(page, 'Cut row')).toBeVisible()  // P4: Cut row
        await expect(menuItem(page, 'Copy row')).toBeVisible()  // P4: Copy row
        await expect(menuItem(page, 'Paste above this row')).toBeVisible()  // P4: Paste above this row
        await menuItem(page, 'Cut row').click()
        await rightClick(register, 'Coffee stop')
        await expect(offered(page, 'Paste above this row')).toBeVisible()  // P4: Paste is offered on a row of the same date
        await shot(page, 'menu')
        await menuItem(page, 'Paste above this row').click()

        const moved = ['Paycheck', 'Groceries', 'Lunch out', 'Gas fill-up', 'Coffee stop', 'Voided dup', 'Rent check']
        await expect(register.entryRows).toHaveText(inOrder(moved))  // P4: the menu moves the row above the target
        await expect.poll(() => dbOrder(seed.registerId)).toEqual(moved)  // P4: and saves it
    })

    test('P5: a cut or copied row has a dashed outline until it is pasted or Escape clears it', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // P5: order before
        await expect.poll(() => dashedRows(register)).toEqual([])  // P5: no outline to start with

        await pressOnRow(page, register.row('Gas fill-up').locator, 'Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([2])  // P5: the cut row has a dashed outline
        await shot(page, 'cut')
        await pressOnRow(page, register.row('Lunch out').locator, 'Control+v')
        const moved = ['Paycheck', 'Groceries', 'Gas fill-up', 'Lunch out', 'Coffee stop', 'Voided dup', 'Rent check']
        await expect.poll(() => dbOrder(seed.registerId)).toEqual(moved)  // P5: the row was pasted
        await expect.poll(() => dashedRows(register)).toEqual([])  // P5: no outline once pasted

        await pressOnRow(page, register.row('Groceries').locator, 'Control+c')
        await expect.poll(() => dashedRows(register)).toEqual([2])  // P5: the copied row has a dashed outline
        await pressOnRow(page, register.row('Coffee stop').locator, 'Control+c')
        await expect.poll(() => dashedRows(register)).toEqual([5])  // P5: one row is on the clipboard at a time
        await page.keyboard.press('Escape')
        await expect.poll(() => dashedRows(register)).toEqual([])  // P5: Escape clears a copied row

        await pressOnRow(page, register.row('Coffee stop').locator, 'Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([5])  // P5: cut again
        await page.keyboard.press('Escape')
        await expect.poll(() => dashedRows(register)).toEqual([])  // P5: Escape clears a cut row

        await pressOnRow(page, register.row('Coffee stop').locator, 'Control+c')
        await expect.poll(() => dashedRows(register)).toEqual([5])  // P5: copied again
        await pressOnRow(page, register.row('Groceries').locator, 'Control+v')
        await expect(register.entryRows).toHaveCount(START.length + 1)  // P5: the copy was pasted
        await expect.poll(() => dashedRows(register)).toEqual([])  // P5: no outline once a copy is pasted
    })

    test('P6: a paste onto another date is refused with a message, and nothing changes', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        const before = await dbRows(seed.registerId)

        for (const [key, target] of [['Control+x', 'Rent check'], ['Control+c', 'Paycheck']]) {     // a later date, then an earlier one
            const writes = recordWrites(page)
            await pressOnRow(page, register.row('Gas fill-up').locator, key)
            await expect.poll(() => dashedRows(register)).toEqual([2])  // P6: the row is on the clipboard
            await pressOnRow(page, register.row(target).locator, 'Control+v')
            await expect(refusal(page)).toContainText(/only within the same date/i)  // P6: says rows move only within the same date
            await expect(refusal(page)).toContainText(/edit.*\bDate cell/i)  // P6: says a wrong date is fixed by editing the Date cell
            if (key === 'Control+x') await shot(page, 'refused')
            expect(writes).toEqual([])  // P6: nothing is saved
            await page.reload()
            await expect(register.entryRows).toHaveText(inOrder(START))  // P6: order unchanged after a reload
            expect(await dbRows(seed.registerId)).toEqual(before)  // P6: order and every date unchanged in the database
        }
    })

    test('P7: a locked month offers no Cut or Paste', async ({ page, register, seed }) => {
        // Last month, closed. Every row cleared and net zero, so its closing is this month's opening.
        const locked = new Date(seed.year, seed.month - 2, 1)
        const date = iso(locked.getFullYear(), locked.getMonth() + 1, 10)
        const lockedId = await seed.createRegister({ month: locked.getMonth() + 1, year: locked.getFullYear(), openingBalance: seed.openingBalance, monthStatus: 'soft_closed', isLocked: true })
        await seed.insertTransactions([
            { date, description: 'Refund', status: 'cleared', credit: 60 },
            { date, description: 'Fuel', status: 'cleared', debit: 40 },
            { date, description: 'Snack', status: 'cleared', debit: 20 },
        ], { registerId: lockedId })
        await seedMonth(page, seed)

        // The same gestures work in the open month, so they don't pass below for want of a menu or a key
        await rightClick(register, 'Gas fill-up')
        await expect(offered(page, 'Cut row')).toBeVisible()  // P7: control, the open month offers Cut
        await menuItem(page, 'Cut row').click()
        await expect.poll(() => dashedRows(register)).toEqual([2])  // P7: control, a row is on the clipboard

        await register.goToMonth(locked)
        await expect(register.registerClosedBanner).toBeVisible()  // P7: the month is locked
        const lockedOrder = inOrder(['Refund', 'Fuel', 'Snack'])
        await expect(register.entryRows).toHaveText(lockedOrder)  // P7: order before
        const before = await dbRows(lockedId)
        const writes = recordWrites(page)

        // Paste while the open month's row was the last one cut, then cut and paste within the locked month
        await pressOnRow(page, register.row('Refund').locator, 'Control+v')
        await pressOnRow(page, register.row('Snack').locator, 'Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([])  // P7: no Cut by keyboard
        await pressOnRow(page, register.row('Refund').locator, 'Control+v')
        await register.cell('Snack', 'description').click()
        await page.keyboard.press('Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([])  // P7: no Cut by keyboard from a cell
        await register.cell('Refund', 'description').click()
        await page.keyboard.press('Control+v')

        await rightClick(register, 'Fuel')
        await expect(offered(page, 'Cut row')).toHaveCount(0)  // P7: no Cut by right-click
        await expect(offered(page, 'Paste above this row')).toHaveCount(0)  // P7: no Paste by right-click

        expect(writes).toEqual([])  // P7: nothing is saved
        await page.reload()
        await register.goToMonth(locked)
        await expect(register.entryRows).toHaveText(lockedOrder)  // P7: order unchanged on screen
        expect(await dbRows(lockedId)).toEqual(before)  // P7: order unchanged in the database
    })

    test('P8: in an unlocked closed month a move writes one edited audit entry for the moved row', async ({ page, register, seed }) => {
        // Two months back hard closed, last month soft closed, this month open: as CUJ-07
        const locked = new Date(seed.year, seed.month - 3, 1)
        const prior = new Date(seed.year, seed.month - 2, 1)
        const date = iso(locked.getFullYear(), locked.getMonth() + 1, 10)
        const lockedId = await seed.createRegister({ month: locked.getMonth() + 1, year: locked.getFullYear(), openingBalance: seed.openingBalance, monthStatus: 'hard_closed', isLocked: true })
        await seed.insertTransactions([
            { date, description: 'Refund', status: 'cleared', credit: 60 },
            { date, description: 'Fuel', status: 'cleared', debit: 40 },
            { date, description: 'Snack', status: 'cleared', debit: 20 },
        ], { registerId: lockedId })
        await seed.createRegister({ month: prior.getMonth() + 1, year: prior.getFullYear(), openingBalance: seed.openingBalance, monthStatus: 'soft_closed', isLocked: true })
        await page.reload()

        await register.goToMonth(locked)
        await register.unlockEdit.click()
        await register.unlockAndEditButton.click()
        await register.editingClosedBanner.waitFor()
        const find = async () => (await dbRows(lockedId)).find((r) => r.description === 'Snack')!
        const before = await find()

        await pressOnRow(page, register.row('Snack').locator, 'Control+x')
        await pressOnRow(page, register.row('Refund').locator, 'Control+v')
        const moved = ['Snack', 'Refund', 'Fuel']
        await expect.poll(() => dbOrder(lockedId)).toEqual(moved)  // P8: the move is saved
        const after = await find()

        // By user, not by register or row, so an entry filed under the wrong one shows up too
        const audit = async () => {
            const { data, error } = await supabaseAdmin
                .from('audit_log')
                .select('action, register_id, transaction_id, field_changed, value_before, value_after')
                .eq('user_id', seed.userId)
                .neq('action', 'unlocked')      // written by the unlock above
            if (error) throw new Error(`Could not read the audit log: ${error.message}`)
            return data
        }
        const entry = {
            action: 'edited', register_id: lockedId, transaction_id: before.id, field_changed: 'row_order',
            value_before: String(before.row_order), value_after: String(after.row_order),
        }
        await expect.poll(audit).toEqual([entry])  // P8: one edited entry for the moved row, before and after as in the database
        await page.reload()
        await register.goToMonth(locked)
        await expect(register.entryRows).toHaveText(inOrder(moved))  // P8: same order after a reload
        expect(await audit()).toEqual([entry])  // P8: still exactly one, so none came late
    })

    test('P9a: a move that fails to save shows an alert and leaves the order as it was', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        const before = await dbRows(seed.registerId)
        let failed = 0
        await page.route('**/rest/v1/rpc/reorder_transactions', async (route) => {
            if (route.request().method() !== 'POST') return route.fallback()    // a CORS preflight
            failed++
            await route.fulfill({
                status: 500,
                headers: { 'access-control-allow-origin': '*' },
                json: { code: 'XX000', message: 'Forced by the probe', details: null, hint: null },
            })
        })

        await pressOnRow(page, register.row('Coffee stop').locator, 'Control+x')
        await pressOnRow(page, register.row('Gas fill-up').locator, 'Control+v')

        await expect(page.getByRole('alert').first()).toBeVisible({ timeout: 15_000 })  // P9: the failure is shown
        expect(failed).toBeGreaterThan(0)  // P9: it was the save that failed, not the paste that was refused
        await expect(register.entryRows).toHaveText(inOrder(START))  // P9: order on screen as it was
        expect(await dbRows(seed.registerId)).toEqual(before)  // P9: saved order as it was

        await page.unrouteAll({ behavior: 'wait' })
        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(START))  // P9: and after a reload
    })

    test('P9b: the database saves every row of a move, or none', async ({ seed }) => {
        const date = iso(seed.year, seed.month, 6)
        const [a, b] = await seed.insertTransactions([
            { date, description: 'First', debit: 1 },
            { date, description: 'Second', debit: 2 },
        ])
        const before = await dbRows(seed.registerId)
        const user = createAnonClient()
        const { error: signInError } = await user.auth.signInWithPassword({ email: seed.email, password: seed.password })
        if (signInError) throw new Error(`Could not sign in: ${signInError.message}`)
        const swap = (secondFrom: number) =>
            user.rpc('reorder_transactions', {
                p_register_id: seed.registerId,
                p_changes: [{ id: a.id, from: 1, to: 2 }, { id: b.id, from: secondFrom, to: 1 }],
            })

        expect((await swap(99)).error).not.toBeNull()  // P9: one wrong row makes the whole move fail
        expect(await dbRows(seed.registerId)).toEqual(before)  // P9: no row_order changed, the valid row's included

        expect((await swap(2)).error).toBeNull()  // P9: control, the same call with the right place works
        expect(await dbOrder(seed.registerId)).toEqual(['Second', 'First'])  // P9: control, and saves both rows
    })

    test('P10: pasting text into a cell still works', async ({ page, context, register, seed }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        await seedMonth(page, seed)
        const ids = Object.fromEntries((await dbRows(seed.registerId)).map((r) => [r.description, r.id]))
        const savedNotes = async (description: string) =>
            (await dbRows(seed.registerId)).find((r) => r.id === ids[description])?.notes

        // No row on the clipboard: one was copied, then cleared
        await pressOnRow(page, register.row('Gas fill-up').locator, 'Control+c')
        await expect.poll(() => dashedRows(register)).toEqual([2])  // P10: a row was on the clipboard
        await page.keyboard.press('Escape')
        await expect.poll(() => dashedRows(register)).toEqual([])  // P10: and is cleared
        await putOnClipboard(page, 'Pasted on the cell')
        await focusCell(page, register, register.cell('Lunch out', 'notes'))
        await page.keyboard.press('Control+v')
        await expect(register.cellEditors).toHaveValue('Pasted on the cell')  // P10: text pastes into a cell when no row is on the clipboard
        await page.keyboard.press('Enter')
        await expect.poll(() => savedNotes('Lunch out')).toBe('Pasted on the cell')  // P10: and saves

        // A row on the clipboard, but a cell whose text has been changed
        await pressOnRow(page, register.row('Gas fill-up').locator, 'Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([2])  // P10: a row is on the clipboard
        await putOnClipboard(page, 'then pasted')
        await register.cell('Coffee stop', 'notes').click()
        await register.cellEditors.waitFor()
        await page.keyboard.type('Typed, ')
        await page.keyboard.press('Control+v')
        await expect(register.cellEditors).toHaveValue('Typed, then pasted')  // P10: once its text is changed, an open cell takes the text, not the row
        await page.keyboard.press('Enter')
        await expect.poll(() => savedNotes('Coffee stop')).toBe('Typed, then pasted')  // P10: and saves
        await expect(register.entryRows).toHaveText(inOrder(START))  // P10: no row moved on screen
        expect(await dbOrder(seed.registerId)).toEqual(START)  // P10: no row moved in the database
    })

    test('P11: the row keys also work in a cell clicked into, and leave its text alone', async ({ page, context, register, seed }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        const ids = await seedMonth(page, seed)
        const savedDescription = async (id: string) => (await dbRows(seed.registerId)).find((r) => r.id === id)?.description
        await expect(register.entryRows).toHaveText(inOrder(START))  // P11: order before
        await putOnClipboard(page, 'Stray text')     // what the clicked cell would take if the keys were for its text

        await pressOnRow(page, register.row('Coffee stop').locator, 'Control+x')
        await expect.poll(() => dashedRows(register)).toEqual([5])  // P11: cut by its number
        await register.cell('Groceries', 'description').click()
        await register.cellEditors.waitFor()
        await page.keyboard.press('Control+v')

        const moved = ['Paycheck', 'Gas fill-up', 'Coffee stop', 'Groceries', 'Lunch out', 'Voided dup', 'Rent check']
        await expect.poll(() => dbOrder(seed.registerId)).toEqual(moved)  // P11: the row moves above the clicked cell's row
        await tabAway(page, register)
        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(moved))  // P11: same order after a reload
        expect(await savedDescription(ids['Groceries'])).toBe('Groceries')  // P11: the clicked cell's text is unchanged

        // Copy from a clicked cell too, with no click on a number
        await register.cell('Lunch out', 'description').click()
        await register.cellEditors.waitFor()
        await page.keyboard.press('Control+c')
        await expect.poll(() => dashedRows(register)).toEqual([5])  // P11: copied from the clicked cell
        await register.cell('Gas fill-up', 'description').click()
        await register.cellEditors.waitFor()
        await page.keyboard.press('Control+v')

        const copied = ['Paycheck', 'Lunch out', 'Gas fill-up', 'Coffee stop', 'Groceries', 'Lunch out', 'Voided dup', 'Rent check']
        await expect.poll(() => dbOrder(seed.registerId)).toEqual(copied)  // P11: one copy, above the clicked cell's row
        await tabAway(page, register)
        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(copied))  // P11: still one copy after a reload
        expect(await savedDescription(ids['Gas fill-up'])).toBe('Gas fill-up')  // P11: the clicked cell's text is unchanged
    })

    test('P12: pasting twice in a row adds one copy and leaves the cell alone', async ({ page, context, register, seed }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        const ids = await seedMonth(page, seed)
        await expect(register.entryRows).toHaveText(inOrder(START))  // P12: order before
        await putOnClipboard(page, 'Stray text')

        // From Gas fill-up's Date: two rows down and one cell right is Lunch out's Description
        await focusCell(page, register, register.cell('Gas fill-up', 'date'))
        await page.keyboard.press('Control+c')
        await expect.poll(() => dashedRows(register)).toEqual([2])  // P12: the row is copied
        for (const key of ['ArrowDown', 'ArrowDown', 'ArrowRight']) await page.keyboard.press(key)
        await register.cell('Lunch out', 'description').and(page.locator(':focus')).waitFor()
        await expect(register.cellEditors).toHaveCount(0)  // P12: the target cell has the focus and isn't open

        await page.keyboard.press('Control+v')
        const copied = ['Paycheck', 'Gas fill-up', 'Groceries', 'Gas fill-up', 'Lunch out', 'Coffee stop', 'Voided dup', 'Rent check']
        await expect(register.entryRows).toHaveText(inOrder(copied))  // P12: the first paste adds the copy
        await expect.poll(() => dashedRows(register)).toEqual([])  // P12: and is done, so the next is a second paste, not the first one still running
        await page.keyboard.press('Control+v')
        await tabAway(page, register)

        await page.reload()
        await expect(register.entryRows).toHaveText(inOrder(copied))  // P12: exactly one copy after a reload
        const after = await dbRows(seed.registerId)
        expect(after.map((r) => r.description)).toEqual(copied)  // P12: exactly one copy in the database
        expect(after.find((r) => r.id === ids['Lunch out'])?.description).toBe('Lunch out')  // P12: the target's description is unchanged
    })

    test('P13: a paste onto a blank row is refused with a message; the hint above the grid names the keys', async ({ page, register, seed }) => {
        await seedMonth(page, seed)
        const before = await dbRows(seed.registerId)

        const hint = page.getByText('Ctrl+X').filter({ hasText: 'Ctrl+V' })     // the menu, which names them too, isn't open
        await expect(hint).toBeVisible()  // P13: an open month shows a hint that names Ctrl+X and Ctrl+V
        const hintBox = (await hint.boundingBox())!
        const gridBox = (await register.registerScroll.boundingBox())!
        expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(gridBox.y)  // P13: it is above the grid
        const lines = await hint.evaluate((el) => {
            const range = document.createRange()
            range.selectNodeContents(el)
            return new Set(Array.from(range.getClientRects(), (r) => r.top)).size
        })
        expect(lines).toBe(1)  // P13: it takes one line

        for (const key of ['Control+x', 'Control+c']) {
            await expect(register.entryRows).toHaveText(inOrder(START))  // P13: order before
            const writes = recordWrites(page)
            await pressOnRow(page, register.row('Gas fill-up').locator, key)
            await expect.poll(() => dashedRows(register)).toEqual([2])  // P13: the row is on the clipboard
            await pressOnRow(page, register.blankRows.first(), 'Control+v')
            await expect(refusal(page)).toContainText(/only within the same date/i)  // P13: says rows move only within the same date
            await expect(refusal(page)).toContainText(/edit.*\bDate cell/i)  // P13: says a wrong date is fixed by editing the Date cell
            expect(writes).toEqual([])  // P13: nothing is saved
            await page.reload()
            await expect(register.entryRows).toHaveText(inOrder(START))  // P13: order unchanged after a reload
            expect(await dbRows(seed.registerId)).toEqual(before)  // P13: nothing changed in the database
        }
    })
})
