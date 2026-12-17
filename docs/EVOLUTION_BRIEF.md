# DCR Evolution Brief

Version 2.6 — 2026-12-17. Author: Alex, with the planning chat. Lives in the repo as `docs/EVOLUTION_BRIEF.md` since v2.5; changes go through a docs PR like any other doc. Repo facts in section 6 were re-verified on 2026-12-02 against `main` @ `3953a37` and the open PRs; anything marked INFERRED or UNVERIFIED must be checked before anyone acts on it.

Changes in v2: approval policy changed from "approve every step" to risk-tiered gates (section 4, item 4); assertion-helper decision made (item 6); restore-point step added (section 7); learning plan added (section 10).

Changes in v2.1: repo facts re-verified (section 6): unit tests are 177 across 7 files (was 167 across 6); CUJ-07's draft lives on unmerged branch `e2e-CUJ-7`, not on `main`; the 4-of-18 oracle count is confirmed by Alex. Decision added to item 3: the CUJ-07 draft is not merged. It is archived by tag and CUJ-07 is generated fresh from `main`.

Changes in v2.2: step 0 is DONE. Alex approved and pushed both tags on 2026-11-18; they were verified on origin with `git ls-remote --tags` (section 6, section 7).

Changes in v2.3: step 1 (safety rails) is under way. Decisions 7 and 8 added (agent-worktree secrets; agents use Git Bash only); the tightened deny-rule set is approved (item 4); section 6 records that `.claude/settings.local.json` is tracked in git and that native Windows has no OS sandbox; section 7 lists the step-1 sequence.

Changes in v2.4: step 1a, 1b and the new allow tier are DONE. PRs #73 (baseline denies), #74 (tightened denies, `settings.local.json` untracked) and #75 + #76 (narrow allow tier plus extra denies) are merged. `main` now has 14 allow and 28 deny rules (section 6). Item 4 records the allow tier and the gate behavior observed in live tests. Section 5 records three claims that live tests disproved. A new section 11 lists the lessons from the verification runs.

Changes in v2.5: the Brief moves into the repo (`docs/EVOLUTION_BRIEF.md`). The separate end-of-day handoff note is retired; its open items are in `docs/BACKLOG.md`. Planning moved to the "DCR" Claude app project (section 1). Step 1c is in review: PR #78 (agent Supabase stack) and stacked draft PR #80 (allow tier 14 to 21) are open (sections 4, 6, 7). The oracle count in item 5 is replaced by a claim-by-claim recount (6 of 20 testable, pending Alex's confirmation). Item 3 records a CUJ-07 path problem (soft-closed vs hard-closed). PR #76's first-run failure is explained (no spec ran). PRs #77, #79 and #81 merged.

