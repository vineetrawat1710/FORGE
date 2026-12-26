import { ArrowDown, ArrowUp, Bookmark, Copy, Plug, PlugZap, Search, Send, Sparkles, Trash2, Undo2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import RequestEditor from '../RequestEditor'
import { api } from '../api'
import type { AgentPoint, CollectionSummary, RequestDraft, RequestItem, WsConfig, WsFormat } from '../types/api'
import type { InheritSource as AuthSource } from '../utils/folders'
import { UrlSyntaxLayer } from '../components/dashboard/UrlSyntaxLayer'
import { PointRow } from '../components/dashboard/AgentAnswer'
import { defaultWsConfig, executionPayloadFromDraft } from '../utils/requestSerialization'
import { clear, connect, disconnect, isLocalAddress, send, sessionOf, snapshotVersion, subscribe, type WsItem } from './sessions'

export const WS_TABS = ['Message', 'Params', 'Authorization', 'Headers', 'Settings']

type Props = {
  tabId: string
  draft: RequestDraft
  active: RequestItem | null
  onDraftChange: (draft: RequestDraft) => void
  onSave: () => void
  working: boolean
  dirty: boolean
  byline?: string | null
  error?: string
  activeTab: string
  onActiveTabChange: (tab: string) => void
  collection: CollectionSummary | null
  inheritSource: AuthSource | null
  onEditCollection?: () => void
}

const FORMATS: { id: WsFormat; label: string }[] = [{ id: 'json', label: 'JSON' }, { id: 'text', label: 'Text' }, { id: 'binary', label: 'Binary' }]

const bytes = (n?: number) => n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`
const clock = (iso: string) => { const d = new Date(iso); return isNaN(+d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }
const since = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m` }
const pretty = (text: string) => { try { const v = JSON.parse(text); return v && typeof v === 'object' ? JSON.stringify(v, null, 2) : null } catch { return null } }
const jsonProblem = (text: string) => {
  if (!text.trim() || /\{\{[^}]+\}\}/.test(text)) return ''
  try { JSON.parse(text); return '' } catch (e) { return e instanceof Error ? e.message.replace(/^JSON\.parse: /, '') : 'Not valid JSON' }
}

