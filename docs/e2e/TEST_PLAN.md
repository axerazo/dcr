# DCR End-to-End Test Plan — Critical User Journeys

**Status:** v1 (approved; Waves 1–2 implemented, Wave 3 all but CUJ-10; per-journey status in §3) · **Owner:** Alex Erazo · **Tooling:** Playwright (`@playwright/test`)
**Scope basis:** SPEC.md as of Phase 1.5 (`8dde301`) — oracle carry-forward rule, register auto-creation

---

## 1. Purpose and scope

This plan scopes DCR's end-to-end test suite around **critical user journeys (CUJs)** — the
goal-oriented paths a user takes through the running application. Unit tests (Vitest) prove
the calculation engine in isolation; the golden-master suite proves the engine against the
independent Excel oracle; the E2E suite proves that the *assembled application* — React UI,
TanStack Query state, Supabase persistence, auth, and month-lifecycle wiring — delivers those
same guarantees to a real browser session.

E2E tests are the most expensive layer of the pyramid, so this suite deliberately covers
**twelve journeys and no more**. Anything provable at a lower layer is tested at that layer;
journeys exist to catch what unit tests cannot: wiring, persistence, navigation, and
lifecycle-effect behavior across real page interactions.

### Who writes what (Alex writes the oracles)

This is the short version. The full rules are in `CLAUDE.md`, "Who builds, who checks" and
"Agent worktrees and permissions".

- Alex writes every §4 oracle line, makes the SPEC-vs-code calls, and reviews every spec at the
  PR gate. He hand-wrote the original specs for CUJ-01–06.
- Spec agents, each in a local agent worktree, write the new specs, CUJ-07–12 included. Every
  assertion traces to a §4 oracle line, marked `// oracle: CUJ-NN L<n>`, never to the app's code
  or behavior. Where §4 is silent or ambiguous, or the app disagrees with the SPEC, stop and ask
  Alex.
- The agent that wrote a `src/` change never writes the spec that tests it.
- In any other session, do not create or edit spec files unless Alex asks for that edit in the
  current message. The one exception is a `// BLOCKED-BY #N` unblock, within the limits in
  `CLAUDE.md`. When you see a problem, describe it and show the proposed diff in chat.
- You may write and change infrastructure when asked: `e2e/fixtures/`, `e2e/support/`,
  `e2e/setup/`, `playwright.config.ts`, `scripts/`, and CI config.
- Verify, don't assert. Check claims about app behavior against `src/`, `SPEC.md`,
  `supabase/migrations/`, or a live run, and cite file and line. Never answer from memory.
- A clean exit code is not proof. A passing test must exercise the thing being claimed.
  Where practical, show that it fails when the behavior is broken.
- Report what you actually ran and saw, including failures. No "should work".
- If Alex is wrong, say so plainly and show the evidence.

**Out of scope for E2E:** formula correctness across edge-case data (golden-master suite),
floating-point boundaries (unit tests), Supabase RLS policy correctness (Phase 2/3 concern,
tested via API-level tests when the Edge Function proxy lands), visual regression, and
performance/load.

## 2. Environment strategy

| Concern | Decision | Rationale |
| --- | --- | --- |
| Backend | **Supabase local** via CLI (Docker) | Hermetic runs; identical in CI; no cloud-project pollution |
| Auth | Sign in once in **global setup**, persist `storageState` | Each journey starts authenticated; login itself is CUJ-01, tested explicitly once |
| Test data | Seed helpers create an **isolated account per test** via the Supabase client | No cross-test coupling; UI-based setup only where the setup *is* the journey |
| Anthropic API | **Mocked** with `page.route()` interception (CUJ-11 only) | Deterministic, free, offline-capable; realistic fixture responses captured from real sessions |
| Browsers | Chromium in CI; Chromium + WebKit locally on demand | DCR is a personal-finance PWA; broad matrix deferred |
| Diagnostics | Trace + video on first retry; HTML report uploaded as CI artifact | Debuggability without slowing green runs |
| Selectors | `getByRole` / `getByLabel` first; `data-testid` only where semantics are absent | Doubles as a passive accessibility audit |

