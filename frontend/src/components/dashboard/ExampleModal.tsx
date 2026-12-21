import { useEffect, useMemo, useState } from 'react'
import { Trash2, X } from 'lucide-react'
import { api } from '../../api'
import type { ExampleHeader, RequestExample } from '../../types/api'
import { confirmDialog } from './ConfirmDialog'

export const OPEN_EXAMPLE_EVENT = 'forge-open-example'
/** Open a saved example from anywhere (sidebar, response panel). */
export const openExample = (id: string) => window.dispatchEvent(new CustomEvent(OPEN_EXAMPLE_EVENT, { detail: { id } }))

type Tab = 'body' | 'headers' | 'request'
const REASONS: Record<number, string> = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 422: 'Unprocessable Entity', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable' }

function pretty(text: string) { try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text } }

/** View and edit a saved example: the response (status, headers, body) and the request that produced it. */
export function ExampleModal({ id, onClose, onChanged, onOpenRequest }: { id: string; onClose: () => void; onChanged: () => void | Promise<void>; onOpenRequest?: (requestId: string) => void }) {
  const [example, setExample] = useState<RequestExample | null>(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('body')
  const [name, setName] = useState('')
  const [status, setStatus] = useState('')
  const [reason, setReason] = useState('')
  const [body, setBody] = useState('')
  const [headers, setHeaders] = useState<ExampleHeader[]>([])
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api.examples.get(id).then(ex => {
      setExample(ex); setName(ex.name); setStatus(ex.status_code ? String(ex.status_code) : ''); setReason(ex.reason_phrase || '')
      setBody(ex.response_body || ''); setHeaders(ex.response_headers || [])
    }).catch(e => setError(e instanceof Error ? e.message : 'Could not open the example.'))
  }, [id])

  const code = status.trim() ? Number(status) : null
  const statusBad = code !== null && (!Number.isInteger(code) || code < 100 || code > 599)
  const filledHeaders = headers.filter(h => h.key.trim())
  const dirty = !!example && (name.trim() !== example.name || code !== example.status_code || (reason || null) !== (example.reason_phrase || null) || body !== (example.response_body || '') || JSON.stringify(filledHeaders) !== JSON.stringify(example.response_headers || []))
  const isJson = useMemo(() => { try { JSON.parse(body); return body.trim().length > 0 } catch { return false } }, [body])

  const close = async () => {
    if (dirty && !(await confirmDialog({ title: 'Discard changes?', message: `Your changes to "${example?.name}" are not saved.`, confirmLabel: 'Discard', danger: true }))) return
    onClose()
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.confirm-dialog')) { e.stopPropagation(); void close() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const save = async () => {
    if (!name.trim()) { setError('Give the example a name.'); return }
    if (statusBad) { setError('Status must be a number from 100 to 599.'); return }
    setSaving(true); setError('')
    try {
      const next = await api.examples.update(id, { name: name.trim(), status_code: code, reason_phrase: reason.trim() || null, response_body: body, response_headers: filledHeaders.map(h => ({ key: h.key.trim(), value: h.value })) })
      setExample(next); await onChanged()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the example.') } finally { setSaving(false) }
  }
  const remove = async () => {
    if (!(await confirmDialog({ title: `Delete "${example?.name}"?`, message: 'The saved example will be removed.', confirmLabel: 'Delete', danger: true }))) return
    try { await api.examples.remove(id); await onChanged(); onClose() } catch (e) { setError(e instanceof Error ? e.message : 'Could not delete the example.') }
  }
  const setHeader = (i: number, patch: Partial<ExampleHeader>) => { setError(''); setHeaders(prev => { const rows = [...prev, { key: '', value: '' }].map((h, j) => j === i ? { ...h, ...patch } : h); return rows.filter((h, j) => j < rows.length - 1 || h.key || h.value) }) }

  const snap = example?.request_snapshot || {}
  const statusClass = code === null ? '' : code < 300 ? 'ok' : code < 400 ? 'redirect' : 'bad'
  return <div className="modal-backdrop code-modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) void close() }}>
    <div className="code-modal example-modal" role="dialog" aria-modal="true" aria-label="Saved example">
      <header>
        <div className="example-title">
          <span className="example-kicker">Saved example</span>
          <input aria-label="Example name" value={name} onChange={e => { setError(''); setName(e.target.value) }} maxLength={120} placeholder="Example name" />
        </div>
        <button className="icon-button" aria-label="Close" onClick={() => void close()}><X size={16} /></button>
      </header>
      {!example && !error ? <div className="example-loading">Loading…</div> : example && <>
        <div className="example-status">
          <label>Status<input aria-label="Status code" className={`${statusClass} ${statusBad ? 'invalid' : ''}`} value={status} inputMode="numeric" maxLength={3}
            onChange={e => { const v = e.target.value.replace(/\D/g, ''); setStatus(v); setError(''); if (REASONS[Number(v)] && (!reason || Object.values(REASONS).includes(reason))) setReason(REASONS[Number(v)]) }} /></label>
          <label className="grow">Reason<input aria-label="Reason phrase" value={reason} onChange={e => setReason(e.target.value)} placeholder="OK" /></label>
          <span className="example-from"><b className={`method-${(snap.method || 'get').toLowerCase()}`}>{snap.method || 'GET'}</b><span title={snap.url}>{snap.url || 'No URL'}</span></span>
        </div>
        <nav className="example-tabs" role="tablist">
          {(['body', 'headers', 'request'] as Tab[]).map(t => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
            {t === 'body' ? 'Response body' : t === 'headers' ? <>Response headers{filledHeaders.length ? <small>{filledHeaders.length}</small> : null}</> : 'Request'}</button>)}
          {tab === 'body' && isJson && <button className="example-format" onClick={() => setBody(pretty(body))}>Format JSON</button>}
        </nav>
        <div className="example-pane">
          {tab === 'body' && <textarea aria-label="Response body" value={body} spellCheck={false} onChange={e => { setError(''); setBody(e.target.value) }} placeholder="The response body this example documents" />}
          {tab === 'headers' && <div className="cvar-table example-headers" role="table">
            <div className="cvar-row cvar-head" role="row"><span>Header</span><span>Value</span><span /></div>
            {[...headers, { key: '', value: '' }].map((h, i) => {
              const empty = i === headers.length
              return <div className="cvar-row" role="row" key={i}>
                <input aria-label="Header name" placeholder={empty ? 'Add a header' : ''} value={h.key} spellCheck={false} onChange={e => setHeader(i, { key: e.target.value })} />
                <input aria-label="Header value" placeholder={empty ? 'Value' : ''} value={h.value} spellCheck={false} onChange={e => setHeader(i, { value: e.target.value })} />
                {empty ? <span /> : <button type="button" className="icon-button" aria-label={`Delete ${h.key || 'header'}`} onClick={() => setHeaders(prev => prev.filter((_, j) => j !== i))}><Trash2 size={14} /></button>}
              </div>
            })}
          </div>}
          {tab === 'request' && <div className="example-request">
            <p className="auth-hint">The request as it was when this example was saved. Change the request itself in its tab.</p>
            <div className="example-request-line"><b className={`method-${(snap.method || 'get').toLowerCase()}`}>{snap.method || 'GET'}</b><code>{snap.url || ''}</code></div>
            {!!snap.headers?.length && <dl>{snap.headers.map((h, i) => <div key={i}><dt>{h.key}</dt><dd>{h.value}</dd></div>)}</dl>}
            {snap.body ? <pre>{snap.body_type === 'json' ? pretty(snap.body) : snap.body}</pre> : <p className="auth-hint">No body.</p>}
          </div>}
        </div>
      </>}
      <footer className="collection-settings-footer">
        {error ? <span className="collection-settings-error" role="alert">{error}</span> : example ? <button className="outline-button danger-text" onClick={() => void remove()}><Trash2 size={13} /> Delete</button> : <span />}
        <div>
          {example && onOpenRequest && <button className="outline-button" onClick={() => { onOpenRequest(example.request_id); onClose() }}>Open request</button>}
          <button className="outline-button" onClick={() => void close()}>{dirty ? 'Cancel' : 'Close'}</button>
          {example && <button className="primary-button" disabled={saving || !dirty} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>}
        </div>
      </footer>
    </div>
  </div>
}

/** Mount once: opens an example when openExample() is called. */
export function ExampleHost({ onChanged, onOpenRequest }: { onChanged: () => void | Promise<void>; onOpenRequest: (requestId: string) => void }) {
  const [id, setId] = useState<string | null>(null)
  useEffect(() => {
    const onOpen = (e: Event) => setId((e as CustomEvent<{ id: string }>).detail.id)
    window.addEventListener(OPEN_EXAMPLE_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_EXAMPLE_EVENT, onOpen)
  }, [])
  return id ? <ExampleModal key={id} id={id} onClose={() => setId(null)} onChanged={onChanged} onOpenRequest={onOpenRequest} /> : null
}
