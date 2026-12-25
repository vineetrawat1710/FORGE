import { useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import { Check, Copy, Pencil } from 'lucide-react'
import type { CollectionDocs, DocsAuth, DocsRequest } from '../../types/api'
import { render, type Built, type Lang } from './CodeSnippetModal'

/** One page of documentation for a collection: navigation on the left, the endpoints in sidebar order. */

const LANGS: [Lang, string][] = [['curl', 'cURL'], ['fetch', 'JavaScript'], ['python', 'Python']]

const AUTH_LABEL: Record<string, string> = {
  bearer: 'Bearer token', basic: 'Basic auth', api_key: 'API key', apikey: 'API key', oauth2: 'OAuth 2.0', digest: 'Digest auth',
  awsv4: 'AWS Signature', hawk: 'Hawk', ntlm: 'NTLM', inherit: 'Inherits the collection’s auth',
}

function authText(auth: DocsAuth): string {
  if (!auth) return 'No auth'
  if (auth.type === 'api_key' || auth.type === 'apikey') return `API key${auth.name ? ` in the ${auth.in === 'query' ? 'query parameter' : 'header'} ${auth.name}` : ''}`
  return AUTH_LABEL[auth.type] || auth.type
}

function effectiveAuth(r: DocsRequest, collectionAuth: DocsAuth): DocsAuth {
  return r.auth?.type === 'inherit' ? collectionAuth : r.auth
}

function snippetFor(r: DocsRequest, collectionAuth: DocsAuth): Built {
  let url = r.url.trim()
  if (url && !url.includes('://') && !url.startsWith('{{')) url = `https://${url}`
  const q = r.query.filter(p => p.enabled && p.key)
  if (q.length) url += (url.includes('?') ? '&' : '?') + q.map(p => `${p.key}=${p.value}`).join('&')
  const headers: [string, string][] = r.headers.map(h => [h.key, h.value])
  const auth = effectiveAuth(r, collectionAuth)
  if (auth?.type === 'bearer' || auth?.type === 'oauth2') headers.push(['Authorization', 'Bearer {{token}}'])
  if (auth?.type === 'basic') headers.push(['Authorization', 'Basic {{credentials}}'])
  if ((auth?.type === 'api_key' || auth?.type === 'apikey') && auth.in !== 'query' && auth.name) headers.push([auth.name, '{{api_key}}'])
  if ((auth?.type === 'api_key' || auth?.type === 'apikey') && auth.in === 'query' && auth.name) url += (url.includes('?') ? '&' : '?') + `${auth.name}={{api_key}}`
  const body = r.body && r.method !== 'GET' ? r.body : null
  if (body && !headers.some(([k]) => k.toLowerCase() === 'content-type')) {
    const type = { json: 'application/json', form: 'application/x-www-form-urlencoded', xml: 'application/xml', text: 'text/plain', graphql: 'application/json' }[r.body_type]
    if (type) headers.push(['Content-Type', type])
  }
  return { method: r.method.toUpperCase(), url, headers, body, form: null }
}

function prettyBody(text: string | null, type: string): string | null {
  if (!text) return null
  if (type === 'json' || type === 'graphql') { try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text } }
  return text
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return <button type="button" className="docs-copy" onClick={() => void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) })}>
    {done ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
  </button>
}

