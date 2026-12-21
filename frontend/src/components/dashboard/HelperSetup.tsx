import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Download } from 'lucide-react'
import { checkHelper, detectOS, downloadWindowsLauncher, unixCommand, type HelperOS, type HelperState } from '../../localHelper'

const OS_LABEL: Record<HelperOS, string> = { windows: 'Windows', mac: 'Mac', linux: 'Linux' }

/** Keeps asking whether the helper is running (every 2 s while it is not). */
export function useHelperState(): HelperState | null {
  const [state, setState] = useState<HelperState | null>(null)
  useEffect(() => {
    let alive = true
    let timer = 0
    const tick = async () => {
      const next = await checkHelper(true)
      if (!alive) return
      setState(next)
      timer = window.setTimeout(tick, next.running ? 8000 : 2000)
    }
    void tick()
    return () => { alive = false; window.clearTimeout(timer) }
  }, [])
  return state
}

/** The start-the-helper steps for this computer, with a live status line. */
export function HelperSteps({ state }: { state: HelperState | null }) {
  const [os, setOs] = useState<HelperOS>(detectOS)
  const [copied, setCopied] = useState(false)
  const [downloaded, setDownloaded] = useState(false)
  const command = unixCommand()
  return (
    <div className="helper-setup">
      <div className="helper-os" role="tablist" aria-label="Your computer">
        {(['windows', 'mac', 'linux'] as HelperOS[]).map(key => (
          <button key={key} type="button" role="tab" aria-selected={os === key} className={os === key ? 'active' : ''} onClick={() => setOs(key)}>{OS_LABEL[key]}</button>
        ))}
      </div>
      {os === 'windows' ? (
        <ol className="helper-steps">
          <li><strong>Download the helper</strong>
            <button type="button" className="outline-button" onClick={() => { downloadWindowsLauncher(); setDownloaded(true) }}>
              {downloaded ? <Check size={14} /> : <Download size={14} />} forge-helper.cmd
            </button></li>
          <li><strong>Double-click it</strong><span>It is in your Downloads folder. If Windows asks, choose Run. A small window opens: leave it open while you work.</span></li>
        </ol>
      ) : (
        <ol className="helper-steps">
          <li><strong>Copy this command</strong>
            <div className="helper-command"><code>{command}</code>
              <button type="button" className="outline-button" onClick={() => { void navigator.clipboard.writeText(command); setCopied(true); window.setTimeout(() => setCopied(false), 1500) }}>
                {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy'}
              </button></div></li>
          <li><strong>Paste it into Terminal and press Enter</strong><span>Leave the Terminal window open while you work.</span></li>
        </ol>
      )}
      <p className="helper-need">Needs Node.js 18 or newer (<a href="https://nodejs.org/" target="_blank" rel="noreferrer">nodejs.org</a>). Next time, just start it again the same way.</p>
      {state?.blocked ? (
        <div className="helper-blocked" role="alert">
          <strong>Your browser is blocking Forge from reaching your computer.</strong>
          <span>Click the icon at the left of the address bar, open <b>Site settings</b>, set <b>Local network access</b> to <b>Allow</b>, then reload this page.</span>
        </div>
      ) : (
        <div className={`helper-status ${state?.running ? 'on' : 'off'}`} role="status"><i aria-hidden="true" />{!state ? 'Looking for the helper…' : state.running ? `Connected · helper ${state.version || ''}` : 'Waiting for the helper to start…'}</div>
      )}
      {!state?.running && !state?.blocked && <p className="helper-need">If your browser asks to let this site connect to devices on your network, choose <b>Allow</b>: that is how Forge reaches the helper. Blocked it by mistake? Click the icon left of the address bar, then <b>Site settings</b> → <b>Local network access</b> → <b>Allow</b>, and reload.</p>}
    </div>
  )
}

/** Shown in the response area when a request needs the helper. Sends again by itself once the helper is up. */
export function HelperNeeded({ url, onReady }: { url?: string; onReady: () => void }) {
  const state = useHelperState()
  const fired = useRef(false)
  useEffect(() => {
    if (state?.running && !fired.current) { fired.current = true; onReady() }
  }, [state?.running, onReady])
  let host = 'localhost'
  try { if (url) host = new URL(url).host } catch { /* keep the default */ }
  return (
    <div className="empty-split helper-needed">
      <div className="es-text">
        <strong>{host} is on your computer</strong>
        <p>Forge runs in the cloud, so it cannot reach your computer by itself. Start the Forge helper and this request is sent again automatically.</p>
        <HelperSteps state={state} />
      </div>
      <div className="es-ghost helper-path" aria-hidden="true">
        <div className="es-ghost-head"><span>How it travels</span></div>
        <div className="hp-row"><b>Forge</b><span>prepares the request: variables, auth, scripts</span></div>
        <div className="hp-row"><b>Helper</b><span>a small program on your computer sends it</span></div>
        <div className="hp-row"><b>{host}</b><span>your local server answers; the response comes back here</span></div>
      </div>
    </div>
  )
}
