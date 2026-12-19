# #65 grid spike: throwaway prototypes (never merged)

This folder lives only on the `agent/65-grid-prototype` branch. It exists to answer #65
(which grid the register is built on) and is deleted with the branch.

- `a/`: prototype A, today's hand-built table extended into a spreadsheet-style grid, with
  TanStack Table (MIT) for the sort and filter view only.
- `c/`: prototype C, AG Grid Community (MIT), Community modules only.
- `shared/`: fake register data (made-up payees and amounts), an in-memory store that saves
  through `onSave` / `onVoid` / `onCreate`, and balances from `computeRunningBalance`
  (`src/lib/balance.ts`, read only, unchanged).
- `probe/`: one Playwright spec run against both prototypes. Results land in
  `spike/probe-results/`.

Nothing under `src/`, `e2e/` or `supabase/` changes on this branch. No login, no Supabase.

## Try it by hand (Git Bash)

```
cd /c/workspace/dcr
git fetch origin agent/65-grid-prototype
git worktree add ../dcr-spike-65 origin/agent/65-grid-prototype
cd ../dcr-spike-65
npm ci
npx vite --config spike/vite.config.ts
```

Then open http://127.0.0.1:5175/ and pick a prototype. Reloading resets the data.

## Run the probe yourself

```
npx playwright test --config spike/playwright.config.ts
```

## Remove it afterwards

```
cd /c/workspace/dcr
git worktree remove ../dcr-spike-65
```
