# Digital Check Register ![CI](https://github.com/axerazo/dcr/actions/workflows/ci.yml/badge.svg)

**Validating AI-written code against an independent oracle: a ledger-first finance app whose core calculations are diffed to the cent as it evolves.**

> **Status:** Active development, personal project. Not deployed. Not production-ready.

Most projects that use an LLM verify the output by looking at it. This one is built to do better: the calculation engine is diffed against an independently built ground-truth oracle, continuously, as the system evolves, and the same discipline is planned for the AI-assisted reconciliation layer once it is re-planned.

The finance application is the system under test. The validation approach is the point.

## Why this exists

Most personal finance apps treat the bank as the source of truth. This one inverts that — the user's register leads, bank data confirms.

The principle is simple: I record what I spend, I track its lifecycle (recorded → pending → cleared), and I use bank data to verify what I already know. AI helps surface discrepancies and suggest matches, but never makes decisions on my behalf. The user decides; AI assists.

This started as a replacement for a hand-built Excel check register I'd been using for years. That workbook became something more useful than a starting point: it is now the correctness oracle the application is validated against.

## The validation problem

"It looked right" is not a correctness standard.

When a model classifies a financial transaction there is no fixed expected value to assert against, and a plausible-looking wrong answer is indistinguishable from a correct one at a glance. That is the central testing problem in AI-backed systems, and conventional assertions don't reach it.

The approach here: maintain a parallel implementation of the same financial logic in a separate system — the Excel workbook, built independently of the application — and treat it as the oracle. The application's balance calculations are diffed against it. Divergence is a defect in one of the two, and the process forces you to determine which.

Today the oracle validates the calculation engine: running, current, available and closing balances, and the carry-forward rule. The AI reconciliation it was designed to check is being re-planned, and its validation will be designed alongside it.

### What the method actually caught

**The carry-forward rule.** The running-balance logic depends on how a register carries a balance forward. The rule was resolved empirically, by reading the oracle's formulas rather than by asking anyone: it is *status-blind* — the last amount-bearing, non-void row, regardless of cleared or pending status. That finding contradicted both my own verbal description of the rule and the AI's initial analysis of it. Two independent accounts of the requirement were wrong; the oracle was right.

**A latent defect in the oracle itself.** Differential validation cuts both ways. The process surfaced a long-standing bug in the Excel model — a `LOOKUP(100000, ...)` that silently mis-resolved above its literal ceiling, corrected to `LOOKUP(9.99E+307, ...)`. The ground truth had been quietly wrong for years, and the harness is what exposed it.

The second case is the more useful one. A validation strategy that can only ever indict the system under test isn't validation — it's confirmation. This one indicted the oracle.

## Current features

- Six-state transaction lifecycle (recorded, scheduled, in-flight, pending, cleared, void)
- Computed running balance, current balance, and available balance — distinct concepts, separately computed
- Month-by-month carry-forward with a four-state lifecycle (open → ready_to_close → soft_closed → hard_closed)
- AI-assisted reconciliation (prototype, being re-planned): surfaces gaps between register and bank state, suggests matches, lets the user decide
- Append-only audit log: every void and status transition, edits made while a closed month is unlocked, and month close/unlock events
- Multi-account ready (single-account in active use)

## Architecture highlights

- **Ledger-first model.** "Current balance" (everything non-void) and "Available balance" (cleared only) are distinct, separately computed values. The system never tries to mimic the bank's opaque "available balance" calculation, which sidesteps an entire class of timing-noise bugs.
- **Deterministic state transitions.** Status changes are driven by explicit user action or by data (a `scheduled_date` column drives scheduled/in-flight derivation). No regex parsing of free-text notes; no inferred state.
- **AI as suggester, not decider.** The reconciliation pipeline produces structured JSON suggestions; the user accepts or rejects each one. AI never writes to the database directly.
- **Differential validation as a standing process.** Not a one-time comparison: the balance calculations are reconciled against the Excel oracle as the application evolves, with divergences investigated in both directions.

