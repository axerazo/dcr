import type { Locator, Page, Request } from '@playwright/test'
import { test, expect as baseExpect } from './fixtures/register'
import type { CreateRegisterInput, SeededAccount, SeedTransactionInput } from './fixtures/seed'
import { supabaseAdmin } from './fixtures/supabase-admin'
import { RegisterPage } from './pages/RegisterPage'

// Throwaway proof for #152. Oracle: the issue with the product owner's decision ("Drop it": text not saved in the
// Opening balance field is dropped when the month changes or closes, as with Escape), SPEC §11, §12, §16, §17, and
// TEST_PLAN §4 "Read-only month". Written without reading the app's source or the fix.
//
// Every expect that proves something is on one line, with its test's id in the message. Anything else that fails is
// a precondition.

const expect = baseExpect.configure({ timeout: 10_000 })
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.describe.configure({ timeout: 90_000 })

/* ---------- Months ----------
 * `here` is the seeded month, the one that holds today; the others are earlier. Every month closes at 1000 and has its
 * opening "entered by hand", so the app has no reason of its own to change an opening, and no mismatch to ask about. */
const HERE_OPENING = 1000
const OTHER_OPENING = 600
const TYPED = '777'

type Month = { id: string; date: Date; opening: number }
type Entry = Omit<SeedTransactionInput, 'date'> & { day?: number }
type Closed = 'soft_closed' | 'hard_closed'

const iso = (date: Date, day: number) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
const dated = (date: Date, entries: Entry[]) => entries.map(({ day = 1, ...entry }) => ({ ...entry, date: iso(date, day) }))

// The month that many months before the seeded one; rolls into earlier years
async function seedEarlier(seed: SeededAccount, monthsBack: number, closed?: Closed, entries?: Entry[]): Promise<Month> {
    const date = new Date(seed.year, seed.month - 1 - monthsBack, 1)
    const input: CreateRegisterInput = {
        month: date.getMonth() + 1, year: date.getFullYear(), openingBalance: OTHER_OPENING, isManualOpening: true,
        monthStatus: closed ?? 'open', isLocked: closed !== undefined,
    }
    const id = await seed.createRegister(input)
    // A closed month with an entry that isn't cleared would be reopened by the app
    const status = closed === undefined ? 'recorded' : 'cleared'
    await seed.insertTransactions(dated(date, entries ?? [{ description: 'Refund', credit: 400, status }]), { registerId: id })
    return { id, date, opening: OTHER_OPENING }
}

async function seedHere(seed: SeededAccount, entries: Entry[] = [{ description: 'Water bill', debit: 100 }]): Promise<Month> {
    const { error } = await supabaseAdmin.from('registers').update({ is_manual_opening: true }).eq('id', seed.registerId)
    if (error) throw new Error(`Could not prepare the seeded register: ${error.message}`)
    const date = new Date(seed.year, seed.month - 1, 1)
    await seed.insertTransactions(dated(date, entries))
    return { id: seed.registerId, date, opening: HERE_OPENING }
}

type Openings = Record<string, number>
type Start = { register: RegisterPage; before: Openings; sent: string[] }

// Loads the app once its data is there. `before` is what is stored, `sent` every request that writes an opening balance.
async function open(page: Page, seed: SeededAccount): Promise<Start> {
    const before = await storedOpenings(seed)
    const sent = watchOpeningWrites(page)
    await page.goto('/')
    const register = new RegisterPage(page)
    await register.entryRows.first().waitFor()
    await openingRow(page).waitFor()
    return { register, before, sent }
}

// Goes there with the month tabs (and Previous/Next year) and waits for its register. Says nothing about the field.
async function visit(page: Page, register: RegisterPage, month: Month): Promise<void> {
    await register.goToMonth(month.date)
    await openingRow(page).waitFor()
}

/* ---------- What is stored and sent ---------- */
async function storedOpenings(seed: SeededAccount): Promise<Openings> {
    const { data, error } = await supabaseAdmin.from('registers').select('id, opening_balance').eq('account_id', seed.accountId)
    if (error) throw new Error(`Could not read the registers: ${error.message}`)
    return Object.fromEntries(data.map((r) => [r.id as string, r.opening_balance as number]))
}

type State = { locked: boolean; status: string }
const SOFT: State = { locked: true, status: 'soft_closed' }
const HARD: State = { locked: true, status: 'hard_closed' }

