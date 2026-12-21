// The Forge local helper (public/forge-agent.mjs) runs on the user's own computer and sends requests to
// localhost and the local network for the website. The pairing code is kept in this browser only.

export const HELPER_URL = 'http://127.0.0.1:47823'
const CODE_KEY = 'forge_helper_code'
const CHANGED = 'forge:helper-changed'

export type HelperState = { running: boolean; paired: boolean; version?: string }

export const helperCode = () => localStorage.getItem(CODE_KEY) || ''

export function setHelperCode(code: string) {
  const clean = code.trim().toUpperCase()
  if (clean) localStorage.setItem(CODE_KEY, clean)
  else localStorage.removeItem(CODE_KEY)
  cached = null
  window.dispatchEvent(new Event(CHANGED))
}

export const onHelperChange = (fn: () => void) => {
  window.addEventListener(CHANGED, fn)
  return () => window.removeEventListener(CHANGED, fn)
}

let cached: { at: number; state: HelperState } | null = null

export async function checkHelper(force = false): Promise<HelperState> {
  if (!force && cached && Date.now() - cached.at < 15000) return cached.state
  let state: HelperState = { running: false, paired: false }
  try {
    const code = helperCode()
    const response = await fetch(`${HELPER_URL}/health`, { headers: code ? { 'X-Forge-Code': code } : {}, signal: AbortSignal.timeout(1500) })
    const data = await response.json() as { app?: string; paired?: boolean; version?: string }
    if (data.app === 'forge-agent') state = { running: true, paired: !!data.paired && !!code, version: data.version }
  } catch { /* not running */ }
  cached = { at: Date.now(), state }
  return state
}

/** Should this send go through the helper? Only when the browser was paired once; a cheap check otherwise. */
export async function helperReady(): Promise<boolean> {
  if (!helperCode()) return false
  return (await checkHelper()).paired
}

export type RelayJob = { id: string; method: string; url: string; headers: [string, string][]; body: string; timeout_ms: number }
export type RelayAnswer = { status?: number; reason?: string; headers?: [string, string][]; body?: string; error?: string }

export async function helperSend(job: RelayJob): Promise<RelayAnswer> {
  try {
    const response = await fetch(`${HELPER_URL}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forge-Code': helperCode() },
      body: JSON.stringify({ method: job.method, url: job.url, headers: job.headers, body: job.body, timeout_ms: job.timeout_ms }),
      signal: AbortSignal.timeout(job.timeout_ms + 5000),
    })
    const data = await response.json() as RelayAnswer
    if (response.status === 401) { cached = null; return { error: 'The pairing code no longer matches. Pair again in Settings > Local helper.' } }
    return data
  } catch {
    cached = null
    return { error: 'The Forge local helper stopped. Start it again with: node forge-agent.mjs' }
  }
}
