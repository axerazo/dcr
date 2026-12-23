import type { BrowserContext, Page, Request, Route } from '@playwright/test'
import type { SupabaseClient } from '@supabase/supabase-js'
import { test, expect as baseExpect } from './fixtures/register'
import type { SeededAccount, SeedTransactionInput } from './fixtures/seed'
import { createAnonClient, supabaseAdmin } from './fixtures/supabase-admin'
import { RegisterPage } from './pages/RegisterPage'

// Throwaway proof for #155. Oracle: the issue with the product owner's decision "App and database", SPEC §2, §9 Formula E,
// §11 (carry-forward, re-lock exception, Close & Archive), §12, §16, and TEST_PLAN §4 Read-only month R1-R4, CUJ-06, CUJ-07.
// Written from those and from main, without seeing the fix.
//
// Every expect is on one line with its test's id in the message, so a failing line says which test it proves. Helpers hold no
// expects: they return what they saw. A helper that throws says "Precondition failed" or is a Playwright timeout in setup.
// Nothing relies on speed: a slow request is held until the test lets it go. PAUSE only gives the app time to do the wrong thing.

const expect = baseExpect.configure({ timeout: 10_000 })
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.describe.configure({ timeout: 90_000 })

const PAUSE = 1_500
const AFTER_RETRY = 4_000       // the app tries a failed read once more, about a second later
const STALE_MS = 60_000         // the app treats loaded data as fresh for 30 s

/* ---------- Months ----------
 * `here` is the seeded month, the one that holds today. Every opening equals the closing balance of the month before, unless a
 * test says otherwise. Closed months hold cleared rows only: the app reopens a closed month with an uncleared row. */
type Month = { id: string; date: Date }
type Entry = Omit<SeedTransactionInput, 'date'>
type Closed = 'soft_closed' | 'hard_closed'
type NewMonth = { date: Date; opening: number; manual?: boolean; closed?: Closed; entries: Entry[] }

const monthAt = (seed: SeededAccount, offset: number) => new Date(seed.year, seed.month - 1 + offset, 1)
const firstOf = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`

async function seedMonth(seed: SeededAccount, { date, opening, manual = false, closed, entries }: NewMonth): Promise<Month> {
    let id = seed.registerId
    if (date.getTime() === monthAt(seed, 0).getTime()) {
        if (closed) throw new Error('Precondition failed: the seeded month is always open')
        const { error } = await supabaseAdmin.from('registers').update({ opening_balance: opening, is_manual_opening: manual }).eq('id', id)
        if (error) throw new Error(`Precondition failed: could not prepare the seeded register: ${error.message}`)
    } else {
        id = await seed.createRegister({
            month: date.getMonth() + 1, year: date.getFullYear(), openingBalance: opening, isManualOpening: manual,
            monthStatus: closed ?? 'open', isLocked: closed !== undefined,
        })
    }
    await seed.insertTransactions(entries.map((entry) => ({ ...entry, date: firstOf(date) })), { registerId: id })
    return { id, date }
}

const WATER: Entry = { description: 'Water bill', debit: 10, status: 'cleared' }

// This month 1000 - 10 = 990, and a fresh, open next month that opens at 990 and has one entry
async function seedToClose(seed: SeededAccount, entries: Entry[] = [WATER]): Promise<{ here: Month; next: Month }> {
    const here = await seedMonth(seed, { date: monthAt(seed, 0), opening: 1000, manual: true, entries })
    const closing = entries.reduce((sum, e) => sum - (e.debit ?? 0) + (e.credit ?? 0), 1000)
    const next = await seedMonth(seed, { date: monthAt(seed, 1), opening: closing, entries: [{ description: 'Gas', debit: 40 }] })
    return { here, next }
}

// Consecutive months: the first hard-closed with Water bill 10, then 'Bill 2' 20, 'Bill 3' 30 and so on. The last one is open,
// the one before it soft-closed, the rest hard-closed. The first opens at 1000, so they open at 1000, 990, 970, 940 ...
async function seedChain(seed: SeededAccount, dates: Date[], manualAt?: number): Promise<Month[]> {
    const months: Month[] = []
    let opening = 1000
    for (const [i, date] of dates.entries()) {
        const debit = 10 * (i + 1)
        const last = dates.length - 1
        const closed = i === last ? undefined : i === last - 1 ? 'soft_closed' : 'hard_closed'
        const entries: Entry[] = [i === 0 ? WATER : { description: `Bill ${i + 1}`, debit, status: closed ? 'cleared' : 'recorded' }]
        months.push(await seedMonth(seed, { date, opening, manual: i === 0 || i === manualAt, closed, entries }))
        opening -= debit
    }
    return months
}

const offsets = (seed: SeededAccount, ...list: number[]) => list.map((offset) => monthAt(seed, offset))

/* ---------- Windows and months ---------- */
const openingRow = (page: Page) => page.getByRole('row').filter({ hasText: 'Opening Balance' })

async function open(page: Page): Promise<RegisterPage> {
    await page.goto('/')
    await openingRow(page).waitFor()
    return new RegisterPage(page)
}

async function visit(page: Page, register: RegisterPage, month: Month): Promise<void> {
    await register.goToMonth(month.date)
    await openingRow(page).waitFor()
}

// Another window of the same browser, so the same signed-in user
async function openSecond(context: BrowserContext): Promise<{ page2: Page; second: RegisterPage }> {
    const page2 = await context.newPage()
    return { page2, second: await open(page2) }
}

async function openUnlocked(page: Page, month: Month): Promise<RegisterPage> {
    const register = await open(page)
    await visit(page, register, month)
    await register.unlockEdit.click()
    await register.unlockAndEditButton.click()
    await register.editingClosedBanner.waitFor()
    await register.relockButton.waitFor()
    return register
}

/* ---------- What is stored (read with the service role; never used for the act under test) ---------- */
type Row = Record<string, unknown>
type Snapshot = { registers: Row[]; entries: Row[]; audit: Row[] }

// Every row of the account. A register's updated_at is left out: writing the same values again isn't a change.
async function stored(seed: SeededAccount): Promise<Snapshot> {
    const registers = await supabaseAdmin.from('registers').select('*').eq('account_id', seed.accountId).order('year').order('month')
    if (registers.error) throw new Error(`Could not read the registers: ${registers.error.message}`)
    const ids = registers.data.map((r) => r.id as string)
    const entries = await supabaseAdmin.from('transactions').select('*').in('register_id', ids).order('id')
    if (entries.error) throw new Error(`Could not read the entries: ${entries.error.message}`)
    const audit = await supabaseAdmin.from('audit_log').select('*').eq('account_id', seed.accountId).order('timestamp').order('id')
    if (audit.error) throw new Error(`Could not read the audit log: ${audit.error.message}`)
    return {
        registers: registers.data.map((r) => ({ ...(r as Row), updated_at: undefined })),
        entries: entries.data as Row[],
        audit: audit.data as Row[],
    }
}

// The same, once nothing is being written any more
async function settled(seed: SeededAccount): Promise<Snapshot> {
    let last = await stored(seed)
    for (let tries = 0; tries < 20; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 750))
        const now = await stored(seed)
        if (JSON.stringify(now) === JSON.stringify(last)) return now
        last = now
    }
    throw new Error('Precondition failed: the stored rows kept changing')
}

type State = { locked: boolean; status: string }
const SOFT: State = { locked: true, status: 'soft_closed' }
const HARD: State = { locked: true, status: 'hard_closed' }

async function storedState(month: Month): Promise<State> {
    const { data, error } = await supabaseAdmin.from('registers').select('is_locked, month_status').eq('id', month.id).single()
    if (error) throw new Error(`Could not read the register: ${error.message}`)
    return { locked: data.is_locked as boolean, status: data.month_status as string }
}
const isStoredLocked = async (month: Month) => (await storedState(month)).locked

async function storedOpenings(months: Month[]): Promise<number[]> {
    const { data, error } = await supabaseAdmin.from('registers').select('id, opening_balance').in('id', months.map((m) => m.id))
    if (error) throw new Error(`Could not read the registers: ${error.message}`)
    return months.map((m) => Number(data.find((r) => r.id === m.id)?.opening_balance))
}

// "description debit status" of each of the month's entries, by row_order
async function storedEntries(month: Month): Promise<string[]> {
    const { data, error } = await supabaseAdmin.from('transactions').select('description, debit, status').eq('register_id', month.id).order('row_order')
    if (error) throw new Error(`Could not read the entries: ${error.message}`)
    return data.map((t) => `${t.description} ${Number(t.debit)} ${t.status}`)
}

// "action field before after" of each audit entry of that month with that action
async function audited(month: Month, action: string): Promise<string[]> {
    const { data, error } = await supabaseAdmin.from('audit_log').select('field_changed, value_before, value_after')
        .eq('register_id', month.id).eq('action', action).order('timestamp')
    if (error) throw new Error(`Could not read the audit log: ${error.message}`)
    return data.map((a) => `${a.field_changed} ${Number(a.value_before)} ${Number(a.value_after)}`)
}

/* ---------- What a window shows ---------- */
// TEST_PLAN §4 Read-only month: no blank rows (R1), no status menu (R3), no opening balance control (R4). Then the entries.
async function shown(register: RegisterPage): Promise<string> {
    const [blankRows, statusMenus, openingControls, names] = await Promise.all([
        register.blankRows.count(), register.statusButtons.count(), register.openingBalanceControls.count(),
        register.entryRows.locator('[data-cell="description"]').allInnerTexts(),
    ])
    const counts = [blankRows, statusMenus, openingControls]
    const kind = counts.every((n) => n === 0) ? 'read-only'
        : counts.every((n) => n > 0) ? 'editable'
        : `partly editable (${blankRows} blank rows, ${statusMenus} status menus, ${openingControls} opening controls)`
    return `${kind}: ${names.map((name) => name.trim()).join(', ')}`
}

// R2: clicks the entry's Description and types. Returns the cell's text, or says that an editor opened.
async function tryTyping(register: RegisterPage, description = 'Water bill'): Promise<string> {
    const cell = register.cell(description, 'description')
    await register.clickAndType(cell, 'Changed')
    return await register.cellEditors.count() > 0 ? 'an editor opened' : (await cell.innerText()).trim()
}

const lockedAlert = (page: Page) => page.getByRole('alert').filter({ hasText: /closed|locked/i }).first()
const success = (page: Page) => page.getByRole('status').filter({ hasText: 'Success!' })

const named = (month: Month) => `${month.date.toLocaleDateString('en-US', { month: 'long' })}( \\d{4})?`
const dollars = (amount: number) => amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' }).replace(/[$.]/g, '\\$&')

// The whole re-lock message (SPEC §12 step 9): one sentence for each opening it updated, and one for a hand-entered one
const relocked = (month: Month, updated: [Month, number][], byHand?: Month) => new RegExp(
    `^\\s*Success! ${named(month)} has been re-locked\\.\\s*`
    + updated.map(([m, amount]) => `${named(m)}['’]s opening updated to ${dollars(amount)}\\.\\s*`).join('')
    + (byHand ? `${named(byHand)}['’]s opening was entered by hand and was not changed\\.\\s*` : '') + '$')

