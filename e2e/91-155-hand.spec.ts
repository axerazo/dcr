import { test, expect as baseExpect } from './fixtures/register'
import type { Page } from '@playwright/test'
import { RegisterPage } from './pages/RegisterPage'

// Throwaway: the PR's manual steps for #155, clicked through in two windows. soft: on main every step still runs.
const expect = baseExpect.configure({ timeout: 15_000 })
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 20_000 })

test('Q30: the manual steps', async ({ page, context, seed }) => {
    test.setTimeout(120_000)
    const august = new Date(seed.year - 3, 7, 1), september = new Date(seed.year - 3, 8, 1)
    const opening = (p: Page) => p.getByRole('row').filter({ hasText: 'Opening Balance' })
    const setDebit = async (p: Page, r: RegisterPage, row: string, text: string) => {
        await r.cell(row, 'debit').click()
        await r.cell(row, 'debit').getByRole('textbox').fill(text)
        await p.keyboard.press('Enter')
    }
    const one = new RegisterPage(page)

    // 1. Setup
    await page.goto('/')
    await opening(page).waitFor()
    await one.goToMonth(august)
    await one.initializeContainer.waitFor()
    await page.getByPlaceholder('$0.00').fill('1000')
    await page.getByRole('button', { name: 'Create Register' }).click()
    await one.addTransaction({ transactionDate: august, description: 'August test', status: 'Cleared', debit: 10 })
    await one.closeArchiveButton.waitFor()

    // 2. A second window on the same month
    const page2 = await context.newPage()
    const two = new RegisterPage(page2)
    await page2.goto('/')
    await opening(page2).waitFor()
    await two.goToMonth(august)
    await two.closeArchiveButton.waitFor()

    // 3. Window 1 closes it
    await one.closeArchiveButton.click()
    await expect(one.archiveBanner, 'Q30: window 1 shows August as archived').toBeVisible()

    // 4. Window 2 is refused
    await setDebit(page2, two, 'August test', '60')
    await expect.soft(page2.getByRole('alert').first(), 'Q30: the red message').toHaveText(`⚠️ Your change to "August test" wasn't saved, so the row still shows the last saved values. Details: August ${august.getFullYear()} is closed, so it can't be changed. Reopen or unlock it first.Dismiss`)
    await expect.soft(two.archiveBanner, 'Q30: and window 2 shows August as archived').toBeVisible()
    await expect.soft(two.cell('August test', 'debit'), 'Q30: with the old amount').toHaveText('$10.00')
    if (!await two.archiveBanner.isVisible()) return    // main: the rest needs the archived month

    // 5. Reopen, change, close, and September follows
    await two.reopenMonthButton.click()
    await two.blankRows.first().waitFor()
    await setDebit(page2, two, 'August test', '60')
    await expect(two.actualBalance, 'Q30: after Reopen the change is saved').toHaveText('$940.00')
    await two.closeArchiveButton.click()
    await two.archiveBanner.waitFor()
    await two.goToMonth(september)
    await expect(opening(page2), 'Q30: September opens at August\'s closing balance').toContainText('$940.00')
    await two.addTransaction({ transactionDate: september, description: 'September test', status: 'Cleared', debit: 20 })
    await two.closeArchiveButton.click()
    await two.archiveBanner.waitFor()

    // 6. Re-lock carries into the archived September
    await two.goToMonth(august)
    await two.unlockEdit.click()
    await two.unlockAndEditButton.click()
    await two.relockButton.waitFor()
    await setDebit(page2, two, 'August test', '100')
    await expect(two.actualBalance, 'Q30: the unlocked month takes the change').toHaveText('$900.00')
    await two.relockButton.click()
    await expect(two.relockSuccess, 'Q30: the message names September').toHaveText('Success! August has been re-locked. September\'s opening updated to $900.00.')
    await two.goToMonth(september)
    await expect(opening(page2), 'Q30: and September has the new opening').toContainText('$900.00')
})