Changes in v2.6: decision 10 added (builder and checker agents replace the two fixed lanes; piloted on #99 as PR #103, merged 2026-12-17). Dependabot added in PR #104. Sections 6 and 7 were not re-verified for this change.

## 1. What this is

The Digital Check Register (DCR) is Alex's public portfolio project. Alex is a Lead QA Automation Engineer / SDET with 20+ years of experience. DCR is being evolved from "Alex hand-writes every E2E spec" toward an agent-driven test-and-build loop, **without losing anything already built**.

Who does what:
- **Alex:** QA owner and product owner. Writes oracles, approves at the defined gates (section 4, item 4), makes SPEC-vs-code calls.
- **Planning (Claude app project "DCR", since 2026-12-02):** project manager. Plans, drafts, reviews proposals critically. It replaced the "DCR Planning" desktop project, which had no repo write access. Its threads run in cloud containers that can clone the repo, run Vitest, push `claude/*` branches and open draft PRs; they never merge.
- **Claude Code (VS Code, Plan Mode):** developer. Closest to the code, and its facts about the repo win. Strategy and career fit are Alex's call. Terminal, VS Code and desktop-app Code sessions read the same settings files; session histories are separate.

## 2. Why we are evolving it

- Alex is moving toward AI quality, evals and agent-reliability work. The scarce skills there are oracle design, mutation thinking, and judging AI-generated output.
- DCR is the vehicle: a public eval harness (a mutation baseline plus a measured agent-generated suite) in a regulated-style domain (money, audit trail).
- Alex also wants to learn today's agent tooling (Claude Code skills, subagents, hooks, `/goal`, worktrees, MCP, Playwright test agents) by applying it here.
- Evolve in place. No rewrite.

## 3. What we keep

The golden-master suite, the unit tests, TEST_PLAN and its §4 oracles, CI, the seed and clock fixtures, the core guard, the 12-CUJ cap, and CUJ-01 to 06 as hand-written specs.

## 4. Decisions and the reasoning behind them

1. **The SPEC is the oracle. Code behavior never is.** When they disagree, Alex triages: (a) code bug, so file an issue and assert the SPEC; (b) SPEC outdated, so Alex amends it in writing; (c) ambiguous, so Alex decides and logs it in BACKLOG. Reason: an agent that derives expected values from the running app is checking the app against itself. Alex's own principle applies: "if you code it, you can't QA it."
2. **Agents may write locators, action steps, fixtures and scaffolding. Every assertion must trace to a TEST_PLAN §4 oracle line Alex wrote** (`// oracle: CUJ-NN L<n>`). Where §4 is silent or ambiguous, the agent stops and asks. The healer, if used at all, may change locators only.
3. **CUJ-01 to 06 hand-written. CUJ-07 to 12 agent-generated** (CUJ-11 is frozen pending #71). With no hand-written counterpart for 07 to 12, the mutant table is the yardstick. Optional extra for a fair comparison: regenerate one finished CUJ in a scratch worktree from a commit before its spec existed.
   - **CUJ-07 path problem (raised 2026-12-02, for Alex to triage):** TEST_PLAN §4 starts CUJ-07 from "a soft-closed register" and ends with "month returns to soft_closed". SPEC §11's status table gives `soft_closed` a "Reopen" button (no confirmation, no audit) and only `hard_closed` the unlock dialog. The app matches the SPEC: Re-lock renders only when `last_closed_type === 'hard'` (`RegisterView.tsx`). `handleRelock` writes `soft_closed`, but its own comment says the stale-`soft_closed` correction then promotes the month to `hard_closed` when the next month is archived, which a hard-closed month's next month always is, so the end state is `hard_closed`, not the `soft_closed` §4 expects (read from code, not run). So the §4 path can't be walked as written. Related items raised with it: the re-lock guard (blocked while uncleared rows exist) exists only in code, with the SPEC silent, though mutant 8 is CUJ-07's done criterion; SPEC §12 step 7 "auto-re-locks at end of session" is not implemented. Part of step 2 (oracles).
   - **CUJ-07 draft (decided 2026-11-18, mechanism delegated by Alex):** Alex's existing draft (`e2e/07-unlock-relock.spec.ts`, commit `cc7a41e`, branch `e2e-CUJ-7`) is **not merged**. It is mostly a copy of CUJ-06 and never reaches Unlock or Re-lock, so on `main` it would pass without testing the journey. It is preserved by the annotated tag `archive/cuj-07-hand-draft` (created and pushed 2026-11-18, peels to `cc7a41e`), and the agent generates CUJ-07 fresh from `main` on a new branch. Generation must not read the archived draft: it would copy it instead of deriving from the §4 oracles. Deleting the `e2e-CUJ-7` branch needs Alex's explicit approval.
4. **Approval is risk-tiered: approve at gates, not at every action.** Alex does not babysit permission prompts. Once the plan and boundaries are agreed, agents run inside them.
   - **Pre-authorized (no prompt), live in `.claude/settings.json` since PR #75:** `git switch -c agent/*`, `git switch agent/*`, `git switch --detach origin/main`; `git add *`, `git commit *`; `git push -u origin agent/*`, `git push origin agent/*`; `gh pr create --draft *`, `gh pr view *`, `gh pr checks *`; `npm run test:run`, `lint`, `build`, `build:test`. Also: reading the repo and working on a branch or scratch worktree. E2E scripts are deliberately NOT pre-authorized on `main` until the agent's own Supabase stack exists (step 1c): both lanes share one local stack and port 5173. **Pending:** draft PR #80 (stacked on #78, scope approved by Alex) adds `npm run test:e2e`, `test:e2e:flake` and `agent:start|status|env|reset|stop`, taking the tier to 21 allow / 28 deny. Not yet live-tested in a fresh Claude Code session.
   - **Review at the gate:** batches of work (generated specs, helpers, mutation results) arrive as a pull request. Alex reviews once per PR. Automated checks run first (every `expect` carries an oracle comment; CI green; mutants).
   - **Explicit approval every time (prompts, by design):** changes to SPEC, TEST_PLAN or oracles; CI config; secrets and permissions (any write under `.claude/` prompts); DB schema or migrations; dependencies and installs; `gh pr ready`; merging to `main`; deleting anything (including `git branch -D`); E2E runs. Observed live: `gh pr ready`, `git branch -D` and `npm run test:e2e` all prompted.
   - **Blocked outright (28 deny rules on `main`, no prompt):** reading `.env*` anywhere on disk (`Read(//**/.env)`, `Read(//**/.env.*)`); `supabase link` and `supabase db push` (including `npx`); `supabase db reset` and `npm run test:e2e:clean` (wipes the shared local DB); `npm run dev` and `npx vite` for agents; `gh pr merge`; force-pushes (leading flag, and `--force`, `-f` after the branch); `--delete` / `-d` pushes; any push to `main`, including `agent/x:main` refspecs; `git add -f`, `--force`, `.`, `-A`, `--all`; the PowerShell tool. Also `blockReadsOutsideWorkingDirectories` and `disableBypassPermissionsMode`. Deny rules hold in every permission mode and beat every allow at every scope, including an untracked local one. They are guard rails, not walls: prefix rules miss `bash -c`, full-path and `git -C` forms, and Read rules do not stop a script that opens the file itself.
   - **Progressive autonomy:** start tight; widen the pre-authorized tier only after clean runs build trust.
   - **Safety net:** all agent work lands on branches and PRs; `main` changes only when Alex merges; the unit tests (185 on 2026-12-02), golden master and CI run on everything; a restore point is tagged before any change (section 7, step 0 — done).
5. **Revising §4 is a hard gate before any generation.** §4 is the section of TEST_PLAN holding the expected results (oracles) per CUJ. A claim-by-claim recount on 2026-12-02 (`main` @ `4c105fd`) found **20 claims for CUJ-07 to 12 (15 without the frozen CUJ-11), 6 testable as written, 0 of them in CUJ-07**. It replaces the earlier "4 of 18" (confirmed by Alex 2026-11-18), which had no written breakdown, so the two can't be compared line by line. The recount is Claude's and awaits Alex's confirmation. Numbering each claim (L1, L2, ...) gives `// oracle: CUJ-NN L<n>` its targets. Until Alex revises the claims, an agent would fill the gaps with whatever the app does. Revision started 2026-12-02, CUJ-07 first: Alex writes every line, Claude coaches and reviews.
6. **Decided: assertion helpers stay inline** with `// oracle:` comments for now. If duplication shows up later, shared helpers go in `e2e/support/assertions.ts`, authored and approved by Alex. Alex does not approve each assertion before it is coded: he approves the oracle lines beforehand (item 5) and reviews the generated batch at the PR gate.
7. **Decided 2026-11-18: agent worktrees never hold `.env.local`.** Git does not copy ignored files into a new worktree, so this is the default. `.env.test` is generated in the worktree by `npm run env:test` against the agent's own local Supabase stack, never copied from another worktree. This (absence) is the real boundary; deny rules are the second layer. CLAUDE.md's "copy `.env.local` into every new worktree" applies to Alex's own lanes only, and needs an amendment via PR.
8. **Decided 2026-11-18: agents use Git Bash only.** Alex prefers Bash. On Windows with Git Bash installed, the PowerShell tool is on by default for claude.ai accounts, so it is turned off with a `PowerShell` deny rule. Live-tested in a fresh session: Claude Code reports Bash only (Git Bash) and calling PowerShell is denied. If Vitest proves unreliable under Git Bash in the first agent run, revisit with evidence.
9. **Open, later session:** OS-level isolation. The Claude Code sandbox runs on macOS, Linux and WSL2, not native Windows. Options: a Docker dev container (Docker Desktop is installed), or WSL2 with the sandbox. Decide before any unattended, auto-mode or bypass-permissions agent loop. Until then agent runs are attended and prompts stay on. Cloud builder sessions (item 10) run in their own disposable environment, away from Alex's PC, so this item now covers local agent worktrees only.
10. **Decided 2026-12-17 (Alex): builder and checker agents replace the two fixed lanes.** A builder is a Claude Code cloud session started from Claude Duet for one `ready` issue; it works on an `agent/<issue>-<slug>` branch and opens a draft PR. A separate checker, a Claude session with a fresh context that never saw the builder's reasoning, reviews the PR against the issue's acceptance criteria, the SPEC and TEST_PLAN §4. Alex marks ready, reads the Claude review and merges. Reason: item 1 ("if you code it, you can't QA it") enforced by separate sessions, not separate folders. Each cloud session is an ephemeral worktree; local agent worktrees (`C:\workspace\dcr-agent-<task>`) stay for work that needs local E2E runs. `dcr-dev` is retired. Access widens by progressive autonomy (item 4). Pilot: #99, PR #103, merged 2026-12-17; the checker caught a wrong claim in the PR description before merge. Rules in CLAUDE.md, "Who builds, who checks".

## 5. Ideas we dropped or changed, and why

- Experiment on CUJ-08 to 12 versus CUJ-01 to 06: invalid (small n, different difficulty, no baseline).
- Healer editing assertions: conflicts with the repo rule never to edit test logic to make a test pass.
- Mutating `balance.ts` and `currencyEq` for E2E: that mostly tests Vitest and the golden suite. E2E mutants should be wiring bugs.
- A "verification skill" first: only useful once a mutation baseline exists.
- AI reconciliation eval set: parked until #71's redesign.
- Assuming seeded state stays audit-free: wrong. Some seeds trigger audit rows on page load.
- Merging the CUJ-07 draft as a starting point: dropped (see item 3); a spec that is mostly a copy of CUJ-06 gives false confidence.
- "A Read deny rule won't stop `cat .env`": wrong; Read rules cover `cat`, `head`, `tail`, `sed` and `tee`. The real gap is scripts (`node`, `python`) and `grep -r`.
- "Testing a gate by running the command it guards": dropped (see section 11). A probe of `npm run test:e2e:clean` ran for real and reset the local DB.
- "A trailing-flag deny like `git push * -f *` also catches a bare trailing `-f`": wrong, disproved by dry-run. Separate `* -f` and `* -d` rules were needed (PR #76).
- "A local, untracked `settings.local.json` is harmless": wrong. A local `Bash(npm run:*)` allow let `test:e2e:clean` run unprompted. Deny rules are the only layer that overrides it.

## 6. Repo facts (re-verified 2026-12-02)

- VERIFIED (`npm run test:run` on `main` @ `3953a37`, 2026-12-02): **177 unit tests across 7 files** — `scripts/core-guard.test.mjs` (21), `landingRow` (10), `menuPlacement` (6), `balance` (28), `transactionAudit` (20), `rollover` (41), `golden` (51). PR #78 adds `scripts/agent-stack-config.test.mjs` (8 tests), so 185 once it merges (185/185 per #78's description).
- VERIFIED: Waves 1 and 2 merged (CUJ-01 to 06).
- VERIFIED (`git ls-remote --tags origin`, re-checked 2026-12-02): annotated tags `pre-evolution` (peels to `eb37c48`) and `archive/cuj-07-hand-draft` (peels to `cc7a41e`) exist on origin.
- VERIFIED (re-checked 2026-12-02): CUJ-07 is committed on **unmerged branch `e2e-CUJ-7`** (`cc7a41e`, 114 lines, one test), not on `main`. About two-thirds of it is shared with CUJ-06, and it never reaches Unlock or Re-lock.
- VERIFIED: CUJ-08 to 12 are 0-byte, untracked local stubs in Alex's `dcr` folder; nothing references them except TEST_PLAN §3. `git add .`, `-A` and `--all` are denied so an agent cannot sweep them into a commit.
- RECOUNTED 2026-12-02 (Claude, pending Alex's confirmation): 6 of 20 §4 oracle claims for CUJ-07 to 12 are testable as written, 0 in CUJ-07 (item 5). Superseded count: 4 of 18 (confirmed by Alex 2026-11-18, no breakdown).
- VERIFIED (TEST_PLAN §4, SPEC §11, `RegisterView.tsx`, 2026-12-02): CUJ-07's §4 path starts from a soft-closed register, but unlock and re-lock exist only for hard-closed months (item 3).
- VERIFIED seed gaps: `insertTransactions` writes only to the seed's current-month register; `createRegister` cannot set `last_closed_type`; "now" is created inside the fixture and cannot be passed in by a spec. Re-lock is rendered only when `last_closed_type === 'hard'` (`RegisterView.tsx`), so an unlocked hard-closed month shows no Re-lock button without it.
- `audit_log` is append-only. Nothing in `src/` reads it. `supabase db reset` (`test:e2e:clean`) wipes everything.
- VERIFIED (GitHub, `main` @ `3953a37`, 2026-12-02): `.claude/settings.json` holds the SessionStart sync hook, **14 allow rules, 28 deny rules**, `blockReadsOutsideWorkingDirectories: true`, `disableBypassPermissionsMode: "disable"`. Before step 1 it had only the hook; the cloud-project `.env.local` and `.env.test` were readable by agents. The local-only guard (`e2e/fixtures/env.ts`) covers only the Playwright runner. Never use Claude in Chrome for agent runs.
- VERIFIED (GitHub, 2026-12-02): PR #77 (README facts, CI loose ends in BACKLOG) merged 2026-12-02; #79 (CUJ-06 month labels at the year boundary: the app says "January <year>", Alex kept it; recorded in BACKLOG Decisions) merged 2026-12-02. PR #81 (DCR Planning decisions into BACKLOG and the planning docs) merged 2026-12-02.
- VERIFIED (GitHub, 2026-12-02): **step 1c is in review.** PR #78 (open, ready for review) adds the isolated agent stack: Supabase project `dcr-agent` on ports 55320–55329 and 8183, app on 5174, `npm run agent:start|status|env|reset|stop`; `agent:env` refuses in any folder holding `.env.local`; `agent:reset` resets the agent stack only. Its description records a live isolation run (both stacks and both E2E suites at once; reset restored the agent baseline and left dev untouched). Its E2E was red only from the December CUJ-06 label, since fixed on `main` by #79, so it needs "Update branch". Draft PR #80 is stacked on #78: 21 allow / 28 deny on its branch (read from the branch, 2026-12-02).
- VERIFIED: PR #73 (baseline denies) merged 2026-11-18; #74 (tightened denies; `.claude/settings.local.json` untracked and gitignored) merged (its content is in #75's base); #75 (allow tier) merged; #76 (trailing-flag push denies) merged 2026-11-19 00:51Z. All reviewed from the GitHub diff before merge; Core guard and Lint/build/test green on each.
- VERIFIED (live, Alex's `dcr` folder, fresh sessions): reads of `.env*` and out-of-directory files refused; `supabase link`/`db push`/`db reset`, `gh pr merge`, force-pushes, `git add -f/./-A`, `agent/x:main` refspec pushes and `npm run test:e2e:clean` refused by deny rules; `npm run dev:test` NOT blocked (control); `--force`/`--delete`/trailing `-f`/`-d` dry-run pushes refused after #76. `node -e` reading `.env.test` prompted in a fresh default-mode session and was rejected.
- UNCONFIRMED (low risk, recorded in PR #75): `git switch chore/agent-allow-tier` (no matching allow rule) and `node --version` ran without a prompt. The first session's silent `node -e` read of `.env.test` was blamed on auto mode but never proven. Likely cause of the latter two is a built-in read-only/safe-command exemption (INFERRED).
- INFERRED, untested gaps in the push rules: bundled short flags (`-fu`) and a `+refspec` after a first refspec. Test with `--dry-run` before relying on them.
- INCIDENT (2026-11-18): the verification run for #75 ran `npm run test:e2e:clean` because Alex's untracked local `settings.local.json` allowed `Bash(npm run:*)`. It reset the local Supabase DB (migrations 001–006 and seed re-applied; only leftover E2E users lost, per Claude Code). The cloud project was not touched. Fixed by removing the local rule and adding the project-level denies in #75.
- RESOLVED 2026-12-02: PR #76's first E2E attempt (run 44430548331) failed at the "Start Supabase" step (host port 54322 already in use, plus an ECR rate-limit retry), before any spec ran. No spec flaked, so it is not a TEST_PLAN §6 pass-on-retry signal. Recorded in `docs/BACKLOG.md` (PR #77).
- Native Windows has no Claude Code OS sandbox (macOS, Linux and WSL2 only), so agents on this machine run unsandboxed.
- Windows: Vitest passed under PowerShell but failed under Git Bash once. Vitest could not run from the Linux VM the old desktop planning chat used (Windows `node_modules`). The "DCR" project's cloud threads clone the repo and run Vitest themselves (177/177 on 2026-12-02); E2E still needs Alex's shell or CI.
- Not yet existing: the mutant table (so "mutant 8" is defined by the plan, not yet by code).

## 7. Plan and gates

0. **Restore point — DONE 2026-11-18:** `pre-evolution` (on `eb37c48`) and `archive/cuj-07-hand-draft` (on `cc7a41e`) tagged and pushed with Alex's approval; verified on origin.
1. **Safety and records (in progress; 1c in review):**
   - a. DONE: PR #73 merged (baseline deny rules).
   - b. DONE: PR #74 merged (tightened denies, `blockReadsOutsideWorkingDirectories`, bypass disabled, `settings.local.json` untracked). Live-tested.
   - b2. DONE: PRs #75 and #76 merged (allow tier; denies for force-add, broad add, `:main` refspecs, `test:e2e:clean`, `db reset`, trailing push flags). Live-tested; 14 allow / 28 deny on `main`.
   - c. IN REVIEW: second Supabase stack for agent runs and a baseline-reset command (PR #78, open). The E2E and agent-stack scripts join the allow tier in a separate PR (#80, draft, stacked on #78; needs a live test in a fresh session before merge).
   - d. TODO: CLAUDE.md amendments via PR (the agent stack from #78 and its commands; agent worktrees and `.env`; the test lane no longer "user writes" for CUJ-07 to 12; the allow tier and deny set; "local settings must not widen allows beyond the project file"). Alex approves the wording.
   - e. TODO: record decisions 1 and 2 in TEST_PLAN §1 (Alex authors the text).
   - f. Housekeeping: now tracked in `docs/BACKLOG.md` ("Agent safety rails: open follow-ups"). Done: #76's first-run failure explained (no spec ran). Not needed any more: fixing the GitHub connector's write permission (Claude Code files issues with `gh`, decided 2026-11-06).
2. **Oracles (started 2026-12-02, CUJ-07 first):** revise the 20 claims for CUJ-07 to 12 (item 5) and make the SPEC-vs-code calls, starting with CUJ-07's soft-closed vs hard-closed path (item 3).
3. **Setup:** extend the seed, one-time seed-parity check, extract shared helpers.
4. **Baseline then generate:** mutation baseline in a scratch worktree (never committed), then generate CUJ-07 fresh from `main`.

CUJ-07 is done when mutant 8 (re-lock guard removed) fails it.

## 8. Working agreements

- One thread at a time. Park new ideas in a note; do not chase them.
- When the two chats disagree: repo facts, Claude Code wins. Strategy and career fit, Alex decides. Everything else becomes a small experiment, not an argument.
- Mark claims VERIFIED (file/commit) or INFERRED.
- Alex writes the final text of TEST_PLAN amendments.
- Alex is cautious by design: check, double-check, triple-check before changing anything. Reversibility (branches, tags, CI) is what makes that practical without slowing every step.
- PR order for permission changes: Claude Code opens a draft, the planning chat verifies the diff and checks from GitHub, then Alex marks ready, reads the automatic review, and merges. Do not skip ahead.
- This Brief changes through a docs PR. There is no separate handoff note any more: open items go in `docs/BACKLOG.md`, and session context lives in the "DCR" project's memory and threads.

## 9. Glossary

- **Least privilege:** an agent gets only the access it needs. **Sandbox / scratch worktree:** an isolated copy where mistakes can't reach `main`. **Gate:** a defined point where a human reviews before work proceeds. **Progressive autonomy:** widen what an agent may do only as evidence of reliability builds. **Defense in depth:** several independent layers (absence, deny rules, OS isolation) so one failure is not a breach.
- **Allow tier:** the narrow list of commands that run without a prompt. **Deny beats allow:** a deny rule wins over any allow at any scope, which is why destructive commands get denies, not just missing allows.
- **CUJ:** critical user journey. **Oracle:** the expected result, defined independently of the code. **Mutant:** a deliberate bug used to test whether tests fail when they should. **Golden master:** fixtures capturing known-good output. **Seed-parity check:** compare state built through the real UI with state built by the seed. **Core guard:** a check protecting balance and rollover code from unreviewed changes.

## 10. Learning plan (Alex is growing as well as building)

- **One new concept per session, explained before it is used.** Session 1: least privilege and sandboxing. Session 2: oracles and spec-driven testing. Session 3: test isolation and seed fidelity. Session 4: mutation testing and independent verification. Later: loops (`/goal`, stop conditions, attempt caps), eval frameworks, observability.
- **End each session with a short note:** what we did, why, and the standard-practice term for it. Keep it in the repo or project as Alex's own reference and interview material.
- **Teach-back:** a few questions at the start of a session to confirm the concept landed. A wrong answer means the detail did not transfer; correct it before moving on.
- **Park, don't chase:** new tools Alex wants to explore go in a one-page note, time-boxed, outside the DCR work.

## 11. Lessons from the step-1 verification runs (2026-11-18)

- **Test a gate without triggering what it guards.** Read the rule list, or probe with `--dry-run` or a harmless command. Never run a destructive command to see whether it prompts.
- **A pass is only proof if nothing else could have caused it.** `npm run lint` passing proved nothing while a local `npm run:*` allow also covered it. Remove the confounder first.
- **Check every scope.** Project, local and user settings all feed the same rule set; `/permissions` shows each rule's source file. Deny rules are the only layer that overrides the others.
- **Guess, then test.** Two rule-matching guesses (bare trailing `-f`; Read denies vs `cat`) were wrong until run. Say "test it" before predicting.
- **Order matters for gates.** Run the review before marking ready and merge only after the amendment lands; #75 merged before a pending amendment, costing a follow-up PR (#76).