/* ---------- What a user does. Each returns what was in the editor just before saving, or says why there was none. ---------- */

// Opens the entry's Debit and types an amount over it, without leaving the cell
async function typeDebit(page: Page, register: RegisterPage, description: string, text: string): Promise<string> {
    const cell = register.cell(description, 'debit')
    const editor = cell.getByRole('textbox')
    await cell.click()
    if (!await editor.waitFor({ timeout: 5_000 }).then(() => true, () => false)) return 'no editor opened'
    await editor.selectText()
    await page.keyboard.type(text)
    return editor.inputValue()
}

async function saveDebit(page: Page, register: RegisterPage, description: string, text: string): Promise<string> {
    const typed = await typeDebit(page, register, description, text)
    await page.keyboard.press('Enter')
    return typed
}

// Types a new entry into the first blank row of a month that holds today (its Date starts as today), and stores it with Enter
async function saveNewEntry(page: Page, register: RegisterPage, description: string, debit: string): Promise<string> {
    const row = register.bodyRows.nth(await register.entryRows.count())
    const cell = (field: string) => row.locator(`[data-cell="${field}"]`)
    const focused = (field: string) => cell(field).and(page.locator(':focus')).waitFor()
    await cell('description').click()
    await cell('description').getByRole('textbox').waitFor()
    await page.keyboard.type(description)
    await page.keyboard.press('Tab')
    await focused('status')
    await page.keyboard.press('Tab')
    await focused('debit')
    await page.keyboard.type(debit)
    const typed = await cell('debit').getByRole('textbox').inputValue()
    await page.keyboard.press('Enter')
    return typed
}

async function pickStatus(register: RegisterPage, description: string, option: 'Recorded' | 'Pending' | 'Cleared' | 'Void'): Promise<void> {
    const row = register.row(description).locator
    await row.getByTitle(/^Status: /).click()
    await row.getByRole('button', { name: `${option} ${option}` }).click()
}

async function saveOpening(page: Page, text: string): Promise<string> {
    const field = openingRow(page).getByRole('textbox')
    await openingRow(page).getByRole('button', { name: 'Edit opening balance' }).click()
    await field.waitFor()
    await field.selectText()
    await page.keyboard.type(text)
    const typed = await field.inputValue()
    await openingRow(page).getByRole('button').filter({ hasText: '✓' }).click()
    return typed
}

/* ---------- Requests ---------- */
const isRest = (url: URL) => url.pathname.includes('/rest/v1/')
const isRegisters = (request: Request) => new URL(request.url()).pathname.endsWith('/rest/v1/registers')
const isTransactions = (request: Request) => new URL(request.url()).pathname.endsWith('/rest/v1/transactions')

// The save that locks this month: the PATCH that sets is_locked, or a call of a database function that is given the month
function locks(request: Request, month: Month): boolean {
    const url = new URL(request.url())
    const body = request.postData() ?? ''
    if (request.method() === 'PATCH') return isRegisters(request) && request.url().includes(month.id) && /"is_locked"\s*:\s*true/.test(body)
    return request.method() === 'POST' && url.pathname.includes('/rpc/') && !url.pathname.endsWith('/reorder_transactions') && body.includes(month.id)
}

type Outcome = 'save' | 'answer 500' | 'drop'
type Held = {
    count: () => number                         // how many have been sent
    release: (outcome?: Outcome) => void        // what happens to the held ones and to every later one like them
}

// Holds every request that `matches` until release()
async function hold(page: Page, matches: (request: Request) => boolean): Promise<Held> {
    let outcome: Outcome = 'save'
    let letGo: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { letGo = resolve })
    let seen = 0

    const answer = async (route: Route) => {
        if (outcome === 'drop') return route.abort('connectionfailed')
        if (outcome === 'save') return route.fallback()
        return route.fulfill({
            status: 500, contentType: 'application/json',
            body: JSON.stringify({ code: 'XX000', details: null, hint: null, message: 'stand-in failure' }),
        })
    }
    await page.route(isRest, async (route) => {
        if (!matches(route.request())) return route.fallback().catch(() => undefined)
        seen++
        await gate
        await answer(route).catch(() => undefined)      // the page may be gone by then
    })
    return {
        count: () => seen,
        release: (next = 'save') => {
            outcome = next
            letGo()
        },
    }
}

const holdLock = (page: Page, month: Month) => hold(page, (request) => locks(request, month))

// Holds every read of the registers sent from now on
const holdReads = (page: Page) => hold(page, (request) => request.method() === 'GET' && isRegisters(request))

