import { expect } from '@playwright/test'
import type { Page, Locator } from '@playwright/test'

// 0-based; order: check#, date, description, status, debit, credit, balance, notes, sched. date
const COL = { date: 1, balance: 6 } as const

// Local YYYY-MM-DD (never toISOString: it shifts to UTC)
function toLocalISODate(d: Date): string {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
}

// Only the fields addTransaction fills; the add row offers no Void status
type NewTransaction = {
    transactionDate?: Date
    description: string
    status?: 'Recorded' | 'Cleared' | 'Pending'
    debit?: number
    credit?: number
    notes?: string
}

export class RegisterPage {
    readonly signOutButton: Locator
    readonly actualBalance: Locator
    readonly availableBalance: Locator
    readonly addTransactionButton: Locator
    readonly editBalanceButton: Locator
    readonly saveButton: Locator
    readonly cancelButton: Locator
    readonly openingBalance: Locator
    readonly initializeContainer: Locator
    readonly archiveBanner: Locator
    readonly fullyReconciledBanner: Locator
    readonly transactionsCleared: Locator
    readonly finalBalance: Locator
    readonly nextOpeningBalanceBanner: Locator
    readonly readyToCloseQuestion: Locator
    readonly notYetButton: Locator
    readonly closeArchiveButton: Locator
    readonly registerClosedBanner: Locator
    readonly reopenMonthButton: Locator
    readonly archivedChangesBanner: Locator
    readonly permanentlyClosedMessage: Locator
    readonly unlockEdit: Locator
    readonly unlockDialogMessage: Locator
    readonly unlockAndEditButton: Locator
    readonly editingClosedBanner: Locator
    readonly relockButton: Locator
    readonly relockError: Locator
    readonly relockSuccess: Locator
    readonly registerScroll: Locator
    readonly tableHeader: Locator