> **Resolved.** §2 commits to both "sign in once, persist `storageState`" and
> "isolated account per test." Under RLS these fight: the long-lived
> `storageState` user cannot see per-test seeded data. Two fixtures in
> `e2e/fixtures/seed.ts` resolve this differently for two situations:
>
> * **CUJ-02 through CUJ-12** (login is a precondition, not the subject): the
>   `seed` fixture overrides the session via `context.addInitScript`, which
>   runs after Playwright restores the project-level `storageState` and before
>   any page script, so the per-test user deterministically wins. The
>   `storageState` file itself stays in play only as an early canary — the
>   `setup` project proves the real sign-in path works once, against a
>   deliberately empty long-lived user, before any journey runs.
> * **CUJ-01** (login *is* the subject): `addInitScript` would pre-authenticate
>   the page before the test could ever reach the login form, and the
>   `chromium` project's default `storageState` would too. `01-auth.spec.ts`
>   must therefore reset to a signed-out context with
>   `test.use({ storageState: { cookies: [], origins: [] } })` (Playwright's
>   documented pattern for this) and use the `seedUnauthenticated` fixture,
>   which creates the same user/account/register as `seed` but never touches
>   the session — leaving the real UI login form the only path to
>   authentication for this one journey.

> **Resolved — month-boundary race.** "Isolated account per test" also
> creates a second, unrelated race: `e2e/fixtures/seed.ts` computes the
> seeded register's month/year with a Node-side `new Date()`, while
> `RegisterView.tsx` independently computes its own `new Date()` in the
> browser to decide which month is "current." These are two separate
> wall-clock reads in two separate processes; if a run straddles local
> midnight on the last day of a month, they can disagree about what month it
> is, and the seeded register won't be the one the app renders as current —
> a rare but real violation of the zero-flake DoD (§6). Both `seed` and
> `seedUnauthenticated` now capture `now` once and pin the browser context's
> clock to it via `context.clock.setFixedTime(now)` before seeding, then use
> that same `now` to compute the register's month/year — so the two sides
> agree by construction instead of by luck. `setFixedTime` (not `install`)
> is used deliberately: it pins `Date.now()`/`new Date()` but leaves real
> timers running, so TanStack Query's refetch/retry behavior is unaffected.

## 3. Journey inventory

Priority tiers: **P0** = smoke-critical (must pass before any merge), **P1** = core lifecycle,
**P2** = important but lower frequency. Status shows the journey's wave and, once its spec has
merged, the PR(s) that delivered it.

