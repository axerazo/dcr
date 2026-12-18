-- ============================================================
-- Migration 008: audit_log action list (#120)
--
-- The hosted database's audit_log_action_check was changed by hand at some
-- point and no longer allows 'edited', which the app writes for edits in an
-- unlocked closed month. Those inserts fail quietly (writeAuditEntry only
-- logs them), so the audit history has gaps.
--
-- This sets the constraint to one list that every database can share: every
-- AuditAction in src/types/index.ts, plus the extra values the hosted
-- constraint already allowed, so no existing row fails the new check.
-- src/lib/auditActions.test.ts checks that this list keeps covering
-- AuditAction.
-- ============================================================

ALTER TABLE public.audit_log
  DROP CONSTRAINT IF EXISTS audit_log_action_check;

ALTER TABLE public.audit_log
  ADD CONSTRAINT audit_log_action_check CHECK (
    action IN (
      -- AuditAction values the app writes
      'unlocked',
      'edited',
      'voided',
      're-locked',
      'status_changed',
      'ai_suggestion_accepted',
      'ai_suggestion_ignored',
      'reconciliation_session_started',
      'reconciliation_session_completed',
      'deleted',
      'opening_balance_updated',
      'opening_balance_mismatch_kept',
      'month_soft_closed',
      'month_hard_closed',
      'month_reopened',
      -- Allowed by the hosted constraint before #120; kept so existing rows stay valid
      'created',
      'updated',
      'month_unlocked',
      'mismatch_resolved'
    )
  );
