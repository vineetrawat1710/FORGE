import { useEffect, useState } from 'react'

/** Settings kept in this browser (Settings page). */
export type Prefs = {
  theme: 'light' | 'dark'
  autoSaveOnSend: boolean
  timeout: number          // seconds, for new requests
  followRedirects: boolean // for new requests
  verifySsl: boolean       // for new requests
  confirmCloseUnsaved: boolean
  useCookieJar: boolean    // send stored cookies and save Set-Cookie
}

export const DEFAULT_PREFS: Prefs = { theme: 'light', autoSaveOnSend: true, timeout: 30, followRedirects: true, verifySsl: true, confirmCloseUnsaved: true, useCookieJar: true }
const KEY = 'forge_prefs'
const EVENT = 'forge-prefs'

export function getPrefs(): Prefs {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(KEY) || '{}') } } catch { return { ...DEFAULT_PREFS } }
}

export function setPrefs(patch: Partial<Prefs>) {
  const next = { ...getPrefs(), ...patch }
  localStorage.setItem(KEY, JSON.stringify(next))
  window.dispatchEvent(new Event(EVENT))
  return next
}

export function usePrefs(): [Prefs, (patch: Partial<Prefs>) => void] {
  const [prefs, set] = useState(getPrefs)
  useEffect(() => {
    const sync = () => set(getPrefs())
    window.addEventListener(EVENT, sync)
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener(EVENT, sync); window.removeEventListener('storage', sync) }
  }, [])
  return [prefs, setPrefs]
}