For full architectural detail, state machines, and design decisions, see [SPEC.md](./SPEC.md).

## Testing

```bash
npm run test       # Vitest unit tests
npm run test:ui    # Vitest with UI
npm run test:e2e   # Playwright end-to-end suite
```

**Unit suite: 882 tests across 27 files as of December 30, 2026, CI green.** The `balance.ts` financial math layer (running balance, current/available/closing balance derivation, in-flight detection, half-cent currency comparison) is covered by the balance and golden-master suites, established in Phase 1 and extended since. Further files cover month rollover (carry-forward), month status and close decisions, saving and save errors, locked and out-of-date months, entries still open from earlier months, the register grid (row order, cut and paste, sorting, filtering, and display rules), audit logging, the core-guard CI check, and the agent Supabase stack config.

**End-to-end: 9 of 12 journeys implemented (CUJ-01–09), CI green.** Playwright runs against the production build in CI, on a local Supabase stack with a freshly seeded user per test, held to a zero-flake bar (3 runs, no retries). Waves 1 and 2 are complete, and Wave 3 has one journey left: CUJ-10 (first-ever register setup). In Wave 4, CUJ-12 (Yearly Summary) has not started, and CUJ-11 (AI reconciliation) is on hold while that feature is re-planned.

**[`docs/e2e/TEST_PLAN.md`](./docs/e2e/TEST_PLAN.md)** defines the E2E strategy: 12 critical user journeys across four implementation waves, traceability to SPEC sections, P0–P2 priority tiering, an explicit oracle definition per journey, and a written definition of done.

