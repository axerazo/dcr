// auditActions — keeps the database's audit_log_action_check in step with the
// AuditAction type (#120).
//
// If a new AuditAction is added without a migration that allows it, the
// database rejects those audit rows and writeAuditEntry only logs the error,
// so the gap is silent. This test fails instead.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AuditAction } from '../types'

// A Record over AuditAction: adding a value to the type without adding it
// here is a compile error, so this list can't fall behind the type.
const ALL_ACTIONS: Record<AuditAction, true> = {
  unlocked: true,
  edited: true,
  voided: true,
  're-locked': true,
  status_changed: true,
  ai_suggestion_accepted: true,
  ai_suggestion_ignored: true,
  reconciliation_session_started: true,
  reconciliation_session_completed: true,
  deleted: true,
  opening_balance_updated: true,
  opening_balance_mismatch_kept: true,
  month_soft_closed: true,
  month_hard_closed: true,
  month_reopened: true,
}

// Values the hosted constraint allowed before #120. They stay allowed so no
// existing hosted row fails the check.
const KEPT_FROM_HOSTED = ['created', 'updated', 'month_unlocked', 'mismatch_resolved']

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations')

/**
 * The values allowed by audit_log_action_check after all migrations run in
 * order. Fails if the last migration to touch the constraint drops it
 * without adding it back.
 */
function allowedActionsFromMigrations(dir = MIGRATIONS_DIR): Set<string> {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  let latest: string | null = null
  let droppedLast = false
  for (const f of files) {
    const sql = readFileSync(join(dir, f), 'utf8').replace(/--.*$/gm, '')
    const ops = sql.matchAll(/(DROP|ADD)\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?audit_log_action_check/gi)
    for (const op of ops) {
      if (op[1].toUpperCase() === 'ADD') {
        latest = sql.slice(op.index)
        droppedLast = false
      } else {
        droppedLast = true
      }
    }
  }
  if (droppedLast) throw new Error('The last migration drops audit_log_action_check without adding it back')
  if (!latest) throw new Error('No migration sets audit_log_action_check')
  const inList = latest.match(/action\s+IN\s*\(([\s\S]*?)\)\s*\)/i)
  if (!inList) throw new Error('Could not find the action IN (...) list')
  return new Set([...inList[1].matchAll(/'([^']+)'/g)].map((m) => m[1]))
}

describe('audit_log_action_check', () => {
  const allowed = allowedActionsFromMigrations()

  it.each(Object.keys(ALL_ACTIONS))('allows the AuditAction "%s"', (action) => {
    expect(allowed.has(action)).toBe(true)
  })

  it.each(KEPT_FROM_HOSTED)('still allows "%s", kept from the hosted list', (action) => {
    expect(allowed.has(action)).toBe(true)
  })
})
