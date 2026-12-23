import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, FileUp, Play, Square, X } from 'lucide-react'
import { runCollection, type RunEvent, type RunResult, type RunSummary } from '../../api'
import type { CollectionSummary, EnvironmentSummary, FolderItem, RequestItem } from '../../types/api'
import { flatFolders, folderPath, requestsInOrder } from '../../utils/folders'
import { CollectionActions } from './EmptyBits'
import { addSampleCollection } from '../../utils/sampleCollection'

type Props = {
  collections: CollectionSummary[]
  requests: RequestItem[]
  folders?: FolderItem[]
  environments: EnvironmentSummary[]
  initialCollectionId?: string | null
  /** Run just this folder (and its folders) of the collection. */
  initialFolderId?: string | null
  onOpenRequest?: (request: RequestItem) => void
}

type DataFile = { name: string; rows: Record<string, unknown>[] }

/** Minimal RFC 4180 CSV: quoted fields, escaped quotes, CRLF. First row is the header. */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = [], field = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field); rows.push(row); row = []; field = ''
    } else field += c
  }
  if (field || row.length) { row.push(field); rows.push(row) }
  const [header, ...body] = rows.filter(r => r.some(cell => cell.trim()))
  if (!header) return []
  return body.map(r => Object.fromEntries(header.map((key, i) => [key.trim(), r[i] ?? ''])))
}

/** The last runs, kept in this browser (the server does not store runs). */
type RecentRun = { at: string; collectionId: string; folderId: string | null; name: string; environment: string | null; total: number; failed: number; passed: number; testsFailed: number; durationMs: number; stopped: boolean }
const RECENT_KEY = 'forge.recentRuns'
const MAX_RECENT = 8
function loadRecent(): RecentRun[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
function saveRecent(runs: RecentRun[]) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(runs.slice(0, MAX_RECENT))) } catch { /* storage full or blocked */ }
}
const testCount = (script?: string | null) => (script?.match(/pm\.test\(/g) || []).length
const fmtDuration = (ms: number) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  const d = Math.floor(s / 86400)
  return d === 1 ? 'yesterday' : d < 7 ? `${d} days ago` : new Date(iso).toLocaleDateString()
}

function SampleButton() {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  return <>
    {failed && <span className="bad">{failed}</span>}
    <button type="button" className="primary-button" disabled={busy}
      onClick={async () => { setBusy(true); setFailed(''); try { await addSampleCollection() } catch (e) { setFailed(e instanceof Error ? e.message : 'Could not add it.') } finally { setBusy(false) } }}>
      {busy ? 'Adding…' : 'Try a sample collection'}
    </button>
  </>
}

const statusClass = (r: RunResult) => r.error || (r.status_code ?? 0) >= 400 || r.failed ? 'bad' : 'ok'