export function WebSocketRequest({ tabId, draft, active, onDraftChange, onSave, working, dirty, byline, error, activeTab, onActiveTabChange, collection, inheritSource, onEditCollection }: Props) {
  useSyncExternalStore(subscribe, snapshotVersion)
  const session = sessionOf(tabId)
  const ws: WsConfig = draft.ws || defaultWsConfig()
  const message = draft.editor.body || ''
  const tab = WS_TABS.includes(activeTab) ? activeTab : 'Message'
  const setWs = (patch: Partial<WsConfig>) => onDraftChange({ ...draft, ws: { ...ws, ...patch } })
  const setMessage = (body: string) => onDraftChange({ ...draft, editor: { ...draft.editor, body } })
  const [sendError, setSendError] = useState('')
  const [, tick] = useState(0)
  const live = session.status === 'open'
  const busy = session.status === 'connecting'

  // the "Connected · 2m 14s" clock
  useEffect(() => {
    if (!live) return
    const t = window.setInterval(() => tick(n => n + 1), 1000)
    return () => window.clearInterval(t)
  }, [live])

  const doConnect = () => {
    if (!draft.url.trim()) { setSendError('Enter a ws:// or wss:// URL to connect.'); return }
    setSendError('')
    const p = executionPayloadFromDraft(draft, active)
    const request = { request_id: p.request_id, collection_id: p.collection_id, folder_id: p.folder_id, url: p.url, headers: p.headers,
      query_parameters: p.query_parameters, authorization: p.authorization, timeout: p.timeout, verify_ssl: p.verify_ssl, follow_redirects: true }
    const hasHeadersOrAuth = p.headers.some(h => h.enabled !== false) || !['none', 'inherit'].includes(p.authorization?.type || 'none')
    void connect(tabId, { url: p.url, request, protocols: ws.protocols, reconnect: ws.reconnect, hasHeadersOrAuth })
  }

  const doSend = (text = message, format: WsFormat = ws.format) => {
    if (!text.trim()) { setSendError('Write a message first.'); return }
    const problem = send(tabId, text, format)
    setSendError(problem || '')
  }

  const local = draft.url.trim() ? isLocalAddress(draft.url.replace(/\{\{[^}]+\}\}/g, 'x')) : false

  return <>
    <div className="request-line ws-request-line">
      <span className="ws-kind" title="WebSocket request">WS</span>
      <UrlSyntaxLayer value={draft.url}/>
      <input value={draft.url} onChange={e => onDraftChange({ ...draft, url: e.target.value })} aria-label="WebSocket URL"
        placeholder="wss://echo.example.com/socket" className={draft.url ? 'url-syntax-input' : ''}
        onKeyDown={e => { if (e.key === 'Enter' && !live && !busy) doConnect() }} disabled={live || busy} title={live ? 'Disconnect to change the URL' : undefined}/>
      <div className="ws-line-actions">
        {live || busy
          ? <button className="ws-connect off" onClick={() => disconnect(tabId)}><PlugZap size={14}/> {busy ? 'Cancel' : 'Disconnect'}</button>
          : <button className="ws-connect" onClick={doConnect}><Plug size={14}/> Connect</button>}
        <button className="save-button" onClick={onSave} disabled={working}>{working ? 'Saving...' : dirty ? 'Save *' : 'Saved'}</button>
      </div>
    </div>
    {byline && <div className="ws-byline" title={byline}>{byline}</div>}
    <div className="section-tabs">{WS_TABS.map(t => <button key={t} className={`section-tab ${t === 'Settings' ? 'settings-tab' : ''} ${tab === t ? 'active' : ''}`} onClick={() => onActiveTabChange(t)}>
      {t}{t === 'Message' && ws.messages.length ? <span className="ws-tab-count">{ws.messages.length}</span> : null}
    </button>)}</div>
    {error && <div className="auth-error" role="alert">{error}</div>}
    <div className="editor-host">
      {tab === 'Message' ? <Composer message={message} setMessage={setMessage} ws={ws} setWs={setWs} live={live} direct={session.via === 'browser'} onSend={doSend}
        sendError={sendError} clearError={() => setSendError('')} url={draft.url} items={session.items} />
        : tab === 'Settings' ? <WsSettings draft={draft} ws={ws} setWs={setWs} onDraftChange={onDraftChange} live={live} />
        : <>
          {local && tab !== 'Params' && <p className="ws-local-note">This is a local address, so your browser connects to it directly. Browsers can't send headers or auth on a WebSocket. Put a token in Params instead if the server accepts one.</p>}
          <RequestEditor method="GET" activeTab={tab} value={draft.editor} onChange={editor => onDraftChange({ ...draft, editor })} collection={collection} inheritSource={inheritSource} onEditCollection={onEditCollection} />
        </>}
    </div>
    <Messages tabId={tabId} url={draft.url} local={local} />
  </>
}

/* ---------------------------------------------------------------- message composer + saved messages */

