import { expect } from '@playwright/test'
import type { Page, Locator, Request } from '@playwright/test'

// 0-based; order: check#, date, description, status, debit, credit, balance, notes, confirmation#, sched. date
const COL = {
    date: 1,
    description: 2,
    status: 3,
    debit: 4,
    credit: 5,
    balance: 6,
    notes: 7,
    confirmationNumber: 8,
    scheduledDate: 9,
} as const
type Column = keyof typeof COL

// Local YYYY-MM-DD (never toISOString: it shifts to UTC)
function toLocalISODate(d: Date): string {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
}

// Only the fields addTransaction fills; a new row's Status offers no Void
type NewTransaction = {
    transactionDate?: Date      // may be left out only in the month that contains today, where a new row starts as today
    description: string
    status?: 'Recorded' | 'Cleared' | 'Pending'
    debit?: number
    credit?: number
    notes?: string
    confirmationNumber?: string
}

export class RegisterPage {
    readonly signOutButton: Locator
    readonly actualBalance: Locator
    readonly availableBalance: Locator
    readonly cancelButton: Locator
    readonly openingBalance: Locator
    readonly openingBalanceControls: Locator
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
    readonly closeSuccess: Locator
    readonly registerScroll: Locator
    readonly tableHeader: Locator
    readonly bodyRows: Locator
    readonly entryRows: Locator
    readonly blankRows: Locator
    readonly cellEditors: Locator
    readonly statusButtons: Locator
    readonly debitHeader: Locator
    readonly mismatchPrompt: Locator
    readonly useClosingButton: Locator
    readonly keepOpeningButton: Locator
    readonly keepReason: Locator
    readonly openingChoiceButtons: Locator

    private readonly openingBalanceRow: Locator

    // The app's own database requests: those not answered yet, and when the last one started or ended
    private readonly pendingRequests = new Set<Request>()
    private lastRequestAt = 0

