# Workflow playbook

The day-to-day DCR workflow on one page, from planning through merge. The rules behind it live
in CLAUDE.md ("Who builds, who checks", "PR flow"). Git and PR commands are in
`git-workflow-cheatsheet.md`, and the review bot is in `claude-review-bot-cheatsheet.md`.

---

## A. One-time setup (confirm each is done)

- [x] Archive the old DCR Planning project. Plan in the DCR project, which Claude Desktop and
      Claude Duet share. Done 2026-12-18.
- [x] Retire `planning/PLAN.md` (the issues are the backlog) and make CLAUDE.md "Planning → issues"
      match. Done in #57; the contract is `docs/PLANNING_HANDOFF.md`.
- [x] Core guard is listed as Required in the "main: PR + CI required" ruleset, with
      "Lint, build, test" and "E2E (Playwright)" (confirmed 2026-12-18).
- [ ] Add **Flake check** to the same ruleset as Required, once its PR has merged: repo Settings →
      Rules → Rulesets → "main: PR + CI required" → Require status checks to pass → Add checks →
      `Flake check` → Save changes. Until then a red or unfinished flake check doesn't stop a merge.
      Afterwards, add it to the required checks named in CLAUDE.md and the Git cheat sheet.
- [x] Allow the safe commands in `.claude/settings.json`: the agent allow tier covers lint, unit
      and E2E tests, build, `git add`/`commit`, pushes to `agent/*` and draft PRs. It grows only
      through PRs you approve (progressive autonomy).
- [x] ~~Fix the connector's write access.~~ Not needed: Claude Code files issues with `gh`
      (decided 2026-11-06).
- [x] Turn on Dependabot alerts and Dependabot security updates (repo Settings → Advanced
      Security). Done 2026-12-17.
- [x] Retire the old `dcr-dev` checkout. Your one checkout is `C:\workspace\dcr`. Done 2026-12-18.

---

## B. Planning chat (Claude Duet → DCR project)

1. Open with:
   > "Planning session. Read open issues with labels, PRs merged since last session, and
   > BACKLOG. Report ready count per lane, any label/comment mismatches, and the top 3
   > candidates. Don't rely on memory for repo state."
2. Go through one item at a time. Claude drafts each in `task.md` format, with oracle-style
   acceptance criteria and "Closing: Fixes or Refs" stated up front.
3. You decide core vs. non-core, and builder vs. `@claude`.
4. File the issues: paste the drafts into a Claude Code session: "File these with
   `gh issue create`." (`docs/PLANNING_HANDOFF.md` §5.)
5. **Exit check:** at least 3–5 ready dev issues, and labels match the decisions.

---

## C. Build (Claude Duet → cloud builder)

1. In Claude Duet: "Work issue #N." Claude starts a Claude Code cloud session for it.
2. The builder reads the issue with `gh issue view N --comments` (comments supersede the body),
   works on `agent/<N>-<slug>`, runs lint, unit tests and build, and opens a draft PR.
3. GitHub runs the full E2E suite (CI) and the **Flake check** (every spec 3 times, no retries) on
   every push, drafts included.

---

## D. Check (separate checker, then you)

1. A separate checker session reviews the draft PR against the issue's acceptance criteria, the
   SPEC and TEST_PLAN §4. Its findings are fixed on the same branch.
2. Specs: a spec agent in a local agent worktree (`C:\workspace\dcr-agent-<task>`) writes them
   from your TEST_PLAN §4 oracle lines. If a spec finds an app bug: `// BLOCKED-BY #N` +
   `test.fail`, file the bug, and don't touch `src/`.
3. When the checker has no open findings and **Flake check** is green (or Skipped, if only `.md`
   files changed), you mark the PR ready: `gh pr ready <N>`.

---

## E. QA sign-off (every PR, in this order)

Dependabot PRs: no bot review posts when Dependabot opens or rebases them, and a failed
`claude-review` there doesn't block the merge, so skip step 1. If you press **Update branch**
yourself, that push starts a review: read it if it posts.

1. Read the bot review (`claude[bot]`). Fixes get pushed and are re-reviewed automatically.
2. Manual steps, if listed (log in as `qa-manual@example.test` / `dcr-qa-manual-local`).
3. Confirm **Flake check** is green on the PR's last commit. Grey "Skipped" is right only when the
   PR changes nothing but `.md` files. If the PR adds or changes a spec, also run it on your PC, on
   that spec only: `npm run test:e2e:flake -- e2e/<spec file>`.
4. Core PRs only: apply `core-change-approved` last.
5. Check the keyword: `Refs` means you close the issue by hand after the proof.
6. Squash and merge. If you use auto-merge, turn it on only after the bot review has posted, or
   the PR can merge before the review runs. Then `git switch main && git pull` in
   `C:\workspace\dcr`. Cloud builders need nothing; each starts from a fresh `main`.

---

## F. Daily 2-minute check

- [ ] 3 or more ready dev issues?
- [ ] Any PR waiting on you?
- [ ] Any labels that don't match the last comment?
- [ ] Mondays: any Dependabot PRs (`maintenance`)? Merge the green ones one at a time, pressing
      **Update branch** and waiting for green before each one.

---

## G. The five rules

1. GitHub is the shared memory, so read it first.
2. Labels are the status.
3. Answer questions before you leave the window.
4. Closed means proven.
5. Keep the queue full.
