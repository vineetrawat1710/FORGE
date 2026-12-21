import { useCallback, useEffect, useMemo, useState } from 'react'
import { Copy, KeyRound, Play, Plus, RefreshCw, Server, Trash2 } from 'lucide-react'
import { api } from '../../api'
import { defaultEditorValue } from '../../RequestEditor'
import type { CollectionSummary, MockDetail, MockSummary } from '../../types/api'
import type { RequestDraft } from '../../types/api'
import { confirmDialog } from './ConfirmDialog'
import { openExample } from './ExampleModal'
import { CollectionActions } from './EmptyBits'

type Props = {
  collections: CollectionSummary[]
  initialCollectionId?: string | null
  onOpenDraft: (draft: RequestDraft) => void
}

const DELAYS = [0, 200, 500, 1000, 2000, 5000]
const delayLabel = (ms: number) => ms === 0 ? 'No delay' : ms < 1000 ? `${ms} ms` : `${ms / 1000} s`
const codeClass = (code: number | null) => code == null ? '' : code < 300 ? 'ok' : code < 400 ? 'redirect' : 'bad'
const errorText = (e: unknown, fallback: string) => e instanceof Error ? e.message : fallback

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false)
  return <button type="button" className="outline-button mock-copy" aria-label={label} onClick={async () => {
    try { await navigator.clipboard.writeText(text); setDone(true); window.setTimeout(() => setDone(false), 1400) } catch { /* clipboard blocked: the text is selectable */ }
  }}><Copy size={13} /> {done ? 'Copied' : 'Copy'}</button>
}