    constructor(private readonly page: Page) {
        this.watchDatabaseRequests()
        this.signOutButton = this.page.getByRole('button', { name: 'Sign out' })
        this.actualBalance = this.page.getByText('Actual Balance', { exact: true }).locator('xpath=preceding-sibling::span')
        this.availableBalance = this.page.getByText('Available Balance', { exact: true }).locator('xpath=preceding-sibling::span')
        this.cancelButton = this.page.getByRole('button', { name: 'Cancel' })
        this.openingBalanceRow = this.page.getByRole('row').filter({ hasText: 'Opening Balance' })
        this.openingBalance = this.openingBalanceRow.getByRole('gridcell', { name: /\$/})
        // The edit control is transparent until hover, so check that it doesn't exist, not that it can't be seen
        this.openingBalanceControls = this.openingBalanceRow.getByRole('button').or(this.openingBalanceRow.getByRole('textbox'))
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
        // One role="status" for both messages: after a re-lock (SPEC §12 step 9) and after a close that has something to say about later openings (§11)
        this.relockSuccess = this.page.getByRole('status')
        this.closeSuccess = this.relockSuccess
        this.nextOpeningBalanceBanner = this.page.getByText(/\'s opening balance is/)
        // The register's own scroll area (holds the table, its sticky header and the rows)
        this.registerScroll = this.page.locator('[data-register-scroll]')
        // Column headers plus the sticky opening-balance row
        this.tableHeader = this.registerScroll.locator('thead')
        // The month's rows, without the headers and the opening balance: the entries, then any blank rows
        this.bodyRows = this.registerScroll.locator('tbody').getByRole('row')
        // Only a stored entry has data-tx-id; a row still being typed in has none
        this.entryRows = this.registerScroll.locator('tbody tr[data-tx-id]')
        this.blankRows = this.registerScroll.locator('tbody tr:not([data-tx-id])')
        // Whatever is open for typing, anywhere in the register (a date input is a textbox too)
        this.cellEditors = this.registerScroll.getByRole('textbox')
            .or(this.registerScroll.getByRole('combobox'))
            .or(this.registerScroll.getByRole('spinbutton'))
        // Every row's status button; it opens the status menu
        this.statusButtons = this.bodyRows.getByTitle(/^Status: /)
        this.debitHeader = this.tableHeader.getByRole('columnheader', { name: /^Debit/ }).getByRole('button')
        // The mismatch prompt has no role (BACKLOG UI-only), so it is the innermost block that holds its title and a button.
        // Its parts are looked up inside it, because the close prompt has buttons with the same names.
        this.mismatchPrompt = this.page.locator('div')
            .filter({ hasText: 'Opening balance mismatch' })
            .filter({ has: this.page.getByRole('button') })
            .last()
        this.useClosingButton = this.mismatchPrompt.getByRole('button', { name: /^Use / })
        this.keepOpeningButton = this.mismatchPrompt.getByRole('button', { name: /^Keep / })
        this.keepReason = this.mismatchPrompt.getByRole('textbox')      // its label isn't tied to it (BACKLOG UI-only)
        // The Use and Keep buttons of either prompt that asks about next month's opening: the mismatch prompt and the close prompt
        this.openingChoiceButtons = this.page.getByRole('button', { name: /^(Use|Keep) .+ (closing|opening) balance/ })
    }

    private watchDatabaseRequests(): void {
        const isDatabase = (request: Request) => new URL(request.url()).pathname.startsWith('/rest/v1/')
        const ended = (request: Request) => {
            if (this.pendingRequests.delete(request)) this.lastRequestAt = Date.now()
        }
        this.page.on('request', (request) => {
            if (!isDatabase(request)) return
            this.pendingRequests.add(request)
            this.lastRequestAt = Date.now()
        })
        this.page.on('requestfinished', ended)
        this.page.on('requestfailed', ended)
    }

    // Waits until the app has asked the database for nothing for half a second, so whatever the last step saved is stored
    // and shown. Call it before checking that something did NOT change: there is no change to wait for.
    async waitForSaves(): Promise<void> {
        const from = Date.now()
        await expect
            .poll(() => this.pendingRequests.size === 0 && Date.now() - Math.max(from, this.lastRequestAt) >= 500, {
                message: 'the app to finish saving and loading',
                intervals: [100],
            })
            .toBe(true)
    }

    // What a user does to enter an opening balance by hand: the pencil in its row, the amount, Enter
    async typeOpeningBalance(amount: number): Promise<void> {
        await this.openingBalanceRow.getByRole('button', { name: 'Edit opening balance' }).click()
        await this.openingBalanceRow.getByRole('textbox').fill(String(amount))
        await this.page.keyboard.press('Enter')
        await this.waitForSaves()
    }

    // Every amount in the mismatch prompt's own text, with its minus sign if it has one. The buttons repeat two of the amounts, so their labels are left
    // out: otherwise a wrong amount in the text would go unseen. Read in one go, so a re-render can't fail it. Empty without a prompt.
    async mismatchAmounts(): Promise<string[]> {
        const text = await this.mismatchPrompt.evaluateAll((prompts: HTMLElement[]) => prompts.map((prompt) =>
            Array.from(prompt.querySelectorAll('button')).reduce((rest, button) => rest.replace(button.innerText, ' '), prompt.innerText)).join(' '))
        return text.match(/-?\$[\d,]+\.\d{2}/g) ?? []
    }

    // The open status menu has no role (BACKLOG UI-only), so it is found as the parent of one of its options
    statusMenu(description: string): Locator {
        return this.row(description).locator.getByRole('button', { name: 'Cleared Cleared' }).locator('xpath=..')
    }

    // Puts the row on the bottom edge of the register's visible part
    async scrollRowToBottomEdge(description: string): Promise<void> {
        await this.row(description).locator.evaluate((el) => el.scrollIntoView({ block: 'end' }))
    }

    // Pixels of register content under the row, on screen or not
    async spaceBelowRow(description: string): Promise<number> {
        const rowBottom = await this.row(description).locator.evaluate((el) => el.getBoundingClientRect().bottom)
        return this.registerScroll.evaluate(
            (el, bottom) => el.scrollHeight - el.scrollTop - (bottom - el.getBoundingClientRect().top),
            rowBottom,
        )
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
            balance: row.getByRole('gridcell').nth(COL.balance),
        }
    }

    cell(description: string, column: Column): Locator {
        return this.row(description).locator.getByRole('gridcell').nth(COL[column])
    }

    // One column of the stored entries, top to bottom, e.g. to check their order. The row number is each row's first cell.
    entryColumn(column: Column): Locator {
        return this.registerScroll.locator(`tbody tr[data-tx-id] > :nth-child(${COL[column] + 2})`)
    }

    // A row's red message, e.g. why a paste was refused
    rowMessage(description: string): Locator {
        return this.row(description).locator.getByRole('alert')
    }

    // True when the row shows in full between the sticky headers and the bottom of the register
    async isRowInView(index: number): Promise<boolean> {
        const row = await this.bodyRows.nth(index).boundingBox()
        const header = await this.tableHeader.boundingBox()
        const register = await this.registerScroll.boundingBox()
        if (!row || !header || !register) throw new Error('Could not measure the row, the headers or the register')
        // 1px for rounding
        return row.y >= header.y + header.height - 1 && row.y + row.height <= register.y + register.height + 1
    }

    // Selects the whole row by its row number, then presses the keys: Control+x, Control+c or Control+v
    async pressOnRow(description: string, keys: 'Control+x' | 'Control+c' | 'Control+v'): Promise<void> {
        await this.row(description).locator.getByRole('rowheader').click()
        await this.page.keyboard.press(keys)
    }