function Composer({ message, setMessage, ws, setWs, live, direct, onSend, sendError, clearError, url, items }: {
  message: string; setMessage: (v: string) => void; ws: WsConfig; setWs: (p: Partial<WsConfig>) => void; live: boolean; direct: boolean
  onSend: (text?: string, format?: WsFormat) => void; sendError: string; clearError: () => void; url: string; items: WsItem[]
}) {
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [aiOpen, setAiOpen] = useState(false)
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiNote, setAiNote] = useState<{ text: string; before: string; beforeFormat: WsFormat } | null>(null)
  const [aiError, setAiError] = useState('')
  const problem = ws.format === 'json' ? jsonProblem(message) : ''

  const save = () => {
    const n = name.trim() || guessName(message) || `Message ${ws.messages.length + 1}`
    setWs({ messages: [...ws.messages, { name: n.slice(0, 80), body: message, format: ws.format }] })
    setNaming(false); setName('')
  }

  const writeWithAI = async () => {
    if (!aiPrompt.trim()) return
    setAiBusy(true); setAiError('')
    try {
      const out = await api.ai.websocket({ mode: 'write', url: url || 'ws://', prompt: aiPrompt.trim(),
        messages: items.filter(i => i.dir !== 'event' && !i.binary).slice(-40).map(i => ({ dir: i.dir, data: i.data.slice(0, 2000) })) })
      if (!out.message) throw new Error('The AI did not write a message. Try saying it another way.')
      setAiNote({ text: out.explanation || 'Message written.', before: message, beforeFormat: ws.format })
      setWs({ format: out.format === 'json' ? 'json' : 'text' })
      setMessage(out.message)
      setAiOpen(false); setAiPrompt('')
    } catch (e) {
      setAiError(e instanceof Error ? e.message : 'The AI could not write that.')
    } finally {
      setAiBusy(false)
    }
  }

  return <div className="ws-compose">
    <div className="ws-compose-main">
      <div className="ws-compose-bar">
        <div className="ws-seg" role="radiogroup" aria-label="Message format">
          {FORMATS.map(f => <button key={f.id} role="radio" aria-checked={ws.format === f.id} className={ws.format === f.id ? 'on' : ''} onClick={() => setWs({ format: f.id })}>{f.label}</button>)}
        </div>
        <div className="gq-actions">
          {ws.format === 'json' && <button className="gq-btn" disabled={!message.trim() || !!problem} onClick={() => { const p = pretty(message); if (p) setMessage(p) }} title="Indent the JSON">Prettify</button>}
          <button className={`gq-btn ${aiOpen ? 'on' : ''}`} onClick={() => { setAiOpen(o => !o); setAiError('') }}><Sparkles size={12}/> Write with AI</button>
        </div>
      </div>
      {aiOpen && <div className="gq-ai">
        <input autoFocus value={aiPrompt} onChange={e => setAiPrompt(e.target.value)} placeholder={items.some(i => i.dir === 'received') ? 'e.g. subscribe to the BTC-USD ticker, the way the server expects' : 'e.g. a JSON message that subscribes to the "orders" channel'}
          onKeyDown={e => { if (e.key === 'Enter') void writeWithAI(); if (e.key === 'Escape') setAiOpen(false) }} disabled={aiBusy}/>
        <button className="gq-ai-go" onClick={() => void writeWithAI()} disabled={aiBusy || !aiPrompt.trim()}>{aiBusy ? 'Writing…' : 'Write'}</button>
      </div>}
      {aiError && <p className="ws-error" role="alert">{aiError}</p>}
      {aiNote && <div className="gq-ai-note"><Sparkles size={12}/> {aiNote.text}
        <button className="gq-link" onClick={() => { setMessage(aiNote.before); setWs({ format: aiNote.beforeFormat }); setAiNote(null) }}><Undo2 size={11}/> Undo</button></div>}
      <textarea className={`ws-message ${problem ? 'invalid' : ''}`} value={message} spellCheck={false} aria-label="Message"
        onChange={e => { setMessage(e.target.value); clearError() }}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSend() }
          else if (e.key === 'Tab' && !e.shiftKey) {
            e.preventDefault()
            const t = e.currentTarget, s = t.selectionStart
            setMessage(message.slice(0, s) + '  ' + message.slice(t.selectionEnd))
            requestAnimationFrame(() => { t.selectionStart = t.selectionEnd = s + 2 })
          }
        }}
        placeholder={ws.format === 'json' ? '{\n  "type": "subscribe",\n  "channel": "orders"\n}' : ws.format === 'binary' ? 'Base64, e.g. AAECAw==' : 'Hello server'} />
      <div className="ws-send-row">
        <span className={`ws-hint ${problem || sendError ? 'bad' : ''}`}>
          {sendError || (problem ? `Not valid JSON: ${problem}` : live ? (direct ? 'Ctrl+Enter sends · sent as written (direct connection)' : <>Ctrl+Enter sends · <code>{'{{variables}}'}</code> are filled in</>) : 'Connect to send messages.')}
        </span>
        <div className="gq-actions">
          {naming
            ? <span className="ws-name-row"><input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder={guessName(message) || 'Message name'} onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setNaming(false) }}/><button className="gq-btn" onClick={save}>Save</button><button className="gq-btn" onClick={() => setNaming(false)} aria-label="Cancel"><X size={12}/></button></span>
            : <button className="gq-btn" disabled={!message.trim() || ws.messages.length >= 50} onClick={() => setNaming(true)} title="Keep this message to send again with one click"><Bookmark size={12}/> Save message</button>}
          <button className="ws-send" disabled={!live || !message.trim()} onClick={() => onSend()} title={live ? 'Send (Ctrl+Enter)' : 'Connect first'}><Send size={13}/> Send</button>
        </div>
      </div>
    </div>
    <aside className="ws-saved" aria-label="Saved messages">
      <div className="gq-pane-label">Saved messages</div>
      {ws.messages.length === 0
        ? <p className="ws-saved-empty">Messages you send often, like a subscribe or a ping. Write one and press <b>Save message</b>.</p>
        : <ul>{ws.messages.map((m, i) => <li key={i}>
          <button className="ws-saved-open" onClick={() => { setMessage(m.body); setWs({ format: m.format }) }} title="Put it in the editor">
            <span className="ws-saved-name">{m.name}</span>
            <span className="ws-saved-preview">{m.body.replace(/\s+/g, ' ').slice(0, 60)}</span>
          </button>
          <button className="ws-icon" disabled={!live} onClick={() => onSend(m.body, m.format)} title={live ? 'Send it now' : 'Connect first'} aria-label={`Send ${m.name}`}><Send size={12}/></button>
          <button className="ws-icon" onClick={() => setWs({ messages: ws.messages.filter((_, j) => j !== i) })} title="Remove" aria-label={`Remove ${m.name}`}><Trash2 size={12}/></button>
        </li>)}</ul>}
    </aside>
  </div>
}