// Lets the month be locked at once, but holds every read of the registers sent from then on
function holdReadsAfterLock(page: Page, month: Month): Promise<Held> {
    let armed = false
    return hold(page, (request) => {
        if (locks(request, month)) armed = true
        return armed && request.method() === 'GET' && isRegisters(request)
    })
}

function note(type: string, description: string): void {
    test.info().annotations.push({ type, description })
}

/* ---------- The clock ---------- */
// Pins the start so that a minute later is still in the seeded month. Returns the step to that minute later.
async function pinStart(context: BrowserContext, seed: SeededAccount): Promise<() => Promise<void>> {
    const nextMonth = monthAt(seed, 1).getTime()
    const start = Math.min(Date.now(), nextMonth - 2 * STALE_MS)
    await context.clock.setFixedTime(start)
    return () => context.clock.setFixedTime(start + STALE_MS)
}

/* ---------- Straight to the database, as the signed-in user ---------- */
async function asUser(seed: SeededAccount): Promise<SupabaseClient> {
    const client = createAnonClient()
    const { error } = await client.auth.signInWithPassword({ email: seed.email, password: seed.password })
    if (error) throw new Error(`Precondition failed: could not sign in: ${error.message}`)
    return client
}

type Answer = { data: unknown; error: { message: string } | null }
// 'done' when a row was written. An error, or no row written, is a refusal.
function outcomeOf(what: string, { data, error }: Answer): 'done' | 'refused' {
    if (error) note(what, error.message)
    return !error && Array.isArray(data) && data.length > 0 ? 'done' : 'refused'
}

async function insertCleared(seed: SeededAccount, month: Month, ...descriptions: string[]): Promise<string[]> {
    const rows = descriptions.map((description, i) => ({ date: firstOf(month.date), description, debit: 1, status: 'cleared' as const, rowOrder: 50 + i }))
    return (await seed.insertTransactions(rows, { registerId: month.id })).map((t) => t.id)
}

type EntryWrites = Record<'add' | 'edit' | 'change status' | 'void' | 'edit by upsert' | 'move out' | 'move in' | 'delete', 'done' | 'refused'>

// Every way to change the month's entries. `other` is an open month: entries move there, and come from there.
async function writeEntries(seed: SeededAccount, client: SupabaseClient, month: Month, other: Month): Promise<{ run: () => Promise<EntryWrites> }> {
    const [edited, restatused, voided, upserted, moved, deleted] = await insertCleared(seed, month, 'Edited', 'Restatused', 'Voided', 'Upserted', 'Moved out', 'Deleted')
    const [incoming] = await insertCleared(seed, other, 'Moved in')
    const table = () => client.from('transactions')
    const row = { register_id: month.id, row_order: 90, date: firstOf(month.date), debit: 5, status: 'cleared' }
    return {
        run: async () => ({
            'add': outcomeOf('add', await table().insert({ ...row, description: 'Added' }).select()),
            'edit': outcomeOf('edit', await table().update({ debit: 77 }).eq('id', edited).select()),
            'change status': outcomeOf('change status', await table().update({ status: 'pending' }).eq('id', restatused).select()),
            'void': outcomeOf('void', await table().update({ status: 'void' }).eq('id', voided).select()),
            'edit by upsert': outcomeOf('edit by upsert', await table().upsert({ ...row, id: upserted, description: 'Upserted', debit: 78 }).select()),
            'move out': outcomeOf('move out', await table().update({ register_id: other.id }).eq('id', moved).select()),
            'move in': outcomeOf('move in', await table().update({ register_id: month.id }).eq('id', incoming).select()),
            'delete': outcomeOf('delete', await table().delete().eq('id', deleted).select()),
        }),
    }
}
const allEntryWrites = (outcome: 'done' | 'refused'): EntryWrites => ({
    'add': outcome, 'edit': outcome, 'change status': outcome, 'void': outcome,
    'edit by upsert': outcome, 'move out': outcome, 'move in': outcome, 'delete': outcome,
})

// The three ways to give a month an opening balance that isn't the closing balance of the month before
async function writeOpenings(client: SupabaseClient, month: Month): Promise<('done' | 'refused')[]> {
    const save = async (what: string, values: Row) =>
        outcomeOf(what, await client.from('registers').update(values).eq('id', month.id).select())
    return [
        await save('opening by hand', { opening_balance: 2000, is_manual_opening: true }),
        await save('wrong carried opening', { opening_balance: 1234.56, is_manual_opening: false }),
        await save('wrong opening on its own', { opening_balance: 777 }),
    ]
}

