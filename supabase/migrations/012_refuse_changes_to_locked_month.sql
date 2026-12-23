-- ============================================================
-- Migration 012: a locked month refuses changes (#155)
--
-- SPEC §12: a locked month is read-only. Until now only the app enforced that
-- (and migration 011, for moved rows), so a window that still showed a closed
-- month as open could change it. Two triggers now refuse, for a month with
-- is_locked = true:
--   transactions  any insert, update or delete
--   registers     a new opening_balance or is_manual_opening, with one
--                 exception (below), and a closed month going back to open or
--                 ready_to_close while it stays locked
--
-- Still allowed: closing, unlocking, reopening and re-locking, and
-- soft_closed -> hard_closed. They change none of the columns above, or they
-- change is_locked itself.
--
-- The exception is the re-lock carry-forward (SPEC §11), which updates the
-- opening of archived months. It is recognised by its amount: a locked month's
-- opening may become the closing balance of the closed month right before it,
-- and nothing else. So the app needs no new call for it. That amount is worked
-- out here (SPEC §9 Formula E) only to compare it, and is never stored. If
-- Formula E ever changes in src/lib/balance.ts, change it here too.
--
-- The triggers act only where row-level security does: on the app's signed-in
-- users. Migrations, the SQL editor and the service role aren't held back.
--
-- Adds two functions and two triggers. No table, column or stored row changes.
--
-- To undo:
--   DROP TRIGGER transactions_refuse_locked_month ON public.transactions;
--   DROP TRIGGER registers_refuse_locked_month ON public.registers;
--   DROP FUNCTION public.refuse_locked_month_entry();
--   DROP FUNCTION public.refuse_locked_month_register();
-- ============================================================

CREATE FUNCTION public.refuse_locked_month_entry()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  month RECORD;
BEGIN
  IF row_security_active(TG_RELID) THEN
    -- Both months, in case an update moves the entry to another one. FOR SHARE
    -- waits for a close or re-lock that is being saved right now, then sees its
    -- result. That is why is_locked is read here, not filtered on.
    FOR month IN
      SELECT r.is_locked, make_date(r.year, r.month, 1) AS first_day FROM public.registers AS r
      WHERE r.id IN (OLD.register_id, NEW.register_id)
      ORDER BY r.id
      FOR SHARE
    LOOP
      IF month.is_locked THEN
        RAISE EXCEPTION '% is closed, so it can''t be changed. Reopen or unlock it first.',
          to_char(month.first_day, 'FMMonth YYYY');
      END IF;
    END LOOP;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER transactions_refuse_locked_month
  BEFORE INSERT OR UPDATE OR DELETE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.refuse_locked_month_entry();

CREATE FUNCTION public.refuse_locked_month_register()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  carried NUMERIC;
  this_month TEXT := to_char(make_date(OLD.year, OLD.month, 1), 'FMMonth YYYY');
BEGIN
  IF NOT row_security_active(TG_RELID) THEN
    RETURN NEW;
  END IF;

  IF (NEW.opening_balance, NEW.is_manual_opening) IS DISTINCT FROM (OLD.opening_balance, OLD.is_manual_opening) THEN
    -- The closing balance of the month right before, if that month is locked or closed too
    SELECT prev.opening_balance + COALESCE(SUM(COALESCE(t.credit, 0) - COALESCE(t.debit, 0)), 0)
    INTO carried
    FROM public.registers AS prev
    LEFT JOIN public.transactions AS t ON t.register_id = prev.id AND t.status <> 'void'
    WHERE prev.account_id = OLD.account_id
      AND prev.year * 12 + prev.month = OLD.year * 12 + OLD.month - 1
      AND (prev.is_locked OR prev.month_status IN ('soft_closed', 'hard_closed'))
    GROUP BY prev.id;

    -- An opening entered by hand is never carried over (SPEC §11)
    IF OLD.is_manual_opening OR NEW.is_manual_opening OR NEW.opening_balance IS DISTINCT FROM carried THEN
      RAISE EXCEPTION '% is closed, so it can''t be changed. Reopen or unlock it first.', this_month;
    END IF;
  END IF;

  IF NEW.is_locked
    AND OLD.month_status IN ('soft_closed', 'hard_closed')
    AND NEW.month_status NOT IN ('soft_closed', 'hard_closed')
  THEN
    RAISE EXCEPTION '% is closed, so it can''t be changed. Reopen or unlock it first.', this_month;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER registers_refuse_locked_month
  BEFORE UPDATE ON public.registers
  FOR EACH ROW
  WHEN (OLD.is_locked)
  EXECUTE FUNCTION public.refuse_locked_month_register();