export function Endpoint({ r, collectionAuth, lang, setLang, editable, onSaveDescription }: {
  r: DocsRequest; collectionAuth: DocsAuth; lang: Lang; setLang: (l: Lang) => void; editable: boolean; onSaveDescription?: (id: string, text: string) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(r.description || '')
  const [busy, setBusy] = useState(false)
  const code = useMemo(() => render(lang, snippetFor(r, collectionAuth)), [lang, r, collectionAuth])
  const body = prettyBody(r.body, r.body_type)
  const auth = effectiveAuth(r, collectionAuth)
  const [example, setExample] = useState(0)
  const ex = r.examples[example]
  return (
    <section className="docs-endpoint" id={`docs-${r.id}`}>
      <header>
        <h3><b className={`method-${r.method.toLowerCase()}`}>{r.method}</b>{r.name}</h3>
        <code className="docs-url">{r.url}</code>
      </header>
      <div className="docs-endpoint-grid">
        <div className="docs-endpoint-main">
          {editing ? (
            <div className="docs-edit">
              <textarea value={text} maxLength={255} rows={3} onChange={e => setText(e.target.value)} placeholder="What it does and what it returns" autoFocus />
              <div><small>{text.length}/255</small>
                <button type="button" className="link-button" onClick={() => { setEditing(false); setText(r.description || '') }}>Cancel</button>
                <button type="button" className="primary-button" disabled={busy} onClick={async () => { setBusy(true); try { await onSaveDescription?.(r.id, text); setEditing(false) } finally { setBusy(false) } }}>{busy ? 'Saving…' : 'Save'}</button></div>
            </div>
          ) : r.description ? (
            <p className="docs-desc">{r.description}{editable && <button type="button" className="docs-edit-btn" aria-label="Edit description" onClick={() => setEditing(true)}><Pencil size={12} /></button>}</p>
          ) : editable ? (
            <button type="button" className="docs-add-desc" onClick={() => setEditing(true)}><Pencil size={12} /> Add a description</button>
          ) : null}
          <dl className="docs-facts"><dt>Auth</dt><dd>{authText(auth)}</dd></dl>
          {r.query.length > 0 && <>
            <h4>Query parameters</h4>
            <table className="docs-table"><tbody>{r.query.map(q => <tr key={q.key}><td><code>{q.key}</code>{!q.enabled && <small>optional</small>}</td><td>{q.value ? <code>{q.value}</code> : null}{q.description && <span>{q.description}</span>}</td></tr>)}</tbody></table>
          </>}
          {r.headers.length > 0 && <>
            <h4>Headers</h4>
            <table className="docs-table"><tbody>{r.headers.map(h => <tr key={h.key}><td><code>{h.key}</code></td><td><code>{h.value}</code>{h.description && <span>{h.description}</span>}</td></tr>)}</tbody></table>
          </>}
          {body && <>
            <h4>Body <small>{r.body_type}</small></h4>
            <pre className="docs-code light">{body}</pre>
          </>}
        </div>
        <div className="docs-endpoint-side">
          <div className="docs-code-card">
            <div className="docs-code-head">
              {LANGS.map(([k, l]) => <button key={k} type="button" className={lang === k ? 'active' : ''} onClick={() => setLang(k)}>{l}</button>)}
              <CopyButton text={code} />
            </div>
            <pre className="docs-code">{code}</pre>
          </div>
          {ex && (
            <div className="docs-code-card">
              <div className="docs-code-head">
                {r.examples.length > 1 ? r.examples.map((e, i) => <button key={i} type="button" className={example === i ? 'active' : ''} onClick={() => setExample(i)}>{e.status_code ?? e.name}</button>)
                  : <span className={`docs-status ${(ex.status_code ?? 200) < 400 ? 'ok' : 'bad'}`}>{ex.status_code ?? ''} {ex.reason || ex.name}</span>}
                {ex.body && <CopyButton text={ex.body} />}
              </div>
              <pre className="docs-code">{ex.body || 'No body'}</pre>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

type Props = {
  docs: CollectionDocs
  editable?: boolean
  onSaveDescription?: (id: string, text: string) => Promise<void>
  /** Shown above the overview (the app's draft review, the overview editor). */
  top?: React.ReactNode
  overviewSlot?: React.ReactNode
  emptyOverview?: React.ReactNode
}

export function DocsView({ docs, editable = false, onSaveDescription, top, overviewSlot, emptyOverview }: Props) {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem('forge_code_lang') as Lang) || 'curl')
  const pick = (l: Lang) => { setLang(l); try { localStorage.setItem('forge_code_lang', l) } catch { /* blocked */ } }
  const scroller = useRef<HTMLDivElement>(null)
  const { collection, folders, requests } = docs

  // sidebar order: folders (nested) first, then loose requests, like the app's sidebar
  const tree = useMemo(() => {
    const walk = (parent: string | null, depth: number): { kind: 'folder' | 'request'; id: string; depth: number }[] => [
      ...folders.filter(f => f.parent_id === parent).flatMap(f => [{ kind: 'folder' as const, id: f.id, depth }, ...walk(f.id, depth + 1)]),
      ...requests.filter(r => r.folder_id === parent).map(r => ({ kind: 'request' as const, id: r.id, depth })),
    ]
    return walk(null, 0)
  }, [folders, requests])
  const byId = useMemo(() => new Map(requests.map(r => [r.id, r])), [requests])
  const folderById = useMemo(() => new Map(folders.map(f => [f.id, f])), [folders])
  const go = (id: string) => { const el = scroller.current?.querySelector(`#${CSS.escape(id)}`); el?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }

  return (
    <div className="docs-layout">
      <nav className="docs-nav" aria-label="Documentation">
        <button type="button" className="docs-nav-title" onClick={() => go('docs-intro')}>{collection.name}</button>
        <button type="button" className="docs-nav-item intro" onClick={() => go('docs-intro')}>Introduction</button>
        {tree.map(item => item.kind === 'folder'
          ? <button key={item.id} type="button" className="docs-nav-folder" style={{ paddingLeft: 12 + item.depth * 12 }} onClick={() => go(`docs-f-${item.id}`)}>{folderById.get(item.id)?.name}</button>
          : <button key={item.id} type="button" className="docs-nav-item" style={{ paddingLeft: 12 + item.depth * 12 }} onClick={() => go(`docs-${item.id}`)}>
              <b className={`method-${byId.get(item.id)!.method.toLowerCase()}`}>{byId.get(item.id)!.method}</b><span>{byId.get(item.id)!.name}</span>
            </button>)}
      </nav>
      <div className="docs-main" ref={scroller}>
        {top}
        <section className="docs-intro" id="docs-intro">
          <h1>{collection.name}</h1>
          {collection.description && <div className="docs-lede"><Markdown>{collection.description}</Markdown></div>}
          {overviewSlot ?? (collection.overview ? <div className="docs-markdown"><Markdown>{collection.overview}</Markdown></div> : emptyOverview)}
          <div className="docs-intro-facts">
            <div><h4>Authentication</h4><p>{authText(collection.auth)}{collection.auth ? '. Requests set to “inherit” use it.' : ''}</p></div>
            <div><h4>Endpoints</h4><p>{requests.length} request{requests.length === 1 ? '' : 's'}{folders.length ? ` in ${folders.length} folder${folders.length === 1 ? '' : 's'}` : ''}</p></div>
            {collection.variables.length > 0 && (
              <div className="wide"><h4>Variables</h4>
                <table className="docs-table"><tbody>{collection.variables.map(v => <tr key={v.key}><td><code>{`{{${v.key}}}`}</code></td><td>{v.value ? <code>{v.value}</code> : <span>set in your environment</span>}</td></tr>)}</tbody></table>
              </div>
            )}
          </div>
        </section>
        {!requests.length && <p className="docs-empty">This collection has no requests yet.</p>}
        {tree.map(item => item.kind === 'folder'
          ? <div key={item.id} className="docs-folder" id={`docs-f-${item.id}`} style={{ marginLeft: 0 }}>
              <h2>{folderById.get(item.id)?.name}</h2>
              {folderById.get(item.id)?.description && <p>{folderById.get(item.id)?.description}</p>}
            </div>
          : <Endpoint key={item.id} r={byId.get(item.id)!} collectionAuth={collection.auth} lang={lang} setLang={pick} editable={editable} onSaveDescription={onSaveDescription} />)}
      </div>
    </div>
  )
}

/** The docs as Markdown (export). */
export function docsToMarkdown(docs: CollectionDocs): string {
  const { collection, folders, requests } = docs
  const out = [`# ${collection.name}`, '']
  if (collection.description) out.push(collection.description, '')
  if (collection.overview) out.push(collection.overview, '')
  out.push(`**Authentication:** ${authText(collection.auth)}`, '')
  const folderName = new Map(folders.map(f => [f.id, f.name]))
  let current: string | null | undefined
  for (const r of requests) {
    if (r.folder_id !== current) { current = r.folder_id; if (r.folder_id) out.push(`## ${folderName.get(r.folder_id) || 'Folder'}`, '') }
    out.push(`### ${r.method} ${r.name}`, '', '```', `${r.method} ${r.url}`, '```', '')
    if (r.description) out.push(r.description, '')
    if (r.query.length) { out.push('| Query | Value |', '|---|---|'); r.query.forEach(q => out.push(`| \`${q.key}\` | ${q.value || ''} |`)); out.push('') }
    if (r.headers.length) { out.push('| Header | Value |', '|---|---|'); r.headers.forEach(h => out.push(`| \`${h.key}\` | ${h.value || ''} |`)); out.push('') }
    const body = prettyBody(r.body, r.body_type)
    if (body) out.push('Body:', '', '```' + (r.body_type === 'json' ? 'json' : ''), body, '```', '')
    const ex = r.examples.find(e => e.body)
    if (ex) out.push(`Example response (${ex.status_code ?? ex.name}):`, '', '```json', ex.body!, '```', '')
  }
  return out.join('\n')
}
