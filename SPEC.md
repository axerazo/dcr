# Digital Check Register — Complete Technical Specification
**Version:** 1.0  
**Status:** Build-Ready  
**Last Updated:** April 2026  

---

## Table of Contents

1. [Product Philosophy](#1-product-philosophy)
2. [Core Principles](#2-core-principles)
3. [User Authentication & Security](#3-user-authentication--security)
4. [Account Management](#4-account-management)
5. [Register Structure](#5-register-structure)
6. [Column Definitions](#6-column-definitions)
7. [Status System](#7-status-system)
8. [Balance Model](#8-balance-model)
9. [Formula Definitions](#9-formula-definitions)
10. [Status Transition Rules](#10-status-transition-rules)
11. [Monthly Register Rules](#11-monthly-register-rules)
12. [Locked Month & Audit Log](#12-locked-month--audit-log)
13. [Reconciliation System](#13-reconciliation-system)
14. [AI Layer](#14-ai-layer)
15. [Data Schema](#15-data-schema)
16. [UI Specification](#16-ui-specification)
17. [Validation Rules](#17-validation-rules)
18. [Bank Sync (Optional — v2)](#18-bank-sync-optional--v2)
19. [Tech Stack Recommendation](#19-tech-stack-recommendation)
20. [Build Phases](#20-build-phases)
21. [Statement-Level Reconciliation (Phase 4)](#21-statement-level-reconciliation-phase-4)

---

## 1. Product Philosophy

This application is a **ledger-first digital check register**. It is not a budgeting app, not a bank dashboard, and not an AI financial advisor.

> **The bank is not the source of truth. The user's ledger is.**

Bank data is secondary and used exclusively for reconciliation — to confirm what the user already knows, not to tell the user what is true.

### What This App Solves

Consumers have no trustworthy way to know their real checking account balance at any given moment because:

- Banks mix posted and pending transactions inconsistently
- Banks do not know about scheduled or pre-planned payments
- Existing apps treat bank data as the source of truth
- "Available Balance" shown by banks is optimistic and frequently causes overdrafts

### What This App Is

- A rigorous, auditable, month-by-month digital check register
- A system where the user records transactions based on intent and knowledge
- A tool where AI assists with reconciliation but never makes decisions
- A platform where every balance is honest, transparent, and explainable

---

## 2. Core Principles

1. **Ledger-first.** User-entered data is always authoritative. Bank data never overwrites it.
2. **Nothing changes silently.** No automatic status changes without user knowledge. AI suggests; user confirms.
3. **Every balance is explainable.** The gap between any two balances is always visible and describable.
4. **History is immutable.** Past months are locked. Edits require explicit unlock and are permanently logged.
5. **Committed money is not available money.** Scheduled payments deduct from Available Balance immediately upon entry.
6. **AI is an assistant, not a decision-maker.** Ever.

---

## 3. User Authentication & Security

### Login Requirements
- Secure email + password authentication
- Multi-factor authentication (MFA) required — TOTP or SMS
- Session timeout after inactivity (configurable, default 15 minutes)
- Password requirements: minimum 12 characters, mixed case, numbers, symbols

### Data Security
- All data encrypted at rest (AES-256)
- All data encrypted in transit (TLS 1.3)
- Routing numbers: encrypted at rest, masked in UI (`••••••102`), revealed only on explicit user action
- Account numbers: encrypted at rest, masked in UI (`••••3106`), revealed only on explicit user action
- Routing and account numbers stored ONLY in account settings — never displayed in the register header
- Audit log is append-only — no entry is ever modified or deleted, including by the user
- IP address logged (encrypted) on all sensitive actions

### Auth Stack (Recommended)
- Supabase Auth or Auth0 for authentication layer
- Row-Level Security (RLS) — every user sees only their own data
- JWT tokens with short expiry + refresh token rotation

---

## 4. Account Management

Users can manage one or more bank accounts. Each account has its own independent register system.

### Account Fields

| Field | Type | Constraints |
|---|---|---|
| `id` | UUID | Auto-generated, primary key |
| `user_id` | UUID | Foreign key to user |
| `nickname` | String | Required, e.g. "TD Bank — Main Checking" |
| `bank_name` | String | Required |
| `account_type` | Enum | `checking` or `savings` |
| `routing_number` | Encrypted String | 9 digits exactly |
| `account_number` | Encrypted String | 8–17 digits |
| `is_active` | Boolean | Soft delete — never hard delete |
| `created_at` | Timestamp | Immutable |
| `updated_at` | Timestamp | Auto-updated |

### CRUD Rules
- **Create:** User can add multiple accounts
- **Read:** Account details masked by default; full reveal requires user action
- **Update:** All fields editable except `id` and `created_at`
- **Delete:** Soft delete only (`is_active = false`) — historical registers are preserved permanently

---

## 5. Register Structure

### Monthly Organization
- Each calendar month has exactly one register per account
- Registers are identified by `account_id` + `month` + `year`
- One register is displayed at a time
- Navigation: previous/next month arrows + month tab bar (January–December + Yearly Summary)

### Opening Balance
- First-ever register of an account: user sets the opening balance manually (once); every later month — including January across year boundaries — auto-carries from the most recent prior month
- February–December: opening balance = prior month's closing balance — **read-only, auto-carried, never editable**
- Opening balance is stored as `register.opening_balance`

### Closing Balance
- The running balance of the last non-void transaction row in the register
- Automatically becomes the next month's opening balance

### Yearly Summary
- A derived, read-only view across all 12 monthly registers
- No manual input ever accepted
- Displays monthly opening/closing balances, total debits, total credits, net change per month

---

## 6. Column Definitions

### Header Row (Non-Editable)

| Cell | Label | Value | Type | Rules |
|---|---|---|---|---|
| B1/B2 | — | `Check Register — [Month] [YYYY]` | Auto-generated | Derived from active register month/year |
| F1 | `Current Balance:` | — | Label only | Static |
| F2 | `Available Balance:` | — | Label only | Static |
| G1 | — | Current Balance value | Decimal(2) | User-entered during reconciliation; see Formula A |
| G2 | — | Available Balance value | Decimal(2) | User-entered during reconciliation; see Formula B |
| H1 | `Actual Balance:` | — | Label only | Static |
| H2 | — | Actual/Ledger Balance | Decimal(2) | **COMPUTED — never editable**; see Formula C |

> Note: Routing number and account number are displayed in **Account Settings only**, not in the register header.

### Transaction Row (Editable)

In screen order, left to right, after the row number (§16). The letters are the Excel workbook's, where Status comes before Debit; on screen it comes right after Balance, so Debit, Credit and Balance stand side by side (decided by Alex 2026-12-29).

| Column | Label | Type | Required | Constraints |
|---|---|---|---|---|
| B | Check # | Integer | No | Positive integers only; optional |
| C | Date | Date | Yes | Format: MM/DD/YYYY; in the register's month (§17); future dates allowed |
| D | Description of Transaction | String | Yes | Free text; max 255 characters |
| F | Debit (–) | Decimal(2) | Conditional | Positive numbers only; mutually exclusive with G |
| G | Credit (+) | Decimal(2) | Conditional | Positive numbers only; mutually exclusive with F |
| H | Balance | Decimal(2) | — | **COMPUTED — never stored, never editable** |
| E | Register Status | Enum (icon) | Auto/User | See Status System section; icons only |
| I | Notes / Memos | String | No | Free text only; descriptions, user notes |
| — | Confirmation # | String | No | Free text; the payment's confirmation number; shown between Notes and Sched. Date; no effect on status or scheduling (#63) |
| J | Sched. Date | Date | No | User-set via date picker in edit mode; drives scheduled/in_flight status automatically; stored as YYYY-MM-DD; single source of truth for all scheduling behavior |

---

## 7. Status System

Every transaction row has exactly one status at any time. Status is displayed in Column E as an icon.

### Status Definitions

| Status | Icon | Color | Source | Meaning |
|---|---|---|---|---|
| `recorded` | *(blank)* | — | User entry | Row has debit or credit entered; not yet synced with bank |
| `scheduled` | `scheduled.svg` | Red ❗ | **Automatic** | `scheduled_date` column is set and date is today or in the future |
| `in_flight` | `scheduled.svg` | Red ❗ + amber row tint | **Automatic** | `scheduled_date` is set and that date has passed; awaiting bank confirmation |
| `pending` | `pending.svg` | Yellow ⚠️ | User action (AI may suggest) | Bank reports transaction as in-process / incoming |
| `cleared` | `cleared.svg` | Green ✅ | User action (AI may suggest) | Bank has fully posted and settled the transaction |
| `void` | *(struck through)* | Gray | User action | Transaction cancelled; excluded from all calculations |

### Icon Files
- `cleared.ico` → convert to `cleared.svg` (green checkmark)
- `pending.ico` → convert to `pending.svg` (yellow exclamation)
- `scheduled.ico` → convert to `scheduled.svg` (red exclamation)

> All icons must be converted from `.ico` to `.svg` for cross-browser compatibility and retina display sharpness.

### Mutual Exclusivity — Debit and Credit
- A transaction row can have a **debit OR a credit — never both**
- If debit has a value: credit field is disabled for that row
- If credit has a value: debit field is disabled for that row
- If user attempts to enter both simultaneously, display inline message:
  > *"A transaction can only be a debit or a credit — not both. Please enter one or the other."*
- Real-time field disabling prevents the error before it occurs

---

## 8. Balance Model

### The Two Computations

There are exactly **two distinct balance computations**. Three labels are used in the UI, but two of them (Current Balance and Actual Balance) produce the same number from the same formula.

#### Computation A — Ledger Balance
```
ledger_balance = opening_balance
               + SUM(all credits where status ≠ void)
               - SUM(all debits where status ≠ void)
```
Used for:
- **Current Balance** (G1) — the bank-side reconciliation target label
- **Actual Balance** (H2) — the ledger-side source of truth label
- These are always the same number

#### Computation B — Available Balance
```
available_balance = opening_balance
                  + SUM(credits where status = 'cleared')
                  - SUM(debits where status = 'cleared')
```
Used for:
- **Available Balance** (G2) — what the bank thinks the user can spend

### Why Three Labels for Two Computations

| Label | Axis | Purpose |
|---|---|---|
| **Current Balance** | Bank | Reconciliation target — should match bank's "Current" after reconciliation |
| **Available Balance** | Bank | Reconciliation target — should match bank's "Available" after reconciliation |
| **Actual Balance** | Ledger | Source of truth — what the user can truly spend right now |

The bank's "Available Balance" is optimistic — it does not know about scheduled payments, pre-planned debits, or user-entered transactions. The **Actual Balance** corrects this by including everything the user knows about.

### The Convergence Principle

In a perfect reconciliation state:
- Every transaction is cleared ✅
- No pending ⚠️ transactions exist
- No scheduled ❗ transactions exist
- No unsynced `recorded` entries exist

**Result: Current Balance = Available Balance = Actual Balance**

This is the system's "green light" state — all three numbers match.

### The Divergence Diagnostic

| Gap | Meaning |
|---|---|
| `Current Balance` ≠ `Available Balance` | Pending holds the bank is processing |
| `Available Balance` ≠ `Actual Balance` | Scheduled/unsynced commitments bank doesn't know about yet |
| All three differ | Full reconciliation needed |
| All three equal | ✅ Fully reconciled |

---

## 9. Formula Definitions

### Formula A — Current Balance (G1)
```
current_balance = opening_balance
                + SUM(all credits, status ≠ void)
                - SUM(all debits, status ≠ void)
```
Includes: cleared, pending, scheduled, in_flight, recorded  
Excludes: void  
Reconciliation target: must match bank's "Current Balance" after reconciliation

### Formula B — Available Balance (G2)
```
available_balance = opening_balance
                  + SUM(credits where status = 'cleared')
                  - SUM(debits where status = 'cleared')
```
Includes: cleared only  
Excludes: pending, scheduled, in_flight, recorded, void  
Reconciliation target: must match bank's "Available Balance" after reconciliation

### Formula C — Actual Balance / Register Balance (H2)
```
actual_balance = last_transaction_row.balance
               = opening_balance
               + SUM(all credits, status ≠ void)
               - SUM(all debits, status ≠ void)
```
This is identical to Formula A. The distinction is context:
- Formula A is used in the header as the bank-side reconciliation label
- Formula C is the running ledger balance — the user's true source of truth

### Formula D — Running Balance (Column H, per row)
```
row.balance = opening_balance
            + SUM(credit column, row 1 through current row, status ≠ void)
            - SUM(debit column, row 1 through current row, status ≠ void)
```
Rules:
- If row has neither debit nor credit: balance cell is blank
- Always includes opening balance — every row shows a true account balance
- **Never stored in the database** — always computed on read
- Void rows do not affect the running balance of subsequent rows

### Formula E — Monthly Carry-Forward (Normalized)
```
current_month.opening_balance = prior_month.last_transaction_row.balance
```
One rule. Every month. No exceptions.  
The "last transaction row" is the last **amount-bearing, non-void** row in `row_order` sequence — **status-blind** (Formula E's value therefore always equals Formula C, at every moment, not only at close). Confirmed empirically 2026-07 against the Excel oracle: the workbook's carry formula `LOOKUP(9.99E+307, PRIOR!$H:$H)` takes the last numeric balance regardless of cleared state, and the H-column balance formula contains no status term. At month close (all non-void rows cleared) this value converges with the last-cleared running balance.  
First-ever register: opening balance set manually by user at account initialization  
All subsequent months (including January across year boundaries): opening balance = prior month closing balance, auto-carried, live-updating until the prior month is archived

---

## 10. Status Transition Rules

### Complete Transition Map

```
[blank / recorded]
  ↓ User sets scheduled_date via Column J date picker
[SCHEDULED ❗ red icon]  (status derived at save time; also restored at read time)
  ↓ scheduled_date passes (system date > scheduled_date)
[IN-FLIGHT ❗ red icon + amber row tint + tooltip]
  ↓ User marks as pending OR cleared (or AI suggests)
[PENDING ⚠️]  OR  [CLEARED ✅]
  ↓ (if pending) Bank posts; user/AI confirms
[CLEARED ✅]  ← final state

User clears scheduled_date (clicks ×):
  → If status was scheduled or in_flight → auto-reset to recorded
  → Toast: "Scheduled date removed — status reset to recorded"
  → If user had manually changed status (e.g. pending) → no auto-reset

Any state → [VOID] via explicit user action + confirmation prompt
VOID rows are excluded from all balance computations
Audit entry created for every status transition
```

### Scheduled Date Rule (Column J)
- **Trigger:** User sets a date in the `scheduled_date` field (Column J) via the inline date picker
- **Action:** Status is derived at save time — `scheduled` if date is today or future, `in_flight` if date has already passed
- **Auto-restore on load:** If `status = 'recorded'` AND `scheduled_date IS NOT NULL` AND `scheduled_date >= today` → displayed as `scheduled` at read time (corrects stale DB state)
- **Icon preview:** While editing, the scheduled icon appears in Column E as soon as a date is entered — no save required
- **`scheduled_date` is the single source of truth** for all scheduling behavior. Notes/Memos (Column I) is now free text only and has no effect on status.

### In-Flight Transition Rule
- **Trigger:** `scheduled_date` is set AND system date is after `scheduled_date`
- **Action:** Row receives amber/orange visual tint; tooltip appears
- **Tooltip text:** `"Payment date passed — awaiting bank confirmation"`
- **Icon:** Red scheduled icon remains — it is NOT removed
- **No silent status change** — user is always informed, never surprised

### Scheduled Date Clear Rule
- **Trigger:** User clicks × to clear `scheduled_date`
- **If status was `scheduled` or `in_flight`:** Status auto-resets to `recorded`; toast notification displayed for 4 seconds
- **If user had manually set status** (e.g. `pending`, `cleared`) before clearing the date: status is respected — no auto-reset
- Confirmation # and Notes are untouched

### Pending Status Rule
- **Source:** Bank reports transaction as "in-process" or "incoming" during reconciliation
- **Action:** User manually marks as pending, OR AI suggests and user confirms
- **Visual:** Yellow pending icon in Column E

### Cleared Status Rule
- **Source:** Bank confirms transaction fully posted and settled
- **Action:** User manually marks as cleared, OR AI suggests and user confirms
- **Visual:** Green cleared icon in Column E

### Void Rule
- Available from any status
- Requires explicit user action + confirmation prompt
- Void transactions are struck through visually
- Excluded from ALL balance computations
- Cannot be permanently deleted — void is the final deletable state
- Audit entry created

**Scope (added 2026-07):** void marks entries where money never moved at the bank — data-entry errors, duplicate entries, checks lost or destroyed before presentment, holds that never posted. Money that moved and was returned is NOT voided: charge and refund are recorded as two separate transactions (append-only ledger, matching bank records one-to-one). Void is the app-native replacement for deleting an erroneous row — the record shows what transpired, including the mistake — and gives the AI reconciler a clean semantic: a void row is expected to match nothing on the bank side.

---

## 11. Monthly Register Rules

### Display
- One month displayed at a time
- Month navigation: left/right arrows + tab bar at bottom (January–December + Yearly Summary)
- Current month is default view on login
- A month opens at the top, with row 1 in view, when its most recent entry dated on or before today fits on screen from there, or when it has no such entry. Otherwise it opens scrolled to that entry. "Dated" means the Date column, whatever the entry's status. After that, saving, editing or changing a status never moves the view. If a notice above the register appears or goes before you click, type or scroll, the month is placed again by the same rule (#61, #146)
- An open month with no entries opens ready to type: the Date cell of row 1 has the focus, so typing goes into it without a click (§16). It is so every time such a month opens: with the app, from its tab or the year arrows, with another account, or just after the month was created. Nothing is stored by it. The cell gets the focus once the month's entries are read, unless you are already in another cell or field by then. If a dialog is open over the register when the month opens, the cell gets the focus once the dialog closes. A month that holds entries, void ones included, and a locked month take no focus when they open (#140)
- Register title: `Check Register — [Month Name] [YYYY]`

### Row Behavior
- Each row represents one transaction
- Rows are ordered by date within the month; rows with the same date keep the order the user sets (`row_order`), which cut and paste can change within that date only. The register never follows the bank's order
- A new entry goes last among the rows of its date. Changing a row's Date moves it to the last place on its new date (#126)
- Rows are numbered on screen, top to bottom. The numbers are never stored and are not `row_order`
- A whole row can be cut, copied and pasted above another row of the same date (§16). A move changes `row_order` only, never a date: running balances change only on the rows between the old and new place, and the closing balance and the next month's opening don't change. Every changed `row_order` is saved, or none is (#128)
- Inline editing — click any editable cell, or type into it, to edit (§16)
- Autosave — changes save automatically on cell blur or Enter key
- An open month shows its entries, then blank rows to type into, up to 250 rows in all. "Add 50 rows" adds 50 more blank rows. There is no limit on the entries in a month (#127)
- Blank rows are display only. A new row is stored when you press Enter in it or leave it, once it has a Date, a Description and a Debit or Credit; until then it shows "Not saved yet"
- Re-lock waits for any row still saving, so the row counts. Close & Archive can't be pressed until that row is saved. The same goes for a new opening balance, so closing and re-locking carry a closing balance that starts from it (#154)
- If a new opening balance can't be saved, a red message says so, the last saved one still shows, and a re-lock that was waiting for it doesn't happen (#154)
- A new row's Date starts as today when today is in the month shown; in any other month it is entered by hand. Entering that same date keeps it; opening the Date cell and leaving the row with nothing entered leaves the row blank
- The row being worked on stays where it is while focus is in it, then takes its place by date
- A locked month (soft_closed or hard_closed, not unlocked for editing) shows its entries only, with no blank rows

### Visual Row States
| State | Visual Treatment |
|---|---|
| `recorded` (blank) | Normal row |
| `scheduled` | Normal row + red icon in E |
| `in_flight` | Amber/orange row tint + red icon in E |
| `pending` | Subtle blue-gray tint + yellow icon in E |
| `cleared` | Slight green tint or checkmark only — understated |
| `void` | Struck-through text, grayed out |

### Yearly Summary Tab
- Read-only derived view
- No manual input accepted
- Displays per month: opening balance, total credits, total debits, net change, closing balance
- Annual totals row at bottom
- Every figure is the one the month's own register shows. The amounts are read again each time the tab is opened, once every change still being saved is stored, with its carry into later months and any new month (below). Until then it says that it is loading, so it never shows old amounts. If saving an entry, an opening balance or a carry fails while the tab is open, its red message shows above the summary, with the amounts that are really stored (#172)
- If the amounts can't be read, it says so and shows none. Opening it creates no register

### Month Status State Machine

Every register has a `month_status` field that tracks its lifecycle:

| Status | Meaning | Editable | UI |
|---|---|---|---|
| `open` | Default; has uncleared transactions, or none at all | Yes | Normal |
| `ready_to_close` | Every transaction is cleared or void, and there is at least one | Yes | Close prompt shown once |
| `soft_closed` | User closed; next month still open | No (`is_locked = true`) | "Reopen [Month]" button |
| `hard_closed` | Next month also closed; fully archived | No (`is_locked = true`) | "🔒 Locked" + unlock dialog |

**Transitions:**
- `open` → `ready_to_close`: automatic when every transaction is `cleared` or `void`. Void counts as resolved, as for a re-lock (§12), so a month with only void transactions can be closed, at its opening balance. A month without any transactions stays `open` (decided by Alex 2026-12-29, #179)
- `ready_to_close` → `open`: automatic when a transaction is added that isn't cleared or void, or editing reverts a cleared transaction
- `ready_to_close` → `soft_closed`: explicit user action ("Close & Archive")
- `soft_closed` → `open`: user clicks "Reopen" (no confirmation, no audit, only while next month is not soft_closed)
- `soft_closed` → `hard_closed`: automatic when the next sequential month transitions to `soft_closed`
- `hard_closed` → editable session: existing unlock dialog + full audit log (existing flow, preserved)

> **Phase 4 forward reference:** Phase 4 will introduce a `statement-reconciled` verification marker that sits between `soft_closed` and `hard_closed`. This is not a separate `month_status` value — it is an optional verification step applied after soft-close, stored as metadata on the register row. See §21 for details.

### Month Register Creation

> **NOTE: Auto-carry behavior described below is the intended design and is not yet implemented as of this spec revision. Current implementation always shows the Initialize modal when a register does not exist. Implementation of the described auto-carry behavior is planned — see §20 for build phase placement.**

Month registers are created by two mechanisms: **system auto-carry** (for the current calendar month, silent) and the **Initialize modal** (all other cases).

**Auto-carry:**  
When the user navigates to (or the app opens on) any month that has no register, the system checks for a prior register. If one exists, the system silently auto-creates the viewed month's register. Opening balance is the most recent prior month's closing balance (Formula C/E — last amount-bearing non-void row, status-blind), computed at carry time and created with `is_manual_opening = false` so silent carry-forward keeps it live thereafter. The user sees the new register ready to use — no Initialize modal, no toast, no notification. This matches the Excel oracle, where every month tab's "Previous Balance" formula exists from the start and tracks the prior tab live.

"Most recent prior month" means the most recent existing register in the past, not necessarily the immediately prior calendar month. Gaps are allowed.

Auto-carry never fires for a month that already has a register.

**While a change is still being saved (#169):**  
A new month waits for every change still being saved in the register (an entry, a status, a void or an opening balance), in whatever month, and for every carry already under way (below). Then it is created from the closing balance that is stored at that moment. Meanwhile the "Preparing" screen shows, not the Initialize modal. If a save fails, its red message shows, and the new month opens at the balance that is really stored. If the new month itself can't be saved, a red message takes its place, with a Try again link.

**January — year boundary (revised 2026-07):**  
January auto-carries from December like any other month. The manual year-boundary copy step was an Excel artifact — separate annual files forced it; the app's data is continuous, so no manual step exists. Manual entry applies only to the first-ever register of an account.

**When the Initialize modal appears:**
- Creating the very first register for an account, where no prior register exists to carry from
- Creating a register for a month earlier than the first existing register (backfill scenario — no auto-carry source exists in the past)

In all other cases, auto-carry fires automatically.

**Early creation — future months (revised 2026-07):**  
A user may navigate to a future month tab before that month begins (e.g., opening May on April 25) to pre-enter known scheduled items. Auto-carry fires: May is created from April's closing balance and — because it is created with `is_manual_opening = false` — its opening stays live as April continues to change, exactly like the Excel formula. The previous rule (Initialize modal with a permanent manual value) produced a frozen snapshot that immediately drifted from reality and forced the mismatch prompt; it is retired. Auto-carry never fires for a month that already has a register.

### Opening Balance Carry-Forward Rule (Revised 2026-07 — oracle rule)

Opening balance formula: `opening_balance = most recent prior month's closing balance` (Formula C/E) — the running balance at the last **amount-bearing, non-void** row in `row_order` sequence, **status-blind**. The former "last-cleared running balance" rule is retired: differential validation against the Excel oracle showed the workbook's carry has never considered status, and the last-row rule is also financially safer during the month-overlap period (trailing pending debits are committed obligations and belong in the next month's opening).

For auto-carry, this formula determines the opening balance at the moment the register is created. For manually initialized registers (Initialize modal — first-ever register only), the user-entered value is used at creation time.

Once a register exists — whether created by auto-carry or Initialize modal — changes to the prior month's closing balance silently update that register's opening balance (no prompt). Propagation:
- **Reaches every later month.** Each month's closing balance becomes the next month's opening balance, so a change ripples forward through all subsequent months, across the year end, without opening any of them (#168). This is mathematically correct ledger behavior. A month without a register doesn't stop it: the next register that exists opens at the closing balance of the one before it.
- **Stops at an opening that needs a decision or belongs to a closed month.** A change in an open month never updates a month that is locked or closed, one whose opening was entered by hand (`is_manual_opening = true`), or one that was closed before and is open now. The months after that one keep their openings too. The mismatch prompt asks about the last two (§2: nothing changes silently), and a closed month waits for the close below.
- **Closing or re-locking a month carries through the closed months after it.** Months can be closed in any order, so a month can change after a later one was closed. When it is closed, or re-locked after an unlock (§12), the next month's opening is set to its closing balance. If that next month is closed too, its new closing balance carries into the month after it, and so on. From the first month that is open, it goes on as a change in an open month does, above. It never changes an opening entered by hand, and stops there. A close also stops at a month that was closed before and is open now, because the user may have chosen to keep that opening; a re-lock does set it, as it did before. (Re-lock: 2026-12-13, #87. Close: decided by Alex 2026-12-28, "Carry it at close", #168.)
  - Each updated opening writes one `opening_balance_updated` audit entry (before/after values) on that month's register, and a message names every change (§12 step 9; Close & Archive Flow, below). Because the user's close or re-lock is the action that makes the change and the change is shown, nothing changes silently (§2)
  - After `[ Keep [Next Month]'s opening balance ]` a close carries nothing
  - The message also names the month where it stopped, if that opening differs
  - A closed month that comes right after a month without a register isn't changed. The database accepts a new opening in a locked month only from the closed month right before it (§12)
- If a change can't be carried, or not all the way, a red message says so. Opening the month again carries it again. If it was a close or a re-lock, that month is closed all the same, and the message says how to repeat it. The message stays when the user goes to another month, until it is dismissed or the carry has worked: opening an open month again, or closing or re-locking a closed one again (#168)

### Reminder of Open Entries in Earlier Months

An entry rolls into the next month's opening balance whether it has cleared or not (above). So an open month says, in one line above the register, what is still open in the two months right before it (decided by Alex 2026-12-30, #177). For example, in December: *"November still has 2 open entries: $200.00 coming in, $40.00 going out"*.
- **Open** means neither `cleared` nor `void`. The line gives the number of those entries, then the total of their credits and the total of their debits. A total that is zero is left out
- **Which months:** the two calendar months right before the one on screen, across the year end, both in the same line and in calendar order. Older months aren't named. A month without a register, or with nothing open, isn't named either
- **Only months that are over**, by the local date. On December 30, January says nothing about December; from January 1 it does
- **Only on an open month**, one closed before and unlocked included. A month that is closed or locked shows no line
- It shows also when the month's own opening balance was entered by hand
- Each month's name is a link that opens that month
- It can't be dismissed. A month drops out once all its entries are cleared or void, even if it isn't archived
- It is a reminder only: no balance, opening balance or status depends on it, and nothing is stored
- When the month opens, an earlier month is named once it has been read and any entry still being saved is stored. One that is slow doesn't hold back the other. An earlier month whose last read failed isn't named, because the line could be about an entry that has cleared since

### Close & Archive Flow

Triggered when the user clicks "Close & Archive [Month]" from the ready-to-close prompt:

**Happy path** (closing balance = next month opening, no next month, or a next month that is closed already):
- Prompt: "✅ All [Month] transactions are cleared. [Month]'s final balance is $X. Ready to close?"
- Buttons: `[ Not Yet ]` | `[ Close & Archive [Month] ]`
- The prompt says that the next month's opening is up to date only when it is. When the next month is closed already and its opening differs, the prompt says what closing changes it to, or that it stays as it is because it was entered by hand (#168)

**Unhappy path** (discrepancy between closing and next month opening):
- Prompt shows the dollar difference and both amounts
- Buttons: `[ Use [Month]'s closing balance — $X ]` | `[ Keep [Next Month]'s opening balance — $X ]` | `[ Explain the difference ]` (Phase 2 AI)
- `[ Keep [Next Month]'s opening balance ]` requires a non-empty reason text input before it becomes enabled; reason is saved to the audit log `reason` field

### Unhappy Path Prompt Suppression Rule

The opening balance mismatch prompt displays whenever **ALL** of the following are true:
1. Current month status is `open` or `ready_to_close`
2. A mismatch exists between current month closing balance and next month's opening balance
3. Next month has `is_manual_opening = true`

The prompt is suppressed when **ANY** of the following are true:
1. Current month status is `soft_closed` or `hard_closed`
2. No mismatch exists (balances are equal within half-cent tolerance)
3. Next month has `is_manual_opening = false`

**Persistence behavior:** The prompt re-appears on every navigation to the month until the month is archived. This is correct — the mismatch is unresolved until the user commits to a final decision via Close & Archive. Once archived (`soft_closed`), the decision is permanent and the prompt never fires again for that month unless it is reopened via the unlock flow.

There is no intermediate "acknowledged but not yet archived" suppression state. Clicking `[ Keep [Next Month]'s opening balance ]` in the unhappy close prompt resolves the discrepancy decision for the archive action only; it does not suppress the prompt on subsequent navigation before archiving. It counts only for the month where it was clicked: the next month asks about its own difference. The same goes for `[ Not Yet ]` in the ready-to-close prompt (#167).

In both prompts, `[ Keep [Next Month]'s opening balance ]` answers the question that prompt asks, for the two amounts on screen. The prompt goes away (the close prompt offers `[ Close & Archive [Month] ]` instead), and the reason is logged. It asks again when the user comes back to the month, or as soon as this month's closing balance changes (#170). An answer in one prompt doesn't count in the other: when the month becomes ready to close, the close prompt asks for itself, also about the same amounts.

**On confirm (either path):**
- `month_status = 'soft_closed'`
- `is_locked = true`
- Next month's `opening_balance` set to this month's closing balance (if "Use closing" chosen)
- Audit log: `action = 'month_soft_closed'`
- If prior month is `soft_closed` → prior month auto-upgrades to `hard_closed`, audit logged
- The closing balance carries into the later months (Opening Balance Carry-Forward Rule, above). If that changes any opening, or stops at one it can't change, the archive bar briefly shows *"[Month] is closed."*, followed by the same sentences as after a re-lock (§12 step 9). No change, no message. If the later months can't be read, the month isn't closed, and a red message says so (#168)

### A Month That Isn't Read Yet

A month's entries take a moment to arrive, and until then its closing balance isn't known. Opening a month changes nothing by itself (§2), so (#167):
- Until the month, its entries and the month after it have been read, nothing is carried into the next month, and the month doesn't move between `open` and `ready_to_close`. The same goes for coming back to a month whose amounts are read again. After that, a change carries at once, as above
- **The month or its entries can't be read:** a red message takes the month's place, with a Try again link. No entries, balances or prompts show, so it can't be edited, closed or re-locked, and nothing is carried or saved
- **The month has no register yet, and the month it would start from can't be read:** no register is created, and the Initialize modal doesn't show. A red message says why, with a Try again link
- **They were read before, but can't be read again, or the month after it can't be read:** the month stays on screen. A red message says that it and the next month's opening may not be up to date, with a Try again link. The prompts still check before anything is closed or carried (A Window That Is Out of Date, below)

### A Window That Is Out of Date

A second window doesn't follow changes made in the first one, so it can show a balance that is no longer right. Nobody closes a month on a balance they haven't seen (§2), so each button that uses the closing balance first reads the month again, with the months right before and after it (#162):
- The buttons are `[ Close & Archive [Month] ]`, `[ Relock Register ]` (§12), and `[ Use … ]` and `[ Keep … ]` in both mismatch prompts
- **Nothing changed since the window read them:** the click goes on as usual
- **Something changed:** any entry of the month (its closing balance needn't differ), or the opening balance, the lock or the closed state of one of the three months, or one of them was created. The opening of the month before or after doesn't count while it follows the month before it by itself: in a month never closed, with an opening not entered by hand. Nothing is closed, re-locked, carried or logged. A red message says what wasn't done and why, the window shows the months as they are now, and the user clicks again
- **They can't be read:** nothing is done, and a red message says so
- The month can't be edited during the check, and the clicked button can't be pressed twice
- Only the app checks this. A change saved in another window in the same moment as the click can still be missed

A change of an amount in such a window is saved, unless the month is closed (§12). What carries from it is worked out from what is stored (#175):
- The carry into later months, and the opening of a new month, use the opening and the entries in the database, not those on screen (#168, #169). The same goes for a connection that comes back
- After an entry is added or voided, or its amount or the opening balance is changed, the window reads the month again if it differs from what is stored, so it shows the right opening and balances too
- Otherwise the window keeps showing what it read, until the user leaves the month and comes back (if it was read more than 30 seconds before), a lost connection comes back, or the page is reloaded
- Not covered: two windows that save in the same moment, and an entry or opening balance that is saved again with the old amount this window still shows (BACKLOG)

---

## 12. Locked Month & Audit Log

### Locking Rules
- The **current month** is always editable
- **Past months** are locked by default (read-only)
- **Future months** have no register until the user creates one; once created via the Initialize modal (§11), the month is editable like any other `month_status = 'open'` month — no lock, no unlock flow required
- A month is read-only from the moment Close & Archive or Relock Register is clicked, not only once it shows as locked. If the close or re-lock fails or is refused, it can be edited again (#155)
- The database refuses changes to a locked month too, so a window that still shows it as open can't change it: adding, editing, voiding or moving an entry, changing a status, and changing the opening balance. That window shows a red message with the reason, and then the month as locked. A cell still open there closes as Escape does (#155)
- One change to a locked month's entries or opening balance is allowed: the opening that a close or a re-lock carries forward (§11). The database accepts it only when it equals the closing balance of the month right before, that month is closed too, and the opening wasn't entered by hand (#155)

### Unlocking a Locked Month
1. User navigates to a past month
2. Lock indicator displayed: `🔒 Locked — This register is closed`
3. User clicks `[ Unlock to Edit ]`
4. Confirmation dialog: *"You are about to edit a closed register. All changes will be logged with a timestamp. Continue?"*
5. User confirms → month becomes editable until the user re-locks it
6. Every save in an unlocked past month writes an audit entry
7. While unlocked, the month shows `⚠️ Editing a closed register. All changes are logged.` with a `[ Relock Register ]` button
8. A month cannot be re-locked while any transaction is uncleared (void rows count as resolved). The refusal reads: *"Cannot re-lock while uncleared transactions exist. Please clear or void all transactions before re-locking."* In a window that is out of date it isn't re-locked either (§11, A Window That Is Out of Date)
9. After a successful re-lock, the lock bar briefly shows *"Success! [Month] has been re-locked."*, followed by any carried-forward openings (§11), e.g. *"November's opening updated to $X."*, one sentence per updated month. If the carry stopped at a hand-entered opening: *"[Month]'s opening was entered by hand and was not changed."* If it stopped at a month that was closed before and is open now (a close only): *"[Month] was closed before and is open now, so its opening was not changed. Check it there."* If it stopped at a closed month after a missing one: *"[Month] is closed and the month before it isn't set up, so its opening was not changed."* No change, no extra text. It then returns to the locked bar. No click is needed. If the user has gone to another month by then, the message shows there.

The month stays unlocked until the user re-locks it; it never re-locks on its own. (Revised 2026-12-05: the former "auto-re-locks at end of session" rule was never implemented and is retired.)

### Audit Log Schema
```
AuditEntry {
  id:               UUID          auto-generated
  user_id:          UUID          foreign key
  account_id:       UUID          foreign key
  register_id:      UUID          foreign key
  transaction_id:   UUID?         foreign key (null for register-level actions)
  action:           Enum          unlocked | edited | deleted | voided | re-locked | status_changed
  field_changed:    String?       which column was modified
  value_before:     String?       prior value (serialized)
  value_after:      String?       new value (serialized)
  reason:           String?       optional user-entered note explaining the edit
  timestamp:        Timestamp     immutable, server-side
  ip_address:       String        encrypted
}
```

### Audit Log Rules
- **Append-only** — no entry is ever modified or deleted, by anyone
- Covers: all edits to locked months, all status transitions, all void actions, all unlock events
- Viewable by user in account settings (read-only view)
- Future: exportable as CSV for personal records

---

## 13. Reconciliation System

### What Reconciliation Means in This App
Reconciliation is the process of confirming that the user's ledger matches the bank's records. It is performed by the user (assisted by AI), not automated.

### Reconciliation Workflow
1. User opens current month register
2. User enters bank's current reported balances into header fields (G1, G2)
3. App computes Actual Balance (H2) from ledger
4. Reconciliation status indicator compares the three values
5. AI identifies unmatched transactions and explains gaps
6. User updates transaction statuses based on AI suggestions
7. When all three balances converge: reconciliation is complete ✅

### Reconciliation Status Indicator (Header)
```
Unreconciled state:
  ⚠️ Reconciliation needed
  Gap: $X,XXX.XX in unresolved transactions
  [N scheduled]  [N pending]  [N unsynced]

Reconciled state:
  ✅ Fully reconciled — all balances match
```

### Gap Explanation (AI-Generated)
When gaps exist, AI provides a plain-language explanation:
> *"Your $2,965.37 gap consists of 8 scheduled payments totaling $2,681.68 and 1 pending transaction of $251.86. Everything is accounted for."*

---

## 14. AI Layer

### Phase 2 Implementation (complete)

**Model:** `claude-sonnet-4-6` via `@anthropic-ai/sdk`
**Trigger:** User clicks "Reconcile" button in `RegisterHeader`
**Mode:** Single API call (no streaming). 30-second timeout.
**System prompt:** `src/lib/reconciliation/systemPrompt.ts` — single source of truth for AI behavior.

#### File layout
```
src/lib/reconciliation/
  systemPrompt.ts          ← RECONCILIATION_SYSTEM_PROMPT constant
  buildContext.ts          ← buildReconciliationContext() payload builder
  reconciliationService.ts ← runReconciliationSession() API call
src/types/reconciliation.ts ← All Phase 2 reconciliation types
src/components/reconciliation/
  ReconciliationPanel.tsx  ← Slide-in results panel
```

#### Button visibility rules
| `month_status`   | Button shown? | Disabled? |
|------------------|---------------|-----------|
| `open`           | Yes           | Only if all transactions cleared |
| `ready_to_close` | Yes           | Only if all transactions cleared |
| `soft_closed`    | No            | — |
| `hard_closed`    | No            | — |

#### Context payload sent to Claude
```
session:         { month, year, today (MM/DD/YYYY), account_nickname }
balances:        { opening, actual, available, gap }
summary_counts:  { cleared, pending, scheduled, in_flight, recorded, void, total_non_void }
transactions[]:  { id, date, description, debit, credit, status, notes,
                   scheduled_date, days_past_scheduled }
```
Void transactions are excluded. Dates converted from ISO to MM/DD/YYYY for readability.

#### AI output schema
```typescript
ReconciliationResult {
  summary: {
    status: 'reconciled' | 'in_progress' | 'needs_attention'
    headline: string            // 1-sentence summary
    gap_explanation: string     // empty string when gap = 0
    action_count: number        // non-informational suggestion count
  }
  suggestions: Array<{
    id: string                  // "sugg_N"
    priority: number            // 1 = highest; array sorted ascending
    type: 'mark_pending' | 'verify_amount' | 'investigate' | 'informational'
    transaction_id: string | null
    description: string         // ≤ 80 chars, user-facing
    reasoning: string           // 1-2 sentences
    suggested_status: 'pending' | null
  }>
  flags: Array<{
    id: string                  // "flag_N"
    severity: 'warning' | 'info'
    type: 'amount_anomaly' | 'duplicate_suspect' | 'long_overdue' | 'missing_confirmation'
    transaction_id: string | null
    description: string
    reasoning: string
  }>
  reconciliation_complete: boolean
}
```

### What AI Does in This App
| Function | Description |
|---|---|
| Status suggestions | Suggests marking transactions as `pending` based on age and scheduled dates |
| Gap explanation | Explains in plain language why actual ≠ available balance |
| Discrepancy flagging | Flags anomalies: duplicate amounts, long-overdue in-flight, missing confirmations |
| Reconciliation summary | Produces a headline and status (`reconciled` / `in_progress` / `needs_attention`) |

### What AI Does NOT Do
- AI does **not** automatically update any transaction status
- AI does **not** make financial decisions
- AI does **not** manage budgets or categorize spending
- AI does **not** connect to the bank without explicit user initiation
- AI does **not** overwrite user-entered data, ever

### AI Interaction Model
```
User clicks "Reconcile"
  → reconciliation_session_started audit entry written
  → buildReconciliationContext() builds payload
  → runReconciliationSession() calls Claude API
  → ReconciliationPanel slides in with results

For each suggestion:
  Accept → transaction status updated + ai_suggestion_accepted audit entry
  Ignore → ai_suggestion_ignored audit entry (no data change)

User clicks Done
  → reconciliation_session_completed audit entry (accepted/ignored counts)
  → Panel closes; register view returns to full width
```

### Audit actions (§12)
| Action | When |
|---|---|
| `reconciliation_session_started` | Reconcile button clicked (before API call) |
| `reconciliation_session_completed` | Done clicked; value_after = `{accepted, ignored, status}` JSON |
| `ai_suggestion_accepted` | User accepts a suggestion with suggested_status |
| `ai_suggestion_ignored` | User clicks Ignore |

### Error handling
| Condition | Message shown |
|---|---|
| API timeout (> 30s) | "Analysis is taking longer than expected. Please try again." |
| Parse error | "Unable to parse AI response. Please try again." |
| API error (non-200) | "Reconciliation service unavailable. Please try again later." |
| Network failure | "No connection. Please check your network and try again." |

All errors show inline below the Reconcile button with a "Try again" label (re-clicking the button).

---

## 15. Data Schema

### Table: `users`
```sql
id              UUID PRIMARY KEY DEFAULT gen_random_uuid()
email           TEXT UNIQUE NOT NULL
created_at      TIMESTAMPTZ DEFAULT now()
updated_at      TIMESTAMPTZ DEFAULT now()
```

### Table: `accounts`
```sql
id              UUID PRIMARY KEY DEFAULT gen_random_uuid()
user_id         UUID REFERENCES users(id) NOT NULL
nickname        TEXT NOT NULL
bank_name       TEXT NOT NULL
account_type    TEXT CHECK (account_type IN ('checking', 'savings')) NOT NULL
routing_number  TEXT NOT NULL  -- encrypted at application layer
account_number  TEXT NOT NULL  -- encrypted at application layer
is_active       BOOLEAN DEFAULT true
created_at      TIMESTAMPTZ DEFAULT now()
updated_at      TIMESTAMPTZ DEFAULT now()
```

### Table: `registers`
```sql
id                  UUID PRIMARY KEY DEFAULT gen_random_uuid()
account_id          UUID REFERENCES accounts(id) NOT NULL
month               INTEGER CHECK (month BETWEEN 1 AND 12) NOT NULL
year                INTEGER NOT NULL
opening_balance     NUMERIC(12,2) NOT NULL DEFAULT 0.00
current_bank_bal    NUMERIC(12,2)  -- user-entered during reconciliation
available_bank_bal  NUMERIC(12,2)  -- user-entered during reconciliation
is_locked           BOOLEAN DEFAULT false NOT NULL
is_manual_opening   BOOLEAN DEFAULT false NOT NULL  -- true = user entered via Initialize modal; false = auto-carried from prior month
month_status        TEXT NOT NULL DEFAULT 'open'
                    CHECK (month_status IN ('open', 'ready_to_close', 'soft_closed', 'hard_closed'))
last_closed_type    TEXT CHECK (last_closed_type IN ('soft', 'hard'))  -- null = never closed; 'soft' = most recently soft_closed; 'hard' = most recently hard_closed
created_at          TIMESTAMPTZ DEFAULT now()
updated_at          TIMESTAMPTZ DEFAULT now()
UNIQUE (account_id, month, year)
```

### Table: `transactions`
```sql
id              UUID PRIMARY KEY DEFAULT gen_random_uuid()
register_id     UUID REFERENCES registers(id) NOT NULL
row_order       INTEGER NOT NULL  -- preserves display sequence within month
check_number    INTEGER           -- optional
date            DATE NOT NULL     -- user-entered intent date; future dates allowed
description     TEXT NOT NULL
status          TEXT CHECK (status IN (
                  'recorded',
                  'scheduled',
                  'in_flight',
                  'pending',
                  'cleared',
                  'void'
                )) DEFAULT 'recorded'
debit           NUMERIC(12,2) CHECK (debit > 0)   -- mutually exclusive with credit
credit          NUMERIC(12,2) CHECK (credit > 0)  -- mutually exclusive with debit
-- balance column is NOT stored — always computed on read
notes           TEXT              -- free text only: descriptions, user notes
confirmation_number TEXT          -- optional free text; independent of scheduled_date and status
scheduled_date  DATE              -- user-set via Column J date picker; drives scheduled/in_flight status; single source of truth for all scheduling behavior
created_at      TIMESTAMPTZ DEFAULT now()
updated_at      TIMESTAMPTZ DEFAULT now()
CONSTRAINT debit_credit_exclusive CHECK (
  NOT (debit IS NOT NULL AND credit IS NOT NULL)
)
```

### Table: `audit_log`
```sql
id              UUID PRIMARY KEY DEFAULT gen_random_uuid()
user_id         UUID REFERENCES users(id) NOT NULL
account_id      UUID REFERENCES accounts(id) NOT NULL
register_id     UUID REFERENCES registers(id)
transaction_id  UUID REFERENCES transactions(id)
action          TEXT NOT NULL  -- unlocked | re-locked | opening_balance_updated | opening_balance_mismatch_kept | month_soft_closed | month_hard_closed | reconciliation_session_started | reconciliation_session_completed | ai_suggestion_accepted | ai_suggestion_ignored
field_changed   TEXT
value_before    TEXT
value_after     TEXT
reason          TEXT           -- optional user note
ip_address      TEXT           -- encrypted
timestamp       TIMESTAMPTZ DEFAULT now() NOT NULL
-- NO update or delete permissions on this table — append only
```

### Balance Computation (Application Layer — Never SQL Stored)
The database works out one closing balance itself, only to check the opening a close or a re-lock carries into a locked month (§12, migration 012). It is never stored.

```typescript
function computeRunningBalance(
  openingBalance: number,
  transactions: Transaction[]
): Transaction[] {
  let running = openingBalance;
  return transactions.map(tx => {
    if (tx.status === 'void' || (!tx.debit && !tx.credit)) {
      return { ...tx, balance: null };
    }
    running += (tx.credit ?? 0) - (tx.debit ?? 0);
    return { ...tx, balance: running };
  });
}

function computeCurrentBalance(
  openingBalance: number,
  transactions: Transaction[]
): number {
  return transactions
    .filter(tx => tx.status !== 'void')
    .reduce((acc, tx) => acc + (tx.credit ?? 0) - (tx.debit ?? 0), openingBalance);
}

function computeAvailableBalance(
  openingBalance: number,
  transactions: Transaction[]
): number {
  return transactions
    .filter(tx => tx.status === 'cleared')
    .reduce((acc, tx) => acc + (tx.credit ?? 0) - (tx.debit ?? 0), openingBalance);
}

// Current Balance = Actual Balance (same computation, two labels)
const actualBalance = computeCurrentBalance(openingBalance, transactions);
const availableBalance = computeAvailableBalance(openingBalance, transactions);

// Convergence test
const isFullyReconciled =
  actualBalance === availableBalance &&
  actualBalance === register.current_bank_bal &&
  availableBalance === register.available_bank_bal;
```

---

## 16. UI Specification

### Layout — Register View
```
┌───────────────────────────────────────────────────────────────────────────┐
│  Check Register — March 2026                          [Account Name]      │
├───────────────────────────────────────────────────────────────────────────┤
│  $3,247.43  Actual Balance                                                │
│  $3,101.20  Available Balance                                             │
├───────────────────────────────────────────────────────────────────────────┤
│  ⚠️ Reconciliation needed  |  $146.23 gap  |  8 scheduled                 │
│     1 pending  |  0 unsynced                                               │
├───────────────────────────────────────────────────────────────────────────┤
│  [#] [Check#] [Date] [Description──] [S] [-] [+] [Bal] [Notes] [Conf.#] [Sched.] │
│  ───────────────────────────────────────────────────────────────────────  │
│  rows...                                                                   │
├───────────────────────────────────────────────────────────────────────────┤
│  [JAN] [FEB] [MAR*] [APR] [MAY] [JUN] [JUL]                              │
│  [AUG] [SEP] [OCT] [NOV] [DEC] [YEARLY SUMMARY]                          │
└───────────────────────────────────────────────────────────────────────────┘
```

### Header — Balance Display (Phase 1)
- **Single column**, two computed ledger values — no bank input fields
- **Actual Balance** (large, bold, green/red): opening + all non-void debits/credits — the user's source of truth
- **Available Balance** (secondary): opening + cleared debits/credits only — what is confirmed settled
- **Zero:** wherever an amount is shown, one that rounds to zero reads `$0.00`, never `-$0.00`, and never in the red of a negative balance. The Yearly Summary's Net Change puts a `+` in front of it, as it does for a gain. In the status bar, a gap that rounds to zero isn't shown (#171)
- Bank balance input fields (`current_bank_bal`, `available_bank_bal`) are reserved for **Phase 3 bank sync** and are not displayed in Phase 1. The columns exist in the database but are not read or written from the UI.

### Open Entries in Earlier Months
- One line under the header, above the register, on a light amber background: `[Month] still has N open entries: $X coming in, $Y going out` (§11, #177). "1 open entry" when there is one
- With two months, both are in the same line, the earlier one first. In a narrow window the second goes on a new row
- The month's name is an underlined link, with its year when that isn't the year on screen (`December 2026`, seen from January 2027)
- There is no dismiss button

### Reconciliation Status Bar
```
When unreconciled:
⚠️ Reconciliation needed  ·  $X,XXX.XX gap  ·  N scheduled  ·  N pending

When reconciled (all non-void transactions cleared):
✅ Fully reconciled — all transactions cleared
```
- `is_reconciled` = all non-void transactions have status `cleared` (AND at least one exists)
- When true, Actual Balance = Available Balance by definition (same computation)
- No bank comparison required in Phase 1

### Row Visual States
| Status | Row Treatment |
|---|---|
| `recorded` | Default styling |
| `scheduled` | Default + red icon in status column |
| `in_flight` | Amber/orange row background tint + red icon + tooltip indicator |
| `pending` | Subtle blue-gray tint + yellow icon |
| `cleared` | Subtle green tint or no tint (understated) + green icon |
| `void` | All text struck through, row grayed out |

### Inline Editing
- The register is a grid of cells, blank rows included. Click a cell to edit it, or move to it and type: typing replaces its text. Enter or F2 opens a cell with its text
- Tab saves the cell and moves on: Check # → Date → Description → Debit → Credit → Status → Notes → Confirmation # → Sched. Date, then the next row's Check #. Shift+Tab goes back the same way
- Smart skips, both ways: with a Debit entered, Tab skips Credit; with a Credit entered, it skips Debit and Credit (Description ↔ Status). Balance is never a stop
- Enter key saves current cell and stays on it; on a new row it also stores the row
- Delete or Backspace on a cell opens it empty; pasting into a cell opens it with the pasted text (dates are typed or picked)
- Escape key cancels edit and reverts to prior value
- An open Opening Balance field belongs to the month it was opened in. Going to another month, or closing or re-locking the month, cancels it as Escape does: the field closes and nothing is saved (#152)
- Autosave on blur (clicking away from cell). Switching to another window doesn't count: the cell stays open
- Arrow keys move between cells when none is being edited
- Debit and credit fields disable each other reactively; clearing one frees the other
- A value that breaks a §17 rule isn't saved, and a message under the cell says why. A message under a cell stays while you are on that cell, until you fix the value or press Escape. Once you leave the cell, the message goes by itself within about 5 seconds
- Tab enters the grid at one cell. An empty open month opens with the focus already in the grid, on row 1's Date (§11). To leave the grid with the keyboard, press Escape, then Tab
- Void rows and locked months take no typing

### Row Numbers, Cut, Copy and Paste
- A row-number column comes first. Clicking a number, or Shift+Space in a cell, selects the whole row and highlights it. Moving to another cell, or Escape, clears the selection
- Ctrl+X cuts the row and Ctrl+C copies it, from any of its cells or with the row selected. Ctrl+V on another row pastes it directly above that row. This works in a cell you clicked into as well, until you change its text; from then on the keys are for the text. Marked text is always cut or copied as text. Right-clicking a row offers the same: Cut row, Copy row, Paste above this row. A line above the grid says how
- One row is on the clipboard at a time, within the month shown. It has a dashed outline until it's pasted or Escape clears it. Pasting twice in a row doesn't paste twice: copy the row again first
- Rows are pasted only on a row with the same date. On any other row, blank rows included, the paste is refused with a message: rows move only within the same date, and a wrong date is fixed by editing the Date cell
- A copy is a new entry: it keeps the date, description, debit or credit, and notes, starts as Recorded, and has no check number, confirmation number or scheduled date
- A void row can be copied, but not cut, and nothing can be pasted above it. A locked month offers no cut, copy or paste
- In a closed month unlocked for editing, a move writes one `edited` audit entry for the moved row (field `row_order`, before and after). A copy is an added entry and writes none, like any other added entry

### Sorting by Column
- Clicking a column's header sorts the register by that column, lowest first; clicking it again sorts highest first; a third click clears the sort. Clicking another header sorts by that column instead. The row-number column doesn't sort. The headers work from the keyboard: Tab to one, then Enter or Space (#129)
- The sorted header shows an arrow and carries `aria-sort`. The line above the grid says which sort is on, with a Clear sort button. That line keeps one height, so the headers don't move between clicks
- A sort is a view. The saved order, every running balance and the header balances stay the same: each row shows the balance it has in register order
- Empty cells go last in both directions, and rows with equal values keep register order. Status sorts in §7's order, Recorded to Void
- While a sort is on, blank rows and "Add 50 rows" are hidden. A new row you have started and that isn't saved yet stays at the bottom, so its typing is never hidden
- While a sort is on, rows can't be cut, copied or pasted, and the line above the grid says why. A row that was already cut or copied stays on the clipboard for after the sort is cleared. Cells can still be edited. No row moves while focus is in the grid, whatever is saved; once focus leaves it, the rows are sorted again
- Every click on a header, and Clear sort, shows the list from its first row. Clearing the sort brings back register order and the blank rows, from row 1
- The sort is never saved. A reload, or going to another month, shows register order
- A locked month can be sorted too, and stays read-only. Its line says how to sort or which sort is on, and nothing about blank rows or moving rows

### Filtering by Column
- The Filter button, on the line above the grid, shows a filter box under each column's header; pressing it again hides them. They start hidden. Hiding them clears every filter, so no filter is ever on out of sight. The row-number column has no box (#151)
- The list narrows as you type; no Enter is needed. Emptying a box removes that column's filter. With filters in two or more columns, an entry has to match every one
- Text, numbers and amounts match on any part of what the cell shows, ignoring capitals, `$` and commas: `45` finds $45.00 and also $145.20
- Date and Sched. Date match by day (`22`), or by month and day (`12/22`); leading zeros don't matter. The year never matches by itself. A date typed in full (`12/22/2026`) works too
- Status is picked from a list: All, or one of §7's six
- A filter is a view, as a sort is. The saved order, every running balance and the header balances stay the same, worked out over every row, hidden ones included. Row numbers count the rows shown
- While a filter is on, the line above the grid says which columns are filtered, with a Clear filters button. The rules for blank rows, "Add 50 rows", cut, copy and paste are the sort's (above). A new row you have started and that isn't saved yet is never hidden
- Cells can still be edited. While focus is in the grid, no row moves or goes, whatever is saved: an entry that no longer matches stays, and one that starts to match shows below the others. Once focus leaves the grid, the filters are applied again
- When nothing matches, the register says "No entries match."
- A filter and a sort can be on together: the matches show in the sorted order. Each has its own Clear button, and clearing one leaves the other on
- Every change to a filter shows the list from its first row. Clearing the filters brings back every entry and, unless a sort is on, the blank rows
- Filters are never saved. A reload, or going to another month, shows every entry, with the boxes hidden
- A locked month can be filtered too, and stays read-only

### Sched. Date Field (Column J)
- **Edit mode:** HTML date picker input; narrow column (date only, no label text)
- **Clear button:** × appears next to the input when a date is set; `onMouseDown` clears the field without triggering blur-save prematurely
- **Read mode:** Formatted date (`MM/DD/YYYY`) if set; empty cell if null
- **Tab order:** Notes → Confirmation # → Sched. Date → the next row's Check #; each cell saves as you leave it
- **Status icon preview:** Scheduled icon appears in Column E while editing as soon as a date is typed — no save required
- **Status dropdown:** `Scheduled` option appears in the dropdown only when `scheduled_date IS NOT NULL`; hidden when null (no date = no scheduled state possible)

### Month Navigation
- Tab bar at bottom of register: January through December + Yearly Summary
- Current month highlighted/underlined
- Past months show lock icon 🔒 on hover
- Future month tabs are accessible (for pre-entry of scheduled items) and show no lock icon; navigating to a future month with no existing register triggers the Initialize modal to create one

### Locked Month Banner
```
🔒 This register is closed (January 2026)
All entries are read-only.
[ Unlock to Edit ]
```

### When a Save Fails
When one of the saves below fails, a red message above the register says what wasn't done, and why when the reason is known. It stays until it is dismissed, the same thing is saved after all, another red message takes its place, or the user goes to another month.
- **An entry or an opening balance:** the register shows the last saved values (#119, #154)
- **Closing, unlocking, reopening or re-locking a month** (decided by Alex 2026-12-29, #173): the message names the month and says that it wasn't closed, unlocked, reopened or re-locked. The month stays as it was, and the same button tries again
  - The month's own lock is the first thing that a close or a re-lock saves. If that fails, nothing else has changed: no other month's opening or status, and no audit entry
  - If the lock was saved and something after it wasn't, the month is closed all the same, and a red message says what is missing: the later months' openings (§11), or that the month, or the one before it, isn't `hard_closed` yet. Opening that month does the last one again
  - Without a connection these four fail too. They don't wait to be saved later, as an entry does
  - If only the answer was lost, the step counts as saved: the app reads the month again to find out. If it can't read it either, or the save arrives later, it has said that the step failed. It takes that back once it reads the month again, and names what a close or a re-lock left undone in the later months
- **A carry into later months:** see §11 (#168)

### Mobile Responsiveness
- Progressive Web App (PWA) — installable on mobile home screen
- Offline-first: register readable without network; edits queue and sync on reconnect
- On mobile: columns collapse gracefully; Description and Balance always visible
- Status icons remain full-size on all screen sizes
- Touch targets minimum 44x44px for all interactive elements

---

## 17. Validation Rules

### Transaction Row Validation
| Field | Rule |
|---|---|
| Date | Required; valid MM/DD/YYYY format; in the month and year of its register; future dates allowed |
| Description | Required; max 255 characters; not blank |
| Debit | Positive decimal, max 2 decimal places; cannot coexist with Credit |
| Credit | Positive decimal, max 2 decimal places; cannot coexist with Debit |
| Check # | Positive integer only; optional |
| At least one of Debit/Credit | Row must have either debit or credit to compute balance |
| Notes | Free text; no format constraints; no effect on status |
| Sched. Date | Optional; valid date; stored as `YYYY-MM-DD`; drives `scheduled`/`in_flight` status on save |

**A Date belongs to its register's month** (decided by Alex 2026-12-28, "Refuse it", #157). In December 2026's register, 12/01/2026 to 12/31/2026 are accepted.
- Any other date is refused, the same month of another year included. It isn't saved, and a message under the Date cell says that it belongs to another month (§16)
- Leaving the cell brings an entry's old Date back. A new row's Date is empty instead, and today isn't filled in for it, so the row isn't stored until a Date in the month is entered
- The rule applies when a Date is entered or changed. An entry stored with such a date before the rule keeps it ("Leave them alone"): it still shows and counts, its other cells can be edited, and it can be moved within its date
- A copy is a new entry, so copying such an entry is refused too, with a message on the row it is pasted on
- Sched. Date can be in any month

**How an amount may be typed** (#148). The whole text has to be one amount: it is never read in part and never rounded, so what is saved is what was typed.
- Accepted: `25`, `25.`, `25.5`, `25.50`, `.50`, `1234.50`, `1,234.50`, with or without a `$` in front, and with spaces before or after
- A comma only separates thousands: `25,00` and `1,23` are refused
- More than 2 decimals is refused, not rounded: `12.345`
- Anything else in the text is refused: `1o0`, `12.5.0`, `1-2`
- The opening balance, typed in the register or in the Initialize form, follows the same rule and can also be 0 or negative (`-25.00` or `-$25.00`). A refused one isn't saved: a message by the field says why, and the field stays open with its text

### Balance Validation
| Rule |
|---|
| Balance column H is never editable |
| Opening balance is never editable after being set (except by admin unlock) |
| Running balance recomputes on every save |
| Void rows produce null balance and do not affect running total |

### Account Validation
| Field | Rule |
|---|---|
| Routing number | Exactly 9 digits; numeric only |
| Account number | 8–17 digits; numeric only |
| Nickname | Required; max 50 characters |

---

## 18. Bank Sync (Optional — v2)

Bank sync is an **optional enhancement** for reconciliation assistance. It is not required for the core register to function.

### Integration: Plaid
- Plaid Link for secure bank connection
- Read-only access — no write permissions to bank ever
- Transactions fetched for matching purposes only

### Sync Model
- Bank transactions are fetched and stored separately from ledger transactions
- App attempts to **match** bank transactions to existing ledger entries
- Matched = AI suggests marking ledger entry as `pending` or `cleared`
- Unmatched bank transaction = AI flags: *"Bank shows a $45.96 Walgreens on 3/18 — do you want to add this to your register?"*
- User always has final authority — no auto-merge, ever

### What Bank Sync Never Does
- Never overwrites a user-entered transaction
- Never auto-creates ledger entries
- Never auto-changes a transaction status
- Never deletes any ledger data

---

## 19. Tech Stack Recommendation

> **Implementation deviation.** This section specifies the Anthropic
> integration via Supabase Edge Function. `src/lib/reconciliation/
> reconciliationService.ts` instead calls the SDK in-browser with
> `dangerouslyAllowBrowser: true`, which inlines `VITE_ANTHROPIC_API_KEY` into
> the client bundle. Safe while local-only; must be resolved before any
> deployment. Blocks CUJ-11.

### Frontend
| Layer | Technology | Reason |
|---|---|---|
| Framework | React + TypeScript | Component-based, type-safe, excellent ecosystem |
| Styling | Tailwind CSS | Utility-first, responsive, consistent |
| PWA | Vite PWA plugin | Offline support, mobile installable |
| Local cache | IndexedDB (via Dexie.js) | Offline-first reads |
| State | Zustand or React Query | Lightweight, predictable |

### Backend
| Layer | Technology | Reason |
|---|---|---|
| Platform | Supabase | Managed Postgres + Auth + RLS + Realtime |
| Database | PostgreSQL | ACID compliant, ideal for financial ledger |
| Auth | Supabase Auth | Built-in MFA, JWT, session management |
| Security | Row-Level Security | User data isolation at database level |
| API | Supabase auto-generated REST + custom Edge Functions | |

### AI
| Layer | Technology |
|---|---|
| Model | Anthropic Claude (claude-sonnet) |
| Integration | Anthropic API via Supabase Edge Function |
| Context | Per-session reconciliation context passed with each request |

### Bank Sync (v2)
| Layer | Technology |
|---|---|
| Provider | Plaid |
| Access | Read-only |
| Storage | Separate `bank_transactions` table — never mixed with ledger |

---

## 20. Build Phases

### Phase 1 — Foundation (MVP)
- User authentication (email + password + MFA)
- Account management (CRUD)
- Monthly register view (one month at a time)
- Transaction CRUD (inline editing, autosave)
- Column definitions B–I fully implemented
- Three balance computations (Current / Available / Actual)
- Status system (recorded / scheduled / pending / cleared / void)
- Scheduled auto-trigger from `scheduled_date` (Column J)
- Mutual exclusivity rule (debit/credit)
- Running balance computation (never stored)
- Monthly carry-forward (normalized single rule)
- Month navigation (tab bar)
- Yearly summary (derived, read-only)
- Locked months with Option B unlock
- Audit log (append-only)
- Mobile responsive / PWA

### Phase 2 — Reconciliation & AI
- Header balance input (user enters bank's current/available)
- Reconciliation status indicator
- Gap diagnostic display
- AI reconciliation assistant (gap explanation, status suggestions)
- In-flight prompt system (scheduled date passed)
- AI suggestion accept/ignore flow
- Audit log entries for AI-accepted suggestions

### Phase 3 — Bank Sync (Optional)
- Plaid integration (read-only)
- Bank transaction fetching and storage
- AI-assisted matching (bank → ledger)
- Unmatched transaction flagging
- Sync status indicator

### Phase 4 — Polish, Export & Statement Reconciliation
- CSV export (per month, per year)
- PDF export (register view)
- Account settings (routing/account number management)
- Audit log viewer (user-facing)
- Performance optimization
- Accessibility audit (WCAG 2.1 AA)
- Statement-level reconciliation (see §21): manual statement balance entry, period-end balance comparison, reconciliation event persistence, discrepancy surfacing
- Auto-carry: silently auto-create any viewed month's register from the most recent prior month's closing balance; Initialize modal appears only when no prior register exists (see §11)

---

## 21. Statement-Level Reconciliation (Phase 4)

### Purpose and Scope

The existing reconciliation system (§13, §14) operates at the **transaction level**: it matches individual transactions between the user's ledger and the bank's reported activity and drives status updates (`pending` → `cleared`). This keeps the register current but cannot definitively verify that the register's closing balance for a period equals the bank's own period-end statement balance. Statement-level reconciliation closes that gap by comparing two frozen, period-end snapshots — the register's computed closing balance and the bank's issued statement ending balance — where the math must agree exactly.

### Two-Tier Reconciliation Model

| Tier | Scope | When | Data source | Balance comparison |
|---|---|---|---|---|
| **Daily (transaction-level)** | Individual transactions | Continuously; driven by user | Bank's live data via Plaid (Phase 3) or manual | Not performed — bank-internal pending timing and "available balance" calculations introduce noise that produces false discrepancies |
| **Monthly (statement-level)** | Period-end closing balance | After bank issues monthly statement (typically 5–10 days after month-end) | Bank-issued statement (manual entry or CSV import) | Performed — both sides are frozen snapshots of the same period; math must agree exactly |

**Why both tiers are necessary:**
- Daily reconciliation keeps the register current as activity happens but cannot rigorously verify balance correctness because of bank-internal timing.
- Statement reconciliation provides definitive period-end verification but is only possible once the bank issues the monthly statement.
- Together they deliver both **currency** (daily accuracy) and **rigor** (monthly proof).

### Statement Reconciliation Workflow

1. User receives the bank's monthly statement (PDF, CSV, or just the ending balance number) — typically 5–10 days after month-end.
2. User navigates to the relevant past month's register.
3. User opens the "Reconcile Statement" affordance (button, modal, or settings panel — specific UI design TBD for Phase 4 implementation).
4. User enters the bank statement's **ending balance** for that month.
5. System computes the register's closing balance for the same month using the existing Formula C / closing-balance logic (§9).
6. System compares the two values:
   - **Match (difference = $0.00):** Month is marked `statement-reconciled`. A reconciliation event is recorded with timestamp, the statement balance entered, and the computed register balance.
   - **Mismatch:** System surfaces the discrepancy amount. Optionally, the AI layer (§14) may be invoked to help identify transactions present on one side but not the other. Resolution paths: (a) finding a missing or extra transaction, (b) correcting a status mistake, or (c) escalating to the bank (rare bank error). Discrepancy is not resolved automatically — user action required in all cases.
7. Reconciliation events are persistent and visible in audit history.

### State Machine Integration

The `statement-reconciled` marker sits **between `soft_closed` and `hard_closed`** in the month lifecycle:

```
[soft_closed]
  → (user enters statement balance; amounts match)
[statement-reconciled marker applied — registers.statement_reconciled_at set]
  → (next sequential month transitions to soft_closed)
[hard_closed]
```

This aligns with real-world banking rhythm: a month soft-closes when all transactions clear, the bank statement arrives a few days later, the user reconciles it then, and hard-close occurs when the next month also soft-closes.

**Important:** `statement-reconciled` is a **verification marker**, not a separate `month_status` enum value. It is stored as metadata on the `registers` row (`statement_reconciled_at TIMESTAMPTZ`, `statement_balance_entered NUMERIC(12,2)`) and does not modify the existing `month_status` state machine.

**DEFERRED DESIGN DECISION — Required vs. optional before hard-close:**

| Option | Trade-off |
|---|---|
| **Required** | Higher rigor; enforces good discipline; but blocks hard-close if user delays statement reconciliation |
| **Optional** | Flexible; but lets users skip the verification step entirely |
| **Optional with strong UI nudge** | Encouraged but not blocking — likely the right answer |

This decision is deferred to Phase 4 implementation, to be informed by user testing.

### Data Sources for Statement Balance

| Source | Availability | Notes |
|---|---|---|
| **Manual entry** | Always (Phase 4) | User types the statement's ending balance. Minimum viable form of this feature. |
| **CSV import** | Phase 4 | If user imports a bank statement CSV, the ending balance can be parsed automatically. |
| **Plaid** | Not applicable | Plaid provides transaction lists and current balances — it does not surface bank-issued statement balances as a first-class data source. Statements are bank-issued artifacts, not Plaid concepts. Plaid data serves daily (transaction-level) reconciliation; it does not substitute for statement-level reconciliation. |

### Relationship to Existing Phase 2 Reconciliation

The Phase 2 AI reconciliation system (§13, §14) — the "Reconcile" button, gap analysis, and suggestion flow — is **unchanged**. It serves transaction-level reconciliation and continues to do that job.

Statement-level reconciliation is **additive**: a second verification step applied after a month soft-closes. It does not replace, modify, or interact with the Phase 2 reconciliation panel.

The AI layer (§14) may optionally be extended to help explain statement-level discrepancies (e.g., identifying transactions on one side but not the other). This is an enhancement, not a core requirement.

### Persistence — Reconciliation Events

Statement reconciliation events are stored as structured, append-only records associated with a `register_id`, consistent with the audit log principle (§12).

```
statement_reconciliation_events table:
  id:                        UUID          auto-generated, primary key
  register_id:               UUID          foreign key → registers
  user_id:                   UUID          foreign key → users
  statement_balance:         NUMERIC(12,2) balance entered by user
  computed_register_balance: NUMERIC(12,2) register closing balance at time of event
  discrepancy:               NUMERIC(12,2) statement_balance − computed_register_balance
  status:                    Enum          'matched' | 'discrepancy'
  resolved_at:               TIMESTAMPTZ?  set when a discrepancy is subsequently resolved
  notes:                     TEXT?         optional user note
  timestamp:                 TIMESTAMPTZ   server-side, immutable
```

The `registers` table gains two columns to support this feature:
```sql
statement_reconciled_at    TIMESTAMPTZ   -- null if not yet statement-reconciled
statement_balance_entered  NUMERIC(12,2) -- the balance entered at reconciliation time
```

---

## Appendix A — Glossary

| Term | Definition |
|---|---|
| **Ledger Balance** | The authoritative balance computed from all user-entered transactions |
| **Current Balance** | Ledger balance relabeled as the bank-side reconciliation target |
| **Available Balance** | Balance computed from cleared transactions only; mirrors bank's available |
| **Actual Balance** | Ledger balance relabeled as the user's true spendable truth |
| **Convergence** | The state when Current = Available = Actual; fully reconciled |
| **Opening Balance** | The starting balance of a monthly register; carried from prior month closing |
| **Closing Balance** | The balance of the last non-void transaction row in a month |
| **Carry-Forward** | The automatic transfer of a closing balance to the next month's opening balance |
| **Reconciliation** | The process of confirming ledger matches bank; user-performed, AI-assisted |
| **In-Flight** | A scheduled payment whose date has passed but bank confirmation not yet received |
| **Void** | A cancelled transaction; excluded from all computations; never deleted |

---

## Appendix B — Key Rules Summary (Quick Reference for Developers)

1. Balance column H is **never stored** — always computed on read
2. Debit and credit are **mutually exclusive** per row — enforced at DB and UI layers
3. Opening balance is **read-only** after being set (except manual unlock)
4. Carry-forward is **one rule**: prior month last balance → current month opening
5. Scheduled icon is **auto-triggered** by `scheduled_date` (Column J) — `scheduled_date` is the single source of truth; Notes/Memos is free text only
6. **Nothing changes silently** — AI suggests, user confirms, always
7. Audit log is **append-only** — no modifications or deletions, ever
8. Routing and account numbers are **encrypted at rest** and **masked in UI**
9. Void is the only way to "delete" a transaction — **hard delete is never permitted**
10. All three balances **converge** when fully reconciled — this is the validation test

---

*End of Specification — Version 1.0*