async function storedState(month: Month): Promise<State> {
    const { data, error } = await supabaseAdmin.from('registers').select('is_locked, month_status').eq('id', month.id).single()
    if (error) throw new Error(`Could not read the register: ${error.message}`)
    return { locked: data.is_locked as boolean, status: data.month_status as string }
}

function watchOpeningWrites(page: Page): string[] {
    const sent: string[] = []
    page.on('request', (request) => {
        const { pathname } = new URL(request.url())
        const method = request.method()
        if (!pathname.includes('/rest/v1/') || pathname.endsWith('/audit_log') || ['GET', 'HEAD', 'OPTIONS'].includes(method)) return
        const body = request.postData() ?? ''
        if (body.includes('opening_balance')) sent.push(`${method} ${pathname} ${body}`)
    })
    return sent
}

/* ---------- The opening balance ---------- */
const openingRow = (page: Page) => page.getByRole('row').filter({ hasText: 'Opening Balance' })
const field = (page: Page) => openingRow(page).getByRole('textbox')
const button = (page: Page, sign: '✓' | '✕') => openingRow(page).getByRole('button').filter({ hasText: sign })
const editControl = (page: Page) => openingRow(page).getByRole('button', { name: 'Edit opening balance' })
const message = (page: Page) => openingRow(page).getByRole('alert').filter({ hasText: /\S/ })

async function openField(page: Page): Promise<Locator> {
    await editControl(page).click()
    await field(page).waitFor()
    return field(page)
}

async function closeField(page: Page): Promise<void> {
    await field(page).press('Escape')
    await field(page).waitFor({ state: 'detached' })
}

// Opens the field and replaces what it holds, key by key like a user
async function typeOpening(page: Page, text: string): Promise<Locator> {
    const editor = await openField(page)
    await editor.selectText()
    await page.keyboard.type(text)
    await expect(editor).toHaveValue(text)      // setup: the keys went into this field
    return editor
}

const asAmount = (text: string): number | string => {
    const match = /^([-−]?)\$?([-−]?)([\d,]+(?:\.\d+)?)$/.exec(text.trim())
    if (!match) return text
    const amount = Number(match[3].replace(/,/g, ''))
    return match[1] || match[2] ? -amount : amount
}

// The amount in the row, whatever its format, or the text itself. Never throws, so the check that asks is what fails.
const shownOpening = async (register: RegisterPage) =>
    asAmount(await register.openingBalance.innerText({ timeout: 2_000 }).catch(() => '(not there)'))
const fieldAmount = async (editor: Locator) => asAmount(await editor.inputValue({ timeout: 2_000 }).catch(() => '(field closed)'))

/* ---------- Closing and re-locking ---------- */
function locksMonth(request: Request): boolean {
    if (request.method() !== 'PATCH') return false
    const body = request.postData() ?? ''
    return /"is_locked"\s*:\s*true/.test(body) || /"month_status"\s*:\s*"(soft|hard)_closed"/.test(body)
}

// Holds the request that locks the month until release(). Longer than any fixed delay the checks could need, and no longer.
async function holdLocking(page: Page): Promise<{ asked: () => Promise<void>; release: () => void }> {
    let letGo: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { letGo = resolve })
    let seen = false
    await page.route((url) => url.pathname.endsWith('/rest/v1/registers'), async (route) => {
        if (locksMonth(route.request())) {
            seen = true
            await gate
        }
        await route.continue().catch(() => undefined)       // the page may be gone by then
    })
    return {
        asked: async () => {
            for (let waited = 0; !seen; waited += 50) {
                if (waited >= 10_000) throw new Error('Precondition failed: no PATCH to /rest/v1/registers that locks the month')
                await page.waitForTimeout(50)
            }
        },
        release: () => letGo(),
    }
}

async function mustNotBeLockedYet(month: Month): Promise<void> {
    if ((await storedState(month)).locked) throw new Error('Precondition failed: the month was locked while its request was held')
}

async function unlock(register: RegisterPage): Promise<void> {
    await register.unlockEdit.click()
    await register.unlockAndEditButton.click()
    await register.editingClosedBanner.waitFor()
    await register.relockButton.waitFor()
}

// SPEC §12 step 9: the re-lock message shows for some seconds, then the lock bar comes back
const AFTER_RELOCK_MESSAGE = { timeout: 15_000 }
const WHILE_HELD = { timeout: 3_000 }