/** "subscribe" for {"type": "subscribe", ...}: a name taken from the message itself. */
function guessName(text: string): string {
  try {
    const v = JSON.parse(text)
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const k of ['type', 'op', 'action', 'event', 'method', 'command', 'cmd']) if (typeof v[k] === 'string' && v[k]) return String(v[k]).slice(0, 40)
    }
  } catch { /* not JSON */ }
  const first = text.trim().split('\n')[0]
  return first.length <= 30 ? first : ''
}

/* ---------------------------------------------------------------- settings */

function WsSettings({ draft, ws, setWs, onDraftChange, live }: { draft: RequestDraft; ws: WsConfig; setWs: (p: Partial<WsConfig>) => void; onDraftChange: (d: RequestDraft) => void; live: boolean }) {
  const [protocols, setProtocols] = useState(ws.protocols.join(', '))
  useEffect(() => { setProtocols(ws.protocols.join(', ')) }, [ws.protocols])
  const e = draft.editor
  return <div className="editor-panel ws-settings">
    {live && <p className="ws-local-note">Changes apply the next time you connect.</p>}
    <div className="ws-field"><span>Subprotocols<small>Sent as Sec-WebSocket-Protocol, e.g. <code>graphql-transport-ws</code>. Separate with commas.</small></span>
      <input value={protocols} onChange={ev => setProtocols(ev.target.value)} onBlur={() => setWs({ protocols: protocols.split(',').map(p => p.trim()).filter(Boolean).slice(0, 10) })} placeholder="none" aria-label="Subprotocols"/></div>
    <div className="ws-field"><span>Connection timeout<small>Seconds to wait for the server to accept the connection.</small></span>
      <input type="number" min={1} max={300} value={e.timeout} onChange={ev => onDraftChange({ ...draft, editor: { ...e, timeout: Number(ev.target.value) || 30 } })} aria-label="Connection timeout in seconds"/></div>
    <label className="ws-check"><input type="checkbox" checked={ws.reconnect} onChange={ev => setWs({ reconnect: ev.target.checked })}/> <span>Reconnect automatically<small>If the server drops the connection, try again up to 5 times.</small></span></label>
    <label className="ws-check"><input type="checkbox" checked={e.verify_ssl} onChange={ev => onDraftChange({ ...draft, editor: { ...e, verify_ssl: ev.target.checked } })}/> <span>Verify SSL certificate<small>Turn off for servers with a self-signed certificate.</small></span></label>
    <p className="ws-limits">A connection lasts up to 30 minutes. Messages can be up to 1 MB, and the last 2,000 are kept. Connections aren't saved to History.</p>
  </div>
}

