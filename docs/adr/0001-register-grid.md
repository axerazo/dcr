# ADR 0001: The register grid is built by extending today's table

- Status: **Proposed** (waiting on Alex's decision)
- Date: 2026-12-19
- Issue: [#65](https://github.com/axerazo/dcr/issues/65)
- Evidence: [Spike #65 write-up](../spikes/65-register-grid.md)

An ADR (architecture decision record) is a short file that states the context, the options, the
decision and what follows from it, so later sessions and agents can see why the register is built
the way it is. When Alex decides, the status changes to Accepted (or the decision line changes to
his pick), with his name and the date.

## Context

Alex decided on 2026-11-06 that the register becomes Excel-style: type directly into cells, Tab
across columns, finishing a row continues to the next, and each register starts with 250 rows. On
2026-12-19 he added four needs: move rows by cut and paste (across dates and within a day), sort
and filter by column as a view, more rows than 250, and editing any row with the core logic
unchanged. Every dependency must be free and open source under an MIT-compatible licence, with
every needed feature in the free tier (BACKLOG decision, 2026-11-06).

## Options considered

- **A. Extend today's hand-built table**, with TanStack Table (MIT) for the sort and filter view.
- **C. AG Grid Community** (MIT), Community modules only.
- Screened out: react-data-grid (beta, needs React 19.2), Handsontable (proprietary licence),
  Glide Data Grid (canvas cells), jspreadsheet CE (no core release since 2025-08).

## Decision (proposed)

Build the Excel-style register on **option A**. It scored 93 of 110 against C's 76 (a blind
checker scored 87 against 68), passed all eight pass-or-fail probe checks, keeps every row in the page for Playwright, adds about 15 KB to the download instead
of about 320 KB, and needs the least E2E rework.

Decided by: (Alex, date)

## Consequences

- We own the grid's keyboard model and ARIA attributes. The build must cover Shift+Tab, keyboard
  access to filters and accessible names, which AG Grid would have provided.
- Drag to move rows is optional extra work; cut and paste meets Alex's need.
- The register follows `row_order` (SPEC §11) instead of date, so moves stick. Balances still come
  only from the engine; `balance.ts` and `rollover.ts` don't change.
- The 220-row cap in SPEC §11 and `MAX_ROWS` is lifted (Alex, 2026-12-19); the SPEC edit goes in
  the build issue.
- E2E: `RegisterPage` helpers are rewritten for typing into blank rows, and CUJ-06 and CUJ-07 need
  new read-only oracle lines from Alex.
- #62 (newest or oldest first) builds on this grid; both prototypes showed it fits. Newest first
  shows a single entry row on top, not the full set of blank rows (Alex, 2026-12-19).
- Revisit if the register ever needs thousands of rows on screen at once, where a virtualizing grid
  such as AG Grid earns its size.