| # | Journey | Priority | Spec file | Status |
| --- | --- | --- | --- | --- |
| CUJ-01 | Sign in and land on the current month's register | P0 | `e2e/setup/auth.setup.ts` + `e2e/01-auth.spec.ts` | Done (Wave 1, #3, #16) |
| CUJ-02 | Record a transaction and see running balances update; date order, cut and paste; sorting | P0 | `e2e/02-record-transaction.spec.ts` + `e2e/02-dates-cut-paste.spec.ts` + `e2e/02-sort-view.spec.ts` | Done (Wave 1, #5; grid lines #163) |
| CUJ-03 | Void a transaction — strikethrough renders, voided amount drops out of balances | P0 | `e2e/03-void-transaction.spec.ts` | Done (Wave 1, #9) |
| CUJ-04 | Month rollover — register auto-created, opening balance live-carries | P0 | `e2e/04-auto-carry.spec.ts` | Done (Wave 2, #15) |
| CUJ-05 | Transaction status lifecycle — pending → cleared; available vs current balances diverge and reconverge | P1 | `e2e/05-status-lifecycle.spec.ts` + `e2e/05-status-menu.spec.ts` | Done (Wave 2, #18; unblocked by #22; status menu lines #100) |
| CUJ-06 | Close & Archive — ready-to-close prompt, soft close, lock banner, prior-month hard-close cascade | P1 | `e2e/06-close-archive.spec.ts` | Done (Wave 2, #18) |
| CUJ-07 | Unlock an archived month, edit, re-lock — including re-lock blocked while uncleared transactions exist | P2 | `e2e/07-unlock-relock.spec.ts` | Done (Wave 3, #95) |
| CUJ-08 | Opening-balance mismatch prompt — "Use closing balance" resolves; "Keep" requires a reason | P1 | `e2e/08-mismatch-prompt.spec.ts` | Done (Wave 3, #182) |
| CUJ-09 | Edit a transaction amount — balances cascade in-month and into later months; closing a month late carries through a closed one | P1 | `e2e/09-edit-cascade.spec.ts` | Done (Wave 3, #185) |
| CUJ-10 | First-ever register initialization — the only remaining manual opening-balance entry | P2 | `e2e/10-first-register.spec.ts` | Wave 3 |
| CUJ-11 | AI reconciliation session — suggestions render from (mocked) Claude; accept/reject updates statuses | P1 | `e2e/11-ai-reconciliation.spec.ts` | Wave 4, on hold: reconciliation is being re-planned |
| CUJ-12 | Yearly Summary — populated rows for existing months, navigation back to a month register | P2 | `e2e/12-yearly-summary.spec.ts` | Wave 4 |

## 4. Journey specifications

Each journey below lists goal, preconditions, the essential path, and the oracle — what the
test asserts to declare success. Steps are outlines, not scripts; the spec files are the
executable source of truth.

### Read-only month
A month that is soft_closed or hard_closed and not unlocked for editing:
- R1: The month shows its entries and no blank rows.
- R2: Clicking into one entry's cell and typing opens no editor, and the value stays the same.
- R3: No row has a status menu, so nothing can be voided.
- R4: The opening balance has no edit control.
**Traceability:** SPEC §11 (month status table, Row Behavior), §12 Locking Rules

### CUJ-01 — Sign in and land on the current month's register (P0)
**Goal:** An existing user authenticates and arrives at their account's register for the
current calendar month.
**Preconditions:** Seeded user + account + current-month register.
**Path:** Load app → enter credentials → submit.
**Oracle:** Register header shows account nickname and current month/year label; transaction
table renders. Global setup persists `storageState` here for all later journeys.
**Traceability:** SPEC §16 (auth), §11.

### CUJ-02 — Record a transaction and see running balances update (P0)
**Goal:** The core write path: user adds a debit and a credit; on-screen balances reflect
Formula D exactly.
**Preconditions:** Authenticated; register with known opening balance and no transactions.
**Path:** Add debit (date, description, amount) → observe row balance → add credit → observe.
**Oracle:** Each new row shows the correct running balance; header Actual Balance equals
opening − debit + credit. Same invariant the golden suite proves at unit level, now verified
through the assembled UI — one invariant, two layers of the pyramid.
**Traceability:** SPEC §9 Formulas A/C/D.

**Date order, cut and paste (#126, #128)**
- **Preconditions:** The current month is open, with entries on three dates and at least three
  entries on the middle date. Next month's register exists and its opening is auto-carried.
- **Path:** Add an entry dated on the middle date and leave its row → change another entry's Date
  to the middle date → cut an entry and paste it on another entry of the same date → reload →
  check next month's opening → copy an entry and paste it on the same date → paste again → cut an
  entry and paste it on another date.
- **D1:** A new entry with an earlier date goes last on that date once you leave its row.
- **D2:** Changing an entry's Date moves it to last on its new date.
- **C1:** A cut row lands directly above the row you paste on, and is still there after a reload.
- **C2:** Only the balances between the old and new place change. Actual Balance and next month's
  opening don't.
- **P1:** A copied row becomes a new Recorded entry directly above the row you paste on, and the
  original is unchanged.
- **P2:** Pasting on another date is refused with a message, and no row or date changes.
- **P3:** Pasting twice in a row adds only one copy.
- **Out of scope:** Which fields a copy keeps and void rows (unit tests cover those), and today's
  date in a blank row (#142; unit tests cover its rule).
- **Traceability:** SPEC §11 Row Behavior, §16 Row Numbers, Cut, Copy and Paste.

**Sorting is only a view (#129)**
- **Preconditions:** An open month with several entries whose register order differs from their
  order by amount.
- **Path:** Cut a row → click the Debit header → try to cut, copy and paste → edit a Debit →
  click outside the grid → click the header again, then a third time → sort again → reload.
- **S1:** The first click sorts lowest first, the second highest first, and the third brings back
  register order with row 1 in view.
- **S2:** Sorting changes no entry's running balance and no header balance.
- **S3:** While sorted, blank rows are hidden, and cut, copy and paste are refused with a message.
  Clearing the sort brings them all back.
- **S4:** After a reload, the month shows register order.
- **S5:** After an edit while sorted, no row moves until you click outside the grid.
- **Out of scope:** The sort order of each column and where empty cells go (unit tests).
- **Traceability:** SPEC §16 Sorting by Column.

### CUJ-03 — Void a transaction (P0)
**Goal:** User voids an erroneous entry; the record stays visible but no longer counts
toward any balance.
**Preconditions:** Register with three debits — one cleared, one recorded, one pending — and
known balances.
**Path:** Void the middle (recorded) transaction → accept the browser confirmation dialog
(`window.confirm`).
**Oracle:** Row renders struck-through with dimmed styling; its balance cell empties (`—`);
every other balance equals what the ledger would show had the entry never existed — later
rows' running balances and the Actual balance move by exactly the voided amount (a voided
debit raises them), and Available is unchanged here only because the voided entry was
`recorded` (Formula B counts cleared only). This is the void-injection metamorphic property,
verified through the UI. Audit expectation noted for a later API-level check (see the §6
amendment).
**Traceability:** SPEC §10 Void Rule (incl. 2026-07 scope note), §9 Formulas A/B/C/D.

### CUJ-04 — Month rollover with auto-carry (P0)
**Goal:** The Phase 1.5 flagship behavior: navigating to a month with no register silently
creates it from the prior month's closing balance, and the opening stays live.
**Preconditions:** Current month register with transactions including a trailing pending row
(the $840-not-$870 shape from the golden fixtures).
**Path:** Navigate to next month → observe auto-created register → navigate back → add a
transaction to the prior month → return to next month.
**Oracle:** No Initialize form appears; opening balance equals the prior month's closing
balance (status-blind, last amount-bearing row); after the prior-month edit, the opening has
live-updated. The informational banner shows the auto-carry copy with the pending count.
**Traceability:** SPEC §11 auto-carry, §9 Formula E.

### CUJ-05 — Status lifecycle: pending → cleared (P1)
**Goal:** User marks a transaction pending, then cleared; the available/current split behaves.
**Preconditions:** Register with mixed-status transactions.
**Path:** Set a transaction to pending → observe header balances → set to cleared.
**Oracle:** While pending, Available and Current diverge by exactly the pending amount; on
clearing, they reconverge; when the last uncleared row clears, the ready-to-close prompt
appears (bridging into CUJ-06).
**Traceability:** SPEC §9 Formula B, §10, §11 ready-to-close.

**Status menu stays in view (#60)**
- **Preconditions:** An open month with enough rows to fill the register's scroll area, so the
  last row sits at the bottom of what's visible.
- **Path:** Open the status menu on the last row, then measure before choosing anything.
- **M1:** With the menu open, the register's scroll height is the same as before it opened.
- **M2:** The menu sits fully inside the visible part of the register, below the column headers.
- **Out of scope:** Which way the menu opens (unit tests cover that), exact pixel positions, and
  the add row, which uses the browser's own dropdown.
- **Traceability:** #59 and Alex's decision of 2026-11-06. SPEC §7 has no line on this yet.

### CUJ-06 — Close & Archive (P1)
**Goal:** User closes a fully reconciled month; the register locks and the lifecycle cascades.
**Preconditions:** Register with all transactions cleared (ready_to_close); next-month
register exists. The previous month is soft closed.
**Path:** Accept the close prompt → Close & Archive → click an entry's cell and type → go to next
month → go back to the previous month
**Oracle:**
- L1: the close prompt shows the all-cleared line, the final balance, and Not Yet and Close &
  Archive [Month].
- L2: after Close & Archive, the archived bar and Reopen [Month] show.
- L3: the month is read-only. See Read-only month in §4.
- L4: next month's opening equals this month's closing balance.
- L5: the prior archived month becomes locked: lock bar and Unlock to Edit, with no archived bar
  and no Reopen.
**Traceability:** SPEC §11–§12 close flow.

### CUJ-07 — Unlock, edit, re-lock (P2)
**Goal:** A user unlocks a hard-closed (locked) month to fix entries, then re-locks it. Re-lock
is refused while any transaction in that month is uncleared.
**Preconditions:** Three consecutive months, with the current month last: two months back
(e.g. Oct) is hard_closed and all its transactions are cleared; the previous month (e.g. Nov)
is soft_closed; the current month (e.g. Dec) is open.
**Path:** Navigate to the hard-closed month → click an entry's cell and type → Unlock to Edit →
Cancel → Unlock to Edit → Unlock & Edit → add up to 4 transactions, at least one left uncleared →
Relock (with an uncleared row present) → clear or void the remaining uncleared rows → Relock.
**Oracle:**
- L1: Before unlocking, the month shows the lock bar "🔒 Locked — This register is closed" with
  an Unlock to Edit button, and the month is read-only. See Read-only month in §4.
- L2: Clicking Unlock to Edit shows the confirmation dialog "You are about to edit a closed
  register. All changes will be logged with a timestamp. Continue?" with Cancel and Unlock & Edit.
- L3: After Cancel, the dialog closes and the month is unchanged (L1's state).
- L4: After Unlock & Edit, the month is editable and shows "⚠️ Editing a closed register. All
  changes are logged." with a Relock Register button. Blank rows show below the entries and take
  typing.
- L5: Relock with an uncleared row present is refused. The user sees "Cannot re-lock while
  uncleared transactions exist. Please clear or void all transactions before re-locking.", and
  the month stays editable (L4's state).
- L6: Once every row is cleared or void, Relock succeeds. The lock bar's message begins with
  "Success! [Month] has been re-locked." Any sentences after it, about carried-forward openings
  (SPEC §12 step 9), are not asserted. The message shows for a short default duration (not
  asserted), then the month returns to L1's state.

**Out of scope:** save failures (BACKLOG); colors and exact timing; the next month's opening
balance after the edit; audit rows (API-level, see §6); the carried-forward opening sentences
in the re-lock message.

**Traceability:** SPEC §11 (month status table, hard_closed), §12 "Unlocking a Locked Month"
steps 2–5 and 7–9.

### CUJ-08 — Opening-balance mismatch prompt (P1)
**Goal:** The SPEC §2 guarantee — nothing changes without user knowledge — for the one case
where silent carry is forbidden: after a backfill, the month before the first register.
**Preconditions:** The later month (e.g. March) is the account's first register, with an opening
typed in by hand (e.g. $1,000). The earlier month (e.g. February) was then added by backfill,
is open, and has cleared rows. Its closing balance differs from March's opening by a known
amount (e.g. $980, a $20 difference). The prompt appears on February.
**Path A:** Choose "Use [Month]'s closing balance" → prompt resolves, opening updates.
**Path B:** Type a reason → choose "Keep [Next Month]'s opening balance" → prompt dismisses, opening
intact.
**Oracle:** 
- L1, the prompt: It shows both amounts and the difference, plus the buttons "Use [Month]'s closing
  balance — $X" and "Keep [Next Month]'s opening balance — $X" (SPEC §11 Close & Archive Flow). The
  body wording isn't asserted.
- L2, Keep's guard: The Keep button stays disabled until a reason is typed.
- L3, Path A: After Use, the prompt goes away, and next month's opening equals this month's closing.
- L4, Path B: After a reason and Keep, the prompt goes away, and next month's opening is unchanged.
- L5, Path B coming back: After you go to another month and return, the prompt shows again (SPEC
  "Persistence behavior").

**Out of scope:** Explain the difference (Phase 2), the close prompt in ready_to_close, the
closed-before trigger, a next month that's archived, audit rows (§6), and whether a reason of only
spaces counts.
**Traceability:** SPEC §2, §11 carry-forward propagation, §11 "When the Initialize modal appears"
(backfill), §11 "Unhappy Path Prompt Suppression Rule" (for L5), and §11 "Close & Archive Flow" (for
the button labels).

### CUJ-09 — Edit cascades (P1)
**Goal:** A change in one month reaches every balance that depends on it: at once in open months,
and at Close & Archive when a later month is closed already.

**Part 1, an edit in an open month**
- **Preconditions:** Three months in a row (e.g. October, November, December), all open, with every
  opening carried and none typed in by hand. October opens at $1,000 and has debit $100, debit $50 and
  credit $200 (balances $900, $850, $1,050). November opens at $1,050 and has one $50 debit. December
  opens at $1,000. It runs twice, with the last entries of October and November not cleared and then
  cleared. October's $50 is uncleared both times, so October stays open.
- **Path:** Change October's $50 to $80 → go to December without opening November → go to November →
  refresh the page → look at all three months. October now reads $900, $820, $1,020, November opens at
  $1,020 and December at $970.
- **L1:** After an amount is edited, the balance of that row and every row below it changes by the
  same difference, to the end of the month. Rows above it don't change.
- **L2:** November's opening balance equals the balance of October's last entry, cleared or not. It
  updates automatically, with no prompt.
- **L3:** December's opening balance equals the balance of November's last entry, cleared or not. It
  updates automatically, even if November is never opened.
- **L4:** After a page refresh, all the updated balances are still there.

**Part 2, closing October late**
- **Preconditions:** October is open, opens at $800 and has a cleared $200 credit and an uncleared $40
  debit (ends at $960). November is closed, opens at $960 and has one cleared $50 debit. December is
  open and opens at $910.
- **Path:** Void the $40 → look at November and December → go back to October → Close & Archive →
  look at November and December. November now opens at $1,000 and December at $950.
- **L5:** While October is still open, voiding its entry changes October's balance, but not the
  opening of closed November or of December after it.
- **L6:** Once October is closed, November's opening equals October's last balance, and December's
  equals November's last balance. Every balance in November moves by the same difference. November
  stays closed.
- **L7:** A message says October is closed and names each opening that changed, with the correct new
  amount.

**Out of scope:** A second open window (#175), an opening typed in by hand (CUJ-08), unlock and
re-lock (CUJ-07), closing a month with only voided entries (#179, unit tests), and audit rows (§6).
**Traceability:** SPEC §9 Formulas D and E, §11 "Opening Balance Carry-Forward Rule" and "Close &
Archive Flow", §12 step 9 (the sentences in the message).

### CUJ-10 — First-ever register initialization (P2)
**Goal:** The one remaining manual path: a brand-new account with no history.
**Preconditions:** Fresh account, no registers.
**Path:** Navigate to the register view → Initialize form appears → enter opening balance →
create.
**Oracle:** Form is shown only in this no-prior-register case; register is created with the
entered opening; navigating to the *next* month then auto-creates (proving the form never
appears again).
**Traceability:** SPEC §11 Initialize-modal cases (revised 2026-07).

### CUJ-11 — AI reconciliation session (P1)
> **On hold (2026-10-25).** The reconciliation feature is being re-planned because it doesn't
> work the way it was intended. The oracle below describes the current flow and will be
> rewritten once the planning side settles the new design. Don't implement this journey yet.

**Goal:** The AI-differentiator journey: user runs reconciliation; suggestions arrive; user
accepts one and rejects one.
**Preconditions:** Register with rows shaped to produce match/mismatch suggestions;
`page.route()` intercepts the Anthropic API with a canned structured-JSON response.
**Path:** Open reconciliation → run session → review suggestions → accept one → reject one.
**Oracle:** Suggestions render from the mocked payload; accepting updates the transaction's
status; rejecting leaves it untouched; AI is suggester-not-decider throughout (no status
changes without explicit user action). Also asserts graceful handling of a mocked error
response.
**Traceability:** SPEC §13–§14.

### CUJ-12 — Yearly Summary (P2)
**Goal:** The year-at-a-glance view reflects existing registers and links back to months.
**Preconditions:** Several months of registers with known closing balances.
**Path:** Open Yearly Summary tab → verify rows → navigate to a month from the summary.
**Oracle:** Each existing month shows its figures; months without registers render as such;
navigation lands on the correct register.
**Traceability:** SPEC §15 (summary view).

## 5. Implementation waves

Wave 1 (CUJ-01–03) establishes the scaffold: config, global auth setup, seed helpers, CI job.
Wave 2 (CUJ-04–06) covers the month lifecycle now that its behavior is Phase-1.5-final.
Wave 3 (CUJ-07–10) completes lifecycle edges. Wave 4 (CUJ-11–12) adds the AI mock harness and
summary. Each wave lands as one reviewed patch with CI green.

## 6. Definition of done (per journey)

A journey is done when its spec passes 3× consecutively locally and in CI (no flake), uses
role-based selectors or documented exceptions, creates and tears down its own data, asserts
the oracle (not incidental DOM), and is traceable here by CUJ number.

> **Amendment — audit-writing journeys.** "Creates and tears down its own data"
> cannot hold where a journey writes to `audit_log`. All `audit_log` FKs are
> `NO ACTION` and the `audit_log_no_delete` trigger rejects DELETE outright, so
> once an audit row exists that user's data is permanently undeletable. This is
> the append-only invariant working as designed, not a defect. CI is unaffected
> (fresh stack per run); locally, `npm run test:e2e:clean` (`supabase db reset`) is the reset path.
>
> *Which journeys write audit rows:* since the fix for
> [#12](https://github.com/axerazo/dcr/issues/12) and [#13](https://github.com/axerazo/dcr/issues/13),
> every void (`voided`) and every status transition (`status_changed`) writes an audit row
> (SPEC §10), and field edits write `edited` rows while a hard-closed month is unlocked for
> editing (SPEC §12 rule 6). Adding a transaction writes none. So the amendment now applies to
> CUJ-03 (void) and CUJ-05 (status changes) as well as the journeys that close/unlock a month,
> resolve an opening-balance mismatch or run reconciliation (CUJ-06, -07, -08, -09, -11). Their
> users stay in the local database after the run; seed teardown detects the audit rows and
> leaves the user with a note, so no spec change is needed. CUJ-03's oracle (§4) still
> leaves the audit assertion to a later API-level check.

---
*Maintained alongside SPEC.md; update this plan in the same PR as any journey change.*
