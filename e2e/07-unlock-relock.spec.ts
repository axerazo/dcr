import { test, expect } from './fixtures/register'

test.describe('CUJ-07: Unlock an archived month, edit, re-lock — including re-lock blocked while uncleared transactions exist', () => {

    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
    // Goal: A user unlocks a hard-closed (locked) month to fix entries, then re-locks it. Re-lock is refused while any transaction in that month is
    // uncleared.
    //
    // Preconditions: Three consecutive months, with the current month last: two months back (e.g. Oct) is hard_closed and all its transactions are
    // cleared; the previous month (e.g. Nov) is soft_closed; the current month (e.g. Dec) is open.
    //
    // Path: Navigate to the hard-closed month → click an entry's cell and type → Unlock to Edit → Cancel → Unlock to Edit → Unlock & Edit → add up to
    // 4 transactions, at least one left uncleared → Relock (with an uncleared row present) → clear or void the remaining uncleared rows → Relock.
    //
    // Oracle: TEST_PLAN §4 CUJ-07 L1–L6, with "read-only" in L1, L3 and L6 proved by "Read-only month" R1–R4; each expect below is tagged with the
    // line it proves.
    //
    // Traceability: SPEC §11 (month status table, hard_closed), §12 "Unlocking a Locked Month" steps 2–5 and 7–9.
    /////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

    // Copy quoted verbatim from TEST_PLAN §4 CUJ-07
    const LOCK_BAR = '🔒 Locked — This register is closed'
    const UNLOCK_DIALOG = 'You are about to edit a closed register. All changes will be logged with a timestamp. Continue?'
    const EDITING_BAR = '⚠️ Editing a closed register. All changes are logged.'
    const RELOCK_REFUSED = 'Cannot re-lock while uncleared transactions exist. Please clear or void all transactions before re-locking.'

    // The month's rows, top to bottom. Matched against every row on screen, so a missing entry or a single blank row fails R1.
    const SEEDED_ROWS = [/Seeded Cleared Debit/, /Seeded Cleared Credit/]
    const ALL_ROWS = [...SEEDED_ROWS, /Unlocked Cleared Debit/, /Unlocked Recorded Debit/, /Unlocked Pending Credit/]

    // One empty text for each of a row's ten cells, Check # to Sched. Date; a missing cell fails too. The row number isn't a cell.
    const BLANK = Array<string>(10).fill('')

    // The re-lock message can stay up 6 s when openings carry forward (SPEC §12 step 9); the
    // lock bar only returns after it, so the return-to-L1 check waits longer than that.
    const AFTER_RELOCK_MESSAGE_MS = 10_000

    test('Unlock, edit and re-lock a hard-closed month', async ({ page, register, seed }) => {
        const startingBalance = seed.openingBalance
        const { month, year } = seed                        // 1-based month, from the pinned `now`
        const lockedMonth = new Date(year, month - 3, 1)    // two months back, local midnight; rolls into year-1 for Jan/Feb
        const priorMonth = new Date(year, month - 2, 1)
        const lockedMonthName = lockedMonth.toLocaleString('en-US', { month: 'long' })
        const dayIn = (day: number) => new Date(lockedMonth.getFullYear(), lockedMonth.getMonth(), day)
        const isoDayIn = (day: number) =>
            `${lockedMonth.getFullYear()}-${String(lockedMonth.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`

        // Two months back: hard_closed, every row cleared. Net zero, so its closing equals the openings that follow.
        const lockedRegisterId = await seed.createRegister({ month: lockedMonth.getMonth() + 1, year: lockedMonth.getFullYear(), openingBalance: startingBalance, monthStatus: 'hard_closed', isLocked: true })
        await seed.insertTransactions([
            { date: isoDayIn(5), description: 'Seeded Cleared Debit', status: 'cleared', debit: 200 },
            { date: isoDayIn(10), description: 'Seeded Cleared Credit', status: 'cleared', credit: 200 },
        ], { registerId: lockedRegisterId })
        // Previous month: soft_closed. The current month is the seeded open register.
        await seed.createRegister({ month: priorMonth.getMonth() + 1, year: priorMonth.getFullYear(), openingBalance: startingBalance, monthStatus: 'soft_closed', isLocked: true })
        await page.reload()

        await register.goToMonth(lockedMonth)
        await register.openingBalance.waitFor()     // its row is found by this text, so R4 below can't pass by finding no row
        const lockedCell = register.cell('Seeded Cleared Debit', 'description')

        // L1: locked, with Unlock to Edit, read-only
        await expect(register.permanentlyClosedMessage).toHaveText(LOCK_BAR)          // oracle: CUJ-07 L1
        await expect(register.unlockEdit).toBeVisible()                               // oracle: CUJ-07 L1
        await expect(register.bodyRows).toHaveText(SEEDED_ROWS)                       // oracle: CUJ-07 L1 R1
        await register.clickAndType(lockedCell, 'Changed')
        await expect(register.cellEditors).toHaveCount(0)                             // oracle: CUJ-07 L1 R2
        await expect(lockedCell).toHaveText('Seeded Cleared Debit')                   // oracle: CUJ-07 L1 R2
        await expect(register.statusButtons).toHaveCount(0)                           // oracle: CUJ-07 L1 R3
        await expect(register.openingBalanceControls).toHaveCount(0)                  // oracle: CUJ-07 L1 R4

        await register.unlockEdit.click()

        // L2: confirmation dialog with Cancel and Unlock & Edit
        await expect(register.unlockDialogMessage).toHaveText(UNLOCK_DIALOG)          // oracle: CUJ-07 L2
        await expect(register.cancelButton).toBeVisible()                             // oracle: CUJ-07 L2
        await expect(register.unlockAndEditButton).toBeVisible()                      // oracle: CUJ-07 L2

        await register.cancelButton.click()

        // L3: dialog closed, month unchanged (L1's state)
        await expect(register.unlockDialogMessage).toBeHidden()                       // oracle: CUJ-07 L3
        await expect(register.permanentlyClosedMessage).toHaveText(LOCK_BAR)          // oracle: CUJ-07 L3
        await expect(register.unlockEdit).toBeVisible()                               // oracle: CUJ-07 L3
        await expect(register.bodyRows).toHaveText(SEEDED_ROWS)                       // oracle: CUJ-07 L3 R1
        await register.clickAndType(lockedCell, 'Changed')
        await expect(register.cellEditors).toHaveCount(0)                             // oracle: CUJ-07 L3 R2
        await expect(lockedCell).toHaveText('Seeded Cleared Debit')                   // oracle: CUJ-07 L3 R2
        await expect(register.statusButtons).toHaveCount(0)                           // oracle: CUJ-07 L3 R3
        await expect(register.openingBalanceControls).toHaveCount(0)                  // oracle: CUJ-07 L3 R4

        await register.unlockEdit.click()
        await register.unlockAndEditButton.click()

        // L4: editable, editing bar with Relock Register
        await expect(register.editingClosedBanner).toHaveText(EDITING_BAR)            // oracle: CUJ-07 L4
        await expect(register.relockButton).toBeVisible()                             // oracle: CUJ-07 L4
        for (const [i, entry] of SEEDED_ROWS.entries()) {
            await expect(register.bodyRows.nth(i)).toContainText(entry)               // oracle: CUJ-07 L4
        }
        await expect(register.rowCells(SEEDED_ROWS.length)).toHaveText(BLANK)         // oracle: CUJ-07 L4
        await expect(register.rowCells(SEEDED_ROWS.length + 1)).toHaveText(BLANK)     // oracle: CUJ-07 L4
        await register.clickAndType(register.firstBlankCell('description'), 'Typing check')
        await expect(register.cellEditors).toHaveValue('Typing check')                // oracle: CUJ-07 L4
        await register.cancelTyping()                                                 // leaves nothing behind: R1 in L6 lists every row

        await register.addTransaction({ transactionDate: dayIn(12), description: 'Unlocked Cleared Debit', status: 'Cleared', debit: 40 })
        await register.addTransaction({ transactionDate: dayIn(14), description: 'Unlocked Recorded Debit', status: 'Recorded', debit: 25 })
        await register.addTransaction({ transactionDate: dayIn(16), description: 'Unlocked Pending Credit', status: 'Pending', credit: 15 })

        await register.relockButton.click()

        // L5: refused while uncleared rows exist; month stays editable (L4's state)
        await expect(register.relockError).toHaveText(RELOCK_REFUSED)                 // oracle: CUJ-07 L5
        await expect(register.editingClosedBanner).toHaveText(EDITING_BAR)            // oracle: CUJ-07 L5
        await expect(register.relockButton).toBeVisible()                             // oracle: CUJ-07 L5
        for (const [i, entry] of ALL_ROWS.entries()) {
            await expect(register.bodyRows.nth(i)).toContainText(entry)               // oracle: CUJ-07 L5
        }
        await expect(register.rowCells(ALL_ROWS.length)).toHaveText(BLANK)            // oracle: CUJ-07 L5
        await expect(register.rowCells(ALL_ROWS.length + 1)).toHaveText(BLANK)        // oracle: CUJ-07 L5
        await register.clickAndType(register.firstBlankCell('description'), 'Typing check')
        await expect(register.cellEditors).toHaveValue('Typing check')                // oracle: CUJ-07 L5
        await register.cancelTyping()

        await register.voidTransaction('Unlocked Recorded Debit')
        await register.row('Unlocked Recorded Debit').locator.getByTitle(/^Status: /).waitFor({ state: 'detached' })  // void has landed: void rows have no status button
        await register.updateTransactionStatus('Unlocked Pending Credit', 'Cleared')

        await register.relockButton.click()

        // L6: success message begins "Success! [Month] has been re-locked."; any carried-forward sentences after it are not asserted
        await expect(register.relockSuccess).toHaveText(new RegExp(`^Success! ${lockedMonthName} has been re-locked\\.`))  // oracle: CUJ-07 L6

        // L6: then the month returns to L1's state (after the message's display time)
        await expect(register.permanentlyClosedMessage).toHaveText(LOCK_BAR, { timeout: AFTER_RELOCK_MESSAGE_MS })  // oracle: CUJ-07 L6
        await expect(register.unlockEdit).toBeVisible()                               // oracle: CUJ-07 L6
        await expect(register.bodyRows).toHaveText(ALL_ROWS)                          // oracle: CUJ-07 L6 R1
        await register.clickAndType(lockedCell, 'Changed')
        await expect(register.cellEditors).toHaveCount(0)                             // oracle: CUJ-07 L6 R2
        await expect(lockedCell).toHaveText('Seeded Cleared Debit')                   // oracle: CUJ-07 L6 R2
        await expect(register.statusButtons).toHaveCount(0)                           // oracle: CUJ-07 L6 R3
        await expect(register.openingBalanceControls).toHaveCount(0)                  // oracle: CUJ-07 L6 R4
    })
})
