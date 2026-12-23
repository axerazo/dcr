import type { Locator, Page, Request, Route } from '@playwright/test'
import { test, expect as baseExpect } from './fixtures/register'
import type { SeededAccount, SeedTransactionInput } from './fixtures/seed'
import { supabaseAdmin } from './fixtures/supabase-admin'
import { RegisterPage } from './pages/RegisterPage'

// Throwaway proof for #154. Oracle: the issue with the product owner's decision, SPEC §9 Formula E, §11 (carry-forward,
// re-lock exception, Close & Archive), §12 steps 7-9. Written without reading the app's source or the fix.
//
// Every expect that proves something is on one line, with its test's id in the message. Anything else that fails is a
// precondition. Nothing relies on speed: the request that saves the opening balance (or the reads after it) is held until
// the test lets it go. PAUSE only gives the app time to do the wrong thing; a slower machine can't turn a pass into a fail.

const expect = baseExpect.configure({ timeout: 10_000 })
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.describe.configure({ timeout: 90_000 })

const PAUSE = 1_500
const AFTER_RELOCK_MESSAGE = { timeout: 15_000 }    // SPEC §12 step 9: the lock bar comes back after the message

/* ---------- Months ----------
 * `here` is the seeded month, the one that holds today. Every opening equals the closing balance of the month before, so
 * the app has no mismatch to act on until a test changes an opening. */
type Month = { id: string; date: Date }
type Entry = Omit<SeedTransactionInput, 'date'>
type NewMonth = { offset: number; opening: number; manual?: boolean; closed?: 'soft_closed' | 'hard_closed'; entries: Entry[] }

