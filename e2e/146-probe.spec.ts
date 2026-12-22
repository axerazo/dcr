import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/register'
import type { SeededAccount, SeedTransactionInput } from './fixtures/seed'
import { supabaseAdmin } from './fixtures/supabase-admin'
import { RegisterPage } from './pages/RegisterPage'

// Throwaway proof for #146. Oracle: the product owner's rules on where a month opens (#146, after #61), then SPEC §11
// and §16. Written without reading the register's source.

test.use({
    viewport: { width: 1440, height: 900 },
    launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
    actionTimeout: 15_000,
})
test.describe.configure({ timeout: 120_000 })

/* ---------- Time ----------
 * "Today" is the 15th, 10:00, of the month before the real one. So there are always past and future days in the month
 * shown, whatever the real day is. It is always earlier than the real time, never later: a later one would make the
 * seeded sign-in look expired. The seed fixture's own register (the real month) is then the month after today's, so
 * it is deleted, and each test creates the months it needs. */
const PAST = 5
const TODAY = 15
const TOMORROW = 16
const FUTURE = 25

type Month = { year: number; month: number; date: Date }

// 0 is the month that holds "today", -1 the one before it, 1 the one after it
function monthAt(seed: SeededAccount, offset: number): Month {
    const date = new Date(seed.year, seed.month - 2 + offset, 1)
    return { year: date.getFullYear(), month: date.getMonth() + 1, date }
}

const iso = (m: Month, day: number) => `${m.year}-${String(m.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`

async function start(page: Page, seed: SeededAccount): Promise<RegisterPage> {
    const { error } = await supabaseAdmin.from('registers').delete().eq('id', seed.registerId)
    if (error) throw new Error(`Could not delete the seeded register: ${error.message}`)
    const { year, month } = monthAt(seed, 0)
    await page.clock.setFixedTime(new Date(year, month - 1, TODAY, 10))
    return new RegisterPage(page)       // the page isn't loaded yet; each test does that once its data is there
}

/* ---------- Data ---------- */
const OPENING = 1000

type Block = { count: number; day: number; status?: SeedTransactionInput['status']; schedDay?: number }

const label = (n: number, prefix = 'Entry') => `${prefix} ${String(n).padStart(3, '0')}`

// Blocks go in date order, so entry n is row n on screen. Each entry is a debit of 1.
function entries(m: Month, blocks: Block[], prefix = 'Entry'): SeedTransactionInput[] {
    return blocks
        .flatMap(({ count, ...block }) => Array.from({ length: count }, () => block))
        .map(({ day, schedDay, status }, i) => ({
            date: iso(m, day),
            description: label(i + 1, prefix),
            debit: 1,
            status: status ?? 'recorded',
            scheduledDate: schedDay === undefined ? undefined : iso(m, schedDay),
        }))
}

type MonthOptions = { opening?: number; closed?: 'soft_closed' | 'hard_closed'; prefix?: string }

async function seedMonth(seed: SeededAccount, m: Month, blocks: Block[], options: MonthOptions = {}): Promise<string> {
    const registerId = await seed.createRegister({
        month: m.month,
        year: m.year,
        openingBalance: options.opening ?? OPENING,
        monthStatus: options.closed ?? 'open',
        isLocked: options.closed !== undefined,
    })
    await seed.insertTransactions(entries(m, blocks, options.prefix), { registerId })
    return registerId
}

/* ---------- What is on screen ----------
 * All in pixels from the top of the register's scroll area. A row's place in the content is its top + scrollTop. */
type Row = { text: string; top: number; bottom: number }
type View = { scrollTop: number; scrollHeight: number; clientHeight: number; headerBottom: number; rows: Row[] }