test.describe('#155 probe: a month stored as closed or re-locked takes no more changes', () => {
    /* ---------- A. From the click until the lock shows ---------- */

    test('Q1: Close & Archive with slow reads: read-only from the click until it shows as locked', async ({ page, seed }) => {
        const { here } = await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q1: setup: the month can be closed').toBeEnabled()
        await expect.poll(() => shown(register), 'Q1: setup: and edited').toBe('editable: Water bill')
        const entries = await storedEntries(here)
        const reads = await holdReads(page)

        await register.closeArchiveButton.click()
        await expect.poll(() => shown(register), 'Q1: read-only straight after the click (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q1: and a cell takes no typing (R2)').toBe('Water bill')
        await page.waitForTimeout(PAUSE)
        note('while the reads are held', `${reads.count()} reads, stored ${JSON.stringify(await storedState(here))}`)
        expect(await shown(register), 'Q1: still read-only while the reads are slow (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q1: and still no typing (R2)').toBe('Water bill')
        reads.release()

        await expect(register.archiveBanner, 'Q1: then the month shows as archived').toBeVisible()
        await expect(register.registerClosedBanner, 'Q1: and as locked').toBeVisible()
        expect(await shown(register), 'Q1: read-only at the end (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q1: no typing at the end (R2)').toBe('Water bill')
        await expect.poll(() => storedState(here), 'Q1: stored as closed and locked').toEqual(SOFT)
        expect(await storedEntries(here), 'Q1: the stored entries are unchanged').toEqual(entries)
        expect(await storedOpenings([here]), 'Q1: and so is the opening balance').toEqual([1000])
    })

    test('Q2: Relock Register with slow reads from the click on: read-only until it shows as locked', async ({ page, seed }) => {
        const [locked, archived, here] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const register = await openUnlocked(page, locked)
        await expect.poll(() => shown(register), 'Q2: setup: the month can be edited').toBe('editable: Water bill')
        const entries = await storedEntries(locked)
        const reads = await holdReads(page)

        await register.relockButton.click()
        await expect.poll(() => shown(register), 'Q2: read-only straight after the click (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q2: and a cell takes no typing (R2)').toBe('Water bill')
        await page.waitForTimeout(PAUSE)
        note('while the reads are held', `${reads.count()} reads, stored ${JSON.stringify(await storedState(locked))}`)
        expect(await shown(register), 'Q2: still read-only while the reads are slow (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q2: and still no typing (R2)').toBe('Water bill')
        reads.release()

        await expect(register.registerClosedBanner, 'Q2: then the month shows as locked').toBeVisible()
        await expect.poll(() => shown(register), 'Q2: read-only at the end (R1, R3, R4)').toBe('read-only: Water bill')
        await expect.poll(() => storedState(locked), 'Q2: stored as locked again').toEqual(HARD)
        expect(await storedEntries(locked), 'Q2: the stored entries are unchanged').toEqual(entries)
        expect(await storedOpenings([locked, archived, here]), 'Q2: and so is every opening balance').toEqual([1000, 990, 970])
    })

    test('Q3: Relock Register, saved at once but slow to be read again: read-only until it shows as locked', async ({ page, seed }) => {
        const [locked, archived, here] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const register = await openUnlocked(page, locked)
        await expect.poll(() => shown(register), 'Q3: setup: the month can be edited').toBe('editable: Water bill')
        const entries = await storedEntries(locked)
        const reads = await holdReadsAfterLock(page, locked)

        await register.relockButton.click()
        await expect.poll(() => isStoredLocked(locked), 'Q3: the month is stored as locked').toBe(true)
        await page.waitForTimeout(PAUSE)
        note('while the reads are held', `${reads.count()} reads`)
        await expect.poll(() => shown(register), 'Q3: read-only before it is read again (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q3: and a cell takes no typing (R2)').toBe('Water bill')
        reads.release()

        await expect(register.registerClosedBanner, 'Q3: then the month shows as locked').toBeVisible()
        await expect.poll(() => shown(register), 'Q3: read-only at the end (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q3: no typing at the end (R2)').toBe('Water bill')
        await expect.poll(() => storedState(locked), 'Q3: stored as hard-closed again').toEqual(HARD)
        expect(await storedEntries(locked), 'Q3: the stored entries are unchanged').toEqual(entries)
        expect(await storedOpenings([locked, archived, here]), 'Q3: and so is every opening balance').toEqual([1000, 990, 970])
    })

    test('Q4: Close & Archive when the month can\'t be read again: it never becomes editable', async ({ page, seed }) => {
        const { here, next } = await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q4: setup: the month can be closed').toBeEnabled()
        await expect.poll(() => shown(register), 'Q4: setup: and edited').toBe('editable: Water bill')
        const entries = await storedEntries(here)
        const reads = await holdReadsAfterLock(page, here)
        reads.release('answer 500')

        await register.closeArchiveButton.click()
        await expect.poll(() => storedState(here), 'Q4: stored as closed and locked').toEqual(SOFT)
        await page.waitForTimeout(AFTER_RETRY)
        note('failed reads', String(reads.count()))
        await expect.poll(() => shown(register), 'Q4: read-only although it wasn\'t read again (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q4: and a cell takes no typing (R2)').toBe('Water bill')

        reads.release('save')
        await visit(page, register, next)
        await visit(page, register, here)
        await expect(register.registerClosedBanner, 'Q4: shows as locked once it can be read, after another month and back').toBeVisible()
        await expect.poll(() => shown(register), 'Q4: and is read-only (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await storedState(here), 'Q4: still stored as closed').toEqual(SOFT)
        expect(await storedEntries(here), 'Q4: the stored entries are unchanged').toEqual(entries)
        expect(await storedOpenings([here, next]), 'Q4: and so are the opening balances').toEqual([1000, 990])
    })

    test('Q5: Relock Register when the month can\'t be read again: it never becomes editable', async ({ page, seed }) => {
        const [locked, archived, here] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const register = await openUnlocked(page, locked)
        await expect.poll(() => shown(register), 'Q5: setup: the month can be edited').toBe('editable: Water bill')
        const entries = await storedEntries(locked)
        const reads = await holdReadsAfterLock(page, locked)
        reads.release('answer 500')

        await register.relockButton.click()
        await expect.poll(() => isStoredLocked(locked), 'Q5: the month is stored as locked').toBe(true)
        await page.waitForTimeout(AFTER_RETRY)
        note('failed reads', String(reads.count()))
        await expect.poll(() => shown(register), 'Q5: read-only although it wasn\'t read again (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q5: and a cell takes no typing (R2)').toBe('Water bill')

        reads.release('save')
        await visit(page, register, here)
        await visit(page, register, locked)
        await expect(register.registerClosedBanner, 'Q5: shows as locked once it can be read, after another month and back').toBeVisible()
        await expect.poll(() => shown(register), 'Q5: and is read-only (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await isStoredLocked(locked), 'Q5: still stored as locked').toBe(true)
        expect(await storedEntries(locked), 'Q5: the stored entries are unchanged').toEqual(entries)
        expect(await storedOpenings([locked, archived, here]), 'Q5: and so is every opening balance').toEqual([1000, 990, 970])
    })

    test('Q6: Close & Archive while the lock itself is slow to save: read-only', async ({ page, seed }) => {
        const { here } = await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q6: setup: the month can be closed').toBeEnabled()
        await expect.poll(() => shown(register), 'Q6: setup: and edited').toBe('editable: Water bill')
        const entries = await storedEntries(here)
        const lock = await holdLock(page, here)

        await register.closeArchiveButton.click()
        await expect.poll(lock.count, 'Q6: the lock is on its way').toBeGreaterThan(0)
        await expect.poll(() => shown(register), 'Q6: read-only while the lock is being saved (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q6: and a cell takes no typing (R2)').toBe('Water bill')
        expect(await isStoredLocked(here), 'Q6: setup: the lock isn\'t stored yet').toBe(false)
        lock.release()

        await expect(register.archiveBanner, 'Q6: then the month shows as archived').toBeVisible()
        await expect.poll(() => shown(register), 'Q6: read-only at the end (R1, R3, R4)').toBe('read-only: Water bill')
        await expect.poll(() => storedState(here), 'Q6: stored as closed and locked').toEqual(SOFT)
        expect(await storedEntries(here), 'Q6: the stored entries are unchanged').toEqual(entries)
    })

    test('Q7: Relock Register while the lock itself is slow to save: read-only', async ({ page, seed }) => {
        const [locked] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const register = await openUnlocked(page, locked)
        await expect.poll(() => shown(register), 'Q7: setup: the month can be edited').toBe('editable: Water bill')
        const entries = await storedEntries(locked)
        const lock = await holdLock(page, locked)

        await register.relockButton.click()
        await expect.poll(lock.count, 'Q7: the lock is on its way').toBeGreaterThan(0)
        await expect.poll(() => shown(register), 'Q7: read-only while the lock is being saved (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(register), 'Q7: and a cell takes no typing (R2)').toBe('Water bill')
        expect(await isStoredLocked(locked), 'Q7: setup: the lock isn\'t stored yet').toBe(false)
        lock.release()

        await expect(register.registerClosedBanner, 'Q7: then the month shows as locked').toBeVisible()
        await expect.poll(() => shown(register), 'Q7: read-only at the end (R1, R3, R4)').toBe('read-only: Water bill')
        await expect.poll(() => storedState(locked), 'Q7: stored as locked again').toEqual(HARD)
        expect(await storedEntries(locked), 'Q7: the stored entries are unchanged').toEqual(entries)
    })

    /* ---------- B. The close or the re-lock fails ---------- */

    test('Q8: a close that fails leaves the month editable, and it can be closed after that', async ({ page, seed }) => {
        const { here, next } = await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q8: setup: the month can be closed').toBeEnabled()
        const lock = await holdLock(page, here)

        await register.closeArchiveButton.click()
        await expect.poll(lock.count, 'Q8: the lock is on its way').toBeGreaterThan(0)
        lock.release('answer 500')
        await page.waitForTimeout(PAUSE)
        expect(await isStoredLocked(here), 'Q8: setup: the close failed').toBe(false)
        await expect.poll(() => shown(register), 'Q8: the month can be edited again').toBe('editable: Water bill')
        expect(await saveDebit(page, register, 'Water bill', '60'), 'Q8: a cell takes typing').toBe('60')
        await expect.poll(() => storedEntries(here), 'Q8: and the edit is stored').toEqual(['Water bill 60 cleared'])

        lock.release('save')
        await expect.poll(() => storedOpenings([next]), 'Q8: next month follows').toEqual([940])
        await expect(register.closeArchiveButton, 'Q8: Close & Archive can be pressed again').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q8: and now it closes').toBeVisible()
        await expect.poll(() => storedState(here), 'Q8: stored as closed and locked').toEqual(SOFT)
        expect(await storedOpenings([here, next]), 'Q8: on the new amount').toEqual([1000, 940])
    })

    test('Q9: a re-lock that gets no answer leaves the month editable, and it can be re-locked after that', async ({ page, seed }) => {
        const [locked, archived, here] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const register = await openUnlocked(page, locked)
        const lock = await holdLock(page, locked)

        await register.relockButton.click()
        await expect.poll(lock.count, 'Q9: the lock is on its way').toBeGreaterThan(0)
        lock.release('drop')
        await page.waitForTimeout(PAUSE)
        expect(await isStoredLocked(locked), 'Q9: setup: the re-lock failed').toBe(false)
        await expect(success(page), 'Q9: it doesn\'t say that the month was re-locked').toHaveCount(0)
        await expect.poll(() => shown(register), 'Q9: the month can be edited again').toBe('editable: Water bill')
        expect(await saveDebit(page, register, 'Water bill', '60'), 'Q9: a cell takes typing').toBe('60')
        await expect.poll(() => storedEntries(locked), 'Q9: and the edit is stored').toEqual(['Water bill 60 cleared'])
        expect(await storedOpenings([locked, archived, here]), 'Q9: the failed re-lock carried nothing forward').toEqual([1000, 990, 970])

        lock.release('save')
        await expect(register.relockButton, 'Q9: Relock Register can be pressed again').toBeEnabled()
        await register.relockButton.click()
        await expect(success(page), 'Q9: and now it re-locks').toHaveText(relocked(locked, [[archived, 940], [here, 920]]))
        await expect.poll(() => storedState(locked), 'Q9: stored as locked again').toEqual(HARD)
        await expect.poll(() => storedOpenings([locked, archived, here]), 'Q9: with the new amount carried forward').toEqual([1000, 940, 920])
    })

    /* ---------- C. A second window that still shows the month as open ---------- */

    test('Q10: second window: an edit is refused', async ({ page, context, seed }) => {
        await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q10: setup: the month can be closed').toBeEnabled()
        const { page2, second } = await openSecond(context)
        await expect(second.closeArchiveButton, 'Q10: setup: also in window 2').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q10: setup: window 1 closed the month').toBeVisible()
        const before = await settled(seed)
        expect(await shown(second), 'Q10: window 2 still shows it as open').toBe('editable: Water bill')

        expect(await saveDebit(page2, second, 'Water bill', '60'), 'Q10: window 2 changes a Debit').toBe('60')
        await expect(lockedAlert(page2), 'Q10: a red message says the month is closed').toBeVisible()
        await expect(second.registerClosedBanner, 'Q10: then window 2 shows it as locked').toBeVisible()
        await expect.poll(() => shown(second), 'Q10: read-only (R1, R3, R4)').toBe('read-only: Water bill')
        await expect(second.cell('Water bill', 'debit'), 'Q10: with the stored amount').toHaveText('$10.00')
        expect(await tryTyping(second), 'Q10: and it takes no typing (R2)').toBe('Water bill')
        await page2.waitForTimeout(PAUSE)
        const after = await stored(seed)
        expect({ registers: after.registers, entries: after.entries }, 'Q10: nothing stored has changed').toEqual({ registers: before.registers, entries: before.entries })
        expect(after.audit, 'Q10: and nothing was logged').toEqual(before.audit)
    })

    test('Q11: second window: a new entry is refused', async ({ page, context, seed }) => {
        await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q11: setup: the month can be closed').toBeEnabled()
        const { page2, second } = await openSecond(context)
        await expect(second.closeArchiveButton, 'Q11: setup: also in window 2').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q11: setup: window 1 closed the month').toBeVisible()
        const before = await settled(seed)
        expect(await shown(second), 'Q11: window 2 still shows it as open').toBe('editable: Water bill')

        expect(await saveNewEntry(page2, second, 'Late fee', '25'), 'Q11: window 2 adds an entry').toBe('25')
        await expect(lockedAlert(page2), 'Q11: a red message says the month is closed').toBeVisible()
        await expect(second.registerClosedBanner, 'Q11: then window 2 shows it as locked').toBeVisible()
        await expect.poll(() => shown(second), 'Q11: read-only, without the new entry (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(second), 'Q11: and it takes no typing (R2)').toBe('Water bill')
        await page2.waitForTimeout(PAUSE)
        const after = await stored(seed)
        expect({ registers: after.registers, entries: after.entries }, 'Q11: nothing stored has changed').toEqual({ registers: before.registers, entries: before.entries })
        expect(after.audit, 'Q11: and nothing was logged').toEqual(before.audit)
    })

    test('Q12: second window, a hard-closed month that window 1 re-locked: a void is refused', async ({ page, context, seed }) => {
        const [locked] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const register = await openUnlocked(page, locked)
        const { page2, second } = await openSecond(context)
        await visit(page2, second, locked)
        await expect(second.relockButton, 'Q12: setup: window 2 shows it unlocked too').toBeVisible()
        await register.relockButton.click()
        await expect(register.registerClosedBanner, 'Q12: setup: window 1 shows it as locked').toBeVisible()
        await expect.poll(() => storedState(locked), 'Q12: setup: window 1 re-locked it').toEqual(HARD)
        const before = await settled(seed)
        expect(await shown(second), 'Q12: window 2 still shows it as open').toBe('editable: Water bill')

        let asked = 0
        page2.on('dialog', async (dialog) => {
            asked++
            await dialog.accept()
        })
        await pickStatus(second, 'Water bill', 'Void')
        await expect.poll(() => asked, 'Q12: window 2 confirms a void').toBe(1)
        await expect(lockedAlert(page2), 'Q12: a red message says the month is locked').toBeVisible()
        await expect(second.registerClosedBanner, 'Q12: then window 2 shows it as locked').toBeVisible()
        await expect(second.unlockEdit, 'Q12: with Unlock to Edit').toBeVisible()
        await expect.poll(() => shown(second), 'Q12: read-only (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(second), 'Q12: and it takes no typing (R2)').toBe('Water bill')
        await page2.waitForTimeout(PAUSE)
        const after = await stored(seed)
        expect({ registers: after.registers, entries: after.entries }, 'Q12: nothing stored has changed').toEqual({ registers: before.registers, entries: before.entries })
        expect(after.audit, 'Q12: and nothing was logged').toEqual(before.audit)
    })

    test('Q13: second window: a status change is refused', async ({ page, context, seed }) => {
        const { here } = await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q13: setup: the month can be closed').toBeEnabled()
        const { page2, second } = await openSecond(context)
        await expect(second.closeArchiveButton, 'Q13: setup: also in window 2').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q13: setup: window 1 closed the month').toBeVisible()
        const before = await settled(seed)
        expect(await shown(second), 'Q13: window 2 still shows it as open').toBe('editable: Water bill')

        await pickStatus(second, 'Water bill', 'Pending')
        await expect(lockedAlert(page2), 'Q13: a red message says the month is closed').toBeVisible()
        await expect(second.registerClosedBanner, 'Q13: then window 2 shows it as locked').toBeVisible()
        await expect.poll(() => shown(second), 'Q13: read-only (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(second), 'Q13: and it takes no typing (R2)').toBe('Water bill')
        await page2.waitForTimeout(PAUSE)
        expect(await storedState(here), 'Q13: the month is still closed').toEqual(SOFT)
        const after = await stored(seed)
        expect({ registers: after.registers, entries: after.entries }, 'Q13: nothing stored has changed').toEqual({ registers: before.registers, entries: before.entries })
        expect(after.audit, 'Q13: and nothing was logged').toEqual(before.audit)
    })

    test('Q14: second window: a row move is refused', async ({ page, context, seed }) => {
        await seedToClose(seed, [WATER, { description: 'Power bill', debit: 20, status: 'cleared' }])
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q14: setup: the month can be closed').toBeEnabled()
        const { page2, second } = await openSecond(context)
        await expect(second.closeArchiveButton, 'Q14: setup: also in window 2').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q14: setup: window 1 closed the month').toBeVisible()
        const before = await settled(seed)
        expect(await shown(second), 'Q14: window 2 still shows it as open').toBe('editable: Water bill, Power bill')

        const numberOf = (description: string) => second.row(description).locator.getByRole('rowheader')
        await numberOf('Power bill').click()
        await page2.keyboard.press('Control+X')
        await expect(numberOf('Power bill'), 'Q14: window 2 cuts the second row').toHaveAccessibleName(/cut/)
        await numberOf('Water bill').click()
        await page2.keyboard.press('Control+V')
        await expect(lockedAlert(page2), 'Q14: a red message says the month is closed').toBeVisible()
        await expect(second.registerClosedBanner, 'Q14: then window 2 shows it as locked').toBeVisible()
        await expect.poll(() => shown(second), 'Q14: read-only, in the old order (R1, R3, R4)').toBe('read-only: Water bill, Power bill')
        expect(await tryTyping(second), 'Q14: and it takes no typing (R2)').toBe('Water bill')
        await page2.waitForTimeout(PAUSE)
        const after = await stored(seed)
        expect({ registers: after.registers, entries: after.entries }, 'Q14: nothing stored has changed').toEqual({ registers: before.registers, entries: before.entries })
        expect(after.audit, 'Q14: and nothing was logged').toEqual(before.audit)
    })

    test('Q15: second window: a new opening balance is refused', async ({ page, context, seed }) => {
        await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q15: setup: the month can be closed').toBeEnabled()
        const { page2, second } = await openSecond(context)
        await expect(second.closeArchiveButton, 'Q15: setup: also in window 2').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q15: setup: window 1 closed the month').toBeVisible()
        const before = await settled(seed)
        expect(await shown(second), 'Q15: window 2 still shows it as open').toBe('editable: Water bill')

        expect(await saveOpening(page2, '2000'), 'Q15: window 2 enters a new opening balance').toBe('2000')
        await expect(lockedAlert(page2), 'Q15: a red message says the month is closed').toBeVisible()
        await expect(second.registerClosedBanner, 'Q15: then window 2 shows it as locked').toBeVisible()
        await expect.poll(() => shown(second), 'Q15: read-only (R1, R3, R4)').toBe('read-only: Water bill')
        await expect(second.openingBalance, 'Q15: with the stored opening balance').toHaveText('$1,000.00')
        expect(await tryTyping(second), 'Q15: and it takes no typing (R2)').toBe('Water bill')
        await page2.waitForTimeout(PAUSE)
        const after = await stored(seed)
        expect({ registers: after.registers, entries: after.entries }, 'Q15: nothing stored has changed, next month\'s opening included').toEqual({ registers: before.registers, entries: before.entries })
        expect(after.audit, 'Q15: and nothing was logged').toEqual(before.audit)
    })

    /* ---------- D. A second window that only looks ---------- */

    test('Q16: second window comes back to the closed month and reads its entries last: it stays closed', async ({ page, context, seed }) => {
        const { here, next } = await seedToClose(seed, [{ ...WATER, status: 'recorded' }])
        const later = await pinStart(context, seed)
        const register = await open(page)
        const { page2, second } = await openSecond(context)
        await expect.poll(() => shown(second), 'Q16: setup: window 2 shows the month as open').toBe('editable: Water bill')
        await expect(second.closeArchiveButton, 'Q16: setup: with its entry not cleared').toHaveCount(0)
        await pickStatus(register, 'Water bill', 'Cleared')
        await expect(register.closeArchiveButton, 'Q16: setup: window 1 clears the entry').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q16: setup: and closes the month').toBeVisible()
        const before = await settled(seed)

        await visit(page2, second, next)
        const reads = await hold(page2, (request) => request.method() === 'GET' && isTransactions(request) && request.url().includes(here.id))
        await later()
        const back = second.goToMonth(here.date)
        back.catch(() => undefined)
        await expect.poll(reads.count, 'Q16: window 2 reads the entries again').toBeGreaterThan(0)
        await page2.waitForTimeout(PAUSE)       // the register has been read by now
        expect(await storedState(here), 'Q16: the month stays closed while the entries are still the old ones').toEqual(SOFT)
        reads.release()
        await back

        await expect(second.registerClosedBanner, 'Q16: window 2 shows it as locked').toBeVisible()
        await expect.poll(() => shown(second), 'Q16: read-only (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(second), 'Q16: and it takes no typing (R2)').toBe('Water bill')
        await page2.waitForTimeout(PAUSE)
        expect(await stored(seed), 'Q16: looking changed nothing stored').toEqual(before)
    })

    test('Q17: second window comes back to the closed month and reads its lock last: it stays closed', async ({ page, context, seed }) => {
        const { here, next } = await seedToClose(seed, [{ ...WATER, status: 'recorded' }])
        const later = await pinStart(context, seed)
        const register = await open(page)
        const { page2, second } = await openSecond(context)
        await expect.poll(() => shown(second), 'Q17: setup: window 2 shows the month as open').toBe('editable: Water bill')
        await expect(second.closeArchiveButton, 'Q17: setup: with its entry not cleared').toHaveCount(0)
        await pickStatus(register, 'Water bill', 'Cleared')
        await expect(register.closeArchiveButton, 'Q17: setup: window 1 clears the entry').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q17: setup: and closes the month').toBeVisible()
        const before = await settled(seed)

        await visit(page2, second, next)
        const wanted = [`month=eq.${here.date.getMonth() + 1}`, `year=eq.${here.date.getFullYear()}`]
        const reads = await hold(page2, (request) => request.method() === 'GET' && isRegisters(request)
            && (wanted.every((part) => new URL(request.url()).search.slice(1).split('&').includes(part)) || request.url().includes(here.id)))
        await later()
        const back = second.goToMonth(here.date)
        back.catch(() => undefined)
        await expect.poll(reads.count, 'Q17: window 2 reads the month again').toBeGreaterThan(0)
        await page2.waitForTimeout(PAUSE)       // the entries have been read by now
        expect(await storedState(here), 'Q17: the month stays closed while window 2 has the old month').toEqual(SOFT)
        reads.release()
        await back

        await expect(second.registerClosedBanner, 'Q17: window 2 shows it as locked').toBeVisible()
        await expect.poll(() => shown(second), 'Q17: read-only (R1, R3, R4)').toBe('read-only: Water bill')
        expect(await tryTyping(second), 'Q17: and it takes no typing (R2)').toBe('Water bill')
        await page2.waitForTimeout(PAUSE)
        expect(await stored(seed), 'Q17: looking changed nothing stored').toEqual(before)
    })

    /* ---------- E. The database on its own, as the signed-in user ---------- */

    test('Q18: the database refuses every change to the entries of a soft-closed and a hard-closed month', async ({ seed }) => {
        const [hard, soft, here] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const client = await asUser(seed)
        const inHard = await writeEntries(seed, client, hard, here)
        const inSoft = await writeEntries(seed, client, soft, here)
        const before = await stored(seed)

        expect(await inHard.run(), 'Q18: each one is refused in the hard-closed month').toEqual(allEntryWrites('refused'))
        expect(await inSoft.run(), 'Q18: and in the soft-closed month').toEqual(allEntryWrites('refused'))
        expect(await stored(seed), 'Q18: nothing stored has changed').toEqual(before)
    })

    test('Q19: the database refuses an opening balance for a locked month, by hand or a wrong carried one', async ({ seed }) => {
        const [hard, soft] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const client = await asUser(seed)
        const before = await stored(seed)

        expect(await writeOpenings(client, hard), 'Q19: by hand, wrong carried and wrong on its own: refused in the hard-closed month').toEqual(['refused', 'refused', 'refused'])
        expect(await writeOpenings(client, soft), 'Q19: and in the soft-closed month').toEqual(['refused', 'refused', 'refused'])
        expect(await stored(seed), 'Q19: nothing stored has changed').toEqual(before)
    })

    test('Q20: the same direct changes work in an open month and in a closed month that is unlocked', async ({ seed }) => {
        const [first, , here] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const next = await seedMonth(seed, { date: monthAt(seed, 1), opening: 940, entries: [] })
        const client = await asUser(seed)
        const inOpen = await writeEntries(seed, client, here, next)
        const inUnlocked = await writeEntries(seed, client, first, next)

        expect(await inOpen.run(), 'Q20: every change to the entries works in the open month').toEqual(allEntryWrites('done'))
        expect(await writeOpenings(client, here), 'Q20: and so does every opening balance').toEqual(['done', 'done', 'done'])
        expect(await storedOpenings([here]), 'Q20: the last one is stored').toEqual([777])
        const unlock = outcomeOf('unlock', await client.from('registers').update({ is_locked: false, month_status: 'open' }).eq('id', first.id).select())
        expect(unlock, 'Q20: the user can unlock the hard-closed month').toBe('done')
        expect(await inUnlocked.run(), 'Q20: then every change to its entries works').toEqual(allEntryWrites('done'))
        expect(await writeOpenings(client, first), 'Q20: and so does every opening balance there').toEqual(['done', 'done', 'done'])
    })

    /* ---------- F. What must keep working ---------- */

    test('Q21: Close & Archive carries into next month and hard-closes the month before; Reopen works after it', async ({ page, seed }) => {
        const prior = await seedMonth(seed, { date: monthAt(seed, -1), opening: 1005, manual: true, closed: 'soft_closed', entries: [{ description: 'Rent', debit: 5, status: 'cleared' }] })
        const { here, next } = await seedToClose(seed)
        await supabaseAdmin.from('registers').update({ opening_balance: 500 }).eq('id', next.id)       // out of date: closing must not leave it so
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q21: the month can be closed').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q21: it shows as archived').toBeVisible()
        await expect.poll(() => storedState(here), 'Q21: stored as soft-closed').toEqual(SOFT)
        await expect.poll(() => storedState(prior), 'Q21: the month before is now hard-closed').toEqual(HARD)
        await expect.poll(() => storedOpenings([prior, here, next]), 'Q21: next month opens at the closing balance').toEqual([1005, 1000, 990])
        await expect.poll(async () => (await audited(here, 'month_soft_closed')).length, 'Q21: the close is logged once').toBe(1)
        await expect.poll(async () => (await audited(prior, 'month_hard_closed')).length, 'Q21: and so is the hard close').toBe(1)

        await register.reopenMonthButton.click()
        await expect.poll(() => isStoredLocked(here), 'Q21: Reopen unlocks the month').toBe(false)
        await expect.poll(() => shown(register), 'Q21: it can be edited').toBe('editable: Water bill')
        expect(await saveDebit(page, register, 'Water bill', '60'), 'Q21: a cell takes typing').toBe('60')
        await expect.poll(() => storedEntries(here), 'Q21: the edit is stored').toEqual(['Water bill 60 cleared'])
        await expect.poll(() => storedOpenings([prior, here, next]), 'Q21: and next month follows').toEqual([1005, 1000, 940])
        expect(await storedState(prior), 'Q21: the month before stays hard-closed').toEqual(HARD)
    })

    test('Q22: a re-lock carries a changed amount into two archived months and the first open one', async ({ page, seed }) => {
        const months = await seedChain(seed, offsets(seed, -3, -2, -1, 0))
        const [locked, hard, soft, here] = months
        const register = await openUnlocked(page, locked)
        expect(await saveDebit(page, register, 'Water bill', '60'), 'Q22: a cell takes typing after the unlock').toBe('60')
        await expect.poll(() => storedEntries(locked), 'Q22: the edit is stored').toEqual(['Water bill 60 cleared'])
        expect(await storedOpenings(months), 'Q22: nothing is carried before the re-lock').toEqual([1000, 990, 970, 940])
        const others = await Promise.all([hard, soft, here].map(storedEntries))

        await register.relockButton.click()
        await expect(success(page), 'Q22: the message names all three openings').toHaveText(relocked(locked, [[hard, 940], [soft, 920], [here, 890]]))
        await expect.poll(() => storedOpenings(months), 'Q22: each opening is the closing balance before it').toEqual([1000, 940, 920, 890])
        await expect.poll(() => storedState(locked), 'Q22: the month is locked again').toEqual(HARD)
        expect(await storedState(hard), 'Q22: the hard-closed month stays so').toEqual(HARD)
        expect(await storedState(soft), 'Q22: and so does the soft-closed one').toEqual(SOFT)
        expect(await isStoredLocked(here), 'Q22: this month stays open').toBe(false)
        expect(await Promise.all([hard, soft, here].map(storedEntries)), 'Q22: no entry of theirs has changed').toEqual(others)
        await expect.poll(() => audited(hard, 'opening_balance_updated'), 'Q22: the first new opening is logged once').toEqual(['opening_balance 990 940'])
        await expect.poll(() => audited(soft, 'opening_balance_updated'), 'Q22: the second too').toEqual(['opening_balance 970 920'])
        await expect.poll(() => audited(here, 'opening_balance_updated'), 'Q22: and the third').toEqual(['opening_balance 940 890'])
        await visit(page, register, soft)
        await expect(register.openingBalance, 'Q22: the archived month shows its new opening').toHaveText('$920.00')
    })

    test('Q23: a re-lock carries across a year boundary', async ({ page, seed }) => {
        // November to February around the start of the seeded year. In January, the seeded month is the open one at the end.
        const dates = [-2, -1, 0, 1].map((offset) => new Date(seed.year, offset, 1)).filter((date) => date <= monthAt(seed, 0))
        const months = await seedChain(seed, dates)
        const [locked, ...later] = months
        const expected = months.length === 4 ? [1000, 940, 920, 890] : [1000, 940, 920]
        const register = await openUnlocked(page, locked)
        expect(await saveDebit(page, register, 'Water bill', '60'), 'Q23: a cell takes typing after the unlock').toBe('60')
        await expect.poll(() => storedEntries(locked), 'Q23: the edit is stored').toEqual(['Water bill 60 cleared'])

        await register.relockButton.click()
        await expect(success(page), 'Q23: the message names every opening').toHaveText(relocked(locked, later.map((month, i) => [month, expected[i + 1]])))
        await expect.poll(() => storedOpenings(months), 'Q23: December, January and on have the new amount').toEqual(expected)
        await expect.poll(() => storedState(locked), 'Q23: the month is locked again').toEqual(HARD)
    })

    test('Q24: a re-lock stops at an archived month whose opening was entered by hand', async ({ page, seed }) => {
        const months = await seedChain(seed, offsets(seed, -3, -2, -1, 0), 2)
        const [locked, carried, byHand] = months
        const register = await openUnlocked(page, locked)
        expect(await saveDebit(page, register, 'Water bill', '60'), 'Q24: a cell takes typing after the unlock').toBe('60')
        await expect.poll(() => storedEntries(locked), 'Q24: the edit is stored').toEqual(['Water bill 60 cleared'])

        await register.relockButton.click()
        await expect(success(page), 'Q24: the message names the new opening and the one it left alone').toHaveText(relocked(locked, [[carried, 940]], byHand))
        await expect.poll(() => storedState(locked), 'Q24: the month is locked again').toEqual(HARD)
        await expect.poll(() => storedOpenings(months), 'Q24: only the month before the hand-entered one has changed').toEqual([1000, 940, 970, 940])
    })

    test('Q25: Relock Register counts an opening just entered (#154) and the cell being edited (#127)', async ({ page, seed }) => {
        const months = await seedChain(seed, offsets(seed, -2, -1, 0))
        const [locked, archived, here] = months
        const register = await openUnlocked(page, locked)
        const saves = await hold(page, (request) => request.method() !== 'GET' && !request.url().includes('/audit_log')
            && (/"opening_balance"\s*:\s*2000/.test(request.postData() ?? '') || /"debit"\s*:\s*60/.test(request.postData() ?? '')))

        expect(await saveOpening(page, '2000'), 'Q25: a new opening balance is entered').toBe('2000')
        expect(await typeDebit(page, register, 'Water bill', '60'), 'Q25: and a cell is being edited').toBe('60')
        await register.relockButton.click()
        await expect.poll(saves.count, 'Q25: both are on their way').toBeGreaterThanOrEqual(2)
        await page.waitForTimeout(PAUSE)
        expect(await isStoredLocked(locked), 'Q25: not locked before they are saved').toBe(false)
        saves.release()

        await expect(success(page), 'Q25: the message has both counted').toHaveText(relocked(locked, [[archived, 1940], [here, 1920]]))
        await expect.poll(() => storedOpenings(months), 'Q25: and so have the later months').toEqual([2000, 1940, 1920])
        await expect.poll(() => storedEntries(locked), 'Q25: the cell is stored').toEqual(['Water bill 60 cleared'])
        await expect.poll(() => storedState(locked), 'Q25: the month is locked again').toEqual(HARD)
    })

    test('Q26: Close & Archive straight from a cell saves that cell first (#127)', async ({ page, seed }) => {
        const { here, next } = await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q26: the month can be closed').toBeEnabled()
        expect(await typeDebit(page, register, 'Water bill', '60'), 'Q26: a cell is being edited').toBe('60')
        await register.closeArchiveButton.click()
        await expect.poll(() => storedEntries(here), 'Q26: the cell is stored').toEqual(['Water bill 60 cleared'])

        // SPEC §11: the button can't be pressed until the row is saved, so that click may only have saved the cell
        const button = async () => await register.archiveBanner.isVisible() ? 'closed'
            : await register.closeArchiveButton.isEnabled({ timeout: 500 }).catch(() => false) ? 'can be pressed' : 'busy'
        await expect.poll(button, 'Q26: then the month closes or can be closed').not.toBe('busy')
        register.closeArchiveButton.click().catch(() => undefined)       // not there any more if the first click closed it
        await expect(register.archiveBanner, 'Q26: and it is archived').toBeVisible()
        await expect.poll(() => storedState(here), 'Q26: stored as closed and locked').toEqual(SOFT)
        await expect.poll(() => storedOpenings([here, next]), 'Q26: next month opens at a balance that counts the cell').toEqual([1000, 940])
        expect(await storedEntries(here), 'Q26: the cell keeps its new amount').toEqual(['Water bill 60 cleared'])
    })

    test('Q27: an open month after a closed one can be edited, and carries live into an open next month', async ({ page, seed }) => {
        const prior = await seedMonth(seed, { date: monthAt(seed, -1), opening: 1005, manual: true, closed: 'soft_closed', entries: [{ description: 'Rent', debit: 5, status: 'cleared' }] })
        const { here, next } = await seedToClose(seed, [{ ...WATER, status: 'recorded' }])
        const priorEntries = await storedEntries(prior)
        const register = await open(page)

        expect(await saveDebit(page, register, 'Water bill', '60'), 'Q27: a cell takes typing').toBe('60')
        await expect.poll(() => storedEntries(here), 'Q27: the edit is stored').toEqual(['Water bill 60 recorded'])
        await expect.poll(() => storedOpenings([next]), 'Q27: next month follows').toEqual([940])
        expect(await saveNewEntry(page, register, 'Late fee', '25'), 'Q27: a new entry can be typed').toBe('25')
        await expect.poll(() => storedEntries(here), 'Q27: it is stored').toEqual(['Water bill 60 recorded', 'Late fee 25 recorded'])
        await expect.poll(() => storedOpenings([next]), 'Q27: next month follows again').toEqual([915])
        await pickStatus(register, 'Water bill', 'Cleared')
        await expect.poll(() => storedEntries(here), 'Q27: a status change is stored').toEqual(['Water bill 60 cleared', 'Late fee 25 recorded'])
        expect(await saveOpening(page, '2000'), 'Q27: a new opening balance can be entered').toBe('2000')
        await expect.poll(() => storedOpenings([prior, here, next]), 'Q27: it is stored, next month follows, the closed month doesn\'t change').toEqual([1005, 2000, 1915])
        await expect(page.getByRole('alert'), 'Q27: with no message').toHaveCount(0)
        expect(await storedState(prior), 'Q27: the month before is still closed').toEqual(SOFT)
        expect(await storedEntries(prior), 'Q27: with the same entries').toEqual(priorEntries)
    })

    /* ---------- G. Another month while one is being closed ---------- */

    test('Q28: while one month is slow to close, another month can be edited', async ({ page, seed }) => {
        const { here, next } = await seedToClose(seed)
        const register = await open(page)
        await expect(register.closeArchiveButton, 'Q28: setup: the month can be closed').toBeEnabled()
        const lock = await holdLock(page, here)
        await register.closeArchiveButton.click()
        await expect.poll(lock.count, 'Q28: the lock is on its way').toBeGreaterThan(0)

        await visit(page, register, next)
        await expect(register.blankRows.first(), 'Q28: the other month has blank rows').toBeVisible()
        await expect(register.statusButtons, 'Q28: and a status menu').toHaveCount(1)
        expect(await saveDebit(page, register, 'Gas', '45'), 'Q28: a cell takes typing').toBe('45')
        await expect.poll(() => storedEntries(next), 'Q28: and the edit is stored').toEqual(['Gas 45 recorded'])
        expect(await isStoredLocked(here), 'Q28: setup: the close was still under way').toBe(false)
        lock.release()

        await expect.poll(() => storedState(here), 'Q28: then the first month is closed').toEqual(SOFT)
        await expect(register.blankRows.first(), 'Q28: the other month stays editable').toBeVisible()
        expect(await storedOpenings([here, next]), 'Q28: and opens at the closing balance').toEqual([1000, 990])
        await visit(page, register, here)
        await expect(register.registerClosedBanner, 'Q28: the closed month shows as locked').toBeVisible()
        await expect.poll(() => shown(register), 'Q28: read-only (R1, R3, R4)').toBe('read-only: Water bill')
    })

    /* ---------- H. A re-lock that is refused ---------- */

    test('Q29: a re-lock refused for an uncleared entry leaves the month editable, and edits are logged', async ({ page, seed }) => {
        const [locked, archived, here] = await seedChain(seed, offsets(seed, -2, -1, 0))
        const register = await openUnlocked(page, locked)
        await pickStatus(register, 'Water bill', 'Pending')
        await expect.poll(() => storedEntries(locked), 'Q29: the entry is no longer cleared').toEqual(['Water bill 10 pending'])
        await expect(register.row('Water bill').locator.getByTitle(/^Status: pending/), 'Q29: and shows so').toBeVisible()

        await register.relockButton.click()
        await expect(register.relockError, 'Q29: the refusal says why').toHaveText('Cannot re-lock while uncleared transactions exist. Please clear or void all transactions before re-locking.')
        await expect(register.editingClosedBanner, 'Q29: the editing bar stays').toBeVisible()
        await expect.poll(() => shown(register), 'Q29: the month stays editable').toBe('editable: Water bill')
        expect(await isStoredLocked(locked), 'Q29: and isn\'t locked').toBe(false)
        expect(await saveDebit(page, register, 'Water bill', '60'), 'Q29: a cell takes typing').toBe('60')
        await expect.poll(() => storedEntries(locked), 'Q29: the edit is stored').toEqual(['Water bill 60 pending'])
        await expect.poll(() => audited(locked, 'edited'), 'Q29: and logged').toEqual(['debit 10 60'])

        await pickStatus(register, 'Water bill', 'Cleared')
        await expect.poll(() => storedEntries(locked), 'Q29: the entry is cleared again').toEqual(['Water bill 60 cleared'])
        await expect(register.row('Water bill').locator.getByTitle(/^Status: cleared/), 'Q29: and shows so').toBeVisible()
        await register.relockButton.click()
        await expect(success(page), 'Q29: now it re-locks').toHaveText(relocked(locked, [[archived, 940], [here, 920]]))
        await expect.poll(() => storedState(locked), 'Q29: stored as locked again').toEqual(HARD)
    })
})
