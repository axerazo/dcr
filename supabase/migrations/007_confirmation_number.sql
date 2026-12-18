-- Confirmation number column (#63).
-- Payment confirmation numbers get their own field instead of living in notes.
-- Independent of scheduled_date: a row can have one without a schedule, it is
-- kept through every status change, and refunds can carry one too.
-- Free text (confirmation numbers can hold letters and dashes). Existing
-- numbers in notes are left as they are; the user moves them by hand.

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS confirmation_number TEXT DEFAULT NULL;