**Differential validation** against the Excel reference workbook is an ongoing, manual process (the workbook holds real financial data and stays outside the repo). What it establishes is captured as sanitized golden-master fixtures, which run in CI with the unit suite. See [The validation problem](#the-validation-problem) above.

## Known deviations

Documented rather than discovered — this section exists on purpose.

- **SPEC §19:** the Anthropic API key currently runs browser-side via `dangerouslyAllowBrowser: true` rather than being proxied through a Supabase Edge Function. A known, accepted deviation for the current single-user local deployment, tracked for remediation. Not suitable for a multi-user or hosted deployment as written.

## Planned

- Supabase Edge Function migration for the Anthropic API call (see Known deviations)
- Remaining Playwright journeys per `TEST_PLAN.md`: CUJ-10 (Wave 3) and CUJ-12 (Wave 4); CUJ-11 waits for the re-planned reconciliation
- Bank sync via Plaid (Phase 3)
- CSV export / import (Phase 4)
- Statement-level reconciliation against bank monthly statements (Phase 4)
- Account Settings UI for managing routing/account numbers (Phase 4)

## Tech stack

React 18 · TypeScript · Vite · Tailwind CSS · Supabase (Postgres, Auth, Row-Level Security) · Anthropic Claude API · Vitest · Playwright · GitHub Actions

## Getting started

This project requires your own Supabase project and Anthropic API key. It is not currently set up for easy onboarding by others.

```bash
# Prerequisites: Node 22 (22.13 or later), npm, Supabase CLI
git clone <repo-url>
cd <project>
npm install
```

Create a file named `.env.local` in the project root. Git ignores it. Replace the placeholders with your own values:

```ini
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your-anon-key>
# Used only by the AI reconciliation prototype, and it runs browser-side (see Known deviations)
VITE_ANTHROPIC_API_KEY=<your-anthropic-api-key>
```

Then set up the database and start the app:

```bash
# Set up database
supabase link --project-ref <your-project-ref>
supabase db push

# Run dev server
npm run dev
```

## Project structure

```
src/
  components/        UI components (register, accounts, reconciliation panels)
  hooks/             React hooks for data access (useTransactions, etc.)
  lib/               Pure logic — balance computation, AI reconciliation pipeline
    balance.ts       Core financial math (unit-tested)
    reconciliation/  System prompt, context builder, API caller, JSON parser
  types/             TypeScript type definitions
supabase/
  migrations/        Database schema migrations
docs/e2e/
  TEST_PLAN.md       E2E strategy: CUJs, waves, oracles, definition of done
SPEC.md              Detailed system specification (continuously maintained)
README.md            This file
```

## What this project demonstrates

A reviewer's index: each claim links to the evidence in this repo. The project is built as AI-augmented QA engineering: I own the oracles and the final review, AI writes the code and the newer test specs within written rules ([`CLAUDE.md`](./CLAUDE.md)), and CI enforces the standard.

- **Test strategy with an explicit oracle.** Twelve critical user journeys, each with a written oracle ([TEST_PLAN](./docs/e2e/TEST_PLAN.md) §4), and anything provable at a lower layer pushed down to Vitest (§1). Nine of the twelve (CUJ-01–09) are implemented in [`e2e/`](./e2e/); CUJ-10 is the last one in Wave 3.
- **A zero-flake bar checked on every PR.** The `Flake check` workflow runs the suite three times with no retries and one worker ([`flake-check.yml`](./.github/workflows/flake-check.yml)); a PR that changes only `.md` files skips it. `npm run test:e2e:flake` runs the same bar on a PC. A test that passes only on retry counts as a failure ([`CLAUDE.md`](./CLAUDE.md), "E2E tests").
- **Isolated, deterministic tests.** Every test seeds its own user, and the browser clock is pinned with `setFixedTime` to remove a month-boundary race ([`e2e/fixtures/seed.ts`](./e2e/fixtures/seed.ts)). The division of labor is written down: I write the oracles and review every spec. I hand-wrote the original specs for CUJ-01–06, and since December 2026 agents write the new ones, tracing each assertion to an oracle line ([`CLAUDE.md`](./CLAUDE.md), "Who builds, who checks").
- **An independent correctness standard for AI-assisted work.** A golden-master suite ([`src/lib/golden.test.ts`](./src/lib/golden.test.ts), [fixture schema](./docs/golden-master/FIXTURE_SCHEMA.md)) plus the differential validation described in [The validation problem](#the-validation-problem).
- **Writing the specs surfaced real defects.** The app wrote no audit-log rows for voids, status changes or edits, though the SPEC requires them ([#12](https://github.com/axerazo/dcr/issues/12), [#13](https://github.com/axerazo/dcr/issues/13), recorded in TEST_PLAN §6; since fixed). A status menu was covered by later rows' icons ([#17](https://github.com/axerazo/dcr/issues/17), fixed together with its spec change in [#22](https://github.com/axerazo/dcr/pull/22)). Login labels weren't associated with their inputs, so `getByLabel` couldn't reach them ([`120ff1b`](https://github.com/axerazo/dcr/commit/120ff1b)).
- **CI that tests what ships.** A `verify` job gates an `e2e` job; CI runs E2E against the production build ([#24](https://github.com/axerazo/dcr/pull/24)), and the Supabase CLI is pinned ([`ci.yml`](./.github/workflows/ci.yml)).
- **AI-augmented, human-owned workflow.** Separate builder and checker agents (the session that writes a change never checks it), human-written test oracles, draft-PR hand-offs, and an automatic Claude review on every PR ([`CLAUDE.md`](./CLAUDE.md), [workflow](./.github/workflows/claude-code-review.yml), [review-bot runbook](./docs/cheat-sheets/claude-review-bot-cheatsheet.md)). `main` requires a PR and green CI.

## Approach

Built with Claude as an implementation partner, under a deliberate division of labor rather than an open-ended one.

Design and architectural decisions happen in conversation. Claude Code handles implementation and infrastructure scaffolding. **The end-to-end oracles are human-authored:** I write what each journey must prove, in TEST_PLAN §4. I hand-wrote the original CUJ-01–06 specs; since December 2026 agents write the new ones from those oracles, a separate agent checks them, and I review and merge every PR. `SPEC.md` is the synchronization point between design sessions and implementation sessions, and a living record of architectural decisions and their rationale.

The differential validation described above exists precisely because AI-assisted output needs an independent correctness standard. The methodology is part of the project, not incidental to it.

## License

MIT — see [LICENSE](LICENSE).