/* ---------- Sorting ---------- */
const sortHeader = (register: RegisterPage) => register.tableHeader.getByRole('button', { name: 'Description', exact: true })
const sortedHeaders = (register: RegisterPage) => register.tableHeader.locator('[aria-sort="ascending"], [aria-sort="descending"]')
const clearSort = (page: Page) => page.getByRole('button', { name: 'Clear sort' })

/* ---------- Where a month opens (#146) ----------
 * In pixels from the top of the register's scroll area, as in the #146 proof. */
type View = { scrollTop: number; scrollHeight: number; clientHeight: number; headerBottom: number; rows: { top: number; bottom: number }[] }

const look = (register: RegisterPage): Promise<View> => register.registerScroll.evaluate((el) => {
    const zero = el.getBoundingClientRect().top + el.clientTop
    const header = Array.from(el.querySelectorAll('thead, thead th, thead td')).map((h) => h.getBoundingClientRect().bottom - zero)
    return {
        scrollTop: Math.round(el.scrollTop),
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        headerBottom: Math.max(0, ...header),
        rows: Array.from(el.querySelectorAll('tbody tr')).map((tr) => {
            const { top, bottom } = tr.getBoundingClientRect()
            return { top: top - zero, bottom: bottom - zero }
        }),
    }
})

// Waits until nothing has moved or changed size for 0.8 s
async function settled(page: Page, register: RegisterPage): Promise<View> {
    const deadline = Date.now() + 20_000
    const key = (v: View) => [v.scrollTop, v.scrollHeight, v.clientHeight, v.headerBottom, v.rows.length].join()
    let view = await look(register)
    for (let same = 0; same < 8;) {
        if (Date.now() > deadline) throw new Error('The register did not settle within 20 s')
        await page.waitForTimeout(100)
        const next = await look(register)
        same = key(next) === key(view) ? same + 1 : 0
        view = next
    }
    return view
}

// Where row n (1-based) is, in words, so a failed check says how far off it was. 1px for rounding.
function where(view: View, n: number): string {
    const row = view.rows[n - 1]
    if (!row) return `there is no row ${n}`
    if (row.top < view.headerBottom - 1) return `under the header or above it, by ${Math.round(view.headerBottom - row.top)}px (scrollTop ${view.scrollTop})`
    if (row.bottom > view.clientHeight + 1) return `below what is visible, by ${Math.round(row.bottom - view.clientHeight)}px (scrollTop ${view.scrollTop})`
    return 'in view'
}

