import { test, expect } from './fixtures/register'

// Fixed viewport, so the seeded rows always overflow the register's scroll area
test.use({ viewport: { width: 1280, height: 720 } })

// A full month: SPEC §11 shows blank rows up to 250 rows in all, so with 250 entries there are none. With blank rows
// under the last entry, a menu that opens downward would cover those instead of growing the register, and M1 could never fail.
const ROW_COUNT = 250
const LAST_ROW = 'Last row'

test.describe('CUJ-05: Status menu stays in view (#60)', () => {

    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
    // Preconditions: An open month with enough rows to fill the register's scroll area, so the last row sits at the bottom of what's visible.
    //
    // Path: Open the status menu on the last row, then measure before choosing anything.
    //
    // M1: With the menu open, the register's scroll height is the same as before it opened.
    // M2: The menu sits fully inside the visible part of the register, below the column headers.
    //
    // Out of scope: Which way the menu opens (unit tests cover that), exact pixel positions, and the add row, which uses the browser's own dropdown.
    //
    // Traceability: #59 and Alex's decision of 2026-11-06. SPEC §7 has no line on this yet.
    //
    // Both measurements are taken while the menu is open and before any option is clicked: Playwright scrolls an element into view before
    // clicking it, which would hide the overflow this test exists to catch.
    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

    test('Status menu on the last row stays inside the register', async ({ register, seed, page }) => {
        // All rows dated the 1st of the seeded month, so none is in the future
        const date = `${seed.year}-${String(seed.month).padStart(2, '0')}-01`
        await seed.insertTransactions(
            Array.from({ length: ROW_COUNT }, (_, i) => ({
                date,
                description: i === ROW_COUNT - 1 ? LAST_ROW : `Filler row ${String(i + 1).padStart(2, '0')}`,
                debit: 10,
            })),
        )
        await page.reload()     // the register fixture loaded the page before the rows existed

        await register.row(LAST_ROW).locator.waitFor()
        await register.scrollRowToBottomEdge(LAST_ROW)
        const spaceBelow = await register.spaceBelowRow(LAST_ROW)

        const scrollHeightBefore = await register.registerScroll.evaluate((el) => el.scrollHeight)
        const clientHeight = await register.registerScroll.evaluate((el) => el.clientHeight)
        if (scrollHeightBefore <= clientHeight) {
            throw new Error(`Precondition failed: the register does not scroll (${scrollHeightBefore}px content in ${clientHeight}px)`)
        }

        await register.openStatusMenu(LAST_ROW)

        const scrollHeightOpen = await register.registerScroll.evaluate((el) => el.scrollHeight)
        const menuBox = await register.statusMenu(LAST_ROW).boundingBox()
        const containerBox = await register.registerScroll.boundingBox()
        const headerBox = await register.tableHeader.boundingBox()
        if (!menuBox || !containerBox || !headerBox) {
            throw new Error('Could not measure the status menu, the register or its header')
        }
        if (spaceBelow >= menuBox.height) {
            throw new Error(`Precondition failed: the menu (${menuBox.height}px) fits below the last row (${spaceBelow}px), so M1 can't fail`)
        }

        // oracle: CUJ-05 M1
        expect(scrollHeightOpen).toBe(scrollHeightBefore)

        // oracle: CUJ-05 M2
        expect(menuBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
        // oracle: CUJ-05 M2
        expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(containerBox.y + containerBox.height)
        // oracle: CUJ-05 M2
        expect(menuBox.x).toBeGreaterThanOrEqual(containerBox.x)
        // oracle: CUJ-05 M2
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(containerBox.x + containerBox.width)
    })
})
