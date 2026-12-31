# CLAUDE.md — Digital Check Register (DCR)

Ledger-first personal finance app. The user's register is the source of truth; bank
data confirms it. AI assists reconciliation but never decides — human-in-the-loop
always. Full requirements live in `SPEC.md`; consult it before changing any behavior
it governs, and cite the section (e.g., "SPEC §9") in commit messages when relevant.

## Naming

- Canonical name: **Digital Check Register (DCR)**. Never introduce "PFM" in new
  code, docs, or commits (legacy references may still exist; migrate them when touched).

## Commands

- `npm run dev` — Vite dev server
- `npm run test:run` — full Vitest suite (must be green before every commit)
- `npm run build` — typecheck (`tsc -b`) + production build (must pass before every commit)
- `npm run lint` — ESLint (flat config)
- `npm test` — Vitest watch mode; `npm run test:ui` — Vitest UI
- `npm run dev:test` — Vite in `test` mode on 127.0.0.1:5173 (strict port; local E2E target)
- `npm run build:test` / `npm run preview:test` — production build in `test` mode, served on
  the same host/port (CI's E2E target; see "E2E target" below)
- `npm run agent:start | agent:status | agent:env | agent:reset | agent:stop` — the isolated
  agent Supabase stack (`dcr-agent`; app on 127.0.0.1:5174). Agent worktrees only; see
  "Agent worktrees" below and `docs/cheat-sheets/agent-stack-cheatsheet.md`

## Architecture map

- `src/lib/balance.ts` — **the calculation engine.** Pure functions implementing
  Formulas A–E from SPEC §9/§15. INVARIANT: balance is NEVER stored in the database;
  it is always computed. Do not add a stored/cached balance anywhere. Migration 012 repeats
  Formula E in SQL to check the opening a close or re-lock carries into a locked month: change both together.
- `src/lib/monthStatus.ts` — month lifecycle state machine:
  open → ready_to_close → soft_closed → hard_closed
- `src/lib/reconciliation/` — AI-assisted reconciliation (system prompt, context
  builder, service). Model calls go through `reconciliationService.ts` only.
- `src/lib/golden.test.ts` — golden-master suite (Phase 1). Data-driven: every JSON in
  `src/lib/__fixtures__/golden/` is auto-discovered. Add coverage by adding a fixture,
  never by editing the test file. Fixture format: `docs/golden-master/FIXTURE_SCHEMA.md`.
  `scripts/extract-fixtures.mjs` turns a **sanitized** workbook into fixture JSON (Hard rule 3).
- `src/lib/audit.ts` — audit-log writer; `src/lib/supabase.ts` — client;
  `src/lib/database.types.ts` — generated DB types; `src/types/` — app domain types
- `src/pages/` (`LoginPage`, `AppPage`) and `src/components/` (`register/`, `accounts/`,
  `reconciliation/`, `ui/`) — React UI
- `src/hooks/` — data access via TanStack Query + Supabase
- `src/store/` — Zustand (auth, session)
- `supabase/migrations/` — schema is migration-only; never edit an existing
  migration, always add a new numbered one
- `scripts/write-env-test.mjs` (`npm run env:test`) — reads `supabase status` and writes the
  local Supabase URL/keys (including the service-role key) into `.env.test`
- `scripts/agent-stack.mjs` (`npm run agent:*`) + `scripts/agent-stack-config.mjs` — the agent
  stack: derives `.supabase-agent/config.toml` (gitignored, regenerated) from
  `supabase/config.toml`, changing only `project_id` and ports, and refuses to run if the
  project id isn't `dcr-agent` or any port matches the dev stack
- `scripts/core-guard.mjs` + `.github/workflows/core-guard.yml` — the `Core guard` PR check;
  reads the core path list from `.github/core-paths.txt` (Hard rule 1)
- `docs/` — `BACKLOG.md` (known gaps and bugs), `DCR_Phase0_Audit.md`, `e2e/TEST_PLAN.md`,
  `golden-master/`, `PLANNING_HANDOFF.md`, `EVOLUTION_BRIEF.md` (the agent-evolution plan:
  decisions, gates, verified repo facts; changes via docs PR)
- Transaction lifecycle (six states): recorded, scheduled, in_flight, pending,
  cleared, void. Void rows: balance = null, excluded from all balance math.

## Hard rules

1. **Any change touching `src/lib/balance.ts` or `src/lib/monthStatus.ts` requires
   the full test suite green BEFORE and AFTER, and new/updated tests covering the
   change.** These files are the product. Treat every edit as high-risk.
   **Core = the balance calculations and the monthly roll-over**, and it is protected at all
   cost. Besides the two files above, the roll-over and month-status decisions live in
   `src/lib/rollover.ts` (register auto-creation, carry-forward to later months' openings, the
   mismatch and close prompts, Close & Archive, unlock, re-lock and the status transitions),
   with `mostRecentRegisterBefore`, the month a new month starts from, in `src/hooks/useRegister.ts`; the golden fixtures are its
   expectations. `src/components/register/RegisterView.tsx` is not core (#64): it keeps only
   the effects and rendering, and asks `rollover.ts` what to do. Any new status or roll-over
   decision goes in `rollover.ts` with tests, never inline in the view. **The core path list
   lives in one place: `.github/core-paths.txt`.** Change it there, not here. Flag any change that touches core to the user immediately, before proceeding.
   Every core change, however small, has its own GitHub issue (label `touches-core`) for
   traceability, filed before the code PR opens (decided by Alex, 2026-12-05).
   Everything else follows normal development. Nothing else is core (AI reconciliation
   included) unless the user decides so. CI guard: the `Core guard` check (see PR flow).
2. Currency values currently use floating-point with `currencyEq` (±0.005)
   tolerance. A migration to integer cents is planned but MUST NOT begin until the
   golden-master suite exists. Until then, always use `currencyEq` for currency
   comparison — never `===`.
3. Ground truth for calculation correctness is the user's Excel workbook
   (differential validation, confidence-gated, ongoing). The workbook lives outside
   the repo and contains real financial data — never request it, copy it, or commit
   data derived from it. Test fixtures must be sanitized (real edge-case structure,
   fabricated amounts/payees).
4. Never commit secrets. `VITE_ANTHROPIC_API_KEY` in `.env.local` is a known
   temporary weakness (browser-side key, `dangerouslyAllowBrowser`); the planned fix
   is a Supabase Edge Function proxy. Do not extend the browser-side pattern to new
   features.
5. AI reconciliation is assistive only: it may surface discrepancies and suggest
   matches; it must never auto-apply a state transition. Every transition goes
   through the audit log (`src/lib/audit.ts`).
6. Dates are parsed as local midnight (see `isInFlight`) — never introduce
   UTC-shifted date parsing for scheduled/transaction dates.
7. Scope rule (parking lot): if you find a new impact, bug or spec drift while working
   an item, don't fix it in that change. Add it to `docs/BACKLOG.md` tagged `plan`, `build`
   or `test`, with one line on what you saw, and tell Alex. Fix it now only if it blocks the
   current item's done criteria, and say so in the PR.

## Workflow conventions

- Plan before edit for anything multi-file; small single-file fixes may proceed directly.
- Run `npm run test:run && npm run build` before declaring any task complete.
- Commit messages: imperative mood, reference SPEC sections where applicable.
- The `.claude/agents/code-quality-reviewer.md` subagent should be invoked after
  significant changes; it keeps project memory.

## Who builds, who checks (builder and checker agents)

Day-to-day steps, from planning through merge, are on one page:
`docs/cheat-sheets/workflow-playbook.md`. This section holds the rules behind them.

Roles are kept apart, not folders (decided by Alex, 2026-12-17; piloted on #99 as PR #103). It
replaces the two fixed lanes (`dcr` test lane, `dcr-dev` dev lane):

| Role | Who | Does |
| --- | --- | --- |
| Builder | A Claude Code cloud session, started from Claude Duet, one per issue | Works one `ready` issue on an `agent/<issue>-<slug>` branch (`agent/<slug>` when there is no issue) and opens a draft PR |
| Checker | A separate Claude session with a fresh context | Reviews the PR against the issue's acceptance criteria, the SPEC and TEST_PLAN §4. Never sees the builder's reasoning |
| Spec agent | An agent in a local agent worktree | Writes CUJ specs. Every assertion comes from a TEST_PLAN §4 oracle line, never from the app's code or behaviour (see "Agent worktrees" below) |
| Alex | Owner | Writes every TEST_PLAN §4 oracle line, makes the SPEC-vs-code calls, marks PRs ready, signs off and merges |

This is "if you code it, you can't QA it" (Brief §4 item 1) as a rule: the session that wrote a
change never checks it, and the agent that wrote a `src/` change never writes the spec that tests
it. Alex hand-wrote CUJ-01–06; CUJ-07–12 are agent-generated, and Alex reviews them at the PR gate.

- **Cloud builders.** Each session starts from a fresh copy of `main`. That copy is the task's
  worktree, and it is thrown away when the session ends. It runs isolated from Alex's PC. The cloud
  has no Docker and no local Supabase, so builders verify with `npm run lint`, `npm run test:run`
  and `npm run build`, and GitHub runs the full E2E suite (CI) and the `Flake check` on the branch.
  No `.env*` file is ever copied into a builder session.
- **Local agent worktrees** (`C:\workspace\dcr-agent-<task>`) are only for work that needs local
  E2E runs, such as generating a spec and its mutation proof. Their rules are in "Agent worktrees
  and permissions" below.
- **Alex's checkout** is `C:\workspace\dcr`, on the shared dev Supabase stack and port 5173
  (`dev:test` is `--strictPort`). He uses it for review, manual steps and the local flake check of
  new or changed specs. The old dev lane, `C:\workspace\dcr-dev`, is retired.
- Check `git worktree list` / the current folder before acting.
- Branch from `origin/main`, one branch per task. Agent branches are `agent/<issue>-<slug>` (the
  allow tier in `.claude/settings.json` covers `agent/*` only). Branches Alex makes himself keep
  `fix/<issue>-<slug>`, `docs/<slug>` and `phase1/<slug>`. When another PR merges first, use
  "Update branch" (see the ruleset note at the end of "PR flow").
- **Progressive autonomy.** Agents start with the narrow allow tier. Access widens only after clean
  runs build trust, through a PR to `.claude/settings.json` that Alex approves (Brief §4 item 4).
- Every PR except Dependabot's (below) gets the automatic Claude review
  (`.github/workflows/claude-code-review.yml`): never on drafts, once when it is marked Ready for review, and again on every push after that.
  `@claude` in PR/issue comments triggers `.github/workflows/claude.yml`. Alex merges.
- Tasks come from planning sessions and are tracked as GitHub issues (see "Planning → issues").
  Reference the issue in the PR with `Fixes #N` only when every acceptance criterion is proven
  before merge. Otherwise use `Refs #N`, and Alex closes the issue by hand once the rest is
  proven (e.g. after-merge criteria).
- **Dependabot** (`.github/dependabot.yml`, PR #104) opens weekly update PRs for npm and GitHub
  Actions, labeled `maintenance`. Minor and patch bumps come grouped; each major version comes as
  its own PR. They pass the same gate as any PR (CI, checker review, Alex's merge), and nothing
  merges automatically. Dependabot opens its PRs as ready, so no Claude review posts; a review
  run started by a Dependabot rebase fails for lack of secrets, and `claude-review` isn't a
  required check, so ignore it. For these PRs, sign-off starts from CI and the checker's review
  (PR flow step 5, skipping 5.1). A GitHub Actions bump that touches `core-guard.yml` changes a
  core path (`.github/core-paths.txt`), so it fails `Core guard` until Alex applies
  `core-change-approved`. The Supabase CLI is excluded: bump `package.json`, `ci.yml` and
  `flake-check.yml` together by hand. Security-update PRs also need Dependabot alerts and security
  updates turned on in the repo's Settings.
- A new checkout of Alex's own needs its own setup: `npm ci`, `npm run env:test`, and a copy of
  `.env.local` (both env files are gitignored). Agent worktrees never get `.env.local` (see
  "Agent worktrees" below).
- **Session-start sync check:** `.claude/settings.json` runs `.claude/hooks/sync-check.sh` when
  every session starts. It fetches and reports whether the checkout is behind `origin/main`. It
  never pulls: when it reports "behind", tell the user first and pull, rebase or switch only after
  a yes. Locally, VS Code's `git.autofetch` (in each folder's gitignored `.vscode/settings.json`)
  shows the same thing as a ↓N count in the status bar.

### Agent worktrees and permissions

Agent runs (Brief §4, `docs/EVOLUTION_BRIEF.md`) happen in their own worktree, on their own
Supabase stack, inside the permission tiers in `.claude/settings.json`. Until OS-level isolation
is decided (Brief §4 item 9), local agent runs are attended and prompts stay on. Cloud builders
run in their own disposable environment, away from Alex's PC.

- **Branches:** `agent/<issue>-<slug>` (`agent/<slug>` when there is no issue), from `origin/main`. Only `agent/*` switches and pushes are in the
  allow tier. Agents open **draft** PRs only. Marking ready, merging and deleting branches stay
  with the user.
- **No `.env.local`, ever.** Git doesn't copy ignored files into a new worktree, and nothing may
  copy one in. That absence is the real boundary; the deny rules are a second layer. Never copy
  `.env.test` from another worktree either.
- **Setup:** `npm ci`, `npm run agent:start`, `npm run agent:env`. `agent:env` writes `.env.test`
  for the `dcr-agent` stack (ports 55320–55329 and 8183; app on 5174) and refuses in any folder
  that holds `.env.local`. After it, `npm run test:e2e` and `test:e2e:flake` target the agent
  stack with no flags.
- **Reset with `npm run agent:reset`** (agent stack only). `npm run test:e2e:clean` and
  `supabase db reset` wipe the shared dev stack and are denied.
- **E2E runs from an agent session only in an agent worktree.** The allow rules live in the
  tracked `.claude/settings.json`, so they apply in every folder, Alex's checkout included.
  There, an allowed `npm run test:e2e` would hit the shared dev stack on 5173. In Alex's checkout,
  Claude runs E2E only when the user asks.
- **Git Bash only.** The PowerShell tool is denied. If Vitest proves unreliable under Git Bash,
  raise it with evidence rather than switching shells.
- **Permission tiers.** The rule list lives in one place: `.claude/settings.json` (allow tier,
  deny set, `blockReadsOutsideWorkingDirectories`, bypass mode disabled). Change it there,
  through a PR the user approves; any write under `.claude/` prompts by design.
  - **Local settings must not widen allows beyond the project file.** `.claude/settings.local.json`
    (untracked) and user settings may add denies, never allows. A local `Bash(npm run:*)` once
    let `test:e2e:clean` run unprompted and reset the local DB (Brief §6, 2026-11-18).
  - Deny rules are guard rails, not walls: prefix rules miss `bash -c`, full-path and `git -C`
    forms, and Read rules don't stop a script that opens a file itself. Never route around a
    deny or a prompt that way. If a rule is in the way, stop and ask.
  - Test a gate without triggering what it guards: read the rule list, or probe with
    `--dry-run` or a harmless command (Brief §11).
- **Oracles come from the SPEC, never from the running app** (Brief §4 items 1–2). Agents may
  write locators, action steps, fixtures and scaffolding. Every assertion must trace to a
  TEST_PLAN §4 oracle line the user wrote, marked `// oracle: CUJ-NN L<n>`. Where §4 is silent
  or ambiguous, or the app disagrees with the SPEC, stop and ask; the user triages (code bug,
  SPEC outdated, or a decision logged in BACKLOG). A healer, if used, may change locators only.
  CUJ-07 is generated fresh from `main`: never read the `archive/cuj-07-hand-draft` tag or the
  `e2e-CUJ-7` branch.

### Planning → issues (where tasks come from)

Planning happens outside the repo, in the Claude app Project "DCR" (since 2026-12-02; it
replaced the retired "DCR Planning" project). Each planning
chat reads live state from GitHub (open issues with labels, PRs merged since the last session,
`docs/BACKLOG.md`), never from memory, so no docs are kept as project knowledge (a copy would
go stale). `docs/PLANNING_HANDOFF.md` is the contract for sessions and for filing issues.
Never add the Excel workbook or anything derived from it (Hard rule 3).
- **Issues are the backlog; labels are the status.** There is no planning file
  (`planning/PLAN.md` was retired 2026-10-30). An issue is ready when it has the `ready`
  label, which never sits with `blocked` or `needs-decision`. PRs carry no status labels. The
  only PR labels are `core-change-approved` (Alex applies it) and `maintenance`, which Dependabot
  puts on its own PRs. Decisions on an issue go in a planning comment;
  comments supersede the body. Ideas not ready to be tasks go in `docs/BACKLOG.md`.
- Each issue has the shape of `.github/ISSUE_TEMPLATE/task.md`: summary, why, acceptance
  criteria (the oracle), lane, closing (`Fixes` or `Refs`, stated up front), SPEC/TEST_PLAN
  refs, and blocked-by/blocks links.
- When the user asks, a Claude Code session files the drafted issues with `gh issue create`
  (decided 2026-11-06; the connector is no longer used for filing), shows the issue numbers and
  links dependencies.
- Builders pick issues up by number; nothing is re-explained.
- Decisions that change how we work go into this file (via PR), not just into chat.

### PR flow: builder → checker → Alex → merge (the PR is the meeting point)

1. **The builder** opens the PR as a **draft**, referencing the issue (`Fixes #N` or `Refs #N`,
   see "Who builds, who checks"). The Claude review doesn't run on drafts. CI runs the full E2E
   suite on the branch, and `Flake check` runs every spec 3 times with no retries
   (`.github/workflows/flake-check.yml`). Both run again on every push, drafts included. A PR that
   changes its own checks (`.github/workflows/`, `playwright.config.ts`, the `test:e2e*` scripts)
   says so in its description, and the checker reviews that part first: GitHub runs a PR's own
   copy of them (except `Core guard`, which runs from `main`). A local worktree that pushed a branch **releases it**
   (`git switch --detach origin/main`): Git allows a branch to be checked out in only one
   worktree, so otherwise another worktree's `gh pr checkout <N>` fails with "already used by
   worktree".
2. If the bug was found by a spec marked `test.fail(...)`, CI reports **"Expected to fail,
   but passed"**. That red result means the fix works and is the hand-off signal to QA,
   not a regression.
3. **Unblock the spec in the same PR**, so fix and spec ship together and `main` never runs red:
   - **Pre-authorized (the builder may do it):** only lines tagged `// BLOCKED-BY #N` (see below).
   - **Anything else in `e2e/`:** a spec agent in a local agent worktree joins the branch
     (`gh pr checkout <N>`), makes the change and pushes to the same PR.
4. **Ready for review is the "checked" signal.** When the builder is done (lint, unit tests,
   build and `Flake check` green, PR description complete, any unblock commit pushed) and the
   checker has reviewed the PR with no open findings, Alex marks it ready: `gh pr ready <N>`. On
   a `.md`-only PR, `Flake check` shows Skipped instead of green. Spec PRs follow the same
   pattern. Agents open drafts only and never mark a PR ready. Marking ready starts the Claude
   review, and every later push re-runs it. Claude still never merges and never applies
   `core-change-approved`.
5. **Alex's sign-off (QA) starts after the review has posted**, in this order:
   1. **Read the review** (the `claude[bot]` comment). Fixes go on the same branch; the push is
      reviewed again automatically.
   2. **Manual steps**, if the PR description lists any.
   3. **Confirm `Flake check` is green on the PR's last commit** (3x, no retries, TEST_PLAN §6).
      CI's E2E job allows retries, so that one alone doesn't meet §6. A grey "Skipped" is right
      only when every file in the PR is a `.md` file.
      **Only if the PR adds or changes a spec,** also run the flake check on your PC, on those
      specs: `npm run test:e2e:flake -- e2e/<spec file>`. §6 asks for both, "locally and in CI".
      GitHub does the full run so that nobody runs it twice (decided by Alex, 2026-12-23). What
      that gives up is a regular full run on Windows: GitHub's machines are Linux, so a problem
      that shows only on Windows can get past this step.
   4. **Core PRs only: `core-change-approved` last.** The `Core guard` check fails on any PR that
      touches a path in `.github/core-paths.txt` and names the core files in its summary. A new
      golden fixture on its own passes; core code changed together with golden expectations gets
      a stronger "golden master proves nothing" failure. The `core-change-approved` label clears
      the check.
      **Apply `core-change-approved` only as the last step before merging, after the final
      commit.** Only the user applies it; Claude never does. The guard runs from `main`
      (`pull_request_target`), so a PR's edits to the guard take effect only after it merges.
   5. **Merge:**
      - **Checks already green:** use **Squash and merge**. The repo also allows merge commits
        and rebase merges, so check the merge button's choice before you click.
      - **Checks still running** (e.g. right after a push or "Update branch"): GitHub shows
        **Enable auto-merge** (or `gh pr merge <N> --auto --squash`) and merges by itself once
        every required check passes. Because reading the review is step 1, auto-merge is only
        ever enabled after the review has posted (`claude-review` is not a required check).

   Merged branches are deleted automatically. Then run `git switch main && git pull` in
   `C:\workspace\dcr`. Claude never merges and never enables auto-merge; that click is QA's sign-off. Squash
   merging is the convention: each PR lands as one commit ending in `(#N)`.

#### `BLOCKED-BY #N`: pre-authorized spec unblocks

The spec author tags spec code that is waiting on an app fix, with the tag directly above it:

```ts
// BLOCKED-BY #17: status menu covered by later rows
test.fail('Changing Statuses - Balances Updated Accordingly', async (...) => {

// BLOCKED-BY #13: uncomment when fixed
// await expect(auditRows).toHaveLength(1)
```

When a builder fixes issue #N, it runs `grep -rn "BLOCKED-BY #N" e2e/`. For each hit it
may **only** delete the tag line and either change `test.fail(` → `test(` on the next line,
or uncomment the contiguous commented block directly below the tag.
- Put this in its own commit (`Unblock CUJ-NN: #N fixed`) so QA can review it separately.
- If CI then fails that spec, revert the unblock commit and report back. Never edit test
  logic or assertions to make it pass.
- QA's sign-off (PR flow step 5, including the flake check) still applies before merge.

Prefer `test.fail` over commented-out assertions: only `test.fail` produces the automatic
"Expected to fail, but passed" signal.

`main` is protected by the "main: PR + CI required" ruleset: PRs only, "Lint, build, test",
"E2E (Playwright)", "Flake check" and "Core guard" must pass on a branch that is up to date with
`main`, no bypass. Never try to push to `main` directly. When another PR merges first, the waiting
PR needs **"Update branch"** on GitHub, after which CI reruns and auto-merge proceeds. Repo settings:
auto-merge allowed; merged branches are deleted automatically.

## E2E tests (Playwright)

The E2E suite covers twelve Critical User Journeys (CUJs) and no more. The plan lives in
`docs/e2e/TEST_PLAN.md`; **§4 is the oracle** for each journey. Anything provable at a lower
layer (formula correctness, float boundaries) belongs in Vitest, not here.

- Commands: `npm run test:e2e` (full run), `npm run test:e2e:flake` (zero-flake check:
  `--repeat-each=3 --retries=0 --workers=1`), `npm run test:e2e:ui`, `npm run test:e2e:report`,
  `npm run test:e2e:clean` (`supabase db reset`; clears accumulated E2E users).
  Supabase local must be running (`supabase start`, `npm run env:test`; in an agent worktree,
  `npm run agent:start`, `npm run agent:env`).
- **E2E target: build once, test what ships.** Playwright rebuilds (`build:test`) and serves the
  production bundle (`preview:test`) instead of the dev server in two cases, with no flags needed:
  - **CI** (`E2E_TARGET=preview` in `ci.yml`), which then uploads that exact `dist/` as the
    `dcr-build-<sha>` artifact.
  - **`npm run test:e2e:flake`**, on GitHub (`Flake check`, every spec) and on a PC (new or
    changed specs), so both test the same kind of build CI does.

  Everyday commands (`test:e2e`, `test:e2e:ui`, `test:e2e:headed`) use the fast dev server. To
  run any of them against the build, prefix with `E2E_TARGET=preview` (Git Bash). Service
  workers are blocked in all runs (`serviceWorkers: 'block'`) so `page.route()` mocks stay
  reliable.
- Layout: `e2e/NN-<journey>.spec.ts` (specs), `e2e/fixtures/` (`seed`, `seedUnauthenticated`,
  `register`, paths/env/admin client), `e2e/pages/` (page objects, e.g. `RegisterPage`),
  `e2e/support/` (helpers, e.g. `money()`), `e2e/setup/auth.setup.ts`.
- Fixtures encode architecture, so don't bypass them:
  - `seed` = authenticated per-test user with bank data. Use it for every journey where
    login is a precondition.
  - `seedUnauthenticated` = same data, no browser session. CUJ-01 (login is the subject)
    uses it together with `test.use({ storageState: { cookies: [], origins: [] } })`.
  - `STORAGE_STATE_PATH` / `STORAGE_STATE_EMAIL` (in `e2e/fixtures/paths.ts`) belong to the
    long-lived setup user with no accounts; keep them out of `auth.setup.ts` to avoid the
    Playwright import-time `setup()` error.
  - Month-boundary race: capture `now` once, pin it with `context.clock.setFixedTime(now)`,
    and pass the same `now` into the seed so Node and browser agree on the current month.
    Use `setFixedTime`, not `clock.install()`: install also fakes timers and risks stalling
    TanStack Query's refetch/retry behavior.
- Selectors: `getByRole` / `getByLabel` first; `data-testid` only where semantics are absent.
- Page objects hold the helpers: locators and actions. They may wait for the page to settle,
  but never assert an oracle. Specs hold the oracles and claims. A one-off page used by a
  single journey (the login form in CUJ-01) needs no page object.
- "Wish test first": write the assertion you wish you could write, then build the locator or
  helper that makes it possible.
- A missing `data-testid` / `aria-label` (or a selector that needs a structural workaround such
  as XPath) is logged in `docs/BACKLOG.md` as a `UI-only` item, not fixed in the test PR.
- Definition of done (TEST_PLAN §6): passes 3x consecutively with no retries, locally and in
  CI; asserts the oracle, not incidental DOM; creates and tears down its own data. CI config
  allows retries, but a test that passes only on retry is a failure, not a pass.
- Audit-writing journeys cannot tear down their data: `audit_log` is append-only
  (`audit_log_no_delete` trigger). This is by design. Leftover users never
  affect later runs (each test seeds its own user), so reset only to tidy up:
  `npm run test:e2e:clean`. CI starts from a fresh stack. Today those are the journeys that
  void (CUJ-03), change a status (CUJ-05), close/unlock a month, resolve an opening-balance
  mismatch or run reconciliation (e.g. CUJ-06, -07, -08, -09, -11); see TEST_PLAN §6.
- Do not change anything under `src/` in an E2E PR. If a test exposes an app bug, report it
  separately; do not fix it inside the test PR.
- When reviewing E2E changes: check the asserted oracle against TEST_PLAN §4 and the
  actual `src/` behavior (SPEC citations), not against the PR description. Review the test
  logic as a PR reviewer; do not rewrite it.

## Current phase context (update as phases complete)

- Phase 0 (audit) complete 2026-07-01 — see `docs/DCR_Phase0_Audit.md`
- Phase 1 (golden-master suite on the calc engine) — IN PROGRESS
- Phase 2 (integer-cents migration, dependency majors, Edge Function key proxy) — pending
- Phase 3 (AI-augmented QA layer: subagents, hooks, MCP server, plugin) — pending
- E2E suite: Waves 1–2 (CUJ-01–06) done 2026-10-23. Wave 3: CUJ-07–09 done 2026-12-29,
  agent-generated; CUJ-10 is left, and its TEST_PLAN §4 oracle has no numbered lines yet (Brief §7
  step 2). Wave 4: CUJ-12 not started, CUJ-11 on hold (below). Per-journey status lives in
  TEST_PLAN §3.
- Agent evolution (`docs/EVOLUTION_BRIEF.md` §7): step 0 (restore point) and step 1a–1c (deny
  rules, allow tier, agent stack) done; step 1d added "Agent worktrees and permissions" above.
- AI reconciliation is being re-planned (it doesn't work the way it was intended), so CUJ-11 is
  on hold until the planning side settles the new design. Don't build on the current
  reconciliation flow.