export function RunnerPanel({ collections, requests, folders = [], environments, initialCollectionId, initialFolderId, onOpenRequest }: Props) {
  const [collectionId, setCollectionId] = useState(initialCollectionId || collections[0]?.id || '')
  const [folderId, setFolderId] = useState<string>(initialFolderId || '')
  const [order, setOrder] = useState<string[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [environment, setEnvironment] = useState<string>('active')
  const [iterations, setIterations] = useState(1)
  const [delay, setDelay] = useState(0)
  const [stopOnFailure, setStopOnFailure] = useState(false)
  const [data, setData] = useState<DataFile | null>(null)
  const [dataError, setDataError] = useState<string | null>(null)

  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [total, setTotal] = useState(0)
  const [results, setResults] = useState<RunResult[]>([])
  const [summary, setSummary] = useState<RunSummary | null>(null)
  const [filter, setFilter] = useState<'all' | 'failed'>('all')
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [recent, setRecent] = useState<RecentRun[]>(loadRecent)
  const abort = useRef<AbortController | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => { if (initialCollectionId) setCollectionId(initialCollectionId) }, [initialCollectionId])
  useEffect(() => { if (!collectionId && collections[0]) setCollectionId(collections[0].id) }, [collections, collectionId])

  const inCollection = useMemo(
    () => collectionId ? requestsInOrder(requests, folders, collectionId, folderId && folders.some(f => f.id === folderId && f.collection_id === collectionId) ? folderId : null) : [],
    [requests, folders, collectionId, folderId],
  )
  const collectionFolders = useMemo(() => collectionId ? flatFolders(folders, collectionId) : [], [folders, collectionId])
  // Reset order/selection when the collection (or its requests) change.
  useEffect(() => {
    setOrder(inCollection.map(r => r.id))
    setSelected(new Set(inCollection.map(r => r.id)))
  }, [inCollection])
  useEffect(() => () => abort.current?.abort(), [])

  const byId = useMemo(() => new Map(inCollection.map(r => [r.id, r])), [inCollection])
  const runList = order.filter(id => selected.has(id) && byId.has(id))
  const effectiveIterations = data ? data.rows.length : iterations

  const move = (index: number, delta: number) => setOrder(prev => {
    const next = [...prev]
    const target = index + delta
    if (target < 0 || target >= next.length) return prev
    ;[next[index], next[target]] = [next[target], next[index]]
    return next
  })

  const loadData = async (file: File) => {
    setDataError(null)
    try {
      const text = await file.text()
      const rows = file.name.toLowerCase().endsWith('.json') ? JSON.parse(text) : parseCsv(text)
      if (!Array.isArray(rows) || !rows.length || rows.some(r => typeof r !== 'object' || r === null || Array.isArray(r))) {
        throw new Error('Use a CSV with a header row, or a JSON array of objects.')
      }
      if (rows.length > 1000) throw new Error('At most 1000 rows.')
      setData({ name: file.name, rows })
    } catch (e) {
      setData(null)
      setDataError(e instanceof Error ? e.message : 'Could not read the file.')
    }
  }

  const start = async () => {
    if (!collectionId || !runList.length) return
    const controller = new AbortController()
    abort.current = controller
    setRunning(true); setError(null); setResults([]); setSummary(null); setOpen(new Set()); setFilter('all')
    setTotal(runList.length * effectiveIterations)
    try {
      await runCollection(collectionId, {
        request_ids: runList,
        environment_id: environment !== 'active' && environment !== 'none' ? environment : null,
        use_no_environment: environment === 'none',
        iterations: data ? 1 : iterations,
        delay_ms: delay,
        stop_on_failure: stopOnFailure,
        data: data?.rows ?? null,
      }, (event: RunEvent) => {
        if (event.type === 'result') setResults(prev => [...prev, event])
        else if (event.type === 'done') {
          setSummary(event.summary)
          const folderName = folderId ? folders.find(f => f.id === folderId)?.name : null
          const entry: RecentRun = {
            at: new Date().toISOString(), collectionId, folderId: folderId || null,
            name: [collections.find(c => c.id === collectionId)?.name || event.summary.collection_name, folderName].filter(Boolean).join(' / '),
            environment: event.summary.environment, total: event.summary.total_requests, failed: event.summary.failed_requests,
            passed: event.summary.tests_passed, testsFailed: event.summary.tests_failed, durationMs: event.summary.duration_ms, stopped: !!event.summary.stopped_early,
          }
          setRecent(prev => { const next = [entry, ...prev].slice(0, MAX_RECENT); saveRecent(next); return next })
        }
        else if (event.type === 'error') setError(event.message)
      }, controller.signal)
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : 'The run failed.')
    } finally {
      setRunning(false)
      abort.current = null
    }
  }

  const stop = () => abort.current?.abort()

  const passed = results.reduce((n, r) => n + r.passed, 0)
  const failedTests = results.reduce((n, r) => n + r.failed, 0)
  const failedRequests = results.filter(r => r.error || (r.status_code ?? 0) >= 400).length
  const shown = results.map((r, i) => [r, i] as const).filter(([r]) => filter === 'all' || statusClass(r) === 'bad')
  const progress = total ? Math.min(100, Math.round((results.length / total) * 100)) : 0
  const idle = !results.length && !running && !error && !summary
  const envLabel = environment === 'none' ? 'No environment' : environment === 'active' ? (environments.find(e => e.is_active) ? `${environments.find(e => e.is_active)!.name} (active environment)` : 'No active environment') : `${environments.find(e => e.id === environment)?.name || 'Chosen'} environment`

  return (
    <main className="runner-panel">
      <header className="runner-head">
        <div>
          <h1>Collection runner</h1>
          <p>Runs the requests in order with their scripts and tests. Variables set with <code>pm.variables</code> carry over to the next request.</p>
        </div>
      </header>

      <div className="runner-body">
        <section className="runner-config" aria-label="Run settings">
          {!collections.length ? (
            <div className="runner-noc">
              <strong>Nothing to run yet</strong>
              <p>The runner sends the saved requests of one collection in order. Make a collection, or import one from Postman, then pick it here.</p>
              <CollectionActions />
            </div>
          ) : <>
          <label className="runner-field">
            <span>Collection</span>
            <select value={collectionId} onChange={e => { setCollectionId(e.target.value); setFolderId('') }} disabled={running}>
              {!collections.length && <option value="">No collections yet</option>}
              {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          {collectionFolders.length > 0 && <label className="runner-field">
            <span>Folder</span>
            <select value={folderId} onChange={e => setFolderId(e.target.value)} disabled={running}>
              <option value="">Whole collection</option>
              {collectionFolders.map(({ folder, depth }) => <option key={folder.id} value={folder.id}>{'\u00a0\u00a0'.repeat(depth)}{folder.name}</option>)}
            </select>
          </label>}

          <div className="runner-requests">
            <div className="runner-requests-head">
              <span>Requests · {runList.length}/{inCollection.length}</span>
              {inCollection.length > 0 && (
                <button type="button" disabled={running} onClick={() => setSelected(selected.size === inCollection.length ? new Set() : new Set(inCollection.map(r => r.id)))}>
                  {selected.size === inCollection.length ? 'Deselect all' : 'Select all'}
                </button>
              )}
            </div>
            {!inCollection.length && <p className="runner-empty">{folderId ? 'This folder has no saved requests.' : 'This collection has no saved requests.'}</p>}
            <ol>
              {order.filter(id => byId.has(id)).map((id, index) => {
                const r = byId.get(id)!
                return (
                  <li key={id} className={selected.has(id) ? '' : 'off'}>
                    <input type="checkbox" aria-label={`Include ${r.name}`} checked={selected.has(id)} disabled={running}
                      onChange={() => setSelected(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })} />
                    <span className={`runner-method m-${r.method.toLowerCase()}`}>{r.method}</span>
                    <span className="runner-name" title={[...folderPath(folders, r.folder_id).map(f => f.name), r.url].join(' / ')}>{r.name}</span>
                    <span className="runner-move">
                      <button type="button" aria-label="Move up" disabled={running || index === 0} onClick={() => move(index, -1)}><ArrowUp size={12} /></button>
                      <button type="button" aria-label="Move down" disabled={running || index === order.length - 1} onClick={() => move(index, 1)}><ArrowDown size={12} /></button>
                    </span>
                  </li>
                )
              })}
            </ol>
          </div>

          <label className="runner-field">
            <span>Environment</span>
            <select value={environment} onChange={e => setEnvironment(e.target.value)} disabled={running}>
              <option value="active">Active environment</option>
              <option value="none">No environment</option>
              {environments.map(env => <option key={env.id} value={env.id}>{env.name}</option>)}
            </select>
          </label>

          <div className="runner-row">
            <label className="runner-field">
              <span>Iterations</span>
              <input type="number" min={1} max={100} value={data ? data.rows.length : iterations} disabled={running || !!data}
                onChange={e => setIterations(Math.max(1, Math.min(100, Number(e.target.value) || 1)))} />
            </label>
            <label className="runner-field">
              <span>Delay (ms)</span>
              <input type="number" min={0} max={10000} step={100} value={delay} disabled={running}
                onChange={e => setDelay(Math.max(0, Math.min(10000, Number(e.target.value) || 0)))} />
            </label>
          </div>

          <div className="runner-field">
            <span>Data file</span>
            {data ? (
              <div className="runner-file">
                <FileUp size={14} /><span>{data.name} · {data.rows.length} rows</span>
                <button type="button" aria-label="Remove data file" disabled={running} onClick={() => setData(null)}><X size={13} /></button>
              </div>
            ) : (
              <button type="button" className="runner-file pick" disabled={running} onClick={() => fileInput.current?.click()}>
                <FileUp size={14} /> Select CSV or JSON
              </button>
            )}
            <input ref={fileInput} type="file" accept=".csv,.json,text/csv,application/json" hidden
              onChange={e => { const f = e.target.files?.[0]; if (f) loadData(f); e.target.value = '' }} />
            <small>One iteration per row. Columns become <code>{'{{variables}}'}</code> and <code>pm.iterationData</code>.</small>
            {dataError && <small className="runner-error-text">{dataError}</small>}
          </div>

          <label className="runner-check">
            <input type="checkbox" checked={stopOnFailure} disabled={running} onChange={e => setStopOnFailure(e.target.checked)} />
            Stop the run when a request or test fails
          </label>

          {running ? (
            <button type="button" className="runner-start stop" onClick={stop}><Square size={13} /> Stop run</button>
          ) : (
            <button type="button" className="runner-start" disabled={!runList.length} onClick={start}>
              <Play size={13} /> Run {runList.length} request{runList.length === 1 ? '' : 's'}{effectiveIterations > 1 ? ` × ${effectiveIterations}` : ''}
            </button>
          )}
          </>}
        </section>

        <section className={`runner-results ${idle ? 'idle' : ''}`} aria-label="Run results" aria-live="polite">
          {!results.length && !running && !error && !summary && (
            <div className="empty-split runner-empty-split">
              <div className="es-text">
                <strong>No run yet</strong>
                <p>{collections.length ? 'Pick the requests and settings on the left, then run.' : 'Once a collection has saved requests, run them from the left.'} Each request shows up here as it finishes, with its status, time and test results.</p>
                <ul>
                  <li><span>Data file</span>a CSV or JSON row per iteration</li>
                  <li><span>Variables</span>set in one request, used by the next</li>
                </ul>
              </div>
              <div className="es-ghost" aria-hidden="true">
                <div className="es-ghost-head"><span>3 requests</span><span className="bad">1 failed</span><span className="ok">3 tests passed</span><span className="es-sample">Sample</span></div>
                {[['GET', 'List users', '200', '84 ms', 'ok'], ['POST', 'Create user', '201', '212 ms', 'ok'], ['DELETE', 'Remove user', '404', '61 ms', 'bad']].map(([m, n, s, t, k]) => (
                  <div className="es-run" key={n}><span className={`es-mark ${k}`}>{k === 'ok' ? '✓' : '✕'}</span><b className={`method-${m.toLowerCase()}`}>{m}</b><span className="es-name">{n}</span><span className={k}>{s}</span><span>{t}</span></div>
                ))}
              </div>
            </div>
          )}
          {idle && runList.length > 0 && (
            <div className="runner-card fill">
              <div className="runner-card-head">
                <strong>Run order</strong>
                <span>{runList.length} request{runList.length === 1 ? '' : 's'}{effectiveIterations > 1 ? ` × ${effectiveIterations} iterations` : ''}</span>
                <span>{runList.reduce((n, id) => n + testCount(byId.get(id)?.test_script), 0) || 'no'} tests</span>
                {delay > 0 && <span>{delay} ms between requests</span>}
              </div>
              <ol className="runner-plan">
                {runList.map((id, i) => {
                  const r = byId.get(id)!
                  const path = folderPath(folders, r.folder_id).map(f => f.name).join(' / ')
                  const tests = testCount(r.test_script)
                  return <li key={id}>
                    <span className="runner-plan-n">{i + 1}</span>
                    <b className={`method-${r.method.toLowerCase()}`}>{r.method}</b>
                    <span className="runner-plan-name">
                      <button type="button" onClick={() => onOpenRequest?.(r)} title="Open this request">{r.name}</button>
                      <small>{path ? `${path} · ` : ''}{r.url || 'No URL'}</small>
                    </span>
                    <span className="runner-plan-tests">{tests ? `${tests} test${tests === 1 ? '' : 's'}` : r.pre_request_script?.trim() ? 'script' : ''}</span>
                  </li>
                })}
              </ol>
              <div className="runner-card-foot">
                <span>{envLabel}</span>
                <span>{data ? `${data.rows.length} rows from ${data.name}` : `${iterations} iteration${iterations === 1 ? '' : 's'}`}</span>
                <span>{delay ? `${delay} ms delay` : 'no delay'}</span>
                <span>{stopOnFailure ? 'stops at the first failure' : 'keeps going after a failure'}</span>
                <button type="button" className="primary-button" onClick={() => void start()}><Play size={13} /> Run {runList.length} request{runList.length === 1 ? '' : 's'}{effectiveIterations > 1 ? ` × ${effectiveIterations}` : ''}</button>
              </div>
            </div>
          )}
          {idle && !collections.length && (
            <div className="runner-card fill">
              <div className="runner-card-ghost" aria-hidden="true">
              <div className="runner-card-head"><strong>Run order</strong><span>4 requests</span><span>6 tests</span><span className="es-sample">Sample</span></div>
              <ol className="runner-plan">
                {[['GET', 'List users', 'Users', '/users', 3], ['GET', 'Get user', 'Users', '/users/1', 3], ['POST', 'Create post', 'Posts', '/posts', 1], ['GET', 'Get todo', '', '/todos/1', 1]].map(([m, n, f, u, t], i) => (
                  <li key={String(n)}>
                    <span className="runner-plan-n">{i + 1}</span>
                    <b className={`method-${String(m).toLowerCase()}`}>{m}</b>
                    <span className="runner-plan-name"><span className="runner-plan-title">{n}</span><small>{f ? `${f} · ` : ''}{'{{base_url}}'}{u}</small></span>
                    <span className="runner-plan-tests">{t} test{t === 1 ? '' : 's'}</span>
                  </li>
                ))}
              </ol>
              </div>
              <div className="runner-card-foot">
                <span>Want to see it work first? Add a small sample collection (a free test API, with folders and tests) and run it.</span>
                <SampleButton />
              </div>
            </div>
          )}
          {idle && recent.some(r => collections.some(c => c.id === r.collectionId)) && (
            <div className="runner-card recent">
              <div className="runner-card-head"><strong>Recent runs</strong><span>in this browser</span></div>
              <ul className="runner-recent">
                {recent.filter(r => collections.some(c => c.id === r.collectionId)).map(r => {
                  const bad = r.failed > 0 || r.testsFailed > 0
                  return <li key={r.at}>
                    <button type="button" title="Set the runner up like this run" onClick={() => { setCollectionId(r.collectionId); setFolderId(r.folderId && folders.some(f => f.id === r.folderId) ? r.folderId : '') }}>
                      <span className={`es-mark ${bad ? 'bad' : 'ok'}`}>{bad ? '✕' : '✓'}</span>
                      <span className="runner-recent-name">{r.name}{r.environment ? <small> · {r.environment}</small> : null}</span>
                      <span className="runner-recent-stat">{r.total} request{r.total === 1 ? '' : 's'}{r.failed ? <em className="bad"> · {r.failed} failed</em> : null}</span>
                      <span className="runner-recent-stat">{r.passed + r.testsFailed ? <>{r.passed} passed{r.testsFailed ? <em className="bad"> · {r.testsFailed} failed</em> : null}</> : 'no tests'}</span>
                      <span className="runner-recent-stat">{fmtDuration(r.durationMs)}</span>
                      <span className="runner-recent-when">{r.stopped ? 'stopped · ' : ''}{ago(r.at)}</span>
                    </button>
                  </li>
                })}
              </ul>
            </div>
          )}
          {error && <div className="runner-banner bad">{error}</div>}
          {(results.length > 0 || running) && (
            <>
              <div className="runner-stats">
                <div><strong>{results.length}{running && total ? ` / ${total}` : ''}</strong><span>requests</span></div>
                <div className={failedRequests ? 'bad' : ''}><strong>{failedRequests}</strong><span>failed requests</span></div>
                <div className="ok"><strong>{passed}</strong><span>tests passed</span></div>
                <div className={failedTests ? 'bad' : ''}><strong>{failedTests}</strong><span>tests failed</span></div>
                {summary && <div><strong>{summary.duration_ms < 1000 ? `${Math.round(summary.duration_ms)} ms` : `${(summary.duration_ms / 1000).toFixed(1)} s`}</strong><span>total time</span></div>}
              </div>
              {running && <div className="runner-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${progress}%` }} /></div>}
              {summary?.stopped_early && <div className="runner-banner warn">{summary.stopped_early}</div>}
              {!running && summary && !summary.stopped_early && (
                <div className={`runner-banner ${failedRequests || failedTests ? 'bad' : 'good'}`}>
                  {failedRequests || failedTests
                    ? `Finished with problems${summary.environment ? ` · ${summary.environment}` : ''}.`
                    : `All requests and tests passed${summary.environment ? ` · ${summary.environment}` : ''}.`}
                </div>
              )}
              <div className="runner-filter">
                <button type="button" className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All</button>
                <button type="button" className={filter === 'failed' ? 'active' : ''} onClick={() => setFilter('failed')}>Failed only</button>
              </div>
              <ul className="runner-list">
                {shown.map(([r, i]) => {
                  const expandable = r.tests.length > 0 || !!r.error || !!r.script_error
                  const isOpen = open.has(i)
                  const saved = byId.get(r.request_id)
                  return (
                    <li key={i} className={statusClass(r)}>
                      <button type="button" className="runner-item" disabled={!expandable}
                        onClick={() => setOpen(prev => { const next = new Set(prev); if (next.has(i)) next.delete(i); else next.add(i); return next })}>
                        {expandable ? (isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : <span className="runner-spacer" />}
                        {effectiveIterations > 1 && <span className="runner-iter">#{r.iteration + 1}</span>}
                        <span className={`runner-method m-${r.method.toLowerCase()}`}>{r.method}</span>
                        <span className="runner-name">{r.name}</span>
                        <span className="runner-status">{r.status_code ?? (r.error ? 'Not sent' : '—')}</span>
                        <span className="runner-time">{Math.round(r.duration_ms)} ms</span>
                        {r.tests.length > 0 && <span className={`runner-tests ${r.failed ? 'bad' : 'ok'}`}>{r.passed}/{r.tests.length}</span>}
                      </button>
                      {isOpen && (
                        <div className="runner-detail">
                          {r.error && <p className="runner-error-text">{r.error}</p>}
                          {r.script_error && <p className="runner-error-text">Script error: {r.script_error}</p>}
                          {r.tests.map((t, k) => (
                            <div key={k} className={`runner-test ${t.skipped ? 'skip' : t.passed ? 'ok' : 'bad'}`}>
                              <span>{t.skipped ? 'SKIP' : t.passed ? 'PASS' : 'FAIL'}</span>
                              <div><strong>{t.name}</strong>{t.error && <code>{t.error}</code>}</div>
                            </div>
                          ))}
                          {saved && onOpenRequest && <button type="button" className="runner-open" onClick={() => onOpenRequest(saved)}>Open request</button>}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </section>
      </div>
    </main>
  )
}