/* ---------------------------------------------------------------- messages panel */

function Messages({ tabId, url, local }: { tabId: string; url: string; local: boolean }) {
  const session = sessionOf(tabId)
  const [filter, setFilter] = useState<'all' | 'sent' | 'received'>('all')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [explain, setExplain] = useState<{ title: string; points: AgentPoint[] } | null>(null)
  const [explaining, setExplaining] = useState(false)
  const [explainError, setExplainError] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return session.items.filter(i => (filter === 'all' ? true : i.dir === filter || (i.dir === 'event' && !q)) && (!q || i.data.toLowerCase().includes(q)))
  }, [session.items, filter, query])

  // follow new messages, unless you scrolled up to read
  useEffect(() => {
    const el = listRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [shown.length])

  const runExplain = async () => {
    setExplaining(true); setExplainError('')
    try {
      const out = await api.ai.websocket({ mode: 'explain', url: url || 'ws://',
        messages: session.items.slice(-60).map(i => ({ dir: i.dir, data: i.binary ? `(binary, ${i.size} bytes)` : i.data.slice(0, 2000) })) })
      setExplain({ title: out.title || 'Here is what happened', points: (out.points || []) as AgentPoint[] })
    } catch (e) {
      setExplainError(e instanceof Error ? e.message : 'The AI could not explain this.')
    } finally {
      setExplaining(false)
    }
  }

  const status = session.status === 'open' ? <span className="response-status ok"><strong>Status</strong><span>Connected · {since(Date.now() - (session.openedAt || Date.now()))}</span></span>
    : session.status === 'connecting' ? <span className="response-status"><span>Connecting…</span></span>
    : session.status === 'closed' ? <span className="response-status warn"><strong>Status</strong><span>Disconnected</span></span>
    : null
  const exchanged = session.items.some(i => i.dir !== 'event')

  return <>
    <div className="response-header ws-messages-head">
      <div>
        <span className="eyebrow">Messages</span>
        <span className="response-meta">
          {status}
          {session.status !== 'idle' && <span className="response-metric"><strong>Sent</strong><span>{session.sent}</span></span>}
          {session.status !== 'idle' && <span className="response-metric"><strong>Received</strong><span>{session.received}</span></span>}
          {session.via === 'forge' && session.protocol && <span className="response-metric"><strong>Protocol</strong><span>{session.protocol}</span></span>}
        </span>
      </div>
      {session.items.length > 0 && <div className="response-actions">
        <button className="quiet-button" onClick={() => void runExplain()} disabled={explaining || !exchanged && !session.items.some(i => i.level === 'error')}><Sparkles size={13}/> {explaining ? 'Reading…' : 'Explain with AI'}</button>
        <button className="quiet-button" onClick={() => { clear(tabId); setExplain(null); setOpen(new Set()) }}>Clear</button>
      </div>}
      {session.items.length > 0 && <div className="ws-tools">
        <div className="ws-seg" role="radiogroup" aria-label="Show">
          {(['all', 'sent', 'received'] as const).map(f => <button key={f} role="radio" aria-checked={filter === f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : f === 'sent' ? 'Sent' : 'Received'}</button>)}
        </div>
        <label className="ws-search"><Search size={13}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search messages" aria-label="Search messages"/>{query && <button onClick={() => setQuery('')} aria-label="Clear search"><X size={12}/></button>}</label>
      </div>}
    </div>
    {explainError && <p className="diagnosis-error" role="alert">{explainError}</p>}
    {explain && <div className="ws-explain">
      <div className="ws-explain-head"><Sparkles size={13}/><strong>{explain.title}</strong><button className="ws-icon" onClick={() => setExplain(null)} aria-label="Close"><X size={13}/></button></div>
      <ul>{explain.points.map((p, i) => <PointRow key={i} point={p} size="wide" />)}</ul>
    </div>}
    {session.items.length === 0
      ? <div className="ws-empty">
        <strong>Nothing sent or received yet</strong>
        <ol>
          <li>Enter the server's address, starting with <code>wss://</code> (or <code>ws://</code>).</li>
          <li>Press <b>Connect</b>. Headers, auth and <code>{'{{variables}}'}</code> from this request are used.</li>
          <li>Write a message and press <b>Send</b>. What the server sends back shows up here as it arrives.</li>
        </ol>
        {local && <p className="ws-local-note">Local address: your browser connects to it directly.</p>}
      </div>
      : <div className="ws-list" ref={listRef} onScroll={e => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}>
        {shown.length === 0 && <p className="ws-none">No messages match.</p>}
        {shown.map(item => <Row key={item.id} item={item} open={open.has(item.id)} query={query}
          toggle={() => setOpen(s => { const n = new Set(s); if (n.has(item.id)) n.delete(item.id); else n.add(item.id); return n })} />)}
      </div>}
  </>
}

