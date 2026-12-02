// scripts/agent-stack-config.mjs — pure helpers for the agent Supabase stack.
//
// The agent stack is a second local Supabase stack that agent runs (E2E,
// mutation baselines) use, so they never touch the dev stack the two human
// lanes share. It is derived from supabase/config.toml at every start, never
// hand-maintained, so schema, seed and auth settings can't drift from dev.
// Only two things differ: the project id (Docker containers, volumes and the
// network are named after it) and every host port.
//
// No I/O here, so scripts/agent-stack-config.test.mjs can prove the mapping.

export const DEV_PROJECT_ID = 'dcr'
export const AGENT_PROJECT_ID = 'dcr-agent'

/** Directory (repo-relative, gitignored) that holds the generated agent project. */
export const AGENT_WORKDIR = '.supabase-agent'

/** Vite port for agent E2E runs. 5173 stays the human lanes' port. */
export const DEV_APP_PORT = 5173
export const AGENT_APP_PORT = 5174

/**
 * Every host port the dev config binds, mapped to the agent stack's port.
 * Agent ports sit in 55320-55329 (dev uses 54320-54329) plus the inspector.
 * A port key in config.toml that is not listed here makes the transform
 * throw, so a new service added to config.toml can never silently share a
 * port with the dev stack.
 */
export const PORT_MAP = Object.freeze({
  54320: 55320, // [db] shadow_port
  54321: 55321, // [api] port
  54322: 55322, // [db] port
  54323: 55323, // [studio] port
  54324: 55324, // [local_smtp] port (Mailpit)
  54325: 55325, // [local_smtp] smtp_port (commented out in dev today)
  54326: 55326, // [local_smtp] pop3_port (commented out in dev today)
  54327: 55327, // [analytics] port
  54329: 55329, // [db.pooler] port
  8083: 8183, //   [edge_runtime] inspector_port
})

const PORT_LINE = /^(\s*)([a-z_]*port)(\s*=\s*)(\d+)(.*)$/
const PROJECT_ID_LINE = /^(\s*project_id\s*=\s*)"([^"]*)"(.*)$/

/**
 * Turns the dev config.toml text into the agent config.toml text.
 * Throws if the input doesn't look like the dev config, or if any active
 * port setting has no agent mapping.
 * @param {string} devToml
 * @returns {string}
 */
export function toAgentConfig(devToml) {
  let sawProjectId = false
  const lines = devToml.split(/\r?\n/).map((line, i) => {
    const id = line.match(PROJECT_ID_LINE)
    if (id) {
      if (id[2] !== DEV_PROJECT_ID) {
        throw new Error(
          `config.toml line ${i + 1}: expected project_id "${DEV_PROJECT_ID}", found "${id[2]}"`,
        )
      }
      sawProjectId = true
      return `${id[1]}"${AGENT_PROJECT_ID}"${id[3]}`
    }
    const port = line.match(PORT_LINE)
    if (port) {
      const devPort = Number(port[4])
      const agentPort = PORT_MAP[devPort]
      if (!agentPort) {
        throw new Error(
          `config.toml line ${i + 1}: ${port[2]} = ${devPort} has no agent mapping. ` +
            `Add it to PORT_MAP in scripts/agent-stack-config.mjs.`,
        )
      }
      return `${port[1]}${port[2]}${port[3]}${agentPort}${port[5]}`
    }
    return line
  })
  if (!sawProjectId) throw new Error('config.toml has no project_id line')
  return lines.join('\n')
}

/**
 * Host ports an active (uncommented) config binds. Used by the tests and by
 * the start-up preflight to prove dev and agent share none.
 * @param {string} toml
 * @returns {number[]}
 */
export function boundPorts(toml) {
  const ports = []
  for (const line of toml.split(/\r?\n/)) {
    const m = line.match(PORT_LINE)
    if (m) ports.push(Number(m[4]))
  }
  return ports
}

/** project_id of a config.toml text, or null. */
export function projectIdOf(toml) {
  for (const line of toml.split(/\r?\n/)) {
    const m = line.match(PROJECT_ID_LINE)
    if (m) return m[2]
  }
  return null
}