const look = (register: RegisterPage): Promise<View> => register.registerScroll.evaluate((el) => {
    const zero = el.getBoundingClientRect().top + el.clientTop
    // The sticky part can be the thead or its cells, so take the lowest edge of them all
    const header = Array.from(el.querySelectorAll('thead, thead th, thead td')).map((h) => h.getBoundingClientRect().bottom - zero)
    return {
        scrollTop: Math.round(el.scrollTop),
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,      // without the horizontal scrollbar
        headerBottom: Math.max(0, ...header),
        rows: Array.from(el.querySelectorAll('tbody tr')).map((tr) => {
            const { top, bottom } = tr.getBoundingClientRect()
            return { text: tr.textContent ?? '', top: top - zero, bottom: bottom - zero }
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

// Waits for the month's entries, then for the page to settle. Says nothing about where the month opened.
async function shown(page: Page, register: RegisterPage, count: number, prefix?: string): Promise<View> {
    await register.entryRows.nth(count - 1).filter({ hasText: label(count, prefix) }).waitFor()
    const view = await settled(page, register)
    const wrong = Array.from({ length: count }, (_, i) => i).filter((i) => !view.rows[i]?.text.includes(label(i + 1, prefix)))
    if (wrong.length > 0) {
        throw new Error(`Precondition failed: row ${wrong[0] + 1} isn't "${label(wrong[0] + 1, prefix)}" but "${view.rows[wrong[0]]?.text}"`)
    }
    return view
}

async function open(page: Page, register: RegisterPage, count: number): Promise<View> {
    await page.goto('/')
    return shown(page, register, count)
}

async function goTo(page: Page, register: RegisterPage, m: Month, count: number, prefix?: string): Promise<View> {
    await register.goToMonth(m.date)
    return shown(page, register, count, prefix)
}

const px = (n: number) => `${Math.round(n * 10) / 10}px`

// Where row n (1-based) is, in words, so a failed check says how far off it was. 1px for rounding.
function where(view: View, n: number): string {
    const row = view.rows[n - 1]
    if (!row) return `there is no row ${n}`
    if (row.top < view.headerBottom - 1) return `top is ${px(view.headerBottom - row.top)} above the header's bottom (scrollTop ${view.scrollTop})`
    if (row.bottom > view.clientHeight + 1) return `bottom is ${px(row.bottom - view.clientHeight)} below what is visible (scrollTop ${view.scrollTop})`
    return 'in view'
}

// The middle of the visible area, with or without the part under the sticky header, give or take one row
function place(view: View, n: number): string {
    const { top, bottom } = view.rows[n - 1]
    const middle = (top + bottom) / 2
    const from = view.clientHeight / 2 - (bottom - top)
    const to = (view.headerBottom + view.clientHeight) / 2 + (bottom - top)
    return middle >= from && middle <= to ? 'middle' : `its middle is at ${px(middle)}, not between ${px(from)} and ${px(to)}`
}

// Where row n ends with the register at the top, wherever it is scrolled to now
const endOf = (view: View, n: number) => view.rows[n - 1].bottom + view.scrollTop
const fits = (view: View, n: number) => endOf(view, n) <= view.clientHeight + 0.5

function mustFit(view: View, n: number): void {
    if (!fits(view, n)) throw new Error(`Precondition failed: row ${n} should fit at the top, but ends at ${px(endOf(view, n))} of ${view.clientHeight}px`)
}
function mustNotFit(view: View, n: number): void {
    if (endOf(view, n) <= view.clientHeight + 1) throw new Error(`Precondition failed: row ${n} should not fit at the top, but ends at ${px(endOf(view, n))} of ${view.clientHeight}px`)
}

const MANY = 60

// The month with exactly as many entries as fit fully with the register at the top. Measured in the app: it is loaded
// with too many entries, and the ones past the last that fits are deleted. The page still shows them until it's loaded
// again. The first entry is Pending and the rest Cleared, so the month stays open and no close prompt shows.
async function seedFullScreen(
    page: Page, register: RegisterPage, seed: SeededAccount, m: Month, opening = OPENING,
): Promise<{ id: string; n: number; spare: number }> {
    const id = await seedMonth(seed, m, [{ count: 1, day: PAST, status: 'pending' }, { count: MANY - 1, day: PAST, status: 'cleared' }], { opening })
    const view = await open(page, register, MANY)
    const n = Array.from({ length: MANY }, (_, i) => i + 1).filter((row) => fits(view, row)).length
    if (n < 3 || n >= MANY) throw new Error(`Precondition failed: ${n} of ${MANY} entries fit on the screen`)
    mustNotFit(view, n + 1)
    const { error } = await supabaseAdmin.from('transactions').delete().eq('register_id', id).gt('row_order', n)
    if (error) throw new Error(`Could not delete the entries past row ${n}: ${error.message}`)
    return { id, n, spare: view.clientHeight - endOf(view, n) }
}

/* ---------- The next month's register, answered late ---------- */
type Held = { release: () => Promise<void> }

// Holds every request for that register until release(), and for at least 1.5 s
async function holdRegister(page: Page, m: Month): Promise<Held> {
    const others: string[] = []
    let heldAt: number | undefined
    let letGo: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { letGo = resolve })

    await page.route((url) => url.pathname.endsWith('/rest/v1/registers'), async (route) => {
        const { searchParams } = new URL(route.request().url())
        const wanted = searchParams.get('month') === `eq.${m.month}` && searchParams.get('year') === `eq.${m.year}`
        if (route.request().method() !== 'GET' || !wanted) {
            others.push(`${route.request().method()} ?${searchParams}`)
            await route.continue()
            return
        }
        heldAt ??= Date.now()
        await gate
        await route.continue().catch(() => undefined)       // the app may have dropped the request meanwhile
    })

    return {
        release: async () => {
            for (let waited = 0; heldAt === undefined && waited < 10_000; waited += 100) await page.waitForTimeout(100)
            if (heldAt === undefined) {
                throw new Error(`Precondition failed: nothing asked /rest/v1/registers for month=eq.${m.month} and year=eq.${m.year}. Seen:\n${others.join('\n')}`)
            }
            await page.waitForTimeout(Math.max(0, heldAt + 1_500 - Date.now()))
            letGo()
        },
    }
}

// SPEC §11: the next month's opening was typed by hand and differs from this month's closing
const mismatchPrompt = (page: Page) => page.getByRole('button', { name: /^Keep .+ opening balance/ }).first()
// CUJ-04: the next month's opening follows this month's closing
const autoCarryLine = (page: Page) => page.getByText(/opening balance auto-carries .* closing balance/).first()

const seedNextMonth = (seed: SeededAccount, openingBalance: number, isManualOpening: boolean) => {
    const { month, year } = monthAt(seed, 1)
    return seed.createRegister({ month, year, openingBalance, isManualOpening })
}

async function mustBeAbsent(notice: Locator): Promise<void> {
    if (await notice.count() > 0) throw new Error('Precondition failed: the notice was there before the next month was loaded')
}

// Lets the next month load and waits for the notice. The notice must take the room that row n had at the top.
async function letNoticeCome(page: Page, register: RegisterPage, held: Held, notice: Locator, before: View, n: number): Promise<View> {
    await mustBeAbsent(notice)
    mustFit(before, n)
    await held.release()
    await notice.waitFor()
    const after = await settled(page, register)
    if (after.clientHeight >= before.clientHeight) {
        throw new Error(`Precondition failed: the notice took no room (${before.clientHeight}px before, ${after.clientHeight}px after)`)
    }
    mustNotFit(after, n)
    return after
}

/* ---------- What the user does ---------- */
async function wheel(page: Page, register: RegisterPage, dy: number): Promise<View> {
    const box = await register.registerScroll.boundingBox()
    if (!box) throw new Error('Could not measure the register')
    const before = await look(register)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, dy)
    for (let waited = 0; (await look(register)).scrollTop === before.scrollTop; waited += 100) {
        if (waited >= 5_000) throw new Error(`Precondition failed: the mouse wheel (${dy}px) didn't scroll the register from ${before.scrollTop}`)
        await page.waitForTimeout(100)
    }
    return settled(page, register)
}

const editorIn = (cell: Locator) =>
    cell.getByRole('textbox').or(cell.getByRole('combobox')).or(cell.getByRole('spinbutton'))

// Plain text above the register: a click on it leaves the grid and puts the focus nowhere else
const clickOutside = (page: Page) => page.getByText('Actual Balance', { exact: true }).click()

async function editNotes(page: Page, register: RegisterPage, description: string, text: string): Promise<View> {
    const notes = register.cell(description, 'notes')
    await notes.click()
    await editorIn(notes).waitFor()
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
    await clickOutside(page)
    await register.cellEditors.waitFor({ state: 'detached' })
    await notes.filter({ hasText: text }).waitFor()
    await register.row(description).locator.and(page.locator('[data-tx-id]:not([aria-busy])')).waitFor()
    return settled(page, register)
}

async function changeStatus(page: Page, register: RegisterPage, description: string, to: 'Cleared' | 'Pending'): Promise<View> {
    await register.updateTransactionStatus(description, to)
    return settled(page, register)
}

// Dated today: SPEC §11 starts a new row with today's date. Not RegisterPage.addTransaction, whose last Tab moves the
// focus out of the grid, maybe to something the browser then scrolls to.
async function addEntry(page: Page, register: RegisterPage, description: string): Promise<View> {
    const debit = register.firstBlankCell('debit')
    const descriptionCell = register.firstBlankCell('description')
    await descriptionCell.click()
    await editorIn(descriptionCell).waitFor()
    await page.keyboard.type(description)
    await debit.click()
    await editorIn(debit).waitFor()
    await page.keyboard.type('5')
    await page.keyboard.press('Enter')      // Enter on a new row stores it
    const row = register.entryRows.filter({ hasText: description }).and(page.locator(':not([aria-busy])'))
    await row.waitFor()
    await clickOutside(page)
    await register.cellEditors.waitFor({ state: 'detached' })
    await row.waitFor()
    return settled(page, register)
}

// The entry nearest to the middle of the screen: a click there needs no scrolling
function middleEntry(view: View, count: number): number {
    const middle = (view.headerBottom + view.clientHeight) / 2
    const off = (n: number) => Math.abs((view.rows[n - 1].top + view.rows[n - 1].bottom) / 2 - middle)
    const nearest = Array.from({ length: count }, (_, i) => i + 1).reduce((a, b) => (off(b) < off(a) ? b : a))
    if (where(view, nearest) !== 'in view') throw new Error(`Precondition failed: no entry is in view (${where(view, nearest)})`)
    return nearest
}

const rowHeight = (view: View) => view.rows[0].bottom - view.rows[0].top

test.describe('#146 probe: where a month opens', () => {
    /* ---------- A and B: top when the latest entry fits, scrolled to it when it doesn't ---------- */

    test('P1: the reported case, 7 entries: opens at the top with row 1 in view', async ({ page, seed }) => {
        const register = await start(page, seed)
        await seedMonth(seed, monthAt(seed, 0), [{ count: 6, day: PAST }, { count: 1, day: TODAY }])
        const view = await open(page, register, 7)
        mustFit(view, 7)
        expect(view.scrollTop).toBe(0)  // P1: opens at the top
        expect(where(view, 1)).toBe('in view')  // P1: row 1 isn't under the header
        expect(where(view, 7)).toBe('in view')  // P1: the latest entry is on screen too
    })

    test('P2: both sides of the limit: the last row that fits opens at the top, one more entry scrolls', async ({ page, seed }) => {
        const register = await start(page, seed)
        const month = monthAt(seed, 0)
        const { id, n } = await seedFullScreen(page, register, seed, month)

        const full = await open(page, register, n)
        mustFit(full, n)
        expect(full.scrollTop).toBe(0)  // P2: the latest entry just fits: opens at the top
        expect(where(full, 1)).toBe('in view')  // P2: with row 1 in view
        expect(where(full, n)).toBe('in view')  // P2: and the latest entry

        await seed.insertTransactions([{ date: iso(month, PAST), description: label(n + 1), debit: 1, status: 'cleared', rowOrder: n + 1 }], { registerId: id })
        const over = await open(page, register, n + 1)
        mustNotFit(over, n + 1)
        expect(over.scrollTop).toBeGreaterThan(0)  // P2: one entry more doesn't fit: opens scrolled down
        expect(where(over, n + 1)).toBe('in view')  // P2: with that entry fully in view
    })

    test('P3: the latest entry is a void one near the top and many later ones are in the future: opens at the top', async ({ page, seed }) => {
        const register = await start(page, seed)
        await seedMonth(seed, monthAt(seed, 0), [{ count: 3, day: PAST }, { count: 1, day: TODAY - 1, status: 'void' }, { count: 60, day: FUTURE }])
        const view = await open(page, register, 64)
        mustFit(view, 4)
        mustNotFit(view, 64)
        expect(view.scrollTop).toBe(0)  // P3: future entries don't count: opens at the top
        expect(where(view, 1)).toBe('in view')  // P3: with row 1 in view
        expect(where(view, 4)).toBe('in view')  // P3: and the void latest entry
    })

    test('P4: the latest entry, dated today, is far down with future ones below it: opens with it in the middle', async ({ page, seed }) => {
        const register = await start(page, seed)
        await seedMonth(seed, monthAt(seed, 0), [{ count: 39, day: PAST }, { count: 1, day: TODAY }, { count: 40, day: TOMORROW }])
        const view = await open(page, register, 80)
        mustNotFit(view, 40)
        expect(view.scrollTop).toBeGreaterThan(0)  // P4: opens scrolled down
        expect(where(view, 40)).toBe('in view')  // P4: with today's entry fully in view
        expect(place(view, 40)).toBe('middle')  // P4: in the middle of the visible area
    })

    test('P5: void entries count: the latest entry is a void one far down', async ({ page, seed }) => {
        const register = await start(page, seed)
        // Rows 4 to 60 are void, so an app that skipped void entries would take row 3 and open at the top
        await seedMonth(seed, monthAt(seed, 0), [{ count: 3, day: PAST }, { count: 57, day: TODAY - 1, status: 'void' }, { count: 40, day: FUTURE, status: 'cleared' }])
        const view = await open(page, register, 100)
        mustNotFit(view, 60)
        expect(view.scrollTop).toBeGreaterThan(0)  // P5: opens scrolled down
        expect(where(view, 60)).toBe('in view')  // P5: with the void latest entry fully in view
    })

    test('P6: the Date counts, not the Sched. Date: future entries with a past Sched. Date', async ({ page, seed }) => {
        const register = await start(page, seed)
        // By Sched. Date the latest would be row 63, far down
        await seedMonth(seed, monthAt(seed, 0), [{ count: 3, day: PAST, schedDay: FUTURE }, { count: 60, day: FUTURE, schedDay: PAST }])
        const view = await open(page, register, 63)
        mustFit(view, 3)
        mustNotFit(view, 63)
        expect(view.scrollTop).toBe(0)  // P6: row 3 is the latest by Date: opens at the top
        expect(where(view, 1)).toBe('in view')  // P6: with row 1 in view
    })

    test('P7: the Date counts, not the Sched. Date: past entries with a future Sched. Date', async ({ page, seed }) => {
        const register = await start(page, seed)
        // By Sched. Date the latest would be row 3, and the month would open at the top
        await seedMonth(seed, monthAt(seed, 0), [{ count: 3, day: PAST, schedDay: PAST }, { count: 57, day: TODAY - 1, schedDay: FUTURE, status: 'scheduled' }])
        const view = await open(page, register, 60)
        mustNotFit(view, 60)
        expect(view.scrollTop).toBeGreaterThan(0)  // P7: row 60 is the latest by Date: opens scrolled down
        expect(where(view, 60)).toBe('in view')  // P7: with it fully in view
    })

    /* ---------- C: nothing dated on or before today ---------- */

    test('P8: only future entries: opens at the top', async ({ page, seed }) => {
        const register = await start(page, seed)
        await seedMonth(seed, monthAt(seed, 0), [{ count: 60, day: TOMORROW }])
        const view = await open(page, register, 60)
        mustNotFit(view, 60)
        expect(view.scrollTop).toBe(0)  // P8: opens at the top
        expect(where(view, 1)).toBe('in view')  // P8: with row 1 in view
    })

    test('P9: no entries: opens at the top', async ({ page, seed }) => {
        const register = await start(page, seed)
        await seedMonth(seed, monthAt(seed, 0), [])
        await page.goto('/')
        await register.blankRows.first().waitFor()
        const view = await settled(page, register)
        mustNotFit(view, view.rows.length)
        expect(view.scrollTop).toBe(0)  // P9: opens at the top
        expect(where(view, 1)).toBe('in view')  // P9: with the first blank row in view
    })

    /* ---------- D: set only when the month is first shown ---------- */

    test('P10: a short month: an edit, a status change and a new entry do not move the view', async ({ page, seed }) => {
        const register = await start(page, seed)
        await seedMonth(seed, monthAt(seed, 0), [{ count: 7, day: PAST }])
        mustFit(await open(page, register, 7), 7)

        const edited = await editNotes(page, register, label(6), 'Paid online')
        expect(edited.scrollTop).toBe(0)  // P10: still at the top after an edit
        const changed = await changeStatus(page, register, label(5), 'Pending')
        expect(changed.scrollTop).toBe(0)  // P10: still at the top after a status change
        const added = await addEntry(page, register, 'Zebra food')
        expect(added.scrollTop).toBe(0)  // P10: still at the top after a new entry
        expect(where(added, 1)).toBe('in view')  // P10: with row 1 in view

        const scrolled = await wheel(page, register, 2 * rowHeight(added))
        const editedAgain = await editNotes(page, register, label(7), 'Paid by card')
        expect(editedAgain.scrollTop).toBe(scrolled.scrollTop)  // P10: scrolled down a little: an edit doesn't bring it back up
        const changedAgain = await changeStatus(page, register, label(7), 'Pending')
        expect(changedAgain.scrollTop).toBe(scrolled.scrollTop)  // P10: nor does a status change
        const addedAgain = await addEntry(page, register, 'Yellow paint')
        expect(addedAgain.scrollTop).toBe(scrolled.scrollTop)  // P10: nor does a new entry
    })

    test('P11: a long month, after scrolling away: an edit, a status change and a new entry do not move the view', async ({ page, seed }) => {
        const register = await start(page, seed)
        await seedMonth(seed, monthAt(seed, 0), [{ count: MANY, day: PAST }])
        const opened = await open(page, register, MANY)
        mustNotFit(opened, MANY)

        // Near the top, far from where the month opened
        if (opened.scrollTop > 0) await wheel(page, register, -10_000)
        const away = await wheel(page, register, 150)
        const middle = label(middleEntry(away, MANY))
        const edited = await editNotes(page, register, middle, 'Paid online')
        expect(edited.scrollTop).toBe(away.scrollTop)  // P11: an edit doesn't move the view
        const changed = await changeStatus(page, register, middle, 'Pending')
        expect(changed.scrollTop).toBe(away.scrollTop)  // P11: a status change doesn't move the view

        // The first blank row low on the screen: about 5 rows from where the month would put a new latest entry
        const blankLow = await wheel(page, register, changed.rows[MANY].bottom - (changed.clientHeight - 2 * rowHeight(changed)))
        if (where(blankLow, MANY + 1) !== 'in view') throw new Error(`Precondition failed: the first blank row's ${where(blankLow, MANY + 1)}`)
        if (place(blankLow, MANY + 1) === 'middle') throw new Error('Precondition failed: the first blank row is in the middle, where the month would open')
        const added = await addEntry(page, register, 'Zebra food')
        expect(added.scrollTop).toBe(blankLow.scrollTop)  // P11: a new latest entry doesn't move the view
    })

    test('P12: a status change that brings the close prompt does not move the view', async ({ page, seed }) => {
        const register = await start(page, seed)
        const { n } = await seedFullScreen(page, register, seed, monthAt(seed, 0))
        const opened = await open(page, register, n)
        mustFit(opened, n)

        await register.updateTransactionStatus(label(1), 'Cleared')     // the last uncleared entry
        await register.readyToCloseQuestion.waitFor()
        const prompted = await settled(page, register)
        mustNotFit(prompted, n)     // the prompt took the room
        expect(prompted.scrollTop).toBe(0)  // P12: still at the top
        expect(where(prompted, 1)).toBe('in view')  // P12: with row 1 in view
    })

    /* ---------- E: locked months ---------- */

    test('P13: short locked months, hard and soft closed: open at the top', async ({ page, seed }) => {
        const register = await start(page, seed)
        const [hard, soft] = [monthAt(seed, -2), monthAt(seed, -1)]
        await seedMonth(seed, hard, [{ count: 7, day: PAST, status: 'cleared' }], { closed: 'hard_closed', prefix: 'Oldest' })
        await seedMonth(seed, soft, [{ count: 7, day: PAST, status: 'cleared' }], { closed: 'soft_closed', prefix: 'Older', opening: OPENING - 7 })
        await seedMonth(seed, monthAt(seed, 0), [{ count: 7, day: PAST }], { opening: OPENING - 14 })
        await open(page, register, 7)

        const hardView = await goTo(page, register, hard, 7, 'Oldest')
        await register.permanentlyClosedMessage.waitFor()
        mustFit(hardView, 7)
        expect(hardView.scrollTop).toBe(0)  // P13: the hard-closed month opens at the top
        expect(where(hardView, 1)).toBe('in view')  // P13: with row 1 in view

        const softView = await goTo(page, register, soft, 7, 'Older')
        await register.archiveBanner.waitFor()
        mustFit(softView, 7)
        expect(softView.scrollTop).toBe(0)  // P13: the soft-closed month opens at the top
        expect(where(softView, 1)).toBe('in view')  // P13: with row 1 in view
    })

    test('P14: long locked months, hard and soft closed: open with the last entry in view', async ({ page, seed }) => {
        const register = await start(page, seed)
        const [hard, soft] = [monthAt(seed, -2), monthAt(seed, -1)]
        await seedMonth(seed, hard, [{ count: MANY, day: PAST, status: 'cleared' }], { closed: 'hard_closed', prefix: 'Oldest' })
        await seedMonth(seed, soft, [{ count: MANY, day: FUTURE, status: 'cleared' }], { closed: 'soft_closed', prefix: 'Older', opening: OPENING - MANY })
        await seedMonth(seed, monthAt(seed, 0), [{ count: 7, day: PAST }], { opening: OPENING - 2 * MANY })
        await open(page, register, 7)

        const hardView = await goTo(page, register, hard, MANY, 'Oldest')
        await register.permanentlyClosedMessage.waitFor()
        mustNotFit(hardView, MANY)
        expect(hardView.scrollTop).toBeGreaterThan(0)  // P14: the hard-closed month opens scrolled down
        expect(where(hardView, MANY)).toBe('in view')  // P14: with its last entry fully in view

        const softView = await goTo(page, register, soft, MANY, 'Older')
        await register.archiveBanner.waitFor()
        mustNotFit(softView, MANY)
        expect(softView.scrollTop).toBeGreaterThan(0)  // P14: the soft-closed month opens scrolled down
        expect(where(softView, MANY)).toBe('in view')  // P14: with its last entry fully in view
    })

    test('P15: this month, locked, with its latest entry near the top and future ones below: opens at the top', async ({ page, seed }) => {
        const register = await start(page, seed)
        await seedMonth(seed, monthAt(seed, 0), [{ count: 3, day: PAST, status: 'cleared' }, { count: 60, day: FUTURE, status: 'cleared' }], { closed: 'soft_closed' })
        const view = await open(page, register, 63)
        await register.archiveBanner.waitFor()
        mustFit(view, 3)
        mustNotFit(view, 63)
        expect(view.scrollTop).toBe(0)  // P15: opens at the top
        expect(where(view, 1)).toBe('in view')  // P15: with row 1 in view
    })

    test('P16: this month, locked, with its latest entry far down and future ones below: opens with it in the middle', async ({ page, seed }) => {
        const register = await start(page, seed)
        await seedMonth(seed, monthAt(seed, 0), [{ count: 40, day: PAST, status: 'cleared' }, { count: 40, day: FUTURE, status: 'cleared' }], { closed: 'soft_closed' })
        const view = await open(page, register, 80)
        await register.archiveBanner.waitFor()
        mustNotFit(view, 40)
        expect(view.scrollTop).toBeGreaterThan(0)  // P16: opens scrolled down
        expect(where(view, 40)).toBe('in view')  // P16: with the latest entry fully in view
        expect(place(view, 40)).toBe('middle')  // P16: in the middle of the visible area
    })

    /* ---------- F: going to another month and back ---------- */

    test('P17: a long month, a short one, and back', async ({ page, seed }) => {
        const register = await start(page, seed)
        const [older, current] = [monthAt(seed, -1), monthAt(seed, 0)]
        await seedMonth(seed, older, [{ count: 7, day: PAST }], { prefix: 'Older' })
        await seedMonth(seed, current, [{ count: MANY, day: PAST }], { opening: OPENING - 7 })
        const first = await open(page, register, MANY)
        mustNotFit(first, MANY)
        expect(where(first, MANY)).toBe('in view')  // P17: the long month opens at its latest entry

        const short = await goTo(page, register, older, 7, 'Older')
        mustFit(short, 7)
        expect(short.scrollTop).toBe(0)  // P17: the short month opens at the top, whatever the long one was scrolled to
        expect(where(short, 1)).toBe('in view')  // P17: with row 1 in view

        const back = await goTo(page, register, current, MANY)
        expect(back.scrollTop).toBeGreaterThan(0)  // P17: back in the long month, it's scrolled down again
        expect(where(back, MANY)).toBe('in view')  // P17: with its latest entry in view

        await wheel(page, register, -10_000)        // the user leaves the long month at its top
        const shortAgain = await goTo(page, register, older, 7, 'Older')
        expect(shortAgain.scrollTop).toBe(0)  // P17: the short month is at the top again
        const backAgain = await goTo(page, register, current, MANY)
        expect(where(backAgain, MANY)).toBe('in view')  // P17: the long month is placed by the rule, not left where it was
    })

    test('P18: a short month, a long one, and back', async ({ page, seed }) => {
        const register = await start(page, seed)
        const [older, current] = [monthAt(seed, -1), monthAt(seed, 0)]
        await seedMonth(seed, older, [{ count: MANY, day: PAST }], { prefix: 'Older' })
        await seedMonth(seed, current, [{ count: 7, day: PAST }], { opening: OPENING - MANY })
        const first = await open(page, register, 7)
        mustFit(first, 7)
        expect(first.scrollTop).toBe(0)  // P18: the short month opens at the top

        const long = await goTo(page, register, older, MANY, 'Older')
        mustNotFit(long, MANY)
        expect(long.scrollTop).toBeGreaterThan(0)  // P18: the long month opens scrolled down
        expect(where(long, MANY)).toBe('in view')  // P18: with its latest entry in view

        const back = await goTo(page, register, current, 7)
        expect(back.scrollTop).toBe(0)  // P18: back in the short month, it's at the top
        expect(where(back, 1)).toBe('in view')  // P18: with row 1 in view

        await wheel(page, register, 1_500)      // blank rows leave room to scroll
        await goTo(page, register, older, MANY, 'Older')
        const backAgain = await goTo(page, register, current, 7)
        expect(backAgain.scrollTop).toBe(0)  // P18: placed by the rule again, not left where it was
    })

    /* ---------- G: a notice above the register that arrives late ---------- */

    test('P19: the auto-carry line comes late and takes the latest entry\'s room: the entry is still in view', async ({ page, seed }) => {
        const register = await start(page, seed)
        const { n, spare } = await seedFullScreen(page, register, seed, monthAt(seed, 0))
        // One line may be lower than the room left under the last row, so take that room away first (less than one row)
        await page.setViewportSize({ width: 1440, height: 900 - Math.max(0, Math.floor(spare) - 2) })
        await seedNextMonth(seed, OPENING - n, false)
        const held = await holdRegister(page, monthAt(seed, 1))

        const before = await open(page, register, n)
        const after = await letNoticeCome(page, register, held, autoCarryLine(page), before, n)
        expect(where(after, n)).toBe('in view')  // P19: the latest entry is still fully in view after the line
    })

    test('P20: the opening-balance prompt comes late and takes the latest entry\'s room: the entry is still in view', async ({ page, seed }) => {
        const register = await start(page, seed)
        const { n } = await seedFullScreen(page, register, seed, monthAt(seed, 0))
        await seedNextMonth(seed, 5000, true)
        const held = await holdRegister(page, monthAt(seed, 1))

        const before = await open(page, register, n)
        const after = await letNoticeCome(page, register, held, mismatchPrompt(page), before, n)
        expect(where(after, n)).toBe('in view')  // P20: the latest entry is still fully in view after the prompt
    })

    test('P21: the same after clicking in the month, going to another one and coming back', async ({ page, seed }) => {
        const register = await start(page, seed)
        const [older, current] = [monthAt(seed, -1), monthAt(seed, 0)]
        await seedMonth(seed, older, [{ count: 3, day: PAST }], { prefix: 'Older' })
        const { n } = await seedFullScreen(page, register, seed, current, OPENING - 3)
        await seedNextMonth(seed, 5000, true)
        const held = await holdRegister(page, monthAt(seed, 1))

        await open(page, register, n)
        const notes = register.cell(label(2), 'notes')
        await notes.click()
        await editorIn(notes).waitFor()
        await register.cancelTyping()
        await goTo(page, register, older, 3, 'Older')

        const before = await goTo(page, register, current, n)       // shown anew, and not touched since
        const after = await letNoticeCome(page, register, held, mismatchPrompt(page), before, n)
        expect(where(after, n)).toBe('in view')  // P21: the latest entry is still fully in view after the prompt
    })

    /* ---------- H: a late notice doesn't move the view once the user has started ---------- */

    test('P22: the user has clicked into a cell before the late prompt: the view does not jump', async ({ page, seed }) => {
        const register = await start(page, seed)
        const { n } = await seedFullScreen(page, register, seed, monthAt(seed, 0))
        await seedNextMonth(seed, 5000, true)
        const held = await holdRegister(page, monthAt(seed, 1))

        const opened = await open(page, register, n)
        const notes = register.cell(label(2), 'notes')
        await notes.click()
        await editorIn(notes).waitFor()
        const before = await settled(page, register)
        const after = await letNoticeCome(page, register, held, mismatchPrompt(page), opened, n)
        expect(after.scrollTop).toBe(before.scrollTop)  // P22: the prompt doesn't move the view
    })

    test('P23: the user has scrolled with the mouse wheel before the late prompt: the view does not jump', async ({ page, seed }) => {
        const register = await start(page, seed)
        const { n } = await seedFullScreen(page, register, seed, monthAt(seed, 0))
        await seedNextMonth(seed, 5000, true)
        const held = await holdRegister(page, monthAt(seed, 1))

        const opened = await open(page, register, n)
        const before = await wheel(page, register, 1_500)       // far enough that the latest entry is out of view
        if (where(before, n) === 'in view') throw new Error('Precondition failed: the latest entry is still in view after scrolling')
        const after = await letNoticeCome(page, register, held, mismatchPrompt(page), opened, n)
        expect(after.scrollTop).toBe(before.scrollTop)  // P23: the prompt doesn't move the view
    })

    test('P24: the user has pressed a button with assistive technology before the late prompt: the view does not jump', async ({ page, seed }) => {
        const register = await start(page, seed)
        const { n } = await seedFullScreen(page, register, seed, monthAt(seed, 0))
        await seedNextMonth(seed, 5000, true)
        const held = await holdRegister(page, monthAt(seed, 1))

        const opened = await open(page, register, n)
        const blanks = await register.blankRows.count()
        // Such a press sends only a click event: no pointer or key event, and no scrolling to the button
        await page.getByRole('button', { name: 'Add 50 rows' }).evaluate((el: HTMLElement) => el.click())
        await register.blankRows.nth(blanks).waitFor()      // one blank row more than before
        const before = await settled(page, register)
        if (before.scrollTop !== opened.scrollTop) {
            throw new Error(`Precondition failed: the press itself scrolled the register from ${opened.scrollTop} to ${before.scrollTop}`)
        }
        const after = await letNoticeCome(page, register, held, mismatchPrompt(page), opened, n)
        expect(after.scrollTop).toBe(before.scrollTop)  // P24: the prompt doesn't move the view
        expect(where(after, 1)).toBe('in view')  // P24: with row 1 in view
    })
})