function Row({ item, open, toggle, query }: { item: WsItem; open: boolean; toggle: () => void; query: string }) {
  const [copied, setCopied] = useState(false)
  if (item.dir === 'event') return <div className={`ws-event ${item.level || 'info'}`}><span className="ws-time">{clock(item.at)}</span><span>{item.data}</span></div>
  const formatted = item.binary ? null : pretty(item.data)
  const preview = item.binary ? `Binary · ${bytes(item.size)}` : item.data.replace(/\s+/g, ' ')
  return <div className={`ws-row ${item.dir} ${open ? 'open' : ''}`}>
    <button className="ws-row-line" onClick={toggle} aria-expanded={open}>
      <span className="ws-dir" title={item.dir === 'sent' ? 'Sent' : 'Received'}>{item.dir === 'sent' ? <ArrowUp size={13}/> : <ArrowDown size={13}/>}</span>
      <span className="ws-preview">{highlight(preview.slice(0, 300), query)}</span>
      <span className="ws-size">{bytes(item.size)}</span>
      <span className="ws-time">{clock(item.at)}</span>
    </button>
    {open && <div className="ws-body">
      <pre>{item.binary ? `Base64:\n${item.data}` : formatted || item.data}</pre>
      <button className="gq-btn" onClick={() => { void navigator.clipboard?.writeText(formatted || item.data); setCopied(true); setTimeout(() => setCopied(false), 1200) }}><Copy size={12}/> {copied ? 'Copied' : 'Copy'}</button>
    </div>}
  </div>
}

function highlight(text: string, query: string): ReactNode {
  const q = query.trim()
  if (!q) return text
  const i = text.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0) return text
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>
}
