# Agent Supabase stack cheat sheet

Windows + Git Bash. A second local Supabase stack for agent runs, so an agent's E2E run or
baseline reset never touches the dev stack the two human lanes share.

```
 human lanes (dcr, dcr-dev)              agent worktree (no .env.local)
 ─────────────────────────               ──────────────────────────────
 Supabase project "dcr"                  Supabase project "dcr-agent"
 API 54321  DB 54322  Studio 54323       API 55321  DB 55322  Studio 55323
 app on 127.0.0.1:5173                   app on 127.0.0.1:5174
 .env.test  ← npm run env:test           .env.test  ← npm run agent:env
 reset: npm run test:e2e:clean           reset: npm run agent:reset
```

Both stacks can run at the same time. They share no container, volume, network or port.

## Commands (run in the agent worktree)

| Command | What it does |
| --- | --- |
| `npm run agent:start` | Regenerates `.supabase-agent/` from `supabase/` and starts the `dcr-agent` stack |
| `npm run agent:env` | Writes `.env.test` for the agent stack plus `E2E_APP_PORT=5174`. Refuses if `.env.local` is present (that folder is a human lane) |
| `npm run agent:reset` | **Baseline reset:** drops the agent DB and re-applies the committed migrations and `seed.sql`. Auth users, audit rows and E2E data are gone |
| `npm run agent:status` | Shows the agent stack's URLs |
| `npm run agent:stop` | Stops the agent stack and discards its data |

After `agent:env`, the usual E2E commands (`npm run test:e2e`, `test:e2e:flake`) target the
agent stack and port 5174 with no flags: `playwright.config.ts` reads `E2E_APP_PORT` from
`.env.test`.

## How the isolation is enforced

- `.supabase-agent/` (gitignored) is generated, never edited by hand. Its `config.toml` is
  `supabase/config.toml` with only `project_id` and the port numbers changed
  (`scripts/agent-stack-config.mjs`). A new port in `supabase/config.toml` with no agent
  mapping makes `agent:start` fail, and the unit test `scripts/agent-stack-config.test.mjs`
  catches it in CI.
- Every command re-checks the generated config before calling the Supabase CLI: project id
  must be `dcr-agent` and no port may match the dev config. Otherwise it refuses.
- Every CLI call passes `--workdir .supabase-agent`, so `db reset` and `stop` act on the
  `dcr-agent` containers only.
- CI never starts the agent stack.

## Resources

Two full stacks roughly double Docker's memory use. If Docker Desktop struggles, stop the
stack you aren't using (`npm run agent:stop`, or `supabase stop` for dev).
