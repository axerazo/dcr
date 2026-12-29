# ADR 0001: The register grid is built by extending today's table

- Status: **Accepted** (Alex, 2026-12-20)
- Date: 2026-12-19, accepted 2026-12-20, amended 2026-12-20 (rows stay in date order),
  2026-12-21 (sort view without TanStack Table) and 2026-12-28 (filter boxes, also without it)
- Issue: [#65](https://github.com/axerazo/dcr/issues/65)
- Evidence: [Spike #65 write-up](../spikes/65-register-grid.md)

An ADR (architecture decision record) is a short file that states the context, the options, the
decision and what follows from it, so later sessions and agents can see why the register is built
the way it is.

## Context

Alex decided on 2026-11-06 that the register becomes Excel-style: type directly into cells, Tab
across columns, finishing a row continues to the next, and each register starts with 250 rows. On
2026-12-19 he added four needs: move rows by cut and paste, sort
and filter by column as a view, more rows than 250, and editing any row with the core logic
unchanged. On 2026-12-20 he narrowed the first need: within a month, rows are always in date order,
and cut and paste reorders rows only within the same date (to show how the day went). The
register never follows the bank's order. Every dependency must be free and open source under an MIT-compatible licence, with
every needed feature in the free tier (BACKLOG decision, 2026-11-06).

## Options considered

- **A. Extend today's hand-built table**, with TanStack Table (MIT) for the sort view.
- **C. AG Grid Community** (MIT), Community modules only.
- Screened out: react-data-grid (beta, needs React 19.2), Handsontable (proprietary licence),
  Glide Data Grid (canvas cells), jspreadsheet CE (no core release since 2025-08).

## Decision

Build the Excel-style register on **option A**. It scored 83 of 100 against C's 72 (a blind
checker scored 79 against 64 on the same criteria), passed all eight pass-or-fail probe checks,
adds about 15 KB to the download instead of about 320 KB, and is the only option where typing into
a new row and tabbing across it worked. Alex tried both prototypes on 2026-12-19 and agreed with A.

Decided by: Alex, 2026-12-20, after trying both prototypes by hand over two days. His review
(newest-first layout, cut, copy and paste of whole rows, row numbers, filtering parked, tests built
around the product) shaped the consequences below.

## Consequences

- We own the grid's keyboard model and ARIA attributes. The build must cover Shift+Tab, keyboard
  access to filters and accessible names, which AG Grid would have provided.
- Rows move and duplicate by cut, copy and paste (Ctrl+X, Ctrl+C, Ctrl+V and a right-click
  menu), only within the same date: a paste onto a row with another date is refused, so a move
  never changes a date. A wrong date is fixed by editing the Date cell. A copy starts as Recorded and drops the check number, confirmation number and scheduled
  date. No drag (Alex prefers cut and paste). A row-number column selects whole rows, as in Excel;
  the numbers are screen positions, never stored.
- Sorting by column is in, and so is a filter box under each column (Alex, 2026-12-22, #151). The
  filter dialog is dropped.
- The sort view is our own code, without TanStack Table (Alex, 2026-12-21, #129). The prototype used
  the library for sorting and filtering together; sorting by one column is one small function
  (`sortView.ts`), so the app gains no dependency.
- The filters are our own code too (#151). This ADR said to look at the library again if filtering
  came back. It would still need our own matching rules (dates by day, amounts as shown), and our
  own rules for the rows that must not move or go while you work. What it would take over is one
  `filter` call. So nothing changes for the 2026-12-21 choice, and there is still no new dependency.
  Look again only if the register needs grouping, or filters combined with "or".
- Tests are built around the product, not the other way around (Alex, 2026-12-19), so E2E
  rework is a cost to plan, not a reason to pick a grid.
- The register lists rows by date, then by `row_order` within a date (SPEC §11), so moves inside
  a day stick and the date order never changes. It never follows the bank's order (Alex,
  2026-12-20). Balances still come only from the engine; `balance.ts` and `rollover.ts` don't
  change.
- The 220-row cap in SPEC §11 and `MAX_ROWS` is lifted (Alex, 2026-12-19); the SPEC edit goes in
  the build issue.
- E2E: `RegisterPage` helpers are rewritten for typing into blank rows, and CUJ-06 and CUJ-07 need
  new read-only oracle lines from Alex.
- #62 (newest or oldest first) builds on this grid; both prototypes showed it fits. Newest first
  shows a single entry row on top, not the full set of blank rows (Alex, 2026-12-19).
- Revisit if the register ever needs thousands of rows on screen at once, where a virtualizing grid
  such as AG Grid earns its size.
