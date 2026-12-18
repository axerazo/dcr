-- ============================================================
-- Migration 009: drop unused registers columns (#120)
--
-- The hosted database has three registers columns that were added by hand
-- and never by a migration: mismatch_acknowledged_at,
-- mismatch_acknowledged_value and mismatch_acknowledged_closing.
-- No code in this repo has ever read or written them (searched the working
-- tree and the full git history on 2026-12-18).
--
-- Checked on hosted before this migration (2026-12-18, run by Alex):
--   - every row held NULL in all three columns
--   - no function, view or policy refers to them
--
-- IF EXISTS: the columns exist only on hosted; local and CI databases never
-- had them. No CASCADE: if anything did depend on a column, Postgres refuses
-- the drop instead of removing the dependent object.
-- ============================================================

ALTER TABLE public.registers
  DROP COLUMN IF EXISTS mismatch_acknowledged_at,
  DROP COLUMN IF EXISTS mismatch_acknowledged_value,
  DROP COLUMN IF EXISTS mismatch_acknowledged_closing;
