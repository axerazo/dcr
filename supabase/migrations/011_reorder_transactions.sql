-- ============================================================
-- Migration 011: reorder_transactions (#128)
--
-- Cut and paste moves a row within its date by changing row_order on every
-- row between the old and new place (SPEC §11). Saved one by one, a failure
-- halfway would leave an order nobody chose. This function saves them all in
-- one statement: all of them, or none.
--
-- p_changes is a list of {id, from, to}. `from` is the row_order the browser
-- last loaded. If any row no longer has it (moved, or its date changed, in
-- another tab), or isn't in this register, nothing is saved.
--
-- It runs as the signed-in user (SECURITY INVOKER), so row-level security
-- decides which rows it can see, as for any other save.
--
-- Adds one function. No table, column or stored row changes.
-- ============================================================

CREATE FUNCTION public.reorder_transactions(p_register_id UUID, p_changes JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  changed INTEGER;
BEGIN
  -- One reorder at a time per register; a locked month is read-only (SPEC §12)
  PERFORM 1 FROM public.registers
  WHERE id = p_register_id AND NOT is_locked
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This month is locked or no longer available.';
  END IF;

  UPDATE public.transactions AS t
  SET row_order = c."to"
  FROM jsonb_to_recordset(p_changes) AS c(id UUID, "from" INTEGER, "to" INTEGER)
  WHERE t.id = c.id
    AND t.register_id = p_register_id
    AND t.row_order = c."from";
  GET DIAGNOSTICS changed = ROW_COUNT;

  -- An exception undoes the update above
  IF changed <> jsonb_array_length(p_changes) THEN
    RAISE EXCEPTION 'These rows changed since they were loaded. Try again.';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reorder_transactions(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reorder_transactions(UUID, JSONB) TO authenticated;
