// The Forge local helper (public/forge-agent.mjs) runs on the user's own computer and sends requests to
// localhost and the local network for the website. Like Postman's desktop agent there is nothing to pair:
// the helper only answers this website, and Forge finds it by itself.

export const HELPER_URL = 'http://127.0.0.1:47823'

/** blocked: the browser refuses this site access to the user's computer (Chrome's "Local network access" set to Block). */
export type HelperState = { running: boolean; version?: string; blocked?: boolean }
export type HelperOS = 'windows' | 'mac' | 'linux'

let cached: { at: number; state: HelperState } | null = null

export async function checkHelper(force = false): Promise<HelperState> {
  // a running helper is remembered briefly; a missing one is asked again each time (a refused port answers instantly)
  if (!force && cached?.state.running && Date.now() - cached.at < 15000) return cached.state
  let state: HelperState = { running: false }
  try {
    const response = await fetch(`${HELPER_URL}/health`, { signal: AbortSignal.timeout(1500) })
    const data = await response.json() as { app?: string; version?: string }
    if (data.app === 'forge-agent') state = { running: true, version: data.version }
  } catch { /* not running */ }
  if (!state.running) state.blocked = await accessBlocked()
  cached = { at: Date.now(), state }
  return state
}

/** Chrome asks before a website may reach programs on the user's computer; after Block it never asks again. */
export async function accessBlocked(): Promise<boolean> {
  for (const name of ['local-network-access', 'loopback-network']) {
    try {
      const status = await navigator.permissions.query({ name: name as PermissionName })
      return status.state === 'denied'
    } catch { /* this browser does not know the permission */ }
  }
  return false
}

export const helperReady = async () => (await checkHelper()).running

export type RelayJob = { id: string; method: string; url: string; headers: [string, string][]; body: string; timeout_ms: number }
export type RelayAnswer = { status?: number; reason?: string; headers?: [string, string][]; body?: string; error?: string }

export async function helperSend(job: RelayJob): Promise<RelayAnswer> {
  try {
    const response = await fetch(`${HELPER_URL}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: job.method, url: job.url, headers: job.headers, body: job.body, timeout_ms: job.timeout_ms }),
      signal: AbortSignal.timeout(job.timeout_ms + 5000),
    })
    return await response.json() as RelayAnswer
  } catch {
    cached = null
    return { error: 'The Forge local helper stopped. Start it again and send once more.' }
  }
}

export function detectOS(): HelperOS {
  const platform = `${(navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || ''} ${navigator.userAgent}`.toLowerCase()
  if (platform.includes('win')) return 'windows'
  if (platform.includes('mac')) return 'mac'
  return 'linux'
}

const origin = () => window.location.origin
const KNOWN_ORIGINS = new Set(['https://forge-t5ce.onrender.com', 'http://localhost:5173', 'http://127.0.0.1:5173'])
const originFlag = () => KNOWN_ORIGINS.has(origin()) ? '' : ` --origin ${origin()}`

/** Mac / Linux: one line for Terminal. Fetches the latest helper each time, then starts it. */
export const unixCommand = () => `curl -fsSL ${origin()}/forge-agent.mjs -o ~/.forge-agent.mjs && node ~/.forge-agent.mjs${originFlag()}`

/** Windows: a double-clickable launcher that fetches the latest helper and starts it. */
export function downloadWindowsLauncher() {
  const script = [
    '@echo off',
    'title Forge local helper',
    'where node >nul 2>&1',
    'if errorlevel 1 (',
    '  echo Forge needs Node.js 18 or newer. Opening nodejs.org - install the LTS version, then run this file again.',
    '  start "" https://nodejs.org/',
    '  pause',
    '  exit /b 1',
    ')',
    'if not exist "%LOCALAPPDATA%\\Forge" mkdir "%LOCALAPPDATA%\\Forge"',
    `curl -fsSL ${origin()}/forge-agent.mjs -o "%LOCALAPPDATA%\\Forge\\forge-agent.mjs"`,
    'if errorlevel 1 if not exist "%LOCALAPPDATA%\\Forge\\forge-agent.mjs" ( echo Could not download the helper. Check your connection. & pause & exit /b 1 )',
    `node "%LOCALAPPDATA%\\Forge\\forge-agent.mjs"${originFlag()}`,
    'pause',
    '',
  ].join('\r\n')
  const url = URL.createObjectURL(new Blob([script], { type: 'application/octet-stream' }))
  Object.assign(document.createElement('a'), { href: url, download: 'forge-helper.cmd' }).click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