    // Right-clicks the row and picks Copy row. The menu closes when the register scrolls, and a click scrolls a hidden row
    // into view in the same moment. So this scrolls first and waits two frames, until the browser has reported the scroll.
    async copyRowFromMenu(description: string): Promise<void> {
        const cell = this.cell(description, 'debit')
        await cell.evaluate((el) => new Promise<void>((resolve) => {
            el.scrollIntoView({ block: 'center' })
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        }))
        await cell.click({ button: 'right' })
        await this.page.getByRole('menuitem', { name: 'Copy row' }).click()
    }

    // Opens the cell, replaces its value and presses Enter, which saves it and keeps the focus on the cell
    async editCell(description: string, column: Column, value: string): Promise<void> {
        const cell = this.cell(description, column)
        await cell.click()
        await cell.getByRole('textbox').fill(value)
        await this.page.keyboard.press('Enter')
    }

    // Types an entry into the first blank row and presses Enter, which stores it and keeps the focus in the row.
    // Unlike addTransaction, it doesn't leave the row.
    async storeNewRow(tx: { transactionDate: Date; description: string; debit: number }): Promise<void> {
        await this.blankRows.first().waitFor()
        const cells = this.rowCells(await this.entryRows.count())   // entries come first, then the blank rows
        await cells.nth(COL.date).click()
        await cells.nth(COL.date).getByRole('textbox').fill(toLocalISODate(tx.transactionDate))
        await this.clickAndType(cells.nth(COL.description), tx.description)
        await this.clickAndType(cells.nth(COL.debit), String(tx.debit))
        await this.page.keyboard.press('Enter')
    }

    // Clicks plain text above the register, so the focus leaves the grid and goes nowhere else
    async clickOutsideGrid(): Promise<void> {
        await this.page.getByText('Actual Balance', { exact: true }).click()
    }

    // A row's cells, by its place among bodyRows (0-based). The row number is a rowheader, so it isn't one of them.
    rowCells(index: number): Locator {
        return this.bodyRows.nth(index).getByRole('gridcell')
    }

    firstBlankCell(column: Column): Locator {
        return this.blankRows.first().getByRole('gridcell').nth(COL[column])
    }

    // What a user does to edit a cell: click it and type. Whether an editor opens is for the spec to check.
    async clickAndType(cell: Locator, text: string): Promise<void> {
        await cell.click()
        await this.page.keyboard.type(text)
    }

    // Escape drops what was typed. A description that starts like an earlier one opens the suggestion list, and
    // the first Escape only closes that, so type something new before calling this.
    async cancelTyping(): Promise<void> {
        await this.page.keyboard.press('Escape')
        await this.cellEditors.waitFor({ state: 'detached' })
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
        // The view switches as a whole, so from here on no locator can match the month just left
        await expect(monthButton).toHaveAttribute('aria-current', 'page')
    }

    // Types the transaction into the first blank row, from the keyboard, Tabbing from cell to cell
    async addTransaction(tx: NewTransaction): Promise<void> {
        const keyboard = this.page.keyboard

        // Entries come first, so their count is the first blank row's place. blankRows.first() won't do here: it
        // moves on to the next row once this one is stored.
        await this.blankRows.first().waitFor()
        const row = this.bodyRows.nth(await this.entryRows.count())
        const cell = (column: Column) => row.getByRole('gridcell').nth(COL[column])

        // Waiting for the focus keeps the next keys from landing in the cell being left
        const tabTo = async (column: Column) => {
            await keyboard.press('Tab')
            await expect(cell(column)).toBeFocused()
        }

        await cell('date').click()
        if (tx.transactionDate !== undefined) {
            await cell('date').getByRole('textbox').fill(toLocalISODate(tx.transactionDate))
        }

        await tabTo('description')
        await keyboard.type(tx.description)

        await tabTo('status')
        if (tx.status !== undefined) {
            await keyboard.press('Enter')
            await cell('status').getByRole('combobox').selectOption(tx.status)
        }

        // Tab skips Credit when there is a Debit
        await tabTo('debit')
        if (tx.debit !== undefined) {
            await keyboard.type(String(tx.debit))
        } else {
            await tabTo('credit')
            if (tx.credit !== undefined) await keyboard.type(String(tx.credit))
        }

        await tabTo('notes')
        if (tx.notes !== undefined) await keyboard.type(tx.notes)

        await tabTo('confirmationNumber')
        if (tx.confirmationNumber !== undefined) await keyboard.type(tx.confirmationNumber)

        await tabTo('scheduledDate')

        // Escape, then Tab, leaves the register; the row is then stored and takes its place by date
        await keyboard.press('Escape')
        await keyboard.press('Tab')

        // The typed text shows before the row is stored, so wait for the stored row with no save on its way
        await this.row(tx.description).locator
            .and(this.page.locator('[data-tx-id]:not([aria-busy])'))
            .waitFor()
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
