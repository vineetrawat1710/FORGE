import { useEffect, useState, type ReactNode } from 'react'
import { Download, Keyboard, LogOut, Database, SlidersHorizontal, Send, User, Plug, Copy } from 'lucide-react'
import { checkHelper, helperCode, onHelperChange, setHelperCode, type HelperState } from '../../localHelper'
import { openCookies } from './CookiesModal'
import { api } from '../../api'
import { usePrefs } from '../../prefs'
import type { CollectionSummary } from '../../types/api'
import { ImportModal } from './ImportModal'
import { confirmDialog } from './ConfirmDialog'

type Section = 'general' | 'requests' | 'helper' | 'account' | 'data' | 'shortcuts'
const SECTIONS: { key: Section; label: string; icon: typeof User }[] = [
  { key: 'general', label: 'General', icon: SlidersHorizontal },
  { key: 'requests', label: 'Requests', icon: Send },
  { key: 'helper', label: 'Local helper', icon: Plug },
  { key: 'account', label: 'Account', icon: User },
  { key: 'data', label: 'Data', icon: Database },
  { key: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
]

function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return <div className="settings-row"><div><strong>{title}</strong>{hint && <span>{hint}</span>}</div><div className="settings-control">{children}</div></div>
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`settings-toggle ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}><i /></button>
}

const AGENT_COMMAND = 'node forge-agent.mjs'

/** Settings > Local helper: status, the three setup steps, and pairing. */
function HelperSettings() {
  const [state, setState] = useState<HelperState | null>(null)
  const [code, setCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const refresh = () => { void checkHelper(true).then(setState) }
  useEffect(() => {
    refresh()
    const stop = onHelperChange(refresh)
    const timer = window.setInterval(refresh, 4000)
    return () => { stop(); window.clearInterval(timer) }
  }, [])
  const pair = async () => {
    setHelperCode(code)
    const next = await checkHelper(true)
    setState(next)
    setMessage(next.paired ? { kind: 'ok', text: 'Paired. Requests to localhost now go through the helper.' }
      : next.running ? { kind: 'error', text: 'That code does not match. Copy it from the helper window.' }
      : { kind: 'error', text: 'The helper is not running. Start it first (step 2).' })
    if (next.paired) setCode('')
  }
  const status = !state ? 'Checking…' : state.paired ? 'Connected' : state.running ? 'Running, not paired with this browser' : 'Not running'
  const tone = state?.paired ? 'on' : state?.running ? 'warn' : 'off'
  return <>
    <h2>Local helper</h2>
    <p className="settings-intro">Forge runs in the cloud, so it cannot reach <code>localhost</code> or your local network by itself. The helper is a small program you run on your computer: requests to local addresses are sent from there, and everything else (variables, auth, scripts, tests, history) works as usual.</p>
    <div className={`helper-status ${tone}`} role="status"><i aria-hidden="true" />{status}{state?.paired && state.version ? <small>v{state.version}</small> : null}</div>
    <ol className="helper-steps">
      <li><strong>Download the helper</strong><span>One file, no install. It needs Node.js 18 or newer.</span>
        <a className="outline-button" href="/forge-agent.mjs" download="forge-agent.mjs"><Download size={14} /> forge-agent.mjs</a></li>
      <li><strong>Start it</strong><span>In a terminal, in the folder you saved it to. Leave the window open while you work.</span>
        <div className="helper-command"><code>{AGENT_COMMAND}</code><button type="button" className="outline-button" onClick={() => { void navigator.clipboard.writeText(AGENT_COMMAND); setCopied(true); window.setTimeout(() => setCopied(false), 1500) }}><Copy size={14} />{copied ? 'Copied' : 'Copy'}</button></div></li>
      <li><strong>Pair this browser</strong><span>Paste the pairing code the helper prints. You do this once per browser.</span>
        {state?.paired
          ? <div className="helper-command"><span className="helper-paired">Paired as {helperCode().slice(0, 4)}-••••-••••</span><button type="button" className="outline-button" onClick={() => { setHelperCode(''); setMessage(null) }}>Unpair</button></div>
          : <form className="helper-command" onSubmit={event => { event.preventDefault(); void pair() }}>
              <input className="settings-input" value={code} onChange={event => setCode(event.target.value)} placeholder="ABCD-EFGH-JKMN" aria-label="Pairing code" spellCheck={false} autoComplete="off" />
              <button className="outline-button" disabled={!code.trim()}>Pair</button>
            </form>}
        {message && <p className={`settings-notice ${message.kind}`}>{message.text}</p>}</li>
    </ol>
    <p className="helper-safety">The helper listens on 127.0.0.1 only, answers only this website, needs the pairing code on every call, and only sends to local addresses (localhost, 127.x, 10.x, 172.16–31.x, 192.168.x, *.local). It never touches the internet for Forge.</p>
  </>
}

function download(name: string, data: unknown) {
  const blob = new Blob([typeof data === 'string' ? data : JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function SettingsPanel({ collections, onRefresh, onLogout, onAccountDeleted, initialSection = 'general' }: { collections: CollectionSummary[]; onRefresh: () => void; onLogout: () => void; onAccountDeleted: () => void; initialSection?: string }) {
  const [section, setSection] = useState<Section>((SECTIONS.some(x => x.key === initialSection) ? initialSection : 'general') as Section)
  useEffect(() => { if (SECTIONS.some(x => x.key === initialSection)) setSection(initialSection as Section) }, [initialSection])
  const [prefs, setPrefs] = usePrefs()
  const [me, setMe] = useState<{ email: string; username: string; created_at?: string } | null>(null)
  const [username, setUsername] = useState('')
  const [pw, setPw] = useState({ current: '', next: '', again: '' })
  const [deletePw, setDeletePw] = useState('')
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string; where: string } | null>(null)
  const [busy, setBusy] = useState('')
  const [importOpen, setImportOpen] = useState(false)

  useEffect(() => { api.auth.me().then(user => { setMe(user); setUsername(user.username) }).catch(() => {}) }, [])
  useEffect(() => { setNotice(null) }, [section])

  const run = async (where: string, action: () => Promise<string>) => {
    setBusy(where); setNotice(null)
    try { setNotice({ kind: 'ok', text: await action(), where }) }
    catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Something went wrong.', where }) }
    finally { setBusy('') }
  }
  const note = (where: string) => notice && notice.where === where ? <p className={`settings-notice ${notice.kind}`} role="status">{notice.text}</p> : null

  const pwProblem = pw.next && pw.next.length < 8 ? 'At least 8 characters.'
    : pw.next && !(/[A-Z]/.test(pw.next) && /[a-z]/.test(pw.next) && /\d/.test(pw.next) && /[^A-Za-z0-9]/.test(pw.next)) ? 'Use upper and lower case letters, a number and a symbol.'
    : pw.again && pw.again !== pw.next ? 'The two new passwords do not match.' : ''

  return <section className="settings-panel">
    <header className="settings-head"><h1>Settings</h1><p>Preferences are kept in this browser. Account changes apply everywhere.</p></header>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings sections">
        {SECTIONS.map(({ key, label, icon: Icon }) => <button key={key} className={section === key ? 'active' : ''} onClick={() => setSection(key)}><Icon size={15} />{label}</button>)}
      </nav>

      <div className="settings-body">
        {section === 'general' && <>
          <h2>General</h2>
          <Row title="Theme" hint="Also in the profile menu.">
            <div className="settings-segmented">
              {(['light', 'dark'] as const).map(theme => <button key={theme} className={prefs.theme === theme ? 'active' : ''} onClick={() => setPrefs({ theme })}>{theme === 'light' ? 'Light' : 'Dark'}</button>)}
            </div>
          </Row>
          <Row title="Save when sending" hint="Send also saves the request, so the runner and the assistant use what you sent. New requests are named after their URL path.">
            <Toggle label="Save when sending" checked={prefs.autoSaveOnSend} onChange={autoSaveOnSend => setPrefs({ autoSaveOnSend })} />
          </Row>
          <Row title="Ask before closing unsaved tabs" hint="Closing a tab with changes asks first.">
            <Toggle label="Ask before closing unsaved tabs" checked={prefs.confirmCloseUnsaved} onChange={confirmCloseUnsaved => setPrefs({ confirmCloseUnsaved })} />
          </Row>
        </>}

        {section === 'requests' && <>
          <h2>Requests</h2>
          <p className="settings-intro">Defaults for new requests. Each request can still change them in its Settings tab.</p>
          <Row title="Timeout" hint="How long to wait for a response, in seconds (1–300).">
            <input className="settings-input narrow" type="number" min={1} max={300} value={prefs.timeout} onChange={event => setPrefs({ timeout: Math.min(300, Math.max(1, Number(event.target.value) || 30)) })} />
          </Row>
          <Row title="Follow redirects" hint="Follow 3xx responses automatically.">
            <Toggle label="Follow redirects" checked={prefs.followRedirects} onChange={followRedirects => setPrefs({ followRedirects })} />
          </Row>
          <Row title="Verify SSL certificates" hint="Turn off only for test servers with self-signed certificates.">
            <Toggle label="Verify SSL certificates" checked={prefs.verifySsl} onChange={verifySsl => setPrefs({ verifySsl })} />
          </Row>
          <Row title="Cookie jar" hint="Keep cookies servers set and send them back on later requests to the same site, like a browser. Off: nothing is sent or saved.">
            <Toggle label="Cookie jar" checked={prefs.useCookieJar} onChange={useCookieJar => setPrefs({ useCookieJar })} />
            <button className="outline-button" onClick={() => openCookies()}>Manage cookies</button>
          </Row>
        </>}

        {section === 'helper' && <HelperSettings />}

        {section === 'account' && <>
          <h2>Account</h2>
          <Row title="Email" hint={me?.created_at ? `Member since ${new Date(me.created_at).toLocaleDateString()}` : undefined}><span className="settings-value">{me?.email || '…'}</span></Row>
          <form className="settings-block" onSubmit={event => { event.preventDefault(); run('username', async () => { const user = await api.auth.updateMe({ username }); setMe(m => m && { ...m, username: user.username }); return 'Username updated.' }) }}>
            <Row title="Username" hint="3–20 letters, numbers or underscores.">
              <input className="settings-input" value={username} onChange={event => setUsername(event.target.value)} maxLength={20} aria-label="Username" />
              <button className="outline-button" disabled={!me || username.trim() === me.username || busy === 'username'}>Save</button>
            </Row>
            {note('username')}
          </form>

          <form className="settings-block" onSubmit={event => {
            event.preventDefault()
            run('password', async () => { await api.auth.changePassword({ current_password: pw.current, new_password: pw.next }); setPw({ current: '', next: '', again: '' }); return 'Password changed.' })
          }}>
            <h3>Change password</h3>
            <div className="settings-fields">
              <label>Current password<input className="settings-input" type="password" autoComplete="current-password" value={pw.current} onChange={event => setPw({ ...pw, current: event.target.value })} /></label>
              <label>New password<input className="settings-input" type="password" autoComplete="new-password" value={pw.next} onChange={event => setPw({ ...pw, next: event.target.value })} /></label>
              <label>Repeat new password<input className="settings-input" type="password" autoComplete="new-password" value={pw.again} onChange={event => setPw({ ...pw, again: event.target.value })} /></label>
            </div>
            {pwProblem && <p className="settings-notice error">{pwProblem}</p>}
            <button className="outline-button" disabled={!pw.current || !pw.next || pw.next !== pw.again || !!pwProblem || busy === 'password'}>Change password</button>
            {note('password')}
          </form>

          <div className="settings-block">
            <Row title="Log out" hint="Logs you out in this browser."><button className="outline-button" onClick={onLogout}><LogOut size={14} /> Log out</button></Row>
          </div>

          <form className="settings-block settings-danger" onSubmit={async event => {
            event.preventDefault()
            const ok = await confirmDialog({ title: 'Delete your account?', message: 'Your requests, collections, environments, history and AI conversations are deleted for good. This cannot be undone.', confirmLabel: 'Delete account', danger: true })
            if (!ok) return
            run('delete', async () => { await api.auth.deleteAccount({ password: deletePw }); onAccountDeleted(); return 'Account deleted.' })
          }}>
            <h3>Delete account</h3>
            <p>Deletes your account and everything in it. Export collections you want to keep first.</p>
            <div className="settings-inline">
              <input className="settings-input" type="password" placeholder="Your password" autoComplete="current-password" value={deletePw} onChange={event => setDeletePw(event.target.value)} aria-label="Password to confirm deletion" />
              <button className="danger-button" disabled={!deletePw || busy === 'delete'}>Delete account</button>
            </div>
            {note('delete')}
          </form>
        </>}

        {section === 'data' && <>
          <h2>Data</h2>
          <Row title="Import" hint="A Postman collection, an OpenAPI document or a cURL command."><button className="outline-button" onClick={() => setImportOpen(true)}>Import…</button></Row>
          <div className="settings-block">
            <h3>Export collections</h3>
            <p>Postman v2.1 format, so you can open them in Postman or import them back here.</p>
            {collections.length ? <ul className="settings-list">
              {collections.map(col => <li key={col.id}>
                <span>{col.name}</span>
                <button className="quiet-button" disabled={busy === `export-${col.id}`} onClick={() => run(`export-${col.id}`, async () => {
                  const result = await api.exports.postman(col.id)
                  download(result?.filename || `${col.name.replace(/[^\w.-]+/g, '_')}.postman_collection.json`, result?.content ?? result)
                  return `Exported ${col.name}.`
                })}><Download size={13} /> Export</button>
              </li>)}
            </ul> : <p className="settings-empty">No collections yet.</p>}
            {notice?.where.startsWith('export-') && note(notice.where)}
          </div>
          <div className="settings-block">
            <Row title="Clear history" hint="Removes every request in History. Saved requests are not touched.">
              <button className="danger-button" disabled={busy === 'history'} onClick={async () => {
                const ok = await confirmDialog({ title: 'Clear all history?', message: 'Every entry in History is deleted. Saved requests and collections stay.', confirmLabel: 'Clear history', danger: true })
                if (ok) run('history', async () => { const r = await api.history.clear(); return `Deleted ${r?.deleted ?? 0} history entries.` })
              }}>Clear history</button>
            </Row>
            {note('history')}
          </div>
        </>}

        {section === 'shortcuts' && <>
          <h2>Keyboard shortcuts</h2>
          <ul className="settings-shortcuts">
            {[['Send the request', 'Ctrl', 'Enter'], ['Save the request', 'Ctrl', 'S'], ['Search requests', 'Ctrl', 'K'], ['Close a menu or dialog', 'Esc'], ['Import from the cURL box', 'Ctrl', 'Enter']].map(([label, ...keys]) => (
              <li key={label}><span>{label}</span><span>{keys.map(k => <kbd key={k}>{k}</kbd>)}</span></li>
            ))}
          </ul>
          <p className="settings-intro">On a Mac, use ⌘ instead of Ctrl.</p>
        </>}
      </div>
    </div>
    <ImportModal isOpen={importOpen} onClose={() => setImportOpen(false)} onSuccess={() => { setImportOpen(false); onRefresh() }} collections={collections} />
  </section>
}