const monthAt = (seed: SeededAccount, offset: number) => new Date(seed.year, seed.month - 1 + offset, 1)
const firstOf = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`

async function seedMonth(seed: SeededAccount, { offset, opening, manual = false, closed, entries }: NewMonth): Promise<Month> {
    const date = monthAt(seed, offset)
    let id = seed.registerId
    if (offset === 0) {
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

// This month 1000 - 10 = 990, all cleared, and a fresh, open next month that opens at 990
async function seedToClose(seed: SeededAccount): Promise<{ here: Month; next: Month }> {
    const here = await seedMonth(seed, { offset: 0, opening: 1000, manual: true, entries: [{ description: 'Water bill', debit: 10, status: 'cleared' }] })
    const next = await seedMonth(seed, { offset: 1, opening: 990, entries: [] })
    return { here, next }
}

// Locked 1000 - 10 = 990, archived 990 - 20 = 970, this month 970 - 30, open: a re-lock carries into the last two (SPEC §11)
async function seedToRelock(seed: SeededAccount, status: 'recorded' | 'cleared' = 'recorded'): Promise<{ locked: Month; archived: Month; here: Month }> {
    const locked = await seedMonth(seed, { offset: -2, opening: 1000, manual: true, closed: 'hard_closed', entries: [{ description: 'Water bill', debit: 10, status: 'cleared' }] })
    const archived = await seedMonth(seed, { offset: -1, opening: 990, closed: 'soft_closed', entries: [{ description: 'Power bill', debit: 20, status: 'cleared' }] })
    const here = await seedMonth(seed, { offset: 0, opening: 970, entries: [{ description: 'Groceries', debit: 30, status }] })
    return { locked, archived, here }
}

async function open(page: Page): Promise<RegisterPage> {
    await page.goto('/')
    const register = new RegisterPage(page)
    await register.entryRows.first().waitFor()
    await openingRow(page).waitFor()
    return register
}

async function visit(page: Page, register: RegisterPage, month: Month): Promise<void> {
    await register.goToMonth(month.date)
    await openingRow(page).waitFor()
}

async function openUnlocked(page: Page, month: Month): Promise<RegisterPage> {
    const register = await open(page)
    await visit(page, register, month)
    await register.unlockEdit.click()
    await register.unlockAndEditButton.click()
    await register.editingClosedBanner.waitFor()
    await register.relockButton.waitFor()
    await expect.poll(async () => (await storedState(month)).locked).toBe(false)       // setup
    return register
}

/* ---------- What is stored ---------- */
type Openings = Record<string, number>

async function storedOpenings(seed: SeededAccount): Promise<Openings> {
    const { data, error } = await supabaseAdmin.from('registers').select('id, opening_balance').eq('account_id', seed.accountId)
    if (error) throw new Error(`Could not read the registers: ${error.message}`)
    return Object.fromEntries(data.map((r) => [r.id as string, Number(r.opening_balance)]))
}

type State = { locked: boolean; status: string }
const SOFT: State = { locked: true, status: 'soft_closed' }
const HARD: State = { locked: true, status: 'hard_closed' }

async function storedState(month: Month): Promise<State> {
    const { data, error } = await supabaseAdmin.from('registers').select('is_locked, month_status').eq('id', month.id).single()
    if (error) throw new Error(`Could not read the register: ${error.message}`)
    return { locked: data.is_locked as boolean, status: data.month_status as string }
}

// The closing balance in each month_soft_closed entry of that month's audit log. SPEC §12 doesn't say which of the two value
// columns holds it, so it is the last one that holds an amount.
async function auditedClosings(month: Month): Promise<number[]> {
    const { data, error } = await supabaseAdmin.from('audit_log').select('value_before, value_after')
        .eq('register_id', month.id).eq('action', 'month_soft_closed')
    if (error) throw new Error(`Could not read the audit log: ${error.message}`)
    return data.map((row) => {
        const amounts = [row.value_before, row.value_after].map((v) => asAmount(String(v ?? ''))).filter((v) => typeof v === 'number')
        if (amounts.length === 0) throw new Error(`Precondition failed: no amount in the month_soft_closed entry ${JSON.stringify(row)}`)
        return amounts[amounts.length - 1]
    })
}

/* ---------- The requests ---------- */
const isRegisters = (url: URL) => url.pathname.endsWith('/rest/v1/registers')
const isTransactions = (url: URL) => url.pathname.endsWith('/rest/v1/transactions')

function bodyOf(request: Request): Record<string, unknown> {
    try {
        const body: unknown = JSON.parse(request.postData() ?? '{}')
        return (Array.isArray(body) ? body[0] : body) as Record<string, unknown>
    } catch {
        return {}
    }
}

// The PATCH that writes this amount as this month's opening. A live carry writes the next month's, so the id counts too.
function savesOpening(request: Request, month: Month, amount: number): boolean {
    const url = new URL(request.url())
    const body = bodyOf(request)
    return request.method() === 'PATCH' && isRegisters(url) && url.searchParams.get('id') === `eq.${month.id}`
        && 'opening_balance' in body && Number(body.opening_balance) === amount
}

type Outcome = 'save' | 'answer 500' | 'drop'
type Held = {
    asked: (times?: number) => Promise<void>    // waits until the request has been sent that many times
    count: () => number
    release: (outcome?: Outcome) => void        // what happens to the held request and to every later one like it
}

// Holds every request that `matches` until release()
async function hold(page: Page, what: string, at: (url: URL) => boolean, matches: (request: Request) => boolean): Promise<Held> {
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
    await page.route(at, async (route) => {
        if (!matches(route.request())) return route.fallback().catch(() => undefined)
        seen++
        await gate
        await answer(route).catch(() => undefined)      // the page may be gone by then
    })
    return {
        asked: async (times = 1) => {
            for (let waited = 0; seen < times; waited += 50) {
                if (waited >= 10_000) throw new Error(`Precondition failed: ${what} was sent ${seen} times, not ${times}`)
                await page.waitForTimeout(50)
            }
        },
        count: () => seen,
        release: (next = 'save') => {
            outcome = next
            letGo()
        },
    }
}

const holdOpening = (page: Page, month: Month, amount: number) =>
    hold(page, `the PATCH that saves the opening ${amount}`, isRegisters, (request) => savesOpening(request, month, amount))

// Lets the opening be saved at once, but holds every read of the registers sent from then on, until release().
// `saved` resolves when the save has been answered.
async function holdRereads(page: Page, month: Month, amount: number): Promise<{ saved: Promise<unknown>; release: () => void }> {
    let armed = false
    const held = await hold(page, 'a read of the registers', isRegisters, (request) => {
        if (savesOpening(request, month, amount)) armed = true
        return armed && request.method() === 'GET'
    })
    const saved = page.waitForResponse((response) => savesOpening(response.request(), month, amount))
    saved.catch(() => undefined)
    return {
        saved,
        release: () => {
            test.info().annotations.push({ type: 'held reads', description: String(held.count()) })
            held.release()
        },
    }
}

// Clicks as soon as it can be clicked, while the test goes on
function startClick(button: Locator): Promise<void> {
    const click = button.click()
    click.catch(() => undefined)
    return click
}

/* ---------- The opening balance ---------- */
const openingRow = (page: Page) => page.getByRole('row').filter({ hasText: 'Opening Balance' })

// Opens the field, types the amount key by key and saves it with ✓ or Enter. Doesn't wait for the save.
async function saveOpening(page: Page, text: string, how: '✓' | 'Enter'): Promise<void> {
    const field = openingRow(page).getByRole('textbox')
    await openingRow(page).getByRole('button', { name: 'Edit opening balance' }).click()
    await field.waitFor()
    await field.selectText()
    await page.keyboard.type(text)
    await expect(field).toHaveValue(text)       // setup: the keys went into this field
    if (how === 'Enter') await page.keyboard.press('Enter')
    else await openingRow(page).getByRole('button').filter({ hasText: '✓' }).click()
}

function asAmount(text: string): number | string {
    const match = /^([-−]?)\$?([-−]?)([\d,]+(?:\.\d+)?)$/.exec(text.trim())
    if (!match) return text
    const amount = Number(match[3].replace(/,/g, ''))
    return match[1] || match[2] ? -amount : amount
}

// The amount in the row, or the text itself. Never throws, so the check that asks is what fails.
const shownOpening = async (register: RegisterPage) =>
    asAmount(await register.openingBalance.innerText({ timeout: 2_000 }).catch(() => '(not there)'))

// Opens a stored entry's Debit and replaces it, without leaving the cell
async function typeDebit(page: Page, register: RegisterPage, description: string, text: string): Promise<void> {
    const cell = register.cell(description, 'debit')
    const editor = cell.getByRole('textbox').or(cell.getByRole('spinbutton'))
    await cell.click()
    await editor.waitFor()
    await editor.selectText()
    await page.keyboard.type(text)
    await expect(editor).toHaveValue(text)      // setup
}

/* ---------- Messages ---------- */
// A month's name, with its year or not (banners add it to January)
const named = (month: Month) => `${month.date.toLocaleDateString('en-US', { month: 'long' })}( \\d{4})?`
const dollars = (amount: number) => amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' }).replace(/[$.]/g, '\\$&')

const notSaved = (page: Page, month: Month) =>
    page.getByRole('alert').filter({ hasText: new RegExp(`${named(month)}['’]s new opening balance wasn['’]t saved`) })
const success = (page: Page) => page.getByRole('status').filter({ hasText: 'Success!' })

// The whole re-lock message: the month, then one sentence for each opening it updated, and nothing else (SPEC §12 step 9)
const relocked = (month: Month, updated: [Month, number][] = []) => new RegExp(
    `^\\s*Success! ${named(month)} has been re-locked\\.\\s*`
    + updated.map(([m, amount]) => `${named(m)}['’]s opening updated to ${dollars(amount)}\\.\\s*`).join('') + '$')

test.describe('#154 probe: closing or re-locking always uses the opening balance just saved', () => {
    /* ---------- Close & Archive ---------- */

    test('Q1: Close & Archive can\'t be pressed while the opening is being saved, then closes on the new balance', async ({ page, seed }) => {
        const { here, next } = await seedToClose(seed)
        const register = await open(page)
        await register.closeArchiveButton.waitFor()
        await visit(page, register, next)
        await visit(page, register, here)
        await register.closeArchiveButton.waitFor()     // precondition: the prompt is there again after a visit elsewhere
        const held = await holdOpening(page, here, 2000)

        await saveOpening(page, '2000', '✓')
        await held.asked()
        await expect(register.closeArchiveButton, 'Q1: disabled while the opening is being saved').toBeDisabled()
        await register.closeArchiveButton.click({ force: true })
        await page.waitForTimeout(PAUSE)
        expect((await storedState(here)).locked, 'Q1: a click on it meanwhile closes nothing').toBe(false)
        expect(await auditedClosings(here), 'Q1: and logs nothing').toEqual([])
        await visit(page, register, next)
        await visit(page, register, here)
        await expect(register.closeArchiveButton, 'Q1: still disabled after going to another month and back').toBeDisabled()
        held.release()

        await expect(register.closeArchiveButton, 'Q1: enabled once the opening is saved').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q1: then the month is archived').toBeVisible()
        await expect.poll(() => storedState(here), 'Q1: it is stored as closed and locked').toEqual(SOFT)
        await expect.poll(() => storedOpenings(seed), 'Q1: next month\'s opening is the new closing balance').toEqual({ [here.id]: 2000, [next.id]: 1990 })
        await expect.poll(() => auditedClosings(here), 'Q1: the audit log has the new closing balance, once').toEqual([1990])
        await visit(page, register, next)
        await expect.poll(() => shownOpening(register), 'Q1: next month shows it').toBe(1990)
    })

    test('Q2: Enter, then Close & Archive as soon as it can be clicked, during a slow save', async ({ page, seed }) => {
        const { here, next } = await seedToClose(seed)
        const register = await open(page)
        await register.closeArchiveButton.waitFor()
        const held = await holdOpening(page, here, 2000)

        await saveOpening(page, '2000', 'Enter')
        const click = startClick(register.closeArchiveButton)
        await held.asked()
        await page.waitForTimeout(PAUSE)        // with the bug, the month is closed by now
        held.release()
        await click

        await expect(register.archiveBanner, 'Q2: the month is archived').toBeVisible()
        await expect.poll(() => storedOpenings(seed), 'Q2: next month\'s opening is the new closing balance').toEqual({ [here.id]: 2000, [next.id]: 1990 })
        await expect.poll(() => auditedClosings(here), 'Q2: the audit log has the new closing balance, once').toEqual([1990])
        await expect.poll(() => storedState(here), 'Q2: it is stored as closed and locked').toEqual(SOFT)
        await page.reload()
        await openingRow(page).waitFor()
        await visit(page, register, next)
        await expect.poll(() => shownOpening(register), 'Q2: next month shows it after a reload').toBe(1990)
    })

    test('Q3: ✓, a quick save but a slow read after it, then Close & Archive as soon as it can be clicked', async ({ page, seed }) => {
        const { here, next } = await seedToClose(seed)
        const register = await open(page)
        await register.closeArchiveButton.waitFor()
        const reads = await holdRereads(page, here, 2000)

        await saveOpening(page, '2000', '✓')
        await reads.saved
        const click = startClick(register.closeArchiveButton)
        await page.waitForTimeout(PAUSE)        // with the bug, the month is closed on the old balance by now
        reads.release()
        await click

        await expect(register.archiveBanner, 'Q3: the month is archived').toBeVisible()
        await expect.poll(() => storedOpenings(seed), 'Q3: next month\'s opening is the new closing balance').toEqual({ [here.id]: 2000, [next.id]: 1990 })
        await expect.poll(() => auditedClosings(here), 'Q3: the audit log has the new closing balance, once').toEqual([1990])
        await expect.poll(() => storedState(here), 'Q3: it is stored as closed and locked').toEqual(SOFT)
    })

    /* ---------- Relock Register ---------- */

    test('Q4: Relock Register during a slow save waits for it, then carries the new balance on and says so', async ({ page, seed }) => {
        const { locked, archived, here } = await seedToRelock(seed)
        const register = await openUnlocked(page, locked)
        const held = await holdOpening(page, locked, 2000)
        const before = await storedOpenings(seed)

        await saveOpening(page, '2000', '✓')
        await held.asked()
        await register.relockButton.click()
        await page.waitForTimeout(PAUSE)
        expect((await storedState(locked)).locked, 'Q4: not re-locked while the opening is being saved').toBe(false)
        expect(await storedOpenings(seed), 'Q4: nothing is carried forward meanwhile').toEqual(before)
        await expect(success(page), 'Q4: nor does it say that it was re-locked').toHaveCount(0)
        held.release()

        await expect(success(page), 'Q4: the message names both updated openings').toHaveText(relocked(locked, [[archived, 1990], [here, 1970]]))
        await expect.poll(() => storedOpenings(seed), 'Q4: every later month has the new amount').toEqual({ [locked.id]: 2000, [archived.id]: 1990, [here.id]: 1970 })
        await expect.poll(async () => (await storedState(locked)).locked, 'Q4: the month is stored as locked').toBe(true)
        await expect(register.permanentlyClosedMessage, 'Q4: then the lock bar is back').toBeVisible(AFTER_RELOCK_MESSAGE)
        await visit(page, register, here)
        await expect.poll(() => shownOpening(register), 'Q4: this month shows its new opening').toBe(1970)
    })

    test('Q5: Enter, a quick save but a slow read after it, then Relock Register', async ({ page, seed }) => {
        const { locked, archived, here } = await seedToRelock(seed)
        const register = await openUnlocked(page, locked)
        const reads = await holdRereads(page, locked, 2000)

        await saveOpening(page, '2000', 'Enter')
        await reads.saved
        await register.relockButton.click()
        await page.waitForTimeout(PAUSE)        // with the bug, the old balance is being used by now
        reads.release()

        await expect(success(page), 'Q5: the message names both updated openings').toHaveText(relocked(locked, [[archived, 1990], [here, 1970]]))
        await expect.poll(() => storedOpenings(seed), 'Q5: every later month has the new amount').toEqual({ [locked.id]: 2000, [archived.id]: 1990, [here.id]: 1970 })
        await expect.poll(async () => (await storedState(locked)).locked, 'Q5: the month is stored as locked').toBe(true)
    })

    /* ---------- The save fails ---------- */

    test('Q6: a failed save closes nothing and says so; saving again clears the message and closing uses the new balance', async ({ page, seed }) => {
        const { here, next } = await seedToClose(seed)
        const register = await open(page)
        await register.closeArchiveButton.waitFor()
        const held = await holdOpening(page, here, 2000)
        const before = await storedOpenings(seed)

        await saveOpening(page, '2000', '✓')
        await held.asked()
        held.release('answer 500')
        await expect(notSaved(page, here), 'Q6: a red message says the new opening wasn\'t saved').toBeVisible()
        await expect.poll(() => shownOpening(register), 'Q6: the old opening shows').toBe(1000)
        await page.waitForTimeout(PAUSE)
        expect(await storedOpenings(seed), 'Q6: no stored opening has changed').toEqual(before)
        expect((await storedState(here)).locked, 'Q6: the month isn\'t closed').toBe(false)
        expect(await auditedClosings(here), 'Q6: nor logged as closed').toEqual([])
        await expect(register.closeArchiveButton, 'Q6: Close & Archive can be pressed again').toBeEnabled()

        // Tried again without a connection: the same
        const sent = held.count()
        held.release('drop')
        await saveOpening(page, '2000', 'Enter')
        await held.asked(sent + 1)
        await expect(notSaved(page, here), 'Q6: the message shows when the request gets no answer too').toBeVisible()
        await expect.poll(() => shownOpening(register), 'Q6: the old opening still shows').toBe(1000)
        expect(await storedOpenings(seed), 'Q6: still no stored opening has changed').toEqual(before)

        held.release('save')
        await saveOpening(page, '2000', '✓')
        await expect.poll(() => storedOpenings(seed), 'Q6: saved again, it is stored and carried into next month').toEqual({ [here.id]: 2000, [next.id]: 1990 })
        await expect(notSaved(page, here), 'Q6: saving it clears the message').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'Q6: the new opening shows').toBe(2000)
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q6: then the month can be archived').toBeVisible()
        await expect.poll(() => auditedClosings(here), 'Q6: on the new closing balance').toEqual([1990])
        expect(await storedOpenings(seed), 'Q6: next month keeps the new amount').toEqual({ [here.id]: 2000, [next.id]: 1990 })
    })

    test('Q7: a re-lock waiting for a save that fails does not happen; clicking again re-locks on the shown balance', async ({ page, seed }) => {
        const { locked } = await seedToRelock(seed)
        const register = await openUnlocked(page, locked)
        const held = await holdOpening(page, locked, 2000)
        const before = await storedOpenings(seed)

        await saveOpening(page, '2000', '✓')
        await held.asked()
        await register.relockButton.click()
        await page.waitForTimeout(PAUSE)
        held.release('answer 500')
        await expect(notSaved(page, locked), 'Q7: a red message says the new opening wasn\'t saved').toBeVisible()
        await expect.poll(() => shownOpening(register), 'Q7: the old opening shows').toBe(1000)
        await page.waitForTimeout(PAUSE)
        expect((await storedState(locked)).locked, 'Q7: the month isn\'t re-locked').toBe(false)
        await expect(success(page), 'Q7: nor does it say so').toHaveCount(0)
        await expect(register.editingClosedBanner, 'Q7: it can still be edited').toBeVisible()
        expect(await storedOpenings(seed), 'Q7: no stored opening has changed').toEqual(before)

        await expect(register.relockButton, 'Q7: Relock Register can be pressed again').toBeEnabled()
        await register.relockButton.click()
        await expect(success(page), 'Q7: now it is re-locked, with no opening to name').toHaveText(relocked(locked))
        await expect.poll(async () => (await storedState(locked)).locked, 'Q7: it is stored as locked').toBe(true)
        expect(await storedOpenings(seed), 'Q7: every opening is as it was').toEqual(before)
    })

    /* ---------- What must not change ---------- */

    test('Q8: with no opening being saved, re-lock and close work as before', async ({ page, seed }) => {
        const { locked, archived, here } = await seedToRelock(seed, 'cleared')
        const next = await seedMonth(seed, { offset: 1, opening: 940, entries: [] })
        const register = await openUnlocked(page, locked)
        const before = await storedOpenings(seed)

        await register.relockButton.click()
        await expect(success(page), 'Q8: the re-lock message has no extra text').toHaveText(relocked(locked))
        await expect(register.permanentlyClosedMessage, 'Q8: then the lock bar is back').toBeVisible(AFTER_RELOCK_MESSAGE)
        await expect.poll(() => storedState(locked), 'Q8: the month is stored as locked').toEqual(HARD)
        expect(await storedOpenings(seed), 'Q8: the re-lock changes no opening').toEqual(before)

        await visit(page, register, here)
        await expect(register.closeArchiveButton, 'Q8: Close & Archive can be pressed').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q8: the month is archived').toBeVisible()
        await expect.poll(() => storedState(here), 'Q8: it is stored as closed and locked').toEqual(SOFT)
        await expect.poll(() => auditedClosings(here), 'Q8: the audit log has its closing balance, once').toEqual([940])
        await expect.poll(() => storedState(archived), 'Q8: the month before is now hard-closed').toEqual(HARD)
        await visit(page, register, next)
        await expect.poll(() => shownOpening(register), 'Q8: next month opens at the closing balance').toBe(940)
        expect(await storedOpenings(seed), 'Q8: no opening has changed').toEqual(before)
    })

    test('Q9: clicking straight from a register cell to Relock Register still counts that cell (#127)', async ({ page, seed }) => {
        const { locked, archived, here } = await seedToRelock(seed)
        const register = await openUnlocked(page, locked)
        const held = await hold(page, 'the save of the Debit 60', isTransactions,
            (request) => request.method() !== 'GET' && Number(bodyOf(request).debit) === 60)

        await typeDebit(page, register, 'Water bill', '60')
        await register.relockButton.click()
        await held.asked()
        await page.waitForTimeout(PAUSE)
        expect((await storedState(locked)).locked, 'Q9: not re-locked while the cell is being saved').toBe(false)
        held.release()

        await expect(success(page), 'Q9: the message names both updated openings').toHaveText(relocked(locked, [[archived, 940], [here, 920]]))
        await expect.poll(() => storedOpenings(seed), 'Q9: the cell counts in every later month').toEqual({ [locked.id]: 1000, [archived.id]: 940, [here.id]: 920 })
        await expect.poll(async () => (await storedState(locked)).locked, 'Q9: the month is stored as locked').toBe(true)
    })

    test('Q10: with an opening being saved, clicking from a cell to Relock Register counts both', async ({ page, seed }) => {
        const { locked, archived, here } = await seedToRelock(seed)
        const register = await openUnlocked(page, locked)
        const held = await holdOpening(page, locked, 2000)

        await saveOpening(page, '2000', 'Enter')
        await held.asked()
        await typeDebit(page, register, 'Water bill', '60')
        await register.relockButton.click()
        await page.waitForTimeout(PAUSE)        // with the bug, it is re-locked on the old opening by now
        held.release()

        await expect(success(page), 'Q10: the message names both updated openings').toHaveText(relocked(locked, [[archived, 1940], [here, 1920]]))
        await expect.poll(() => storedOpenings(seed), 'Q10: the opening and the cell count in every later month').toEqual({ [locked.id]: 2000, [archived.id]: 1940, [here.id]: 1920 })
        await expect.poll(async () => (await storedState(locked)).locked, 'Q10: the month is stored as locked').toBe(true)
    })

    test('Q11: roll-over stays: an opening change carries live into a fresh, open next month', async ({ page, seed }) => {
        const { here, next } = await seedToClose(seed)
        const register = await open(page)

        await saveOpening(page, '2000', '✓')
        await expect.poll(() => storedOpenings(seed), 'Q11: next month follows without closing this one').toEqual({ [here.id]: 2000, [next.id]: 1990 })
        await expect.poll(() => shownOpening(register), 'Q11: this month shows its new opening').toBe(2000)
        await saveOpening(page, '500.50', 'Enter')
        await expect.poll(() => storedOpenings(seed), 'Q11: and follows again').toEqual({ [here.id]: 500.5, [next.id]: 490.5 })
        expect((await storedState(here)).locked, 'Q11: this month is still open').toBe(false)
        await visit(page, register, next)
        await expect.poll(() => shownOpening(register), 'Q11: next month shows the carried opening').toBe(490.5)
    })

    /* ---------- Another month ---------- */

    test('Q12: an opening being saved in one month doesn\'t stop Close & Archive in another', async ({ page, seed }) => {
        const before = await seedMonth(seed, { offset: -1, opening: 600, manual: true, entries: [{ description: 'Refund', credit: 400, status: 'cleared' }] })
        const here = await seedMonth(seed, { offset: 0, opening: 1000, entries: [{ description: 'Water bill', debit: 10, status: 'cleared' }] })
        const register = await open(page)
        await register.closeArchiveButton.waitFor()
        await visit(page, register, before)
        const held = await holdOpening(page, before, 700)

        await saveOpening(page, '700', '✓')
        await held.asked()
        await visit(page, register, here)
        await expect(register.closeArchiveButton, 'Q12: it can be pressed in the other month').toBeEnabled()
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'Q12: and that month is archived').toBeVisible()
        await expect.poll(() => storedState(here), 'Q12: it is stored as closed while the save is still under way').toEqual(SOFT)
        await expect.poll(() => auditedClosings(here), 'Q12: on its own closing balance').toEqual([990])
        if ((await storedOpenings(seed))[before.id] !== 600) throw new Error('Precondition failed: the held opening was saved before its release')
        held.release()
        await expect.poll(() => storedOpenings(seed), 'Q12: the save then lands in its own month only').toEqual({ [before.id]: 700, [here.id]: 1000 })
    })

    test('Q13: leaving the month with a re-lock waiting means it isn\'t re-locked', async ({ page, seed }) => {
        const { locked, archived, here } = await seedToRelock(seed)
        const register = await openUnlocked(page, locked)
        const held = await holdOpening(page, locked, 2000)

        await saveOpening(page, '2000', '✓')
        await held.asked()
        await register.relockButton.click()
        await visit(page, register, here)
        await page.waitForTimeout(PAUSE)
        held.release()
        const savedOnly = { [locked.id]: 2000, [archived.id]: 990, [here.id]: 970 }
        await expect.poll(async () => (await storedOpenings(seed))[locked.id], 'Q13: the opening is still saved in its own month').toBe(2000)
        await page.waitForTimeout(PAUSE)
        expect((await storedState(locked)).locked, 'Q13: the month left behind isn\'t re-locked').toBe(false)
        expect(await storedOpenings(seed), 'Q13: nothing is carried forward').toEqual(savedOnly)
        await expect(success(page), 'Q13: the month gone to shows no re-lock message').toHaveCount(0)

        await visit(page, register, locked)
        await page.waitForTimeout(PAUSE)
        expect((await storedState(locked)).locked, 'Q13: going back doesn\'t re-lock it either').toBe(false)
        await expect(register.editingClosedBanner, 'Q13: it can still be edited').toBeVisible()
        await expect.poll(() => shownOpening(register), 'Q13: it shows the saved opening').toBe(2000)
        await register.relockButton.click()
        await expect(success(page), 'Q13: clicked again, it re-locks and names both updated openings').toHaveText(relocked(locked, [[archived, 1990], [here, 1970]]))
        await expect.poll(() => storedOpenings(seed), 'Q13: and every later month has the new amount').toEqual({ [locked.id]: 2000, [archived.id]: 1990, [here.id]: 1970 })
    })
})
