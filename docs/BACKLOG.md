# **Project BACKLOG**

## **Updates/Improvements**

- **Roll-over effects still in `RegisterView.tsx`; `useRegister.ts` guarded as a whole file** (touches-core)
  - Done: the roll-over decisions moved to `src/lib/rollover.ts` ([#40](https://github.com/axerazo/dcr/issues/40)), then every remaining status and roll-over decision ([#64](https://github.com/axerazo/dcr/issues/64)), and `RegisterView.tsx` left `.github/core-paths.txt`. The view keeps only the effects (database updates, audit writes, prompts) and rendering.
  - Still open: whether to extract the effects too. Not needed for the guard; only if the view's size or testing calls for it.
  - `src/hooks/useRegister.ts`: only `useMostRecentRegisterBefore` is core, but the guard matches the whole file, so any change to the other hooks there still trips the guard.

- **Core guard: an approval label survives later commits** (CI-only; no legend tag applies)
  - Today `core-change-approved` stays on a PR after new pushes, so commits made after approval are approved too. CLAUDE.md's PR flow covers this by process: apply the label only as the last step before merging, after the final commit.
  - Possible hardening: have the guard remove the label on `synchronize`, so every new commit needs fresh approval. That needs `pull-requests: write` (today the workflow has read only), and the label must then be re-applied after any "Update branch".
  - Required check: the user adds `Core guard` to the "main: PR + CI required" ruleset after #28 merges. Until then, a failing guard is visible but doesn't block merging.

- **Claude review: "Update branch" and quick pushes each start a new review** (CI-only; no legend tag applies)
  - Since #53, `claude-code-review.yml` runs on `ready_for_review` and every `synchronize` of a ready PR. "Update branch" is a `synchronize`, so it re-reviews a PR whose own changes didn't move. Concurrency cancels a review still running when a newer push lands, but a finished review is never deduplicated.
  - Accepted cost for now. Revisit if duplicate reviews get expensive. Options: skip when the new head commit is a merge from `main`, or compare the PR diff against the last reviewed one.

- **Roll-over: auto-update runs while this month is `ready_to_close`, the mismatch prompt doesn't** (touches-core, needs-decision)
  - The carry (`carriesAtOnce`, `src/lib/rollover.ts`) skips only a closed or locked current month, so it still carries forward in `ready_to_close`. `shouldShowMismatchPrompt` requires `open`.
  - SPEC §11 "Unhappy Path Prompt Suppression Rule" says the prompt shows when the current month is `open` **or `ready_to_close`**, so the prompt side diverges from the SPEC. Today, in `ready_to_close` with a manually entered or previously closed next month, neither fires. The close prompt's unhappy path is the only place the mismatch shows.
  - Decide: does the prompt follow the SPEC (show in `ready_to_close`), or does the SPEC change to match the code? Pinned by `rollover.test.ts` ("this month ready_to_close → still updates", "this month ready_to_close → hidden"). Change those tests on purpose when the decision lands.

- **Roll-over: `is_locked` is checked only by auto-update, not by the mismatch prompt** (touches-core, needs-decision)
  - `followsByItself` returns false for a locked next month (SPEC §11 carry-forward rule: "Never updates a next month whose `is_locked = true`"). `shouldShowMismatchPrompt` only checks archive status (`soft_closed`/`hard_closed`), not `is_locked`.
  - Per SPEC §11's status table, `is_locked = true` goes with `soft_closed`/`hard_closed`, so the two should coincide. A locked-but-not-archived next month would show a prompt whose "Use closing" action then updates it. (`handleMismatchUseClosing` checks archive status only, too.)
  - Decide: should both decisions key on the same condition (archive status, `is_locked`, or both)? Pinned by `rollover.test.ts` ("next month locked → no update", "next month locked but not archived → still shows").

- **SPEC drift: the mismatch prompt also fires for a previously closed next month** (touches-core, needs-decision)
  - SPEC §11 "Unhappy Path Prompt Suppression Rule" lists only `is_manual_opening = true` as the next-month trigger, and suppresses the prompt when it is `false`.
  - `shouldShowMismatchPrompt` (`src/lib/rollover.ts`) also shows it when `last_closed_type !== null`, meaning the next month was soft or hard closed and is now reopened, even if `is_manual_opening = false`. The code comment cites SPEC §2 ("never silently overwrite a balance that was part of a committed record"), so the code looks intentional and the SPEC wording looks stale.
  - Decide: update the SPEC to name both triggers, or narrow the code to the SPEC? Pinned by `rollover.test.ts` ("next month previously closed (soft|hard), now open → shows").

- **E2E: void x status matrix** (test-only, no `src/` change; no legend tag applies)
  - Analysis: `CUJ-03_void_matrix_analysis.xlsx` (Matrix sheet). Summary below.
  - Why: CUJ-03 exercises one cell only (recorded debit -> void). SPEC section 10 says void is available from any status.
  - What the math distinguishes (SPEC section 9): the 8 starting-status x entry-type cases collapse to 4 distinct outcomes. Actual and later running balances move for every case (a voided debit raises them, a voided credit lowers them). Available moves only when the voided row was cleared (Formula B counts cleared rows only). The voided row's own balance cell empties in every case.
  - Gap in CUJ-03 today: a recorded debit can never change Available, so the one case that can is untested.
  - Recommended follow-up cases, in order: (1) cleared debit (the only case where Available also moves), (2) one credit case, for the sign. The remaining cases are optional (same outcome groups, UI wiring only).
  - Scope: CUJ-03 is checked in as the single P0 case. The matrix is a table-driven follow-up after merge. It is not folded into CUJ-03 and is not a thirteenth journey (TEST_PLAN section 1).
  - Open question (confirm before building): `TransactionStatus` has six values. The row status menu offers Recorded, Pending, Cleared and Void, plus Scheduled only when the row has a scheduled date. `in_flight` is not offered. Decide which starting statuses are in scope.
  - Test-writing rules: use literal expected movements from the SPEC, not re-implemented formulas (keeps the oracle independent), and assert the chosen status on the row before voiding (guards against a vacuous pass).
  - Also worth a case (from `monthStatus.ts`, not from the spreadsheet): voiding the last uncleared row of a month should take it open -> ready_to_close, because void is excluded from the uncleared count.
  - Audit: voids now write a `voided` audit row (issue #12), so every case can assert one (`value_before` = the starting status, `value_after` = `void`), and each case's user stays in the local database after the run (TEST_PLAN section 6).

- **AI reconciliation: scrap and redesign** (touches-data, needs-decision)
  - Tracked in [#71](https://github.com/axerazo/dcr/issues/71) (design decisions; build tasks get their own issues).
  - The current flow doesn't work the way it was intended and will be replaced, not repaired:
    `src/lib/reconciliation/` (system prompt, context builder, `reconciliationService.ts`),
    `src/components/reconciliation/`, and the hooks that feed them. CUJ-11 stays on hold.
  - **Don't patch the current code.** No model bump (it still calls `claude-sonnet-4-6`), no bug
    fixes, no new features on it. Changes wait for the redesign.
  - Intended behavior: _to be written in a planning session._
  - Carry into the redesign:
    - Assistive only: it may suggest matches and surface discrepancies, never apply a transition;
      every transition goes through `src/lib/audit.ts` (CLAUDE.md hard rule 5).
    - No browser-side key: build on the Supabase Edge Function proxy (hard rule 4; Phase 2).
    - No workbook data in prompts or fixtures (hard rule 3).
    - Current models return a thinking block before the text, so parse the first `text` block
      and check `stop_reason` (including `refusal`), rather than reading `content[0]`.
  - Known and left alone: its panel shows a "Gap" of $0.00 when the gap is only a tiny leftover of a sum. #171 fixed that in the register's header.
  - Decide: remove the current feature now, or leave it until the replacement lands? Removing it
    early drops the SDK from the browser bundle (clears both build warnings below) and the
    browser-key weakness before Phase 2.
  - When it's designed: rewrite CUJ-11's oracle in TEST_PLAN §4, then file issues.

- **Build warning: Anthropic SDK pulls `node:fs` / `node:path` into the browser bundle** (touches-core)
  - Seen in every production build (`build:test`, CI E2E). Vite externalizes them from the `@anthropic-ai/sdk` credential modules. Harmless but noisy.
  - Root cause: the SDK runs browser-side (`dangerouslyAllowBrowser`, CLAUDE.md hard rule 4).
  - Fix: Phase 2's Supabase Edge Function proxy removes the SDK from the browser bundle, and the warning goes with it. Don't add a Vite shim just to silence it.

- **Build warning: main JS chunk > 500 kB** (UI-only)
  - `dist/assets/index-*.js` is about 655 kB minified (181 kB gzip), likely mostly the Anthropic SDK.
  - Revisit after the Edge Function proxy lands, since the bundle should shrink. If it's still large, code-split with dynamic `import()` (e.g. lazy-load the reconciliation panel and yearly summary).
  - Not a correctness issue. The E2E suite (production build in CI) is unaffected.

- **CI: GitHub Actions on Node 20 are deprecated** (CI-only; no legend tag applies)
  - Every CI run warns: "Node.js 20 is deprecated. The following actions target Node.js 20 but are being forced to run on Node.js 24". Named in run 40153451109 (`main`, 2026-10-25): `actions/checkout@v4`, `actions/setup-node@v4` (both jobs), `actions/upload-artifact@v4` and `supabase/setup-cli@v1` (E2E job).
  - This is about the runtime the actions themselves run on. The app's `node-version: 22` in `ci.yml` is unaffected.
  - Fix: bump each action in `ci.yml` (and `actions/checkout` in both Claude workflows) to a release that targets Node 24; check each action's release notes for breaking changes. A workflow-only PR, but it needs CI green like any other.
  - Same runs also note that `ubuntu-latest` is migrating to Ubuntu 26 (from 2026-10-19). Watch for runner-image breakage; no action needed unless CI fails.

- **Accessible names for register elements the E2E page object can't reach semantically** (UI-only)
  - CLAUDE.md E2E convention: selector workarounds are logged here instead of being fixed in a test PR. Today `e2e/pages/RegisterPage.ts` needs these workarounds:
    - **Header balances:** `actualBalance` / `availableBalance` find the amount by its label text, then `xpath=preceding-sibling::span`. Fix: label the amount itself (e.g. `aria-label="Actual Balance"`, or a `<dl>`/`<dt>`/`<dd>` pair).
    - **Shown year in month navigation:** `shownYear` uses `:scope > div > span` inside the "Month navigation" landmark. Fix: give the year an accessible name or role (e.g. `aria-label="Shown year"` or `aria-live` text).
    - **Opening balance cell:** `openingBalance` finds the row containing "Opening Balance", then the cell whose text contains `$` (#69). It still relies on visible text. Fix: an accessible name such as `aria-label="Opening balance"`.
    - **Row status button:** its accessible name is its icon glyph. A recorded row's button is named `○` (`StatusCell.tsx`), because the `title` ("Status: … — click to change") doesn't count as the name when there is text content. Menu options read as e.g. "Cleared Cleared" (icon plus label). Fix: `aria-label` on the button (e.g. "Status: recorded"), and hide the decorative icon from the options (`aria-hidden`).
    - **Unlock confirmation dialog:** the "Unlock Closed Register?" modal (`RegisterView.tsx`) is a plain `div` with no `role="dialog"` or accessible name, so `unlockDialogMessage` finds it by its message text and its buttons are found page-wide (CUJ-07). Fix: `role="dialog"`, `aria-modal="true"` and `aria-labelledby` pointing at the heading, so the page object can scope to `getByRole('dialog', { name: 'Unlock Closed Register?' })`.
    - **Open status menu:** the dropdown (`StatusCell.tsx`) is a plain `div` with no role or accessible name, so `statusMenu()` finds it as the parent of its "Cleared Cleared" option (`xpath=..`) (#60). Fix: `role="menu"` with an `aria-label` (e.g. "Change status"), and `role="menuitem"` on the options, so the page object can use `getByRole('menu')`.
    - **Opening-balance mismatch prompt:** a plain `div` with no role or accessible name, so `mismatchPrompt` finds it by its title and a button, and `keepReason` is the only text box inside it, because the "Reason for keeping…" label isn't tied to its box (CUJ-08). The close prompt that asks about a difference is built the same way. Fix: a role with `aria-labelledby` on both prompts, and `htmlFor`/`id` on both labels.
  - When a fix lands, a spec agent updates the matching `RegisterPage` locator in its own PR.
  - Note: a similar `aria-label` item was recorded in an untracked local BACKLOG copy on 2026-10-12 and lost. That copy was not found in either worktree or in git history, so this entry was rebuilt from the current code, not from memory.

- **CI: Supabase failed to start on PR #76's first E2E attempt (port collision)** (CI-only; no legend tag applies)
  - [Run 44430548331](https://github.com/axerazo/dcr/actions/runs/44430548331), attempt 1 (2026-11-19): "Lint, build, test" passed; "E2E (Playwright)" failed at the **Start Supabase** step, before any spec ran. `supabase start` could not bind host port `0.0.0.0:54322/tcp` for `supabase_db_dcr` ("address already in use"). The same log shows an ECR "Rate exceeded" retry while pulling images. Attempt 2 passed.
  - So no spec failed or flaked: this was an infrastructure failure, not a TEST_PLAN §6 pass-on-retry signal.
  - Step 1c (PR #78) adds the second local stack for agent runs with a distinct `project_id` (`dcr-agent`) and ports (55320-55329, 8183; app on 5174), checked by `scripts/agent-stack-config.test.mjs`. CI never starts it, so it can't cause this collision. If it recurs in CI, consider a pre-step that stops any existing stack, or a retry on the start step only.
  - It recurred on `main` on 2026-12-23 ([run 51371125705](https://github.com/axerazo/dcr/actions/runs/51371125705), attempt 1; attempt 2 passed). Likely cause: port 54322 is in the range Linux hands to outgoing connections (32768-60999), so one of the image downloads could have taken it. That gives the same error in a test, but neither log names what held the port. Now `ci.yml` and `flake-check.yml` reserve 54320-54329 before the start, and retry the start once, never the tests. If "Trying once more" keeps showing up in CI logs, look again.

- **CI runs the E2E suite twice on a PR** (build, for after the core is finished)
  - Raised by Alex on 2026-12-28: if it only adds time, he'd rather fix it. On a PR, the CI job "E2E (Playwright)" and `Flake check` run the same specs on the same production build. CI runs each once, with up to 2 retries; `Flake check` runs each 3 times with none, so it is the stricter one. On `main`, after a merge, only the CI job runs, so it has to stay there.
  - Measured on the last commit of the 8 latest PRs with both jobs (#159 to #178, 2026-12-23 to 2026-12-28): the CI job took 2 min 25 s to 3 min 20 s (3 min 6 s on average), `Flake check` 3 min 2 s to 4 min 31 s (3 min 56 s on average). They run side by side, and the CI job finished first every time, by 4 to 78 seconds. So dropping it from PRs saves GitHub's machine time, but no waiting before a merge.
  - Proposed: run the CI E2E job on pushes to `main` only.
  - For whoever builds it: "E2E (Playwright)" is a required check in the `main` ruleset, so decide with Alex whether it leaves that list. A job skipped by its own `if` counts as passed; one whose workflow never starts leaves the PR waiting. The job also uploads the tested build (`dcr-build-<sha>`) and its own Playwright report, which a PR would no longer have. CLAUDE.md ("PR flow", "E2E target") describes both jobs and needs the same change.

- **npm audit warnings in the build tools** (build, January; added by Alex, 2026-12-28)
  - `npm audit` on `main` 014821e reports 2 high and 4 moderate. `npm audit --omit=dev` reports 0: all six are in tools that run on a PC and on GitHub, not in the app.
  - High: `exceljs` 4.4.0 brings in `unzipper` 0.10.14 ([GHSA-2756-j7rr-9464](https://github.com/advisories/GHSA-2756-j7rr-9464), every version up to 0.12.4). The risk is opening a harmful zip file. `scripts/extract-fixtures.mjs` is the only file that uses `exceljs`, and the way it opens a workbook goes through another library (`jszip`), not `unzipper`. Running it only on your own workbooks stays a good rule.
  - Moderate: `vite-plugin-pwa` → `workbox-build` → `glob` and `minimatch`. They wait on a new `workbox-build`.
  - **Don't run `npm audit fix --force`.** It would take `exceljs` back to 1.7.0 and `vite-plugin-pwa` back to 1.1.0.
  - Options for `exceljs`: an `overrides` entry for `unzipper` 0.12.5, which is outside the advisory (not tried yet with `exceljs`), or another reader for the script.

- **ESLint 9 is no longer supported; move to ESLint 10** (build, January; added by Alex, 2026-12-28)
  - `npm install` warns about `eslint` 9.39.5. It still works, but gets no more updates.
  - Checked on npm (2026-12-28): `eslint-plugin-react` is what blocks it. Its latest version, 7.37.5, accepts ESLint up to 9.7. `eslint-plugin-react-hooks` accepts 10 from version 7.1.0 (we have 5.2.0; it is two major versions on, so expect new findings). `eslint-plugin-react-refresh` and `typescript-eslint` accept 10 already, and `@eslint/js` moves with it.
  - Decide first: wait for `eslint-plugin-react`, replace it, or do without it.

- **Agent safety rails: open follow-ups** (tooling; no legend tag applies)
  - Carried over from the retired end-of-day handoff note (2026-11-18) when the Evolution Brief moved into the repo (`docs/EVOLUTION_BRIEF.md`, 2026-12-02). None of them blocks step 1c.
  - **Alex, housekeeping:** back up `C:\workspace\dcr-dev\.claude\settings.local.json` before deleting that retired folder, if anything in it is worth keeping (PR #74 untracked the file). Not confirmed done as of 2026-12-02.
  - **Unconfirmed, low risk:** `git switch` to a non-`agent/` branch and `node --version` ran without a prompt, though no allow rule matches them. Likely a built-in read-only/safe-command exemption (inferred, not proven).
  - **Untested push-rule gaps:** bundled short flags (`git push -fu ...`) and a `+refspec` after a first refspec may slip past the deny rules. Test with `git push --dry-run` before relying on the rules; never with a real push.
  - **Optional:** a PreToolUse hook that blocks Bash commands mentioning `.env` (Read deny rules don't stop a script that opens the file itself).
  - **Decide before any unattended, auto-mode or bypass-permissions agent loop:** OS-level isolation, a Docker dev container vs WSL2 with the Claude Code sandbox (native Windows has no sandbox). Evolution Brief section 4, item 9.

- **A close is several saves, not one** (touches-data, plan)
  - Found while building #173 (2026-12-29), and by its checker in a stand-in. A close saves the month's lock, its audit entry, the later months' openings, and `hard_closed` for the month before. If the lock is stored but its answer never arrives (the connection drops, or it takes more than 10 seconds), the rest isn't done. The app says so once it reads the month again, with how to repeat it. That close has no audit entry, and after a reload of the page nothing says that later openings weren't updated.
  - Proposed: one database function that does all of it or nothing (a migration, local and hosted). Only if it ever comes up.

- **Small points of the messages after a failed close** (UI-only, plan)
  - Found by the #173 checker (2026-12-29) in a stand-in. No balance is wrong.
  - If the month and the one before it both can't be marked `hard_closed`, only one message shows. The other one is put right when that month is opened.
  - If updating the later openings and `hard_closed` both fail, the message says to unlock and re-lock, while the button reads Reopen. Reopening and closing again works.
  - Without a connection, closing and re-locking say so after about 7 seconds, because they read the month first (#162). Unlocking and reopening say so at once. When the sign-in has run out too, the app first tries to renew it: up to 20 seconds for those two, and 30 or more for closing and re-locking.
  - A failure that comes after the user has gone to another account isn't seen: going back to the first account clears it. It also replaces a red message that shows on the second one. The month is as it was.
  - An audit entry that never gets an answer keeps the button on "Archiving…", although the month is closed.

- **Three more saves that fail without a message** (plan)
  - Found while building #173 (2026-12-29), read from `RegisterView.tsx`. A month that can't be saved as `ready_to_close`, or back to `open`: the close prompt doesn't show, or shows although an entry isn't cleared. Reopening a closed month that holds uncleared entries (`isCorruptArchived`), which the app does by itself: the banner says that it was re-opened, before that is saved. Create Register in the Initialize form: nothing happens.
  - Proposed: the same red message (SPEC §16, When a Save Fails).

- **SPEC wording: carry-forward says "in `row_order` sequence"** (plan)
  - SPEC §9 Formula E and §11's opening-balance formula describe the carry as the running balance at the last amount-bearing, non-void row "in `row_order` sequence". Since #126 the register order is date, then `row_order` within a date. The value doesn't change (`computeClosingBalance` is a plain sum, so order can't affect it); only the wording is stale. Found by the #126 checker (2026-12-20).
  - A month with only void rows has no such row. It ends at its opening balance, as §11 says since #179. SPEC §5, §9 Formula E and the glossary leave that out. Found by the #179 checker (2026-12-29).
  - Proposed: say "in register order (date, then `row_order`)" in both places.

- **SPEC §12 rule 6 vs. added entries: no audit entry when one is added in an unlocked closed month** (plan)
  - SPEC §12 rule 6 says "Every save in an unlocked past month writes an audit entry". Adding an entry there writes none (`transactionAudit.ts`; TEST_PLAN §6 says "Adding a transaction writes none"). Pasting a copy (#128) follows the same behavior. Older than #128; found by its checker (2026-12-21).
  - Decide: does an added entry get an audit entry (`created` is already allowed by migration 008), or does rule 6 say "every edit"?

- **The register grid has no component tests** (test, needs-decision)
  - #127 unit-tests the grid's rules (`gridModel.ts`) and saves (`rowSaver.ts`), and the E2E suite covers the main path. Focus, Escape, window switching, pasting and leaving a month mid-save were checked only by a throwaway jsdom test outside the repo, because Vitest runs in `node` here. Found by the #127 checker (2026-12-21).
  - Again in #128: its checker found a real bug this way (Ctrl+V did nothing in a cell you had clicked into) that no committed test could catch.
  - Again in #129: its checker found a serious bug this way (typing could land in a stored entry after emptying a new row while sorted). Unhooking the header clicks, or the block on cut and paste, still passes every unit test.
  - Partly covered since 2026-12-23: the CUJ-02 grid specs (`e2e/02-dates-cut-paste.spec.ts`, `e2e/02-sort-view.spec.ts`) go red on the Ctrl+V bug and on both unhooked cases. Escape, window switching and leaving a month mid-save are still untested in the repo.
  - Again in #151: its checker found that typing could land in another entry, when a filtered-out row came back while the first row was being edited. No committed test covers it.
  - Decide: add `jsdom` and Testing Library (both MIT, dev only) and commit those tests, or leave it to E2E.

- **The specs only ever run on today's date** (test, plan)
  - Found on PR #163 (2026-12-28): a new spec passed every check on Dec 23 and failed on Alex's PC on Dec 28. From the 25th on, the month opened scrolled to its last entry (SPEC §11), which upset the test's right-click. The app was fine. CI, Flake check and a PC all test the day they run on, so none of them can see this before the day comes.
  - Proposed: a setting in `e2e/fixtures/seed.ts` that pins a run to another day of the month, and Flake check using it for one early and one late day.

- **Only the app refuses a Date outside the month** (touches-data, plan)
  - Left out of #157 on purpose (Alex decided what the screen does). The database still stores any date, so an import, bank sync (#71) or a script has to check it too, with `isInMonth` in `gridModel.ts`.

- **A new row that isn't saved yet is lost without a word on a month change or a close** (needs-decision)
  - Found by the #157 checker (2026-12-29) in a stand-in. Fill in a new row but leave out its description, or enter a Date that is refused, and click a month tab or Close & Archive: the row is gone and nothing says so. `main` did the same with a row that misses something. Since #157 it also goes for a row whose only fault is a refused Date, which `main` stored with that date.
  - Proposed: Close & Archive waits while a row says "Not saved yet", and a month tab asks first.

- **A refused value can go without its message** (UI-only, plan)
  - Found by the #157 checkers (2026-12-29) in a stand-in; `main` does the same with an amount like `abc`. With a refused value still in the open cell, right-clicking an entry clears the message at once, and clicking a month tab drops the value without one.
  - Also rare: a Date refused while its new row is being saved, when that save then fails. The row goes back to the date it had, not to an empty one.

- **Closing a prompt can leave row 1 out of view** (UI-only, plan)
  - Found by the #146 checker (2026-12-22), read from the code, not seen on screen; `main` did the same before #146. A cleared month can open with the close prompt showing and its latest entry not fitting under it, so it opens scrolled. After "Not Yet" the whole month would fit, but the view stays where it was, with the first rows hidden.
  - SPEC §11: the view isn't placed again once the user has clicked. Decide whether dismissing a prompt should be an exception.

- **The columns jump sideways when an In flight row comes or goes** (UI-only, needs-decision)
  - Found by the #151 checker (2026-12-28) and measured in a browser: 101 px at a window width of 1440, 77 px at 1280. An In flight row has an extra cell at its end ("Payment date passed — awaiting bank confirmation"), and the table fits its columns to the rows it shows. Older than #151 (it also happens when a status changes), but a filter hides and shows rows with every key, so the box being typed in can move. Typing still lands in the box.
  - Proposed: show that text where it takes no width, such as in the status icon's tooltip, which is what SPEC §16 "Row Visual States" describes. Alex to decide.

- **Arrow keys in the Status column can stop under the headers** (UI-only, build)
  - Found by the #151 checker (2026-12-28), read from the code; `main` does the same. In a scrolled month, going up with the arrow keys keeps room for the sticky headers above a cell (`scroll-mt` in `TransactionRow.tsx`), but in the Status column the button inside the cell gets the focus, and it has no such room. The filter boxes make the headers taller, so it shows more with them open.

- **Clicking beside the status icon, then Enter, may not open the status menu** (UI-only, build)
  - Found by the #190 checker (2026-12-30) in a stand-in; `main` does the same. Click the empty space beside a status icon: the cell gets the focus, not the icon's button, and Enter opens nothing. Since #190 it takes a second click in the same cell to get there. Clicking the icon works, and so does reaching the cell with Tab or the arrow keys.

- **Adding the very first account: a form behind the dialog can take the focus** (UI-only, build)
  - Found by the #140 checker (2026-12-30), then seen in a browser; `main` does the same. With no account yet, add one. "Set Opening Balance" opens with its amount box ready, but the register loads behind it, and its "Initialize [Month]" form has `autoFocus` too (`InitRegisterForm` in `RegisterView.tsx`), so it takes the focus. What you type then lands in the form behind the dialog, until you click the dialog's box. The dialog says "Opening balance is required", and nothing wrong is saved.
  - Proposed: the form waits while a dialog is open, as the grid does since #140 (`isCovered`).

- **With more than one account, an empty month takes the focus from the account list** (UI-only, plan)
  - Found by the #140 checker (2026-12-30), read from the code. It comes with #140: every empty month opens with row 1's Date ready, also after you pick another account. With the arrow keys on the closed list, which switch the account at once on Windows, the focus is then in the register, so you can't go on to a third account. Opening the list while the first month still loads may close it. With the mouse, or with one account, nothing is wrong.
  - Proposed: decide whether a switch from the keyboard should leave the focus on the list.

- **The line about open entries: three small things** (UI-only, plan)
  - Read from the code while building #177 (2026-12-30). All three come with it.
  - **Midnight:** with the app left open on January and untouched over New Year, the line names December at the next click or change on that month, not at midnight itself. The In flight status waits for a read in the same way.
  - **Keyboard:** the month's name is a link that goes away with the month you leave, so after Enter on it the focus is on nothing, and Tab starts again at the top. The month tabs keep the focus.
  - **An accepted AI suggestion:** the line waits for the saves of the register, but not for a status saved from the reconciliation panel. Go to the next month at once after accepting one, and the line can name that entry for a moment, until the save is in. For the #71 redesign.

- **A new row with a Sched. Date can get one needless save as "recorded"** (plan)
  - Found by the #190 checker (2026-12-30) in a stand-in; `main` does the same. Store a new row that has a Sched. Date, and open its Status list before that save is back. Leaving the list saves "recorded" over the stored "scheduled". The register shows it as scheduled again the next time it is loaded (SPEC §10, auto-restore on load), so it hardly shows.

- **Two windows that save in the same moment can leave an old opening in the next month** (touches-data, plan)
  - Found while checking #175 (2026-12-29) in a browser, by holding back one window's save for about 0.7 seconds. Window 2 has worked out the next month's opening and is saving it, while window 1 changes the month and carries its own amount. Window 2's older amount arrives last.
  - **Both keep the month open:** it puts itself right at once.
  - **Window 1 closes the month in that moment too:** the next month keeps the old opening ($480.00 instead of $980.00). Opening the closed month doesn't correct it. Reopening it does.
  - **Window 2 was creating the next month:** it opens at the old balance, until the month before is opened again.
  - Proposed: a migration, so that the database works out the carried opening itself. One person can hardly cause this, so only if it ever comes up.

- **In a window that is out of date, an edit of an entry's description or notes puts its old amount back** (bug, build)
  - Found by the #175 checker (2026-12-29); `main` did the same before #175. Window 1 changes the Water bill from $20.00 to $60.00. Window 2 still shows $20.00, and only the description is changed there. The entry is $20.00 again, with no message, and the next month keeps the opening that belongs to $60.00 until this month is opened again. An entry that window 1 voided comes back the same way.
  - Why: a save sends every field of the row (`RowSaver.flush` in `rowSaver.ts`), not only the changed one. `handleSave` compares with the row this window had, sees no new amount, and carries nothing.
  - Proposed: send only the fields that changed, and carry when the stored amount isn't the one on screen. One window never has it.

- **In a window that is out of date, the pencil and ✓ save the old opening balance** (needs-decision)
  - Found while checking #175 (2026-12-29). The pencil fills in the opening balance that the window shows. With ✓, or Enter, and nothing typed, that old amount is saved as entered by hand, over the newer one from the other window, and carried.
  - Decide: should ✓ without a change save nothing?

- **An audit entry that can't be saved fails without a message** (plan)
  - Found by the #170 checker (2026-12-28) in a stand-in; `main` does the same. `writeAuditEntry` (`src/lib/audit.ts`) only writes the error to the browser's console. After "Keep" in a mismatch prompt, the prompt goes away as usual, but the reason is lost. The same goes for every other action that is logged. No balance is wrong.
  - Decide: what should the user see, and should "Keep" wait for the reason to be stored?

- **Leaving a month while "Keep" is still being saved, and coming straight back, can hide the prompt for that visit** (UI-only)
  - Found by the #170 checker (2026-12-28) in a stand-in, with the audit entry held for 600 ms. The prompt shows on the way back and goes away once the entry is stored. It is logged once, no balance changes, and the next visit asks again. The close prompt did the same before #170.

- **With a lost connection, the installed app can show amounts up to 5 minutes old** (plan)
  - Found while building #162 (2026-12-28), read from `vite.config.ts`, not run. The service worker answers a read that fails with the last answer it kept for the same address, for up to 5 minutes, and nothing on screen says so. The check in #162 and the carry into later months (#168) avoid it, but every other read can get such an answer. It covers `*.supabase.co` only, so no test against the local database can see it.
  - Proposed: leave the database out of that cache.

- **Small points of the check for a window that is out of date** (plan)
  - Found in the review of #166 (2026-12-28), after its merge. None of them saves a wrong balance.
  - One window alone can be told that it was out of date, right after voiding an entry or while the next month is still loading or being created. Clicking again works.
  - An AI suggestion can still be accepted during the check, although the month is read-only then.
  - An opening balance that is only half typed is lost when Use, Keep or Close & Archive is clicked.
  - With no connection, the "couldn't check" message takes about 7 seconds. If a read never answers, the month stays read-only until a reload.

- **A closed month after a month that isn't set up keeps its old opening** (touches-data, plan)
  - Found while building #168 (2026-12-28). October and December exist, November doesn't, and December is closed. Closing or re-locking October can't update December's opening: migration 012 accepts a new opening in a locked month only from the closed month right before it. The message after the close says that December wasn't changed. An open December does follow.
  - Way out today: open November (it starts from October's closing balance), add an entry, and close it.
  - Proposed: a migration that compares with the most recent month before it that exists, as auto-create does (SPEC §11). Only if it ever comes up.

- **A re-lock sets the opening of a reopened month, a close doesn't** (touches-core, needs-decision)
  - Found by the #168 checker (2026-12-28). November is closed. December was closed before, is open again, and has its own opening. Re-locking October sets December's opening anyway (since #87). Closing October stops there and says so, as #168's acceptance criteria ask.
  - When a close can't save a later opening, its red message says to unlock and re-lock, so that way sets December's opening too.
  - Decide: should a re-lock stop there too? Pinned by `rollover.test.ts` ("an unlocked (open, previously closed) month in the chain is updated and ends it", "a close stops at a month that was closed before and is open now").

- **A save that is given up on can still arrive** (plan)
  - Found by the #168 checker (2026-12-28), with made-up delays. A carry gives a save 10 seconds, then shows the red message. If the database stores it later all the same, over a newer amount, the next month has the older one until the earlier month is opened again. If that one is closed by then, until it is closed again.
  - The same on a very slow connection: a carry, close or re-lock that takes more than 30 seconds no longer holds up the next one, and can then save its own older amounts after it.
  - Creating a new month takes a turn there too (#169), and that save has no time limit of its own. Without an answer, it holds up the carries, closes and re-locks after it for those 30 seconds.
  - Proposed: leave it, unless it ever shows up in real use.

- **A new month waits without an end for a save that never answers** (plan)
  - Found by the #169 checker (2026-12-28) in a stand-in, by holding a save (or the audit entry that belongs to it) forever. The "Preparing" screen stays, with no message, until the browser gives up on the request or the page is reloaded. A save that fails ends the wait, with its red message.
  - The Yearly Summary waits the same way, on "Loading yearly summary…" (#172). Without a connection, a change waits to be saved until it is back, and so does the summary.
  - Decide: after how long should a message say what it is waiting for?

- **Leaving a new month before it is saved hides that it failed** (UI-only)
  - Found by the #172 checker (2026-12-28) in a stand-in; `main` did the same. Click a month without a register, then YEAR at once: if creating the month fails, no message shows. Opening that month again tries again, so nothing is lost.

- **The Yearly Summary leaves out months without a register** (plan)
  - Found while building #172 (2026-12-28), read from the code. TEST_PLAN §4 CUJ-12 says "months without registers render as such", and SPEC §5 calls it a view "across all 12 monthly registers". The app lists only the months that have one.
  - Decide with CUJ-12's oracle lines: show the other months as empty rows, or say in the SPEC that they are left out?

- **The audit log keeps the tiny leftovers of a sum** (build)
  - Found while building #171 (2026-12-28), read from the code (`RegisterView.tsx`), not run. A close writes the closing balance with `toFixed(2)`, so exactly zero can be stored as `-0.00`. Using or keeping an opening writes the plain sum, so it can be stored as `-2.7755575615628914e-17` or `1002.3000000000001`. The app doesn't show these values, and the balances themselves are right.
  - Proposed: one helper that writes every amount in the audit log with two decimals, and zero without a minus.

- **The Initialize form can show for a moment for the second month** (UI-only)
  - Found by the #169 checker (2026-12-28) in a stand-in; `main` did the same. Create an account's first register and click the next month before that save is back: its Initialize form shows until then, and then the month opens at the right balance.

- **An open month without entries holds back the closed month after it** (plan)
  - Found by the #168 checker (2026-12-28). October changes and closes, November is open and empty, December is closed. December waits for November to close (decided with #168), but a month without entries can't be closed, and nothing says that December is waiting.
  - Decided by Alex (2026-12-29, #179): a month without entries stays open. Still open: should something say that December is waiting?
  - Way out today: add an entry to November and close it. A voided entry is enough (#179).

- **A month with only voided entries still says "Reconciliation needed"** (touches-core, needs-decision)
  - Found while building #179 (2026-12-29). Such a month can be closed now, but the bar under its balances keeps saying "⚠️ Reconciliation needed", before the close and after it, and Reconcile stays clickable until the close. SPEC §16's `is_reconciled` (`computeBalanceSummary`, `src/lib/balance.ts`) asks for at least one entry that isn't void. No balance is wrong.
  - The close prompt below it says "✅ All October transactions are cleared", although they are voided. That is SPEC §11's text for every month. It also shows as soon as the only entry of the current month is voided, as it already does when the only entry is cleared.
  - Decide: should the bar follow the close rule, and should the prompt say "cleared or voided"?

- **A comment in the CUJ-09 spec is out of date** (test)
  - `e2e/09-edit-cascade.spec.ts`, Part 2, says that October needs its cleared credit because a month with only voided entries can't be closed. Since #179 it can. The credit does no harm, and the test is right. Change the comment the next time that spec changes.

- **"Auto-carries … and updates live" also shows when the next month's opening doesn't** (UI-only, plan)
  - Found while building #168 (2026-12-28), read from the code; `main` does the same. The grey line above an open month with pending entries says so also when the next month's opening was entered by hand, or that month was closed before and is open now. Those only change through the mismatch prompt. #168 corrected the line for a next month that is closed.

- **An edit and a row move at the same instant can block each other** (touches-data, plan)
  - Found by the #155 checker (2026-12-23) under an artificial load on Postgres 16. Since migration 012 an edit holds the entry and then the month, while a move (migration 011) holds the month and then its entries. If two windows do both on the same date within the same few milliseconds, Postgres stops one after about a second. That window shows the red message ("deadlock detected") and nothing of it is saved, so trying again works.
  - Proposed: leave it, unless it ever shows up in real use.

- **A hard close can still be logged twice in one rare case** (plan)
  - Found while building #155 (2026-12-23). Closing a month whose next month is already archived wrote `month_hard_closed` twice. Since #173 it is written once. It can still be written twice when the month was read more than 30 seconds ago, and the user leaves it and comes back while the close is being saved (#173 checker, in a stand-in). No balance is wrong.

- **"Set Opening Balance" (account setup) drops characters while you type** (UI-only, plan)
  - Found while building #148 (2026-12-22), read from the code. `OpeningBalanceModal.tsx` removes anything that isn't a digit, dot or minus as it is typed, so `1o0` becomes `10` and `25,00` becomes `2500` in the field. What it saves is what the field shows, unlike the bug in #148, but the last step ("Lock opening balance?") doesn't repeat the amount.
  - Proposed: use the #148 rule (`parseAmount`, SPEC §17) there too, so a typo gets a message, and show the amount in the last step.

- **Going back or forward through the years on a month tab creates a register in every year passed** (touches-data, needs-decision)
  - Found while building the CUJ-09 spec (2026-12-29), in a real browser. With OCT selected, each click on the year arrow opens October of the next year over. If an earlier register exists, SPEC §11 auto-carry creates that October at once, though the user was only passing. Closing a month later then names those Octobers too ("October 2024's opening updated to …").
  - The amounts are right, and nothing is lost. The extra months are just there, in the year tabs and the Yearly Summary.
  - The YEAR tab passes through years without creating anything, so go through it when you only want another year.
  - Decide: is that fine, or should a month be created only once the user stays on it (a short wait, or the first entry)?

## **Decisions**

- **The register is filtered with a box under each column** (decided by Alex, 2026-12-22)
  - Replaces the open question of 2026-12-19 (a box under each column, a filter dialog, or nothing). The dialog idea is dropped. His six answers are in the planning comment on [#151](https://github.com/axerazo/dcr/issues/151), and the rules in SPEC §16 "Filtering by Column".
  - Guardrail: a filter is a view only. Balances come from the engine over every row, never from the visible rows.
  - Not built, each its own issue if wanted: searching across months, saved filters, totals for the filtered entries.

- **Rows stay in date order; cut and paste works within a day** (decided by Alex, 2026-12-20)
  - Within a month the register lists rows by date, then by `row_order` within a date. Cut and paste reorders rows only within the same date (to show how the day went); a wrong date is fixed by editing it. The register never follows the bank's order. Replaces the 2026-12-19 note about moving rows across dates. ADR 0001 and SPEC §11 updated; built in #126 and #128.

- **Lift the 220-transaction cap per month** (decided by Alex, 2026-12-19)
  - SPEC §11 and `MAX_ROWS` in `TransactionTable.tsx` cap a month at 220 transactions to match the Excel workbook. Alex decided the Excel-style register grows past 250 display rows when needed, so the cap goes. Done in [#127](https://github.com/axerazo/dcr/issues/127).

- **Builder and checker agents replace the two fixed lanes** (decided by Alex, 2026-12-17)
  - A Claude Code cloud session builds each issue on an `agent/<issue>-<slug>` branch and opens a draft PR; a separate checker session with a fresh context reviews it; Alex marks ready and merges. `dcr-dev` is retired; local agent worktrees stay for work that needs local E2E runs. Piloted on #99 (PR #103). Rules in CLAUDE.md, "Who builds, who checks"; reasoning in Brief §4 item 10.

- **Dependabot for npm and GitHub Actions updates** (decided by Alex, 2026-12-17)
  - Weekly update PRs labeled `maintenance`, grouped minor and patch bumps, majors one per PR, no auto-merge (`.github/dependabot.yml`, PR #104). The Supabase CLI is bumped by hand with `ci.yml`.

- **CircleCI: not adopted** (recommended 2026-12-02; Alex to confirm or overturn)
  - GitHub Actions already covers CI (`ci.yml`: lint, build, unit tests, E2E against the production build), the `Core guard` check and the Claude review, and the `main` ruleset requires its checks. A second CI system would duplicate that and split the required checks.
  - Revisit only if a target role requires CircleCI experience.

- **Next-month label adds the year at the year boundary** (decided by Alex, 2026-12-02)
  - Banners that name the month after the one being viewed say "January <year>" when that month is January (`nextMonthLabel`, `RegisterView.tsx`); other months show the name only. The SPEC is silent; Alex kept the app's behavior. CUJ-06 asserts it ([#79](https://github.com/axerazo/dcr/pull/79)).

- **Dependencies must be free and open source, app-wide** (decided by Alex, 2026-11-06)
  - Every library DCR depends on must be free and open source under a permissive license compatible with DCR's MIT license (MIT, Apache-2.0, BSD, ISC), with every needed feature in the free tier: no license key, no paid upgrade, no vendor lock-in. The register is the user's source of truth, so it must not hinge on anyone's licensing terms.
  - Applies to every new dependency, not only the grid. [#65](https://github.com/axerazo/dcr/issues/65) applies it to grid libraries.
  - Open, not urgent: does the rule also cover paid services DCR uses, such as the Anthropic API and hosted Supabase? Today it covers libraries only. Settle it before adding any new paid service, or in the #71 redesign.

- **The ready-to-type blank row is part of the grid work** (decided by Alex, 2026-11-06)
  - Planning Case 2 (a blank row ready to type into) was not filed on its own. It is covered by the Excel-style grid: [#65](https://github.com/axerazo/dcr/issues/65) asks for 250 display rows per register that are never stored as transactions. Don't file it separately.

- **#64 extracts roll-over decisions only** (decided by Alex, 2026-11-06)
  - [#64](https://github.com/axerazo/dcr/issues/64) moves the remaining roll-over decisions from `RegisterView.tsx` into `src/lib/rollover.ts`. The effects (database updates, audit writes, prompts) stay in the view. Extracting them would be a separate case, not yet decided.
  - Widened by Alex on 2026-12-18 (planning comment on #64): every month-status rule moves too (the Close & Archive hard-close steps, ready-to-close transitions, the corrupt-state correction, unlock and re-lock status, and the roll-over prompts and notes), so nothing that decides a status change is left in a file outside the core path list.

- **Issues are filed by Claude Code with `gh`** (decided by Alex, 2026-11-06)
  - On 2026-11-06 the GitHub connector's create call only opened an unreliable in-chat form, so Alex handed filing to Claude Code. This replaces the 2026-10-26 decision (planning chat files through the connector). The filing rules are `docs/PLANNING_HANDOFF.md` §5.

## **New Features**

- **Option to hide voided rows** (UI-only if session-scoped; touches-data if persisted per user)
  - Today voided rows always render struck-through (SPEC section 10). The SPEC defines no hide option.
  - **The default must stay "shown".** CUJ-03's oracle (TEST_PLAN section 4) asserts the voided row is visible, struck-through, with an empty balance cell. If the default ever becomes "hidden", CUJ-03 and every void-matrix case need a precondition that switches voided rows to shown.
  - Guardrail: filter at render time, after running balances are computed. Do not touch `src/lib/balance.ts` (CLAUDE.md hard rule 1). Hiding a row must not change any balance.
  - Tests when built: add toggle cases to the void matrix (hidden -> row absent, all balances identical).

- **Monthly Bills modal: Household and Credit Cards tabs** (touches-data; touches-core if bills recur automatically)
  - A modal titled Monthly Bills with two tabs, Household (mortgage, property tax, utilities) and Credit Cards. Bills entered there appear in the register.
  - Safe design: each bill creates an ordinary transaction in the `scheduled` state, so the balance engine sees normal rows. Avoid storing bills separately and merging them into the register display, which would reach into balance math.
  - Decide: does a bill create only the next month's transaction, or recur every month? Automatic recurrence across months touches the roll-over (core).
  - Parked by Alex, 2026-11-06, to rethink before shaping.

### **LEGEND:**

Tag List to use:

- **UI-only**
- **touches-data**
- **touches-core**
- **plan**
- **build**
- **test**

### E2E: the failed-save alert (#119) has no end-to-end test (test)
- **Found:** 2026-12-18, PR #121 checker review.
- **What:** PR #121 shows a `role="alert"` message when a transaction edit, add or void fails. Unit tests cover the message text (`src/lib/saveError.test.ts`), but nothing proves the alert renders, because the repo has no component-test tooling and builders don't change `e2e/`.
- **Next:** a spec agent adds a journey that forces a save failure (for example, by intercepting the `PATCH /rest/v1/transactions` request with `page.route` and returning an error) and checks that the alert names the transaction and the row keeps its last saved values.
