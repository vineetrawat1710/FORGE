import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Cookie, Plus, Trash2, X } from 'lucide-react'
import { api } from '../../api'
import type { StoredCookie } from '../../types/api'
import { confirmDialog } from './ConfirmDialog'

export const OPEN_COOKIES_EVENT = 'forge-open-cookies'
/** Open the Cookies window from anywhere (response tab, settings). */
export const openCookies = (domain?: string) => window.dispatchEvent(new CustomEvent(OPEN_COOKIES_EVENT, { detail: { domain } }))

const NAME_OK = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const DOMAIN_OK = /^(?!-)[A-Za-z0-9.-]{1,253}$/
const blank = (domain = ''): StoredCookie => ({ name: '', value: '', domain, path: '/', host_only: true, secure: false, http_only: false, expires: null })
const sameCookie = (a: StoredCookie, b: StoredCookie) => a.name === b.name && a.domain === b.domain && a.path === b.path

function expiry(cookie: StoredCookie) {
  if (!cookie.expires) return 'Session'
  const d = new Date(cookie.expires * 1000)
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function CookieForm({ initial, isNew, onCancel, onSave }: { initial: StoredCookie; isNew: boolean; onCancel: () => void; onSave: (c: StoredCookie) => Promise<string | null> }) {
  const [c, setC] = useState(initial)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<StoredCookie>) => { setErr(''); setC(prev => ({ ...prev, ...patch })) }
  const toLocalInput = (sec: number | null) => sec ? new Date(sec * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''
  const submit = async () => {
    const domain = c.domain.trim().toLowerCase().replace(/^\./, '')
    if (!DOMAIN_OK.test(domain)) return setErr('Enter a domain like example.com.')
    if (!NAME_OK.test(c.name.trim())) return setErr('Enter a cookie name without spaces or ( ) < > @ , ; : \\ " / [ ] ? = { }.')
    if (/[;\r\n]/.test(c.value)) return setErr('The value cannot contain ; or line breaks.')
    if (c.expires && c.expires * 1000 < Date.now()) return setErr('That expiry is in the past, so the cookie would be removed straight away.')
    setBusy(true)
    const problem = await onSave({ ...c, domain, name: c.name.trim(), path: c.path.trim() || '/' })
    setBusy(false)
    if (problem) setErr(problem)
  }
  return <form className="cookie-form" onSubmit={e => { e.preventDefault(); void submit() }}>
    <div className="cookie-form-grid">
      <label>Domain<input value={c.domain} onChange={e => set({ domain: e.target.value })} placeholder="example.com" spellCheck={false} disabled={!isNew} autoFocus={isNew && !c.domain} /></label>
      <label>Name<input value={c.name} onChange={e => set({ name: e.target.value })} placeholder="session" spellCheck={false} disabled={!isNew} autoFocus={isNew && !!c.domain} /></label>
      <label className="wide">Value<input value={c.value} onChange={e => set({ value: e.target.value })} spellCheck={false} autoFocus={!isNew} /></label>
      <label>Path<input value={c.path} onChange={e => set({ path: e.target.value })} placeholder="/" spellCheck={false} disabled={!isNew} /></label>
      <label>Expires<input type="datetime-local" value={toLocalInput(c.expires)} onChange={e => set({ expires: e.target.value ? Math.floor(new Date(e.target.value).getTime() / 1000) : null })} /><small>Empty = until you delete it</small></label>
    </div>
    <div className="cookie-form-flags">
      <label><input type="checkbox" checked={!c.host_only} onChange={e => set({ host_only: !e.target.checked })} /> Include subdomains</label>
      <label><input type="checkbox" checked={c.secure} onChange={e => set({ secure: e.target.checked })} /> HTTPS only (Secure)</label>
      <label><input type="checkbox" checked={c.http_only} onChange={e => set({ http_only: e.target.checked })} /> HttpOnly</label>
    </div>
    <div className="cookie-form-actions">
      {err ? <span className="collection-settings-error" role="alert">{err}</span> : <span />}
      <div><button type="button" className="outline-button" onClick={onCancel}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Add cookie' : 'Save'}</button></div>
    </div>
  </form>
}

/** Postman-style cookie manager: the cookies your account's requests have received, by domain. */
export function CookiesModal({ initialDomain, onClose }: { initialDomain?: string; onClose: () => void }) {
  const [cookies, setCookies] = useState<StoredCookie[] | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set(initialDomain ? [initialDomain] : []))
  const [editing, setEditing] = useState<{ cookie: StoredCookie; isNew: boolean } | null>(null)

  useEffect(() => {
    api.cookies.get().then(r => setCookies(r.cookies)).catch(e => setError(e instanceof Error ? e.message : 'Could not load cookies.'))
  }, [])

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const map = new Map<string, StoredCookie[]>()
    for (const c of cookies || []) {
      if (q && !c.domain.includes(q) && !c.name.toLowerCase().includes(q)) continue
      map.set(c.domain, [...(map.get(c.domain) || []), c])
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [cookies, filter])

  const persist = async (next: StoredCookie[]): Promise<string | null> => {
    try { const r = await api.cookies.replace(next); setCookies(r.cookies); setError(''); return null }
    catch (e) { const msg = e instanceof Error ? e.message : 'Could not save cookies.'; setError(msg); return msg }
  }
  const saveOne = async (c: StoredCookie, isNew: boolean) => {
    const list = cookies || []
    if (isNew && list.some(x => sameCookie(x, c))) return `There is already a cookie "${c.name}" for ${c.domain}${c.path !== '/' ? c.path : ''}. Edit that one instead.`
    const problem = await persist(isNew ? [...list, c] : list.map(x => sameCookie(x, c) ? c : x))
    if (!problem) { setEditing(null); setOpen(prev => new Set(prev).add(c.domain)) }
    return problem
  }
  const removeOne = (c: StoredCookie) => void persist((cookies || []).filter(x => !sameCookie(x, c)))
  const removeDomain = async (domain: string, n: number) => {
    if (await confirmDialog({ title: `Delete cookies for ${domain}?`, message: `${n} cookie${n === 1 ? '' : 's'} will be removed. Requests to ${domain} will no longer send them.`, confirmLabel: 'Delete', danger: true }))
      void persist((cookies || []).filter(x => x.domain !== domain))
  }
  const clearAll = async () => {
    if (await confirmDialog({ title: 'Clear all cookies?', message: `All ${cookies?.length || 0} cookies in your jar will be removed.`, confirmLabel: 'Clear all', danger: true })) void persist([])
  }
  // Escape works wherever focus is (it falls back to <body> after a form closes)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.confirm-dialog, [data-confirm-dialog]')) return
      e.stopPropagation()
      if (editing) setEditing(null); else onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editing, onClose])

  const toggle = (domain: string) => setOpen(prev => { const next = new Set(prev); if (next.has(domain)) next.delete(domain); else next.add(domain); return next })

  return <div className="modal-backdrop code-modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !editing) onClose() }}>
    <div className="code-modal cookies-modal" role="dialog" aria-modal="true" aria-label="Cookies">
      <header>
        <div><strong>Cookies</strong><span>Saved from responses and sent back on matching requests, like a browser</span></div>
        <button className="icon-button" aria-label="Close" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="cookies-toolbar">
        <input className="cookies-search" placeholder="Filter by domain or name" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Filter cookies" />
        <button className="outline-button" onClick={() => setEditing({ cookie: blank(), isNew: true })}><Plus size={14} /> Add cookie</button>
        {!!cookies?.length && <button className="outline-button danger-text" onClick={() => void clearAll()}>Clear all</button>}
      </div>
      {error && <div className="collection-settings-error cookies-error" role="alert">{error}</div>}
      <div className="cookies-body">
        {editing && editing.isNew && <CookieForm initial={editing.cookie} isNew onCancel={() => setEditing(null)} onSave={c => saveOne(c, true)} />}
        {cookies === null && !error ? <div className="cookies-empty">Loading…</div>
          : !cookies?.length && !editing ? <div className="cookies-empty">
            <Cookie size={28} />
            <strong>No cookies yet</strong>
            <span>When a server sends <code>Set-Cookie</code> (a login, for example), the cookie is kept here and sent with your next requests to that site. You can also add one by hand.</span>
          </div>
          : !groups.length && cookies?.length ? <div className="cookies-empty"><span>No cookies match “{filter}”.</span></div>
          : groups.map(([domain, list]) => {
            const isOpen = open.has(domain) || !!filter.trim()
            return <section key={domain} className={`cookie-domain ${isOpen ? 'open' : ''}`}>
              <div className="cookie-domain-head">
                <button type="button" className="cookie-domain-toggle" aria-expanded={isOpen} onClick={() => toggle(domain)}>
                  <ChevronRight size={14} /><strong>{domain}</strong><small>{list.length} cookie{list.length === 1 ? '' : 's'}</small>
                </button>
                <button type="button" className="icon-button" aria-label={`Add a cookie for ${domain}`} title="Add a cookie" onClick={() => setEditing({ cookie: blank(domain), isNew: true })}><Plus size={14} /></button>
                <button type="button" className="icon-button" aria-label={`Delete all cookies for ${domain}`} title="Delete all" onClick={() => void removeDomain(domain, list.length)}><Trash2 size={14} /></button>
              </div>
              {isOpen && <div className="cookie-list">
                {list.map(c => editing && !editing.isNew && sameCookie(editing.cookie, c)
                  ? <CookieForm key={c.name + c.path} initial={c} isNew={false} onCancel={() => setEditing(null)} onSave={next => saveOne(next, false)} />
                  : <div key={c.name + c.path} className="cookie-row">
                    <button type="button" className="cookie-main" onClick={() => setEditing({ cookie: c, isNew: false })} title="Edit">
                      <span className="cookie-name">{c.name}</span>
                      <span className="cookie-value">{c.value || <em>empty</em>}</span>
                      <span className="cookie-meta">
                        {c.path !== '/' && <span>{c.path}</span>}
                        <span>{expiry(c)}</span>
                        {!c.host_only && <span className="cookie-flag">subdomains</span>}
                        {c.secure && <span className="cookie-flag">Secure</span>}
                        {c.http_only && <span className="cookie-flag">HttpOnly</span>}
                      </span>
                    </button>
                    <button type="button" className="icon-button" aria-label={`Delete ${c.name}`} onClick={() => removeOne(c)}><Trash2 size={14} /></button>
                  </div>)}
              </div>}
            </section>
          })}
      </div>
    </div>
  </div>
}

/** Mount once: opens the Cookies window when openCookies() is called. */
export function CookiesHost() {
  const [state, setState] = useState<{ domain?: string } | null>(null)
  useEffect(() => {
    const onOpen = (e: Event) => setState({ domain: (e as CustomEvent<{ domain?: string }>).detail?.domain })
    window.addEventListener(OPEN_COOKIES_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_COOKIES_EVENT, onOpen)
  }, [])
  return state ? <CookiesModal initialDomain={state.domain} onClose={() => setState(null)} /> : null
}
