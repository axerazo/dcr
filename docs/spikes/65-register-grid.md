# Spike #65: what the Excel-style register is built on

Status: decided. Alex chose option A on 2026-12-20.
Amended 2026-12-20: rows stay in date order and move only within a day; the register never follows the bank's order (ADR 0001). Notes below about moving rows across dates are superseded.
Decision record: [ADR 0001](../adr/0001-register-grid.md)
Issue: [#65](https://github.com/axerazo/dcr/issues/65), with the planning comment of 2026-12-19 (it supersedes the body)

## Recommendation

**Option A: extend today's hand-built table into a spreadsheet-style grid, with TanStack Table
(MIT) for the sort view.** It scored 83 of 100 against AG Grid Community's 72. It
passed all eight pass-or-fail probe checks (the other two are measurements), keeps every row in the page so the Playwright suite stays simple,
adds about 15 KB to the download instead of about 320 KB, and changes the least E2E code.
AG Grid wins on built-in drag, filters and accessibility, but the one thing the register exists
for, typing into a new row and tabbing across it, never worked end to end in its prototype.

Alex scores spreadsheet entry himself after trying both prototypes, and his score replaces the
builder's on that row of the matrix. That row can't flip the result unless it goes very badly for
A: with C at 5 and A unchanged at 4, C reaches 81 against A's 83. It flips only if C gets a 5 and A a 3 or lower.

Alex tried both prototypes on 2026-12-19 and 2026-12-20 and chose option A on 2026-12-20. He
decided from his hands-on review rather than a separate number, so the builder's entry score
stands. His feedback is in "Alex's review" below.

## What a spike is

A spike is a time-limited experiment that answers one question. What it produces is knowledge,
not shipping code. Here the question was "what do we build the Excel-style register on?", and the
output is this comparison, the scores and a decision record. The prototype code lives on the
`agent/65-grid-prototype` branch and is never merged.

## Requirements rated

From #65's body:
- type directly into cells; Tab across columns and on to the next row
- today's smart Tab skips: Status skips to Notes when Credit is filled; Debit skips Credit when it
  has a value (as `TransactionRow.tsx` does today)
- autosave on blur or Enter
- 250 display rows that are never stored as transactions
- locked and void rows read-only; the status menu
- saves through the existing `onSave` and `onVoid` handlers, so audit logging is unchanged
- balances shown from the engine only; the sticky header and the opening balance row

Added by Alex on 2026-12-19 (his words in the planning comment):
1. **Move rows** by cut and paste, across dates (to match the bank's order) and within a day
   (to show the order the day went).
2. **Sort and filter by column** as a temporary view; the saved order and every balance stay.
3. **More rows than 250** when needed.
4. **Edit any row** with the core logic unchanged.

Also rated: #62's sort order (oldest or newest first), Playwright testability, accessibility,
performance, bundle size, maintenance and migration effort.

## Options

| Option | What it is | Outcome |
| --- | --- | --- |
| A. Extend today's table | Our own `<table role="grid">` with a roving focus cell, plus TanStack Table 9.3.1 (MIT) for sorted and filtered row models | Prototyped |
| C. AG Grid Community 37.0.0 | MIT grid from AG Grid Ltd; only Community modules registered | Prototyped |
| react-data-grid 7.0.0-beta.64 | MIT | Not prototyped: still a beta, and every release since beta.49 requires React 19 (beta.58 onward needs 19.2). DCR runs React 18.3.1, so it would need the React 19 upgrade first (Phase 2 dependency majors). The last React 18 release is beta.48. |
| Handsontable 19.0.0 | Proprietary dual licence | Fails the licence gate: its `LICENSE.txt` allows only personal or evaluation use for free and needs a commercial licence otherwise. Not MIT-compatible. |
| Glide Data Grid 6.0.3 | MIT | Not prototyped: draws cells on a canvas, so Playwright and screen readers can't see the cells; its peer range stops at React 18 and it pulls in `lodash`, `marked` and a carousel. |
| jspreadsheet CE 5.0.4 | MIT (in its `LICENSE` file; the npm entry has no licence field) | Not prototyped: no core release since 2025-08, and its React wrapper (`@jspreadsheet-ce/react` 5.0.2) hasn't been updated since 2024-12. |

Versions and licences were read from the npm registry and each package's own `LICENSE` file on
2026-12-19.

## Gates (pass or fail)

| Gate | A | C | How checked |
| --- | --- | --- | --- |
| MIT-compatible licence | Pass: TanStack Table, table-core, react-store and store are MIT | Pass: `ag-grid-community`, `ag-grid-react`, `ag-stack` and `ag-charts-types` are MIT | `LICENSE` files and `package.json` in `node_modules` |
| Every needed feature free, no licence key | Pass | Pass, with care: clipboard, cell-range selection and the context menu are Enterprise only (they are not in Community's module list). The prototype's cut and paste is our own key handler, so nothing paid is needed. | AG Grid Community module exports |
| No network calls | Pass | Pass | No `fetch`, `XMLHttpRequest`, `sendBeacon` or `WebSocket` in either library's bundle, and zero requests to any outside host during every probe run |
| Saves go through `onSave` / `onVoid` / `onCreate` | Pass | Pass: `readOnlyEdit` stops the grid from changing data; every edit arrives in `onCellEditRequest` | Prototype store logs every call; probe reads the log |
| Balances only from the engine | Pass | Pass | Both read `computeRunningBalance` (`src/lib/balance.ts`, unchanged) over the rows in `row_order` |

## How the evidence was gathered

- Two throwaway prototypes on `agent/65-grid-prototype` under `spike/`: fake register data, an
  in-memory store that saves through the same three handlers, and balances from the engine.
  Nothing under `src/`, `e2e/` or `supabase/` changed.
- One Playwright spec (`spike/probe/grid-probe.spec.ts`) runs the same ten checks against both,
  on a production build, in GitHub Actions (workflow `Spike 65 probe`, branch-only). Results below
  are from run 50503170927 (commit 42c1b62) unless noted. Checks 1 to 8 pass or fail; checks 9
  (axe) and 10 (speed) only measure.
- The probe finds cells by data attributes (`data-col` in A, AG Grid's `col-id` in C). Both
  prototypes expose `role="grid"` and `role="gridcell"`, but a lookup by role alone was not tested.
- Bundle sizes from `vite build` (gzip), next to today's app.

## Probe results

| Check | A | C |
| --- | --- | --- |
| 1. Type into a blank row, Tab with smart skips, autosave, engine balance | Pass: Tab went Description → Status → Debit → Notes; new row's balance correct | **Fail in all eight runs where the grid rendered** (runs 50500974787, 50501447831, 50501775138, 50502031176, 50502307115, 50502706187, 50502947829, 50503170927). The best run reached Status, then Debit, but the last Tab landed on Credit. After further fixes, focus jumped back to Description or was lost when the blank row turned into an entry. AG Grid fires Tab before the save, and the row is redrawn when its data changes. |
| 2. Move rows (cut and paste), closing balance unchanged | Pass. Drag not built (would be our own code) | Pass, and the built-in drag handle also works |
| 3. Sort is a view: balances same, moves blocked, blank rows back after clearing | Pass | Pass on balances and blocked moves; the "view is on" notice lagged the sort in the last run |
| 4. Filter is a view: only matching rows, real balances | Pass | Pass (needed stable callbacks; earlier runs lost the filter on each re-render) |
| 5. Newest first (#62): order flips, blank rows on top, same balances | Pass | Pass |
| 6. Void rows and a locked month take no edits | Pass | Pass |
| 7. Status menu saves (Void through `onVoid`) | Pass | Pass |
| 8. 250 rows, grow by 50 | Pass; 251 then 301 rows in the page | Pass; only 27 rows in the page at a time (virtualized) |
| 9. Accessibility (axe on the grid) | `color-contrast` on 63 nodes: the prototype's own grey read-only text, a styling fix | `empty-table-header` on 1 node (the drag column) |
| 10. Speed at 220 entries / 250 rows | First rows in 116 ms; keystroke to next frame median 18 ms, p95 22 ms; grow 58 ms | First rows in 137 ms; keystroke median 3 ms, p95 18 ms; grow 72 ms |

What the numbers mean:
- Both are fast enough to feel instant. A re-renders the table on each keystroke (median 18 ms,
  about one frame); the build should keep the cell being edited in its own state so that stays
  flat as rows grow.
- C keeps only the rows near the screen in the page. That is what makes it fast with huge data,
  and it is also why the probe needed a test hook (`window.__agGridApi`) and AG Grid's scroll API
  to find rows below the fold. Clicking rows in a sorted view first failed with "element was
  detached" until that hook existed. Every page-object helper in DCR's suite would need the same.

## #65's listed behaviours, one by one

| Behaviour | A | C | Probed? |
| --- | --- | --- | --- |
| Type directly into cells | Yes | Yes for existing rows; a new row broke focus | Yes (check 1) |
| Tab across and on to the next row | Built; across tested | Built (`tabToNextCell`); across tested | On to the next row not probed |
| Smart skip: Debit skips Credit when it has a value | Yes | Not reached in a passing run | Yes (check 1) |
| Smart skip: Status skips to Notes when Credit is filled | Built (shared rule) | Built (shared rule) | No |
| Autosave on Enter or blur | Built; save on Tab probed | Built (`stopEditingWhenCellsLoseFocus`); save on Tab probed | Enter and blur not probed |
| 250 display rows, never stored | Yes | Yes | Yes (check 8; blank rows are display only by design) |
| Locked and void rows read-only | Yes | Yes | Yes (check 6) |
| Status menu | Native select | AG Grid picker | Yes (check 7) |
| Saves through `onSave` / `onVoid` | Yes | Yes (`readOnlyEdit`) | Yes (every check reads the save log) |
| Balances from the engine only | Yes | Yes | Yes (checks 1 to 5) |
| Sticky header | Yes (CSS) | Yes (built in) | No (seen in the prototypes) |
| Opening balance row | Table row | Pinned row | No (seen in the prototypes) |

## Bundle size (gzip, from `vite build`)

| | JS added |
| --- | --- |
| Today's app (all JS) | 119 KB |
| A: grid code + TanStack Table | about 15 KB |
| C: grid code + AG Grid Community modules | about 320 KB, roughly 2.7 times today's whole app |

## Scores (builder's, 1 to 5, weighted)

| Criterion | Weight | A | C | Why |
| --- | --- | --- | --- | --- |
| Spreadsheet entry and keyboard | 3 | 4 | 2 | A passed every keyboard check; we own the keyboard code. C's navigation is mature, but typing into a new row and tabbing on never worked end to end |
| Move rows (cut and paste, drag) | 2 | 3 | 4 | Both cut and paste; only C has drag built in |
| Sort and filter as a view | 2 | 4 | 4 | Both keep balances and block moves; C's column filters are richer, but its "view is on" notice lagged the sort in the last run |
| More rows on demand | 1 | 5 | 5 | Both |
| Today's register behaviours kept | 3 | 5 | 4 | A is the same markup family as today; C needs a pinned row for the opening balance, its scroll API for the #61 landing row, and a different status picker |
| #62 sort order | 2 | 5 | 5 | Both passed |
| Playwright testability | 0 | 5 | 2 | Not weighted (Alex, 2026-12-19: tests are built around the product, not the other way around). Kept for the record: A has every row in the page; C needed a test hook and scroll helpers |
| Accessibility | 2 | 3 | 4 | C ships a mature ARIA grid; in A we own every role and attribute |
| Migration effort and E2E rework | 2 | 4 | 2 | See the estimate below |
| Performance | 1 | 4 | 5 | Both instant; A needs care with per-keystroke renders |
| Bundle size | 1 | 5 | 2 | 15 KB against 320 KB |
| Maintenance and vendor | 1 | 4 | 4 | TanStack Table is active (v9 is a new major); AG Grid is very active, but it's a company whose paid tier already holds clipboard and ranges |
| **Total (of 100)** | | **83** | **72** | |

The separate checker scored the same evidence blind, before seeing this table: A 87, C 68 of 110
(A 79, C 64 of 100 without testability), same pick. No criterion differed by 2 or more after the
sort-and-filter score above was corrected.

## E2E rework estimate

Seven of the nine spec files (02 to 07) touch the register through `e2e/pages/RegisterPage.ts`;
00 and 01 don't. Six call
`addTransaction`, and CUJ-06 and CUJ-07 use the Add transaction button as their read-only check
(BACKLOG decision, 2026-12-14).

- **A:** rewrite the `RegisterPage` helpers for typing into a blank row (`addTransaction`,
  `openStatusMenu`, `updateTransactionStatus`, maybe `voidTransaction`); column positions stay as
  they are. CUJ-06 and CUJ-07 need new oracle lines for "read-only" now that the Add button goes
  away. CUJ-05's status-menu spec (#60) should still hold if the register keeps its scroll
  container. Estimate: one page object and 2 to 3 specs.
- **C:** rewrite `RegisterPage` around AG Grid's markup (`col-id` attributes instead of column
  positions) and add scroll-into-view to every row lookup. CUJ-05's status-menu spec measures the
  register's own scroll container, which AG Grid replaces, so it needs new oracle lines, as do
  CUJ-06 and CUJ-07. Estimate: a page-object rewrite and 3 to 4 specs, with all seven rechecked.

Any oracle line change is Alex's to write (TEST_PLAN §4).

## Findings to carry into the build

- **Row order.** SPEC §11 says rows follow entry order (`row_order`), not date. Today
  `useTransactions` sorts by `date`, then `created_at`, and `row_order` is set but not used for
  display. Moving rows needs the register to follow `row_order`. Moving a row changes the running
  balance only on the rows between its old and new place; the closing balance and next month's
  opening are the sum of every amount, so they don't change. Nothing in `src/lib/balance.ts` or
  `src/lib/rollover.ts` changes. Logged in BACKLOG.
- **Row cap.** SPEC §11 and `MAX_ROWS` cap a month at 220 transactions. Alex decided on
  2026-12-19 to lift it; the SPEC edit belongs to the build issue. Logged in BACKLOG.
- **New rows keep their identity.** A blank row should hand its id to the entry typed into it (in
  the app, a client-generated UUID sent with the insert), so focus and editing stay on that row.
  The prototypes do this.
- **Newest first shows one entry row on top.** In oldest first, the blank rows sit below the
  entries as in Excel. In newest first, a single blank row sits at the top and the newest entries
  follow right under it, instead of every blank row pushing the entries out of view (Alex's
  feedback on prototype A, 2026-12-19; the prototype now does this).
- **Sort and filter never move rows.** Both prototypes block cut and paste while a sort or filter
  is on and say so on screen. Your order changes only by a move.
- **Is C's entry failure a hard limit?** Probably not. It got about six fix attempts in the
  spike's time. Untried routes include a pinned "new row" at the top or bottom, or editing blank
  rows without `readOnlyEdit`. Either would move C away from "type into any blank row", and the
  glue it already needed is part of the finding.
- **Styling is not part of the spike.** The prototypes use plain throwaway CSS on purpose. The build
  styles the grid with the app's own Tailwind classes, keeps SPEC §16's row visual states (status
  tints, struck-through void rows) and styles the new pieces (row numbers, row selection, the cut or
  copied outline) to match. Because option A is our own markup, the look stays fully ours; AG Grid
  would have meant working inside its theme system. The prototype's grey read-only text also failed
  axe's contrast check, so the build checks contrast too.
- **What A still has to build:** drag to move (optional; cut and paste covers the need),
  Shift+Tab with smart skips, keyboard access to the filter row, and the accessible names that
  AG Grid would have given for free.

## Alex's review (2026-12-19)

Alex tried both prototypes and agreed with option A. His points, and what changed:

- **Newest first showed every blank row on top.** Fixed in both prototypes: newest first shows
  one entry row on top, oldest first keeps the blank rows below the entries.
- **Cut, copy and paste whole rows.** Prototype A already had cut and paste (Ctrl+X, then Ctrl+V
  on the row it should go above), but nothing on screen said so. It now also copies a whole row
  (Ctrl+C, then Ctrl+V), shows a one-line hint above the grid, and has a right-click menu with
  Cut row, Copy row and Paste above this row. A copy keeps the date, description, amounts and
  notes, starts as Recorded, and drops the check number, confirmation number and scheduled date,
  which belong to the original payment. Alex prefers cut and paste to drag, so drag stays out.
- **Row numbers select whole rows** (2026-12-20). Alex could cut and paste from a single cell,
  but wanted to see that the whole row was selected, as in Excel. Prototype A now has a row-number
  column: clicking a number (or Shift+Space in a cell) highlights the whole row, and a cut or
  copied row gets a dashed outline until it's pasted. Row numbers are screen positions only; they
  are never stored and are not `row_order`.
- **Tests follow the product.** Alex's words: "We automate our tests around the product, not the
  other way around." Playwright testability no longer counts in the score.
- **Per-column filters.** Typing in a filter box was taken as typing into the grid in prototype A
  (fixed: keys typed in the filter row now stay there). More important, Alex is unsure about a
  filter row at all. He may want a filter dialog that runs like a query and shows the matching
  entries, or no filter. So the build includes sorting and leaves filtering out; the filter idea
  is in BACKLOG. *(2026-12-22: Alex chose the filter box under each column and dropped the dialog,
  [#151](https://github.com/axerazo/dcr/issues/151).)*
- **Prototype C:** Tab moved between whole rows, in the wrong direction, instead of across fields.
  One more sign of the glue AG Grid needs here.

## Try it yourself

From the branch's `spike/README.md` (Git Bash):

```
cd /c/workspace/dcr
git fetch origin agent/65-grid-prototype
git worktree add ../dcr-spike-65 origin/agent/65-grid-prototype
cd ../dcr-spike-65
npm ci
npx vite --config spike/vite.config.ts
```

Open http://127.0.0.1:5175/ and pick a prototype. Run the probe with
`npx playwright test --config spike/playwright.config.ts`.
