// Unit tests for the agent stack config transform (scripts/agent-stack-config.mjs).
// These read the real supabase/config.toml, so a new port added there without
// an agent mapping fails here before it can collide with the dev stack.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  AGENT_APP_PORT,
  AGENT_PROJECT_ID,
  DEV_APP_PORT,
  DEV_PROJECT_ID,
  PORT_MAP,
  boundPorts,
  projectIdOf,
  toAgentConfig,
} from './agent-stack-config.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const devToml = readFileSync(path.join(here, '..', 'supabase', 'config.toml'), 'utf8')
const agentToml = toAgentConfig(devToml)

describe('toAgentConfig on the real supabase/config.toml', () => {
  it('renames the project so Docker containers, volumes and network are separate', () => {
    expect(projectIdOf(devToml)).toBe(DEV_PROJECT_ID)
    expect(projectIdOf(agentToml)).toBe(AGENT_PROJECT_ID)
  })

  it('binds the same number of ports, none shared with the dev stack', () => {
    const dev = boundPorts(devToml)
    const agent = boundPorts(agentToml)
    expect(dev.length).toBeGreaterThan(0)
    expect(agent).toHaveLength(dev.length)
    expect(agent.filter((p) => dev.includes(p))).toEqual([])
  })

  it('keeps the agent API and DB on the documented ports', () => {
    expect(agentToml).toMatch(/^\[api\][^[]*?\nport = 55321$/m)
    expect(agentToml).toMatch(/^\[db\][^[]*?\nport = 55322$/m)
  })

  it('changes nothing but project_id and port lines', () => {
    const d = devToml.split(/\r?\n/)
    const a = agentToml.split(/\r?\n/)
    expect(a).toHaveLength(d.length)
    const changed = d
      .map((line, i) => [line, a[i]])
      .filter(([x, y]) => x !== y)
      .map(([x]) => x.trim().split(/\s*=/)[0])
    expect(new Set(changed)).toEqual(
      new Set(['project_id', 'port', 'shadow_port', 'inspector_port']),
    )
  })
})

describe('toAgentConfig guards', () => {
  it('throws on a port with no agent mapping', () => {
    expect(() => toAgentConfig('project_id = "dcr"\n[x]\nport = 59999\n')).toThrow(/no agent mapping/)
  })

  it('throws when the input is not the dev config', () => {
    expect(() => toAgentConfig('project_id = "other"\n')).toThrow(/expected project_id "dcr"/)
    expect(() => toAgentConfig('[api]\nport = 54321\n')).toThrow(/no project_id/)
  })

  it('ignores commented-out ports', () => {
    expect(toAgentConfig('project_id = "dcr"\n# smtp_port = 12345\n')).toContain('# smtp_port = 12345')
  })

  it('maps into a range disjoint from every dev port', () => {
    const devs = Object.keys(PORT_MAP).map(Number)
    for (const agent of Object.values(PORT_MAP)) expect(devs).not.toContain(agent)
    expect(AGENT_APP_PORT).not.toBe(DEV_APP_PORT)
  })
})
