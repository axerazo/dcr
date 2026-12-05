# Oracle form (TEST_PLAN §4)

The form every journey in `docs/e2e/TEST_PLAN.md` §4 uses. Alex writes every line; Claude
reviews it like a PR. Fill in each `‹…›`, then paste the block into §4.

```
### CUJ-NN — ‹journey name› (P0|P1|P2)
**Goal:** ‹one sentence: what the user is trying to do›
**Preconditions:** ‹the data and month states before the test starts›
**Path:** ‹the user's actions only, in order, joined by →. No expected results here.›
**Oracle:**
- L1: ‹something the user can SEE›, ‹when›
- L2: …
**Traceability:** SPEC ‹section(s) each claim comes from›
```

## Checks before you send it for review

- **Path is actions, Oracle is results.** If a Path step says what should happen, move that
  part to the Oracle.
- **Each Oracle line is visible on screen.** Could someone check it by looking, without reading
  code? Name the moment ("after clicking Cancel…").
- **Each Oracle line traces to the SPEC, not to what the app does today.** If the SPEC is silent
  or disagrees with the app, decide first: code bug, outdated SPEC, or ambiguous (log it in
  BACKLOG). New rules go into the SPEC before the oracle cites them.
- **Number every claim (L1, L2, …).** Generated specs tag each assertion
  `// oracle: CUJ-NN L<n>`.
- **Unhappy paths are deliberate steps.** If something must be refused, the Path tries it.
- **Leave out what E2E can't or shouldn't check:** colors and styling, exact timings, formula
  edge cases (golden master and unit tests), audit rows (API-level, TEST_PLAN §6).
- **Say what's out of scope** when you consciously leave something out.