test.describe('#152 probe: an open Opening balance field never follows you to another month', () => {
    /* ---------- Going to another month ---------- */

    test('P1: going to an open month already visited closes the field and saves nothing', async ({ page, seed }) => {
        const here = await seedHere(seed)
        const other = await seedEarlier(seed, 1)
        const { register, before, sent } = await open(page, seed)
        await visit(page, register, other)
        await visit(page, register, here)

        await typeOpening(page, TYPED)
        await visit(page, register, other)
        await expect(field(page), 'P1: the field is gone in the other month').toHaveCount(0)
        await expect(button(page, '✓'), 'P1: and so is its ✓ button').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P1: the other month shows its own opening').toBe(other.opening)
        const inOther = await openField(page)
        expect(await fieldAmount(inOther), 'P1: opened there, the field holds that month\'s opening').toBe(other.opening)
        await closeField(page)
        expect(await storedOpenings(seed), 'P1: no month\'s stored opening has changed').toEqual(before)

        await visit(page, register, here)
        await expect(field(page), 'P1: back in the first month the field is closed').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P1: back in the first month the old opening shows').toBe(here.opening)
        const inHere = await openField(page)
        expect(await fieldAmount(inHere), 'P1: opened again there, the field holds the old opening, not 777').toBe(here.opening)
        await closeField(page)

        // The other way round: opened in the earlier month, then on to the later one
        await visit(page, register, other)
        await typeOpening(page, '555')
        await visit(page, register, here)
        await expect(field(page), 'P1: the field is gone going to the later month too').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P1: the later month shows its own opening').toBe(here.opening)

        expect(sent, 'P1: no request wrote an opening balance').toEqual([])
        await page.reload()
        await expect.poll(() => shownOpening(register), 'P1: after a reload the old opening shows').toBe(here.opening)
        expect(await storedOpenings(seed), 'P1: every stored opening is as it was at the end').toEqual(before)
    })

    for (const closed of ['soft_closed', 'hard_closed'] as const) {
        test(`P2: going to a ${closed} month closes the field, and the locked month never shows it`, async ({ page, seed }) => {
            const here = await seedHere(seed)
            const other = await seedEarlier(seed, 1, closed)
            const { register, before, sent } = await open(page, seed)
            await visit(page, register, other)
            await register.registerClosedBanner.waitFor()       // precondition: it is a locked month
            await visit(page, register, here)

            await typeOpening(page, TYPED)
            await visit(page, register, other)
            await expect(field(page), 'P2: the locked month shows no field').toHaveCount(0)
            await expect(register.openingBalanceControls, 'P2: the locked month has no edit control for the opening (R4)').toHaveCount(0)
            await expect.poll(() => shownOpening(register), 'P2: the locked month shows its own opening').toBe(other.opening)
            await expect(register.registerClosedBanner, 'P2: the month is still locked').toBeVisible()
            expect(await storedOpenings(seed), 'P2: no month\'s stored opening has changed').toEqual(before)

            await visit(page, register, here)
            await expect(field(page), 'P2: back in the first month the field is closed').toHaveCount(0)
            await expect.poll(() => shownOpening(register), 'P2: back in the first month the old opening shows').toBe(here.opening)
            expect(sent, 'P2: no request wrote an opening balance').toEqual([])
            expect(await storedOpenings(seed), 'P2: every stored opening is as it was at the end').toEqual(before)
            expect(await storedState(other), 'P2: the other month is stored as closed, as before').toEqual(closed === 'soft_closed' ? SOFT : HARD)
        })
    }

    for (const [name, monthsBack] of [['the month before', 1], ['two months back', 2]] as const) {
        test(`P3: going to a month not visited yet (${name}) closes the field and saves nothing`, async ({ page, seed }) => {
            const here = await seedHere(seed)
            const other = await seedEarlier(seed, monthsBack)
            const { register, before, sent } = await open(page, seed)

            await typeOpening(page, TYPED)
            await visit(page, register, other)
            await expect(field(page), 'P3: the field is gone in the month just loaded').toHaveCount(0)
            await expect(button(page, '✓'), 'P3: and so is its ✓ button').toHaveCount(0)
            await expect.poll(() => shownOpening(register), 'P3: that month shows its own opening').toBe(other.opening)
            expect(await storedOpenings(seed), 'P3: no month\'s stored opening has changed').toEqual(before)

            await visit(page, register, here)
            await expect(field(page), 'P3: back in the first month the field is closed').toHaveCount(0)
            await expect.poll(() => shownOpening(register), 'P3: back in the first month the old opening shows').toBe(here.opening)
            expect(sent, 'P3: no request wrote an opening balance').toEqual([])
            expect(await storedOpenings(seed), 'P3: every stored opening is as it was at the end').toEqual(before)
        })
    }

    test('P4: going to the same month of another year closes the field and saves nothing', async ({ page, seed }) => {
        const here = await seedHere(seed)
        const yearAgo = await seedEarlier(seed, 12)
        const { register, before, sent } = await open(page, seed)
        await visit(page, register, yearAgo)
        await visit(page, register, here)

        await typeOpening(page, TYPED)
        await visit(page, register, yearAgo)
        await expect(field(page), 'P4: the field is gone after Previous year').toHaveCount(0)
        await expect(button(page, '✓'), 'P4: and so is its ✓ button').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P4: that year\'s month shows its own opening').toBe(yearAgo.opening)
        expect(await storedOpenings(seed), 'P4: no month\'s stored opening has changed').toEqual(before)

        await typeOpening(page, '555')
        await visit(page, register, here)
        await expect(field(page), 'P4: the field is gone after Next year').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P4: the first month shows its old opening').toBe(here.opening)
        expect(sent, 'P4: no request wrote an opening balance').toEqual([])
        expect(await storedOpenings(seed), 'P4: every stored opening is as it was at the end').toEqual(before)
    })

    test('P5: going to the Yearly Summary and back closes the field and saves nothing', async ({ page, seed }) => {
        const here = await seedHere(seed)
        const { register, before, sent } = await open(page, seed)
        const tabs = page.getByRole('navigation', { name: 'Month navigation' })

        await typeOpening(page, TYPED)
        await tabs.getByRole('button', { name: 'YEAR', exact: true }).click()
        await register.entryRows.first().waitFor({ state: 'detached' })
        await expect(field(page), 'P5: the Yearly Summary shows no field').toHaveCount(0)

        const label = here.date.toLocaleDateString('en-US', { month: 'short' }).toUpperCase()
        await tabs.getByRole('button', { name: label, exact: true }).click()
        await register.entryRows.first().waitFor()
        await openingRow(page).waitFor()
        await expect(field(page), 'P5: back in the month the field is closed').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P5: back in the month the old opening shows').toBe(here.opening)
        const again = await openField(page)
        expect(await fieldAmount(again), 'P5: opened again, the field holds the old opening, not 777').toBe(here.opening)
        expect(sent, 'P5: no request wrote an opening balance').toEqual([])
        expect(await storedOpenings(seed), 'P5: the stored opening is as it was').toEqual(before)
    })

    test('P6: a refused text and its message do not follow you, and are gone when you come back', async ({ page, seed }) => {
        const here = await seedHere(seed)
        const other = await seedEarlier(seed, 1)
        const { register, before, sent } = await open(page, seed)
        await visit(page, register, other)
        await visit(page, register, here)

        await typeOpening(page, '1o0')
        await page.keyboard.press('Enter')
        await message(page).waitFor()       // precondition: refused, as #148 has it
        const refusal = (await message(page).innerText()).trim()

        // Messages are counted at once, never waited for: one that goes by itself after some seconds must not pass
        await visit(page, register, other)
        await expect(field(page), 'P6: the other month shows no field').toHaveCount(0)
        expect(await message(page).count(), 'P6: the other month shows no message by its opening balance').toBe(0)
        expect(await page.getByText(refusal).count(), 'P6: nor is the refusal anywhere else on the page').toBe(0)
        await expect.poll(() => shownOpening(register), 'P6: the other month shows its own opening').toBe(other.opening)
        const inOther = await openField(page)
        expect(await message(page).count(), 'P6: opened there, the field has no message').toBe(0)
        expect(await fieldAmount(inOther), 'P6: opened there, the field holds that month\'s opening').toBe(other.opening)
        await closeField(page)

        await visit(page, register, here)
        await expect(field(page), 'P6: back in the first month the field is closed').toHaveCount(0)
        expect(await message(page).count(), 'P6: back in the first month there is no message').toBe(0)
        await expect.poll(() => shownOpening(register), 'P6: back in the first month the old opening shows').toBe(here.opening)
        const inHere = await openField(page)
        expect(await message(page).count(), 'P6: opened again there, the field has no old message').toBe(0)
        expect(await fieldAmount(inHere), 'P6: opened again there, the field holds the stored opening, not "1o0"').toBe(here.opening)
        expect(sent, 'P6: no request wrote an opening balance').toEqual([])
        expect(await storedOpenings(seed), 'P6: every stored opening is as it was').toEqual(before)
    })

    /* ---------- Closing the month with the field open ---------- */

    test('P7: Close & Archive with the field open closes the field and saves nothing', async ({ page, seed }) => {
        const here = await seedHere(seed, [{ description: 'Water bill', debit: 100, status: 'cleared' }])
        const { register, before, sent } = await open(page, seed)
        await register.closeArchiveButton.waitFor()

        await typeOpening(page, TYPED)
        await register.closeArchiveButton.click()
        await expect(register.archiveBanner, 'P7: the month is archived').toBeVisible()
        await expect(field(page), 'P7: the archived month shows no field').toHaveCount(0)
        await expect(register.openingBalanceControls, 'P7: nor any edit control for the opening (R4)').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P7: it shows the old opening').toBe(here.opening)
        await expect.poll(() => storedState(here), 'P7: it is stored as closed and locked').toEqual(SOFT)
        expect(await storedOpenings(seed), 'P7: the stored opening is as it was').toEqual(before)

        // The field was closed, not only hidden by the lock
        await register.reopenMonthButton.click()
        await register.reopenMonthButton.waitFor({ state: 'detached' })
        await expect(editControl(page), 'P7: reopened, the month has the field closed').toBeVisible()
        await expect(field(page), 'P7: reopened, the month shows no field with the old text').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P7: reopened, the month shows the old opening').toBe(here.opening)
        expect(sent, 'P7: no request wrote an opening balance').toEqual([])
        expect(await storedOpenings(seed), 'P7: the stored opening is as it was at the end').toEqual(before)
    })

    test('P8: a slow Close & Archive: the field is gone while the month is still being closed', async ({ page, seed }) => {
        const here = await seedHere(seed, [{ description: 'Water bill', debit: 100, status: 'cleared' }])
        const { register, before, sent } = await open(page, seed)
        await register.closeArchiveButton.waitFor()
        const held = await holdLocking(page)

        await typeOpening(page, TYPED)
        await register.closeArchiveButton.click()
        await held.asked()
        await expect(field(page), 'P8: the field is gone before the close is answered').toHaveCount(0, WHILE_HELD)
        await expect(register.openingBalanceControls, 'P8: nor can the opening be edited meanwhile').toHaveCount(0, WHILE_HELD)
        await mustNotBeLockedYet(here)
        held.release()

        await expect(register.archiveBanner, 'P8: then the month is archived').toBeVisible()
        await expect(register.openingBalanceControls, 'P8: the archived month has no edit control for the opening (R4)').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P8: it shows the old opening').toBe(here.opening)
        await expect.poll(() => storedState(here), 'P8: it is stored as closed and locked').toEqual(SOFT)
        expect(sent, 'P8: no request wrote an opening balance').toEqual([])
        expect(await storedOpenings(seed), 'P8: the stored opening is as it was').toEqual(before)
    })

    /* ---------- Re-locking a month unlocked for editing ---------- */

    test('P9: Relock Register with the field open closes the field and saves nothing', async ({ page, seed }) => {
        await seedHere(seed)
        await seedEarlier(seed, 1, 'soft_closed')      // a hard-closed month has an archived month after it (SPEC §11)
        const other = await seedEarlier(seed, 2, 'hard_closed')
        const { register, before, sent } = await open(page, seed)
        await visit(page, register, other)
        await unlock(register)

        await typeOpening(page, TYPED)
        await register.relockButton.click()
        await expect(register.relockSuccess, 'P9: the month is re-locked').toContainText('has been re-locked.')
        await expect(field(page), 'P9: the re-locked month shows no field').toHaveCount(0)
        await expect(register.permanentlyClosedMessage, 'P9: the lock bar comes back').toBeVisible(AFTER_RELOCK_MESSAGE)
        await expect(register.openingBalanceControls, 'P9: the re-locked month has no edit control for the opening (R4)').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P9: it shows the old opening').toBe(other.opening)
        await expect.poll(() => storedState(other), 'P9: it is stored as closed and locked').toEqual(HARD)
        expect(await storedOpenings(seed), 'P9: no month\'s stored opening has changed').toEqual(before)

        // The field was closed, not only hidden by the lock
        await unlock(register)
        await expect(editControl(page), 'P9: unlocked again, the month has the field closed').toBeVisible()
        await expect(field(page), 'P9: unlocked again, the month shows no field with the old text').toHaveCount(0)
        expect(sent, 'P9: no request wrote an opening balance').toEqual([])
        expect(await storedOpenings(seed), 'P9: every stored opening is as it was at the end').toEqual(before)
    })

    test('P9: a slow Relock Register: the field is gone while the month is still being re-locked', async ({ page, seed }) => {
        await seedHere(seed)
        await seedEarlier(seed, 1, 'soft_closed')      // a hard-closed month has an archived month after it (SPEC §11)
        const other = await seedEarlier(seed, 2, 'hard_closed')
        const { register, before, sent } = await open(page, seed)
        await visit(page, register, other)
        await unlock(register)
        const held = await holdLocking(page)

        await typeOpening(page, TYPED)
        await register.relockButton.click()
        await held.asked()
        await expect(field(page), 'P9: the field is gone before the re-lock is answered').toHaveCount(0, WHILE_HELD)
        await expect(register.openingBalanceControls, 'P9: nor can the opening be edited meanwhile').toHaveCount(0, WHILE_HELD)
        await mustNotBeLockedYet(other)
        held.release()

        await expect(register.permanentlyClosedMessage, 'P9: then the month is re-locked').toBeVisible(AFTER_RELOCK_MESSAGE)
        await expect(register.openingBalanceControls, 'P9: the re-locked month has no edit control for the opening (R4)').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P9: it shows the old opening').toBe(other.opening)
        await expect.poll(() => storedState(other), 'P9: it is stored as closed and locked').toEqual(HARD)
        expect(sent, 'P9: no request wrote an opening balance').toEqual([])
        expect(await storedOpenings(seed), 'P9: every stored opening is as it was').toEqual(before)
    })

    test('P10: a refused re-lock leaves the field open with its text, and ✓ saves it', async ({ page, seed }) => {
        await seedHere(seed)
        await seedEarlier(seed, 1, 'soft_closed')      // a hard-closed month has an archived month after it (SPEC §11)
        const other = await seedEarlier(seed, 2, 'hard_closed')
        const { register, before } = await open(page, seed)
        await visit(page, register, other)
        await unlock(register)
        await register.updateTransactionStatus('Refund', 'Pending')     // an uncleared entry: SPEC §12 step 8 refuses the re-lock

        const editor = await typeOpening(page, TYPED)
        await register.relockButton.click()
        await expect(register.relockError, 'P10: the re-lock is refused').toBeVisible()
        await expect(editor, 'P10: the field is still open with its text').toHaveValue(TYPED)
        await expect(register.relockButton, 'P10: the month is still unlocked').toBeVisible()
        expect(await storedOpenings(seed), 'P10: nothing is saved yet').toEqual(before)

        await expect(button(page, '✓'), 'P10: the ✓ button is still there').toBeVisible()
        await button(page, '✓').click()
        await expect.poll(() => storedOpenings(seed), 'P10: ✓ saves the text, in this month only').toEqual({ ...before, [other.id]: 777 })
        await expect.poll(() => shownOpening(register), 'P10: the saved opening shows').toBe(777)
        expect((await storedState(other)).locked, 'P10: the month is stored as unlocked').toBe(false)
    })

    /* ---------- What must not change ---------- */

    test('P11: staying in the month, Enter and ✓ save, Escape and ✕ cancel', async ({ page, seed }) => {
        const here = await seedHere(seed)
        const other = await seedEarlier(seed, 1)
        const { register, before, sent } = await open(page, seed)

        await typeOpening(page, '1250.75')
        await page.keyboard.press('Enter')
        await expect.poll(() => storedOpenings(seed), 'P11: Enter saves').toEqual({ ...before, [here.id]: 1250.75 })
        await expect(field(page), 'P11: Enter closes the field').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P11: what Enter saved shows').toBe(1250.75)

        await typeOpening(page, '900')
        await button(page, '✓').click()
        await expect.poll(() => storedOpenings(seed), 'P11: ✓ saves').toEqual({ ...before, [here.id]: 900 })
        await expect(field(page), 'P11: ✓ closes the field').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P11: what ✓ saved shows').toBe(900)

        const saves = sent.length
        await (await typeOpening(page, TYPED)).press('Escape')
        await expect(field(page), 'P11: Escape closes the field').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P11: after Escape the old opening shows').toBe(900)
        await typeOpening(page, TYPED)
        await button(page, '✕').click()
        await expect(field(page), 'P11: ✕ closes the field').toHaveCount(0)
        await expect.poll(() => shownOpening(register), 'P11: after ✕ the old opening shows').toBe(900)
        expect(sent.slice(saves), 'P11: Escape and ✕ send nothing').toEqual([])
        expect(await storedOpenings(seed), 'P11: Escape and ✕ save nothing').toEqual({ ...before, [here.id]: 900 })

        // Saved, then gone at once: the save still belongs to the month it was made in
        await typeOpening(page, '812.50')
        await page.keyboard.press('Enter')
        await visit(page, register, other)
        await expect.poll(() => storedOpenings(seed), 'P11: a save just before leaving goes to its own month').toEqual({ ...before, [here.id]: 812.5 })
        await expect.poll(() => shownOpening(register), 'P11: the month gone to shows its own opening').toBe(other.opening)
        await visit(page, register, here)
        await expect.poll(() => shownOpening(register), 'P11: back in the month, the saved opening shows').toBe(812.5)
    })

    test('P12: a month still opens where #146 puts it, with the field open on leaving', async ({ page, seed }) => {
        // The seed fixture's now, or the last moment of its month if that has just ended
        const real = new Date()
        const now = real.getMonth() + 1 === seed.month ? real : new Date(seed.year, seed.month, 0, 23, 59)
        await page.clock.setFixedTime(now)
        const today = now.getDate()
        const lastDay = new Date(seed.year, seed.month, 0).getDate()

        // A long month: 45 entries up to today, then 15 for tomorrow (none on the month's last day)
        const LATEST = 45
        const long: Entry[] = Array.from({ length: today < lastDay ? 60 : LATEST }, (_, i) => ({
            description: `Entry ${String(i + 1).padStart(3, '0')}`, debit: 1, day: i + 1 < LATEST ? 1 : i + 1 === LATEST ? today : today + 1,
        }))
        const here = await seedHere(seed, long)
        const short = await seedEarlier(seed, 1, undefined, [
            { description: 'Short 1', credit: 200, day: 3 }, { description: 'Short 2', credit: 100, day: 4 }, { description: 'Short 3', credit: 100, day: 5 },
        ])
        const { register } = await open(page, seed)
        await register.entryRows.nth(long.length - 1).waitFor()
        const first = await settled(page, register)
        if (first.scrollTop === 0 || where(first, LATEST) !== 'in view') throw new Error(`Precondition failed: the long month should open scrolled to row ${LATEST}, which is ${where(first, LATEST)}`)

        const goShort = async () => {
            await visit(page, register, short)
            await register.row('Short 3').locator.waitFor()
            return settled(page, register)
        }
        const goLong = async () => {
            await visit(page, register, here)
            await register.row(`Entry ${String(LATEST).padStart(3, '0')}`).locator.waitFor()
            return settled(page, register)
        }

        for (const visitNumber of ['first', 'second']) {
            await typeOpening(page, TYPED)
            const atShort = await goShort()
            expect(atShort.scrollTop, `P12: the short month opens at the top (${visitNumber} time)`).toBe(0)
            expect(where(atShort, 1), `P12: with its row 1 in view (${visitNumber} time)`).toBe('in view')

            await typeOpening(page, TYPED)
            const atLong = await goLong()
            expect(where(atLong, LATEST), `P12: the long month opens with its latest entry up to today in view (${visitNumber} time)`).toBe('in view')
            expect(Math.abs(atLong.scrollTop - first.scrollTop), `P12: the long month opens at the same place as on load (${visitNumber} time)`).toBeLessThanOrEqual(2)
        }
    })

    test('P13: a sort still clears when the month changes, and leaves the field alone while you stay', async ({ page, seed }) => {
        const here = await seedHere(seed, [{ description: 'Cherry', debit: 30 }, { description: 'Apple', debit: 20 }, { description: 'Banana', debit: 10 }])
        const other = await seedEarlier(seed, 1, undefined, [{ description: 'Zinc', credit: 300 }, { description: 'Mango', credit: 100 }])
        const REGISTER_ORDER = [/Cherry/, /Apple/, /Banana/]
        const SORTED = [/Apple/, /Banana/, /Cherry/]
        const { register, before } = await open(page, seed)
        await visit(page, register, other)
        await visit(page, register, here)
        await expect(register.entryRows).toHaveText(REGISTER_ORDER)     // setup

        const editor = await typeOpening(page, TYPED)
        await sortHeader(register).click()
        await expect(register.entryRows, 'P13: the header sorts with the field open').toHaveText(SORTED)
        await expect(editor, 'P13: sorting leaves the field open with its text').toHaveValue(TYPED)
        await expect(button(page, '✓'), 'P13: and its ✓ button too').toBeVisible()
        await closeField(page)
        expect(await storedOpenings(seed), 'P13: sorting saved nothing').toEqual(before)

        await typeOpening(page, '850')
        await page.keyboard.press('Enter')
        const after = { ...before, [here.id]: 850 }
        await expect.poll(() => storedOpenings(seed), 'P13: with a sort on, the field opens and saves').toEqual(after)
        await expect.poll(() => shownOpening(register), 'P13: the saved opening shows').toBe(850)
        await expect(register.entryRows, 'P13: the sort is still on after the save').toHaveText(SORTED)

        await typeOpening(page, TYPED)
        await visit(page, register, other)
        await expect(field(page), 'P13: leaving with a sort on closes the field too').toHaveCount(0)
        await expect(register.entryRows, 'P13: the other month is in register order').toHaveText([/Zinc/, /Mango/])
        await expect(sortedHeaders(register), 'P13: no header is sorted in the other month').toHaveCount(0)
        await expect(clearSort(page), 'P13: the other month has no sort to clear').toHaveCount(0)
        await visit(page, register, here)
        await expect(register.entryRows, 'P13: back in the first month the rows are in register order').toHaveText(REGISTER_ORDER)
        await expect(sortedHeaders(register), 'P13: back in the first month no header is sorted').toHaveCount(0)
        await expect(field(page), 'P13: back in the first month the field is closed').toHaveCount(0)
        expect(await storedOpenings(seed), 'P13: only the saved opening has changed').toEqual(after)
    })
})
