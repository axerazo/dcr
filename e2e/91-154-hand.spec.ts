import { test, expect as baseExpect } from './fixtures/register'
import { RegisterPage } from './pages/RegisterPage'

// Throwaway: the PR's manual steps for #154, clicked through on a slow connection like the "3G" setting in Chrome's
// DevTools (2 seconds a request). soft: on main every step still runs, so each one's failure shows (Q15: the re-lock). Checks that a person sees the fix, and that the same steps fail on main.
const expect = baseExpect.configure({ timeout: 60_000 })
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 30_000 })

test('Q14: the manual steps', async ({ page, seed }) => {
    test.setTimeout(240_000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Network.enable')
    const slow = (on: boolean) => cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: on ? 2000 : 0, downloadThroughput: on ? 50_000 : -1, uploadThroughput: on ? 50_000 : -1,
    })
    const opening = page.getByRole('row').filter({ hasText: 'Opening Balance' })
    const change = async (text: string) => {
        await opening.getByRole('button', { name: 'Edit opening balance' }).click()
        await opening.getByRole('textbox').fill(text)
        await opening.getByRole('button').filter({ hasText: '✓' }).click()
    }
    const register = new RegisterPage(page)
    const august = new Date(seed.year - 2, 7, 1), september = new Date(seed.year - 2, 8, 1)

    // 1. Setup: August two years ago
    await page.goto('/')
    await opening.waitFor()
    await register.goToMonth(august)
    await register.initializeContainer.waitFor()
    await page.getByPlaceholder('$0.00').fill('1000')
    await page.getByRole('button', { name: 'Create Register' }).click()
    await register.addTransaction({ transactionDate: august, description: 'August test', status: 'Cleared', debit: 10 })
    await register.closeArchiveButton.waitFor()

    // 2. Close & Archive waits
    await slow(true)
    await change('1100')
    await expect.soft(register.closeArchiveButton, 'Q14: greyed out right after ✓').toBeDisabled({ timeout: 1_000 })
    await expect(register.closeArchiveButton, 'Q14: then it can be pressed').toBeEnabled()
    await slow(false)
    await expect(opening, 'Q14: the new opening shows').toContainText('$1,100.00')
    await register.closeArchiveButton.click()
    await register.archiveBanner.waitFor()

    // 3. September follows, and is closed
    await register.goToMonth(september)
    await expect(opening, 'Q14: September opens at August\'s closing balance').toContainText('$1,090.00')
    await register.addTransaction({ transactionDate: september, description: 'September test', status: 'Cleared', debit: 20 })
    await register.closeArchiveButton.click()
    await register.archiveBanner.waitFor()

    // 4. Re-lock right after ✓
    await register.goToMonth(august)
    await register.unlockEdit.click()
    await register.unlockAndEditButton.click()
    await register.relockButton.waitFor()
    await slow(true)
    await change('2000')
    await page.waitForTimeout(700)      // a person's click
    await register.relockButton.click()
    const from = Date.now()
    await expect.soft(register.relockSuccess, 'Q15: the message names September').toHaveText('Success! August has been re-locked. September\'s opening updated to $1,990.00.', { timeout: 40_000 })
    test.info().annotations.push({ type: 'seconds until the message', description: String((Date.now() - from) / 1000) })
    console.log('Q14 seconds until the message', (Date.now() - from) / 1000)
    await slow(false)
    await register.goToMonth(september)
    await expect.soft(opening, 'Q15: September has the new opening').toContainText('$1,990.00')
})
