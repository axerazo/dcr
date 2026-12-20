-- ============================================================
-- Migration 010: renumber transactions.row_order by date (#126)
--
-- The register now lists a month's rows by date, then by row_order within a
-- date (SPEC §11, ADR 0001). Until now it listed them by date, then
-- created_at, and row_order was only written, never read for display.
--
-- So that nothing looks different on the day this ships, every register's
-- rows are renumbered once, 1..n, in today's display order: date, then
-- created_at (id breaks an exact created_at tie, which rows inserted in one
-- statement can share). After this, row_order within each register has no
-- gaps and no duplicates.
--
-- Data only: no column, index or constraint changes. Only rows whose
-- row_order actually changes are updated, so the updated_at trigger touches
-- only those rows. Void rows are renumbered like any other row (they stay
-- on screen). No balance is stored, so no balance changes (Hard rule:
-- balance is always computed).
--
-- Safe to run again: a second run finds every row already numbered and
-- updates nothing.
-- ============================================================

UPDATE public.transactions AS t
SET row_order = ranked.new_order
FROM (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY register_id
      ORDER BY date ASC, created_at ASC, id ASC
    )::INTEGER AS new_order
  FROM public.transactions
) AS ranked
WHERE t.id = ranked.id
  AND t.row_order IS DISTINCT FROM ranked.new_order;