    constructor(private readonly page: Page) {
        this.signOutButton = this.page.getByRole('button', { name: 'Sign out' })
        this.actualBalance = this.page.getByText('Actual Balance', { exact: true }).locator('xpath=preceding-sibling::span')
        this.availableBalance = this.page.getByText('Available Balance', { exact: true }).locator('xpath=preceding-sibling::span')
        this.addTransactionButton = this.page.getByRole('button', { name: '+ Add transaction' })
        this.editBalanceButton = this.page.getByRole('button', { name: 'Edit opening balance' })
        this.saveButton = this.page.getByRole('button', { name: 'Save' })
        this.cancelButton = this.page.getByRole('button', { name: 'Cancel' })
        this.openingBalance = this.page.getByRole('row').filter({ hasText: 'Opening Balance' }).getByRole('cell', { name: /\$/})
        this.initializeContainer = this.page.getByRole('heading', { name: /^Initialize / })
        this.archiveBanner = this.page.getByText(/ is archived — read-only\.$/)
        this.fullyReconciledBanner = this.page.getByText('✅ Fully reconciled — all')
        this.transactionsCleared = this.page.getByText(/ transactions are cleared\.$/)
        this.finalBalance = this.page.getByText(/'s final balance is \$/)
        this.readyToCloseQuestion = this.page.getByText(/^Ready to close .+\?$/)
        this.notYetButton = this.page.getByRole('button', { name: 'Not Yet' })
        this.registerClosedBanner = this.page.getByText('🔒 This register is closed — all entries are read-only', { exact: true })
        this.closeArchiveButton = this.page.getByRole('button', { name: /^Close & Archive / })
        this.reopenMonthButton = this.page.getByRole('button', { name: /^Reopen / })
        this.archivedChangesBanner = this.page.getByText(/^⚠️ .+ is archived\. Changes to /)
        this.permanentlyClosedMessage = this.page.getByText('🔒 Locked — This register is closed')
        this.unlockEdit = this.page.getByRole('button', { name: 'Unlock to Edit' })
        // The unlock dialog has no role="dialog" (BACKLOG UI-only), so its parts are found by text/role
        this.unlockDialogMessage = this.page.getByText(/^You are about to edit a closed register\./)
        this.unlockAndEditButton = this.page.getByRole('button', { name: 'Unlock & Edit' })
        this.editingClosedBanner = this.page.getByText(/^⚠️ Editing a closed register\./)
        this.relockButton = this.page.getByRole('button', { name: 'Relock Register' })
        this.relockError = this.page.getByText(/^Cannot re-lock /)
        this.relockSuccess = this.page.getByRole('status')     // the re-lock message is the app's only role="status"
        this.nextOpeningBalanceBanner = this.page.getByText(/\'s opening balance is/)
        // The register's own scroll area (holds the table, its sticky header and the rows)
        this.registerScroll = this.page.locator('[data-register-scroll]')
        // Column headers plus the sticky opening-balance row
        this.tableHeader = this.registerScroll.locator('thead')
    }

    // The open status menu has no role (BACKLOG UI-only), so it is found as the parent of one of its options
    statusMenu(description: string): Locator {
        return this.row(description).locator.getByRole('button', { name: 'Cleared Cleared' }).locator('xpath=..')
    }

    async scrollRegisterToBottom(): Promise<void> {
        await this.registerScroll.evaluate((el) => { el.scrollTop = el.scrollHeight })
    }

    // Opens the menu and waits for it; never picks an option (a click would scroll it into view)
    async openStatusMenu(description: string): Promise<void> {
        await this.row(description).locator.getByTitle(/^Status: /).click()
        await this.statusMenu(description).waitFor()
    }

    row(description: string): { locator: Locator; balance: Locator } {
        const row = this.page.getByRole('row', { name: description })
        return {
            locator: row,
            balance: row.getByRole('cell').nth(COL.balance),
        }
    }

    private readonly monthNav = () => this.page.getByRole('navigation', { name: 'Month navigation' })
    private readonly shownYear = () => this.monthNav().locator(':scope > div > span')

    async goToMonth(target: Date): Promise<void> {
        const label = target.toLocaleDateString('en-US', { month: 'short' }).toUpperCase()
        const delta = target.getFullYear() - Number(await this.shownYear().textContent())
        const monthButton = this.monthNav().getByRole('button', { name: label, exact: true })

        // Order matters: changing year keeps the month, and an empty month with a prior
        // register auto-creates. Detour through the earlier year so nothing extra is written.
        if (delta > 0) await monthButton.click()
        for (let i = 0; i < Math.abs(delta); i++) {
            await this.monthNav().getByRole('button', { name: delta > 0 ? 'Next year' : 'Previous year' }).click()
        }
        await expect(this.shownYear()).toHaveText(String(target.getFullYear()))
        if (delta <= 0) await monthButton.click()
    }

    async addTransaction(tx: NewTransaction): Promise<void> {
        const addRow = this.page.getByRole('row').filter({
            has: this.page.getByRole('textbox', { name: 'Description *' }),
        })

        await this.addTransactionButton.click()

        // Fill in the add transaction row
        if (tx.transactionDate !== undefined) {
            await addRow
                .getByRole('cell')
                .nth(COL.date)
                .getByRole('textbox')
                .fill(toLocalISODate(tx.transactionDate))
        }

        await this.page.getByRole('textbox', { name: 'Description *' }).fill(tx.description)

        if (tx.status !== undefined) {
            await addRow.getByRole('combobox').selectOption(tx.status)
        }

        if (tx.debit !== undefined) {
            await this.page.getByRole('textbox', { name: 'Debit' }).fill(String(tx.debit))
        }

        if (tx.credit !== undefined) {
            await this.page.getByRole('textbox', { name: 'Credit' }).fill(String(tx.credit))
        }

        if (tx.notes !== undefined) {
            await this.page.getByRole('textbox', { name: 'Notes / Confirmation number...' }).fill(tx.notes)
        }

        await this.saveButton.click()
        await this.page.getByRole('row', { name: tx.description }).waitFor() // saved row has appeared
        await this.cancelButton.click() // Close the add transaction row
    }

    async voidTransaction(description: string): Promise<string> {
        const row = this.page.getByRole('row', { name: description })
        let dialogInfo = ''
        this.page.once('dialog', async (dialog) => {
            dialogInfo = `${dialog.type()}: ${dialog.message()}`
            await dialog.accept()
        })
        await row.getByRole('button', { name: '○' }).click()
        await row.getByRole('button', { name: 'void Void' }).click()
        return dialogInfo
    }

    async updateTransactionStatus(description: string, newStatus: 'Recorded' | 'Cleared' | 'Pending'): Promise<void> {
        const row = this.page.getByRole('row', { name: description })

        await row.getByTitle(/^Status: /).click()
        await row.getByRole('button', { name: `${newStatus} ${newStatus}` }).click({ timeout: 5000 })
        await row.getByTitle(`Status: ${newStatus.toLowerCase()} — click to change`).waitFor()
    }
}