/** Mock servers: a collection's saved examples served at their own URL. */
export function MocksPanel({ collections, initialCollectionId, onOpenDraft }: Props) {
  const [mocks, setMocks] = useState<MockSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<MockDetail | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [newCollection, setNewCollection] = useState(initialCollectionId || '')
  const [newDelay, setNewDelay] = useState(0)
  const [newPrivate, setNewPrivate] = useState(false)
  const [name, setName] = useState('')

  const loadList = useCallback(async (select?: string) => {
    try {
      const list = await api.mocks.list()
      setMocks(list)
      setSelectedId(prev => select || (prev && list.some(m => m.id === prev) ? prev : list[0]?.id || null))
    } catch (e) { setError(errorText(e, 'Could not load mock servers.')) } finally { setLoading(false) }
  }, [])
  useEffect(() => { void loadList() }, [loadList])

  const loadDetail = useCallback(async (id: string, quiet = false) => {
    try { const d = await api.mocks.get(id); setDetail(d); if (!quiet) setName(d.name) } catch (e) { if (!quiet) setError(errorText(e, 'Could not open the mock server.')) }
  }, [])
  useEffect(() => { setDetail(null); if (selectedId) void loadDetail(selectedId) }, [selectedId, loadDetail])

  // the call log fills while someone uses the mock: check every few seconds while this panel is open
  useEffect(() => {
    if (!selectedId) return
    const timer = window.setInterval(() => { if (!document.hidden) void loadDetail(selectedId, true) }, 4000)
    return () => window.clearInterval(timer)
  }, [selectedId, loadDetail])

  useEffect(() => {
    if (initialCollectionId) setNewCollection(initialCollectionId)
    else if (!newCollection && collections[0]) setNewCollection(collections[0].id)
  }, [initialCollectionId, collections, newCollection])

  const mocked = useMemo(() => new Set(mocks.map(m => m.collection_id)), [mocks])

  const create = async () => {
    if (!newCollection) { setError('Pick a collection to mock.'); return }
    setCreating(true); setError('')
    try {
      const made = await api.mocks.create({ collection_id: newCollection, delay_ms: newDelay, is_private: newPrivate })
      await loadList(made.id)
    } catch (e) { setError(errorText(e, 'Could not create the mock server.')) } finally { setCreating(false) }
  }

  const update = async (patch: Parameters<typeof api.mocks.update>[1]) => {
    if (!detail) return
    setError('')
    try { const d = await api.mocks.update(detail.id, patch); setDetail(d); setName(d.name); setMocks(prev => prev.map(m => m.id === d.id ? d : m)) }
    catch (e) { setError(errorText(e, 'Could not save the change.')) }
  }

  const remove = async () => {
    if (!detail) return
    if (!(await confirmDialog({ title: `Delete "${detail.name}"?`, message: 'Its URL stops answering. The collection and its examples stay.', confirmLabel: 'Delete', danger: true }))) return
    try { await api.mocks.remove(detail.id); setDetail(null); await loadList() } catch (e) { setError(errorText(e, 'Could not delete the mock server.')) }
  }

  const tryIt = (method: string, path: string, requestName: string, exampleName?: string) => {
    if (!detail) return
    const row = (key: string, value: string) => ({ client_id: crypto.randomUUID(), enabled: true, key, value, description: '' })
    const headers = [
      ...(detail.is_private && detail.mock_key ? [row('x-mock-key', detail.mock_key)] : []),
      ...(exampleName ? [row('x-mock-response-name', exampleName)] : []),
    ]
    onOpenDraft({ name: `Mock · ${requestName}`, method, url: detail.url + path, collection_id: null, editor: { ...defaultEditorValue(), authorization: { type: 'none' }, headers } } as RequestDraft)
  }

  const collectionName = (id: string) => collections.find(c => c.id === id)?.name || ''

  const firstPath = detail?.endpoints[0] ? (detail.endpoints[0].examples[0]?.path || detail.endpoints[0].path) : null
  const snippet = detail && firstPath ? [
    `const res = await fetch("${detail.url}${firstPath}"${detail.is_private && detail.mock_key ? `, {\n  headers: { "x-mock-key": "${detail.mock_key}" },\n}` : ''})`,
    'const data = await res.json()',
  ].join('\n') : ''

  return <main className="runner-panel mocks-panel">
    <header className="runner-head">
      <div>
        <h1>Mock servers</h1>
        <p>A mock server answers with the examples saved in a collection, at its own URL. Build a frontend before the API exists, or test how your app handles errors.</p>
      </div>
    </header>
    <div className="runner-body">
      <section className="runner-config" aria-label="Mock servers">
        <div className="mock-new">
          <h2>New mock server</h2>
          {!collections.length ? (
            <div className="runner-noc">
              <p>A mock serves the examples saved in a collection. Make a collection first, save a response as an example, then come back here.</p>
              <CollectionActions />
            </div>
          ) : <>
          <label className="runner-field"><span>Collection</span>
            <select value={newCollection} onChange={e => setNewCollection(e.target.value)} disabled={!collections.length}>
              {!collections.length && <option value="">No collections yet</option>}
              {collections.map(c => <option key={c.id} value={c.id}>{c.name}{mocked.has(c.id) ? ' (has a mock)' : ''}</option>)}
            </select>
          </label>
          <label className="runner-field"><span>Response delay</span>
            <select value={newDelay} onChange={e => setNewDelay(Number(e.target.value))}>{DELAYS.map(d => <option key={d} value={d}>{delayLabel(d)}</option>)}</select>
          </label>
          <label className="mock-check"><input type="checkbox" checked={newPrivate} onChange={e => setNewPrivate(e.target.checked)} />
            <span>Private<small>Callers must send a key in the <code>x-mock-key</code> header.</small></span></label>
          <button className="primary-button" disabled={creating || !newCollection} onClick={() => void create()}><Plus size={14} /> {creating ? 'Creating…' : 'Create mock server'}</button>
          </>}
        </div>
        <div className="runner-requests mock-list">
          <div className="runner-requests-head"><span>Your mock servers</span><span>{mocks.length}</span></div>
          {loading ? <p className="runner-empty">Loading…</p> : !mocks.length ? <p className="runner-empty">{collections.length ? 'None yet. Pick a collection above.' : 'None yet.'}</p> :
            <ul>{mocks.map(m => <li key={m.id}>
              <button type="button" className={m.id === selectedId ? 'active' : ''} onClick={() => setSelectedId(m.id)}>
                <span className={`mock-dot ${m.is_active ? 'on' : ''}`} title={m.is_active ? 'Running' : 'Off'} />
                <span className="mock-list-text"><strong>{m.name}</strong><small>{m.example_count} example{m.example_count === 1 ? '' : 's'} · {m.collection_name || collectionName(m.collection_id)}</small></span>
              </button>
            </li>)}</ul>}
        </div>
      </section>

      <section className="mock-detail" aria-label="Mock server details">
        {error && <p className="mock-error" role="alert">{error}</p>}
        {!detail ? <div className="mock-empty">
          {selectedId ? <p className="mock-note">Loading…</p> : <>
            <div className="mock-empty-steps">
              <Server size={20} />
              <h2>How a mock server works</h2>
              <ol>
                <li><b>1</b><span>Send a request and choose <strong>Save as example</strong> under the response. Save error responses too, like a 404.</span></li>
                <li><b>2</b><span>Create a mock server for the collection, on the left.</span></li>
                <li><b>3</b><span>Call its URL with the same method and path. It answers with the matching example.</span></li>
              </ol>
            </div>
            <div className="mock-sample" aria-label="Example of a mock call">
              <span className="mock-card-title">What a call looks like</span>
              <pre className="mock-snippet"><span className="m-get">GET</span> /mock/<i>your-id</i>/users/42</pre>
              <div className="mock-sample-arrow">answers with the saved example “Found”</div>
              <pre className="mock-snippet"><b className="ok">200 OK</b>{'\n'}{'{\n  "id": 42,\n  "name": "Ada"\n}'}</pre>
              <pre className="mock-snippet"><span className="m-get">GET</span> /mock/<i>your-id</i>/users/999{'\n'}<b className="bad">404 Not Found</b>  <i>from the “Not found” example</i></pre>
            </div>
          </>}
        </div> : <>
          <div className="mock-title">
            <span className={`mock-dot ${detail.is_active ? 'on' : ''}`} />
            <input aria-label="Mock server name" value={name} maxLength={120} onChange={e => setName(e.target.value)}
              onBlur={() => { if (name.trim() && name.trim() !== detail.name) void update({ name: name.trim() }); else setName(detail.name) }}
              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
            <label className="mock-switch"><input type="checkbox" role="switch" checked={detail.is_active} onChange={e => void update({ is_active: e.target.checked })} />
              <span>{detail.is_active ? 'Running' : 'Off'}</span></label>
            <button className="outline-button danger-text" onClick={() => void remove()}><Trash2 size={13} /> Delete</button>
          </div>
          <p className="mock-sub">Serves the {detail.example_count} example{detail.example_count === 1 ? '' : 's'} saved in <strong>{detail.collection_name}</strong>.</p>
          <div className="mock-url">
            <span className="mock-url-label">URL</span>
            <code aria-label="Mock server URL">{detail.url}</code>
            <CopyButton text={detail.url} label="Copy mock URL" />
          </div>

          <div className="mock-columns">
            <div className="mock-main">
              <h3 className="mock-h">Endpoints <span>{detail.endpoint_count}</span></h3>
              {!detail.endpoints.length ? <p className="mock-note mock-box">No saved examples in {detail.collection_name} yet. Open a request, send it, then choose <strong>Save as example</strong>.</p> :
                <div className="mock-endpoints" role="table" aria-label="Endpoints">
                  {detail.endpoints.map(ep => <div key={ep.request_id} className="mock-endpoint" role="row">
                    <span className={`runner-method m-${ep.method.toLowerCase()}`}>{ep.method}</span>
                    <span className="mock-path" title={ep.request_name}><code>{ep.path}</code><small>{ep.request_name}</small></span>
                    <span className="mock-examples">{ep.examples.map(ex => <button key={ex.id} type="button" className="mock-example" title={`Open the example${ex.path !== ep.path ? ` (answers ${ex.path})` : ''}`} onClick={() => openExample(ex.id)}>
                      <b className={codeClass(ex.status_code)}>{ex.status_code ?? '—'}</b>{ex.name}
                    </button>)}</span>
                    <button type="button" className="outline-button mock-try" onClick={() => tryIt(ep.method, ep.examples[0]?.path || ep.path, ep.request_name)}><Play size={12} /> Try</button>
                  </div>)}
                </div>}
              {detail.requests_without_examples > 0 && <p className="mock-note">{detail.requests_without_examples} request{detail.requests_without_examples === 1 ? ' has' : 's have'} no examples, so the mock does not answer {detail.requests_without_examples === 1 ? 'it' : 'them'} yet.</p>}

              <h3 className="mock-h">Recent calls <span>{detail.calls.length}</span>
                <button type="button" className="quiet-button" onClick={() => void loadDetail(detail.id, true)}><RefreshCw size={12} /> Refresh</button>
                {detail.calls.length > 0 && <button type="button" className="quiet-button" onClick={async () => { await api.mocks.clearCalls(detail.id); void loadDetail(detail.id, true) }}>Clear</button>}
              </h3>
              {!detail.calls.length ? <p className="mock-note mock-box">No calls yet. They show up here as they arrive, from Forge or from any other app.</p> :
                <div className="mock-calls" role="table" aria-label="Recent calls">
                  {detail.calls.map((c, i) => <div key={`${c.at}-${i}`} className="mock-call" role="row">
                    <span className="mock-time">{new Date(c.at).toLocaleTimeString()}</span>
                    <span className={`runner-method m-${c.method.toLowerCase()}`}>{c.method}</span>
                    <code className="mock-call-path" title={c.path}>{c.path}</code>
                    <b className={codeClass(c.status)}>{c.status}</b>
                    <span className="mock-call-example">{c.example ? (c.example_id ? <button type="button" onClick={() => openExample(c.example_id!)}>{c.example}</button> : c.example) : <em>No match</em>}</span>
                  </div>)}
                </div>}
            </div>

            <aside className="mock-side">
              <section className="mock-card">
                <span className="mock-card-title">Settings</span>
                <label className="runner-field"><span>Response delay</span>
                  <select value={detail.delay_ms} onChange={e => void update({ delay_ms: Number(e.target.value) })}>
                    {[...new Set([...DELAYS, detail.delay_ms])].sort((a, b) => a - b).map(d => <option key={d} value={d}>{delayLabel(d)}</option>)}
                  </select>
                </label>
                <label className="mock-check"><input type="checkbox" checked={detail.is_private} onChange={e => void update({ is_private: e.target.checked })} />
                  <span>Private<small>Callers send the key in the <code>x-mock-key</code> header.</small></span></label>
                {detail.is_private && detail.mock_key && <div className="mock-key">
                  <KeyRound size={13} /><code aria-label="Mock key">{detail.mock_key}</code>
                  <div><CopyButton text={detail.mock_key} label="Copy mock key" />
                    <button className="outline-button" onClick={async () => {
                      if (await confirmDialog({ title: 'Make a new key?', message: 'The old key stops working at once.', confirmLabel: 'New key' })) void update({ regenerate_key: true })
                    }}>New key</button></div>
                </div>}
              </section>
              {snippet && <section className="mock-card">
                <span className="mock-card-title">Call it from your app</span>
                <pre className="mock-snippet" aria-label="fetch example">{snippet}</pre>
                <CopyButton text={snippet} label="Copy code" />
              </section>}
              <section className="mock-card">
                <span className="mock-card-title">Pick a response</span>
                <p className="mock-note">Without a header the best match answers, and 2xx examples win a tie. To ask for one:</p>
                <pre className="mock-snippet">x-mock-response-code: 404{'\n'}x-mock-response-name: Not found</pre>
              </section>
            </aside>
          </div>
        </>}
      </section>
    </div>
  </main>
}
