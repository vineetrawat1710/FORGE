import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, Download, FileUp, Link2, Play, RotateCcw, Sparkles, Square, Trash2, Wand2, X } from 'lucide-react'
import { api, runApiCheck, type CheckEvent, type RunResult, type RunSummary } from '../../api'
import type { ApiCheck, ApiCheckEndpoint, ApiCheckFix, ApiCheckSummary, RequestItem, RunReport } from '../../types/api'
import { notify } from '../../workspaces'
import { RunReportCard, RunResultList, ago, fmtDuration, resultBad } from './RunViews'

type Props = {
  requests: RequestItem[]
  canEdit: boolean
  onRefresh: () => void | Promise<void>
  onOpenRequest?: (request: RequestItem) => void
  onOpenMonitors?: () => void
}

type Source = 'link' | 'paste' | 'file'

const SAMPLE_URL = 'https://petstore3.swagger.io/api/v3/openapi.json'

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function docsVerdict(e: ApiCheckEndpoint | undefined, r: RunResult): { text: string; ok: boolean } {
  if (r.error) return { text: 'not sent', ok: false }
  const code = r.status_code ?? 0
  if (e?.expected_status) return code === e.expected_status ? { text: 'matches docs', ok: true } : { text: `docs say ${e.expected_status}`, ok: false }
  return code >= 200 && code < 300 ? { text: 'as expected', ok: true } : { text: 'docs say 2xx', ok: false }
}

function toMarkdown(check: ApiCheck, results: RunResult[], summary: RunSummary | null, report: RunReport | null): string {
  const byRequest = new Map(Object.entries(check.request_ids).map(([k, v]) => [v, check.endpoints.find(e => e.key === k)]))
  const lines = [`# API check: ${check.title}`, '']
  if (check.source) lines.push(`Docs: ${check.source}`, '')
  if (summary) lines.push(`${summary.total_requests} requests · ${summary.failed_requests} failed · ${summary.tests_passed} tests passed · ${summary.tests_failed} failed · ${fmtDuration(summary.duration_ms)}`, '')
  if (report) {
    lines.push(`## ${report.title}`, '')
    report.points.forEach(p => lines.push(`- **${p.kind}**: ${p.text}${p.requests?.length ? ` (${p.requests.join(', ')})` : ''}`))
    lines.push('')
  }
  lines.push('| | Method | Endpoint | Status | Docs | Tests | Time |', '|---|---|---|---|---|---|---|')
  results.forEach(r => {
    const v = docsVerdict(byRequest.get(r.request_id), r)
    lines.push(`| ${resultBad(r) ? '✕' : '✓'} | ${r.method} | ${r.name} | ${r.status_code ?? 'not sent'} | ${v.text} | ${r.tests.length ? `${r.passed}/${r.tests.length}` : '—'} | ${Math.round(r.duration_ms)} ms |`)
  })
  const failing = results.filter(resultBad)
  if (failing.length) {
    lines.push('', '## Failures', '')
    failing.forEach(r => {
      lines.push(`### ${r.method} ${r.name}`, '', `\`${r.url}\``, '')
      if (r.error) lines.push(`- ${r.error}`)
      r.tests.filter(t => !t.passed && !t.skipped).forEach(t => lines.push(`- ${t.name}${t.error ? `: ${t.error}` : ''}`))
      lines.push('')
    })
  }
  return lines.join('\n')
}

export function ApiCheckPanel({ requests, canEdit, onRefresh, onOpenRequest, onOpenMonitors }: Props) {
  const [source, setSource] = useState<Source>('link')
  const [url, setUrl] = useState('')
  const [text, setText] = useState('')
  const [file, setFile] = useState<{ name: string; content: string } | null>(null)
  const [reading, setReading] = useState(false)
  const [readError, setReadError] = useState('')

  const [past, setPast] = useState<ApiCheckSummary[]>([])
  const [check, setCheck] = useState<ApiCheck | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [destructive, setDestructive] = useState(false)

  const [running, setRunning] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [total, setTotal] = useState(0)
  const [results, setResults] = useState<RunResult[]>([])
  const [summary, setSummary] = useState<RunSummary | null>(null)
  const [runId, setRunId] = useState<string | null>(null)
  const [report, setReport] = useState<RunReport | null>(null)
  const [filter, setFilter] = useState<'all' | 'failed'>('all')
  const [fix, setFix] = useState<ApiCheckFix | null>(null)
  const [fixing, setFixing] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const loadPast = () => api.checks.list().then(setPast).catch(() => { /* convenience only */ })
  useEffect(() => { void loadPast() }, [])
  useEffect(() => () => abort.current?.abort(), [])

  const show = (c: ApiCheck) => {
    setCheck(c); setFix(null); setError(null); setStatus('')
    setValues(Object.fromEntries(c.inputs.map(i => [i.key, i.value || ''])))
    if (c.run) {
      setResults(c.run.results as RunResult[]); setTotal(c.run.results.length); setRunId(c.run.id); setReport(c.run.ai_summary)
      setSummary({ run_id: c.run.id, collection_name: c.run.collection_name, environment: c.run.environment, iterations: 1, total_requests: c.run.total_requests,
        failed_requests: c.run.failed_requests, tests_passed: c.run.tests_passed, tests_failed: c.run.tests_failed, duration_ms: c.run.duration_ms, stopped_early: c.run.stopped_early })
      setFilter(c.run.passed ? 'all' : 'failed')
    } else { setResults([]); setSummary(null); setRunId(null); setReport(null); setFilter('all') }
  }

  const read = () => readFrom(source === 'link' ? { url: url.trim() } : source === 'paste' ? { content: text } : { content: file?.content || '', filename: file?.name })
  const readFrom = async (value: { url?: string; content?: string; filename?: string }) => {
    setReading(true); setReadError('')
    try {
      const c = await api.checks.read(value)
      show(c)
      void loadPast()
    } catch (e) { setReadError(e instanceof Error ? e.message : 'Could not read the docs.') } finally { setReading(false) }
  }

  const pickFile = async (f: File) => {
    setReadError('')
    if (f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf') { setReadError('PDFs can’t be read yet. Copy the text out of the PDF and paste it, or use the OpenAPI/Swagger file.'); return }
    if (f.size > 5 * 1024 * 1024) { setReadError('The file is over 5 MB.'); return }
    setFile({ name: f.name, content: await f.text() })
  }

  const run = async (only: string[] | null = null) => {
    if (!check) return
    const controller = new AbortController()
    abort.current = controller
    const count = only?.length ?? check.endpoints.filter(e => destructive || !e.destructive).length
    setRunning(true); setError(null); setResults([]); setSummary(null); setRunId(null); setReport(null); setFilter('all'); setStatus(''); setTotal(count)
    if (!only) setFix(null)
    let finished: ApiCheck | null = null
    try {
      await runApiCheck(check.id, { values, include_destructive: destructive, only }, (event: CheckEvent) => {
        if (event.type === 'result') setResults(prev => [...prev, event])
        else if (event.type === 'start') setTotal(event.requests.length)
        else if (event.type === 'done') { setSummary(event.summary); setRunId(event.summary.run_id || null) }
        else if (event.type === 'status') setStatus(event.message)
        else if (event.type === 'report') finished = event.check
        else if (event.type === 'error') setError(event.message)
      }, controller.signal)
      if (finished) {
        const c = finished as ApiCheck
        setCheck(c); setReport(c.run?.ai_summary ?? null)
        if (c.run && !c.run.passed) setFilter('failed')
      }
      void onRefresh(); void loadPast()
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : 'The check failed.')
    } finally { setRunning(false); setStatus(''); abort.current = null }
  }

  const fixAndRerun = async () => {
    if (!check) return
    setFixing(true); setError(null)
    try {
      const r = await api.checks.fix(check.id)
      setFix(r)
      if (r.keys.length) { void onRefresh(); await run(r.keys) }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not fix them.') } finally { setFixing(false) }
  }

  const monitor = async () => {
    if (!check?.collection_id) return
    try {
      await api.monitors.create({ collection_id: check.collection_id, environment_id: check.environment_id, interval_minutes: 60, name: `${check.title} check` })
      notify('Monitor created: it runs every hour and alerts you when something breaks.')
      onOpenMonitors?.()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create the monitor.') }
  }

  const endpointByRequest = useMemo(() => new Map(Object.entries(check?.request_ids || {}).map(([k, v]) => [v, check?.endpoints.find(e => e.key === k)])), [check])
  const planned = check?.endpoints || []
  const willRun = planned.filter(e => destructive || !e.destructive)
  const skipped = planned.length - willRun.length
  const missing = (check?.inputs || []).filter(i => i.required && !values[i.key]?.trim())
  const failedRequests = results.filter(r => r.error || (r.status_code ?? 0) >= 400).length
  const passedTests = results.reduce((n, r) => n + r.passed, 0)
  const failedTests = results.reduce((n, r) => n + r.failed, 0)
  const matching = results.filter(r => docsVerdict(endpointByRequest.get(r.request_id), r).ok).length
  const progress = total ? Math.min(100, Math.round((results.length / total) * 100)) : 0
  const canRead = source === 'link' ? /^https?:\/\/\S+$/.test(url.trim()) : source === 'paste' ? text.trim().length > 20 : !!file

  return (
    <main className="runner-panel check-panel">
      <header className="runner-head">
        <div>
          <h1>API check</h1>
          <p>Give Forge your API’s docs. It finds every endpoint, runs them all in order (create, read, update, delete) and shows what doesn’t match the docs.</p>
        </div>
      </header>

      <div className="runner-body">
        <section className="runner-config" aria-label="Check settings">
          {!check ? <>
            <div className="runner-field">
              <span>Docs</span>
              <div className="check-tabs" role="tablist">
                {(['link', 'paste', 'file'] as Source[]).map(s => (
                  <button key={s} type="button" role="tab" aria-selected={source === s} className={source === s ? 'active' : ''} onClick={() => { setSource(s); setReadError('') }}>
                    {s === 'link' ? 'Link' : s === 'paste' ? 'Paste' : 'File'}
                  </button>
                ))}
              </div>
            </div>
            {source === 'link' && (
              <label className="runner-field">
                <span>Docs link</span>
                <input type="url" value={url} placeholder="https://api.example.com/openapi.json" onChange={e => setUrl(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && canRead && !reading) void read() }} />
                <small>An OpenAPI/Swagger link is read exactly. Any other docs page is read by Forge AI. <button type="button" className="link-button" onClick={() => setUrl(SAMPLE_URL)}>Try the Petstore</button></small>
              </label>
            )}
            {source === 'paste' && (
              <label className="runner-field">
                <span>Docs text</span>
                <textarea className="check-paste" value={text} onChange={e => setText(e.target.value)} placeholder={'Paste an OpenAPI document, a README, or the text of a docs page.\n\nGET /users/{id}  Returns a user\nPOST /users  Creates a user …'} />
              </label>
            )}
            {source === 'file' && (
              <div className="runner-field">
                <span>Docs file</span>
                {file ? (
                  <div className="runner-file"><FileUp size={14} /><span>{file.name}</span><button type="button" aria-label="Remove file" onClick={() => setFile(null)}><X size={13} /></button></div>
                ) : (
                  <button type="button" className="runner-file pick" onClick={() => fileInput.current?.click()}><FileUp size={14} /> OpenAPI, Swagger, Markdown or text</button>
                )}
                <input ref={fileInput} type="file" hidden accept=".json,.yaml,.yml,.md,.markdown,.txt,.html,.htm,.pdf" onChange={e => { const f = e.target.files?.[0]; if (f) void pickFile(f); e.target.value = '' }} />
              </div>
            )}
            {readError && <small className="runner-error-text">{readError}</small>}
            {!canEdit && <small className="runner-error-text">Viewers can’t run checks in this workspace: a check creates a collection.</small>}
            <button type="button" className="runner-start" disabled={!canRead || reading || !canEdit} onClick={() => void read()}>
              <Sparkles size={13} /> {reading ? 'Reading the docs…' : 'Read the docs'}
            </button>
            {reading && <small className="check-hint">Long docs are read in parts; this can take a minute.</small>}
            {!past.length && (
              <ul className="check-reads">
                <li><b>OpenAPI 3 / Swagger 2</b><span>JSON or YAML, read exactly</span></li>
                <li><b>Docs pages</b><span>any page that lists endpoints, read by Forge AI</span></li>
                <li><b>README, Markdown</b><span>endpoint lists, cURL examples</span></li>
              </ul>
            )}

            {past.length > 0 && (
              <div className="runner-requests check-past">
                <div className="runner-requests-head"><span>Earlier checks</span></div>
                <ol>
                  {past.map(p => (
                    <li key={p.id}>
                      <span className={`es-mark ${!p.last_run ? '' : p.last_run.passed ? 'ok' : 'bad'}`}>{!p.last_run ? '•' : p.last_run.passed ? '✓' : '✕'}</span>
                      <button type="button" className="check-past-name" onClick={async () => { try { show(await api.checks.get(p.id)) } catch (e) { setReadError(e instanceof Error ? e.message : 'Could not open it.') } }}>
                        {p.title}<small>{p.endpoints} endpoints · {ago(p.last_run?.at || p.created_at)}</small>
                      </button>
                      {canEdit && <button type="button" className="check-past-del" aria-label={`Delete ${p.title}`} onClick={async () => { await api.checks.remove(p.id).catch(() => undefined); void loadPast() }}><Trash2 size={12} /></button>}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </> : <>
            <div className="check-title">
              <strong>{check.title}</strong>
              <small>{planned.length} endpoint{planned.length === 1 ? '' : 's'} · {check.kind === 'openapi' ? 'from the OpenAPI spec' : 'read by Forge AI'}</small>
              <button type="button" className="link-button" disabled={running} onClick={() => { setCheck(null); setResults([]); setSummary(null); setFix(null); setError(null) }}>New check</button>
            </div>
            {check.inputs.map(input => (
              <label key={input.key} className="runner-field">
                <span>{input.label}{input.required ? '' : ' (optional)'}</span>
                <input type={input.secret ? 'password' : 'text'} value={values[input.key] ?? ''} disabled={running} autoComplete="off"
                  placeholder={input.secret && check.environment_id ? 'Saved, leave blank to keep' : input.key === 'baseUrl' ? 'https://api.example.com' : ''}
                  onChange={e => setValues(v => ({ ...v, [input.key]: e.target.value }))} />
                <small>{input.hint}</small>
              </label>
            ))}
            {skipped > 0 || planned.some(e => e.destructive) ? (
              <label className="runner-check">
                <input type="checkbox" checked={destructive} disabled={running} onChange={e => setDestructive(e.target.checked)} />
                Include destructive calls ({planned.filter(e => e.destructive).length}: delete, cancel, pay…)
              </label>
            ) : null}
            {check.notes.map((n, i) => <small key={i} className="check-hint">{n}</small>)}
            {running ? (
              <button type="button" className="runner-start stop" onClick={() => abort.current?.abort()}><Square size={13} /> Stop</button>
            ) : (
              <button type="button" className="runner-start" disabled={!willRun.length || missing.length > 0 || !canEdit} onClick={() => void run()}>
                <Play size={13} /> Check {willRun.length} endpoint{willRun.length === 1 ? '' : 's'}
              </button>
            )}
            {missing.length > 0 && <small className="check-hint">Fill in {missing.map(m => m.label).join(', ')} first.</small>}
            <small className="check-hint">The requests go into a collection “{check.title} · API check” with an environment for these values; the token is saved as a secret.</small>
          </>}
        </section>

        <section className={`runner-results ${!check ? 'idle' : ''}`} aria-label="Check results" aria-live="polite">
          {!check && <>
            <div className="empty-split runner-empty-split">
              <div className="es-text">
                <strong>Test a whole API at once</strong>
                <p>Instead of sending endpoints one by one, point Forge at the docs. It builds the requests and tests, runs every endpoint against your server, and explains each failure.</p>
                <ul className="es-list">
                  <li><span>Order</span>creates first, then reads, updates and deletes</li>
                  <li><span>Ids</span>the id from a create is used by the calls after it</li>
                  <li><span>Safe</span>deletes and payments are skipped unless you include them</li>
                </ul>
              </div>
              <div className="es-ghost" aria-hidden="true">
                <div className="es-ghost-head"><span>4 endpoints</span><span className="ok">3 match docs</span><span className="bad">1 differs</span><span className="es-sample">Sample</span></div>
                {[['POST', 'Create a pet', '201', 'matches docs', 'ok'], ['GET', 'List pets', '200', 'matches docs', 'ok'], ['GET', 'Get a pet', '200', 'matches docs', 'ok'], ['PUT', 'Update a pet', '400', 'docs say 200', 'bad']].map(([m, n, st, d, k]) => (
                  <div className="es-run es-check" key={n}><span className={`es-mark ${k}`}>{k === 'ok' ? '✓' : '✕'}</span><b className={`method-${m.toLowerCase()}`}>{m}</b><span className="es-name">{n}</span><span className={k === 'ok' ? '' : 'warn'}>{d}</span><span className={k}>{st}</span></div>
                ))}
              </div>
            </div>
            <div className="runner-card fill">
              <div className="runner-card-ghost" aria-hidden="true">
                <div className="runner-card-head"><strong>3 of 4 endpoints work as documented</strong><span>Forge AI</span><span className="es-sample">Sample report</span></div>
                <ul className="check-ghost-points">
                  {[['cause', 'Cause', 'Update a pet returns 400: the API requires “status”, which the docs mark optional.'],
                    ['fix', 'Fix', 'Send "status": "available" in the body, or mark it required in the spec.'],
                    ['data', 'Result', 'Create, list and get match the docs; the new pet’s id was reused by the calls after it.'],
                    ['next_step', 'Next', 'Fix with AI and re-run only the failing endpoint, then monitor it hourly.']].map(([k, l, t]) => (
                    <li key={k}><span className={`run-kind k-${k}`}>{l}</span><p>{t}</p></li>
                  ))}
                </ul>
                <div className="check-ghost-actions"><span>Fix with AI and re-run failures</span><span>Run again</span><span>Monitor hourly</span><span>Markdown</span><span>JSON</span></div>
              </div>
              <div className="runner-card-foot">
                <span>Want to see it work first? Check the public Petstore API: 19 endpoints, no setup.</span>
                <button type="button" className="primary-button" disabled={!canEdit || reading} onClick={() => { setSource('link'); setUrl(SAMPLE_URL); void readFrom({ url: SAMPLE_URL }) }}><Play size={13} /> {reading ? 'Reading…' : 'Try it on the Petstore'}</button>
              </div>
            </div>
          </>}

          {check && !results.length && !running && !error && (
            <div className="runner-card fill">
              <div className="runner-card-head">
                <strong>Run order</strong>
                <span>{willRun.length} of {planned.length} endpoints</span>
                {skipped > 0 && <span>{skipped} destructive skipped</span>}
              </div>
              <ol className="runner-plan">
                {planned.map((e, i) => (
                  <li key={e.key} className={!destructive && e.destructive ? 'off' : ''}>
                    <span className="runner-plan-n">{i + 1}</span>
                    <b className={`method-${e.method.toLowerCase()}`}>{e.method}</b>
                    <span className="runner-plan-name">
                      <span className="runner-plan-title">{e.name}</span>
                      <small>{e.url.replace('{{baseUrl}}', '')}{e.sets ? ` · saves {{${e.sets}}}` : ''}</small>
                    </span>
                    <span className="runner-plan-tests">{!destructive && e.destructive ? 'skipped' : `expects ${e.expected_status ?? '2xx'}${e.expected_fields.length ? ` · ${e.expected_fields.length} fields` : ''}`}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {error && <div className="runner-banner bad">{error}</div>}
          {(results.length > 0 || running) && <>
            <div className="runner-stats">
              <div><strong>{results.length}{running && total ? ` / ${total}` : ''}</strong><span>endpoints</span></div>
              <div className={matching === results.length ? 'ok' : 'bad'}><strong>{matching}</strong><span>match the docs</span></div>
              <div className={failedRequests ? 'bad' : ''}><strong>{failedRequests}</strong><span>failed requests</span></div>
              <div className="ok"><strong>{passedTests}</strong><span>tests passed</span></div>
              <div className={failedTests ? 'bad' : ''}><strong>{failedTests}</strong><span>tests failed</span></div>
              {summary && <div><strong>{fmtDuration(summary.duration_ms)}</strong><span>total time</span></div>}
            </div>
            {running && <div className="runner-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${progress}%` }} /></div>}
            {status && <div className="runner-banner">{status}</div>}
            {!running && summary && (
              <div className={`runner-banner ${failedRequests || failedTests ? 'bad' : 'good'}`}>
                {failedRequests || failedTests ? `${results.length - results.filter(resultBad).length} of ${results.length} endpoints pass all their tests.` : `All ${results.length} endpoints work as documented.`}
              </div>
            )}
            {!running && summary && <RunReportCard runId={runId} report={report} failing={!!(failedRequests || failedTests)} onReport={setReport} />}
            {fix && fix.changes.length > 0 && (
              <div className="run-report">
                <div className="run-report-head"><strong>What Forge AI changed</strong><span>{fix.keys.length} request{fix.keys.length === 1 ? '' : 's'} re-run</span></div>
                <ul>{fix.changes.map((c, i) => <li key={i}><span className={`run-kind k-${c.changed ? 'fix' : 'warning'}`}>{c.changed ? 'Fixed' : 'Left'}</span><div><p><b>{c.request}</b>: {c.why}</p>{c.what?.length ? <small>Changed {c.what.join(', ')}</small> : null}</div></li>)}</ul>
              </div>
            )}
            {!running && summary && (
              <div className="check-actions">
                {(failedRequests > 0 || failedTests > 0) && canEdit && <button type="button" className="primary-button" disabled={fixing} onClick={() => void fixAndRerun()}><Wand2 size={13} /> {fixing ? 'Fixing…' : 'Fix with AI and re-run failures'}</button>}
                <button type="button" className="outline-button" onClick={() => void run()}><RotateCcw size={13} /> Run again</button>
                {canEdit && <button type="button" className="outline-button" onClick={() => void monitor()}><Activity size={13} /> Monitor hourly</button>}
                <button type="button" className="outline-button" onClick={() => check && download(`${check.title} check.md`, toMarkdown(check, results, summary, report), 'text/markdown')}><Download size={13} /> Markdown</button>
                <button type="button" className="outline-button" onClick={() => check && download(`${check.title} check.json`, JSON.stringify({ check: { title: check.title, source: check.source, endpoints: check.endpoints }, summary, report, results }, null, 2), 'application/json')}><Download size={13} /> JSON</button>
                {check?.source && <a className="outline-button" href={check.source} target="_blank" rel="noreferrer"><Link2 size={13} /> Docs</a>}
              </div>
            )}
            <div className="runner-filter">
              <button type="button" className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All</button>
              <button type="button" className={filter === 'failed' ? 'active' : ''} onClick={() => setFilter('failed')}>Failed only</button>
            </div>
            <RunResultList results={results} filter={filter}
              extra={r => { const v = docsVerdict(endpointByRequest.get(r.request_id), r); return <span className={`check-docs ${v.ok ? 'ok' : 'bad'}`}>{v.text}</span> }}
              onOpen={onOpenRequest ? (id => { const saved = requests.find(r => r.id === id); if (saved) onOpenRequest(saved) }) : undefined} />
          </>}
        </section>
      </div>
    </main>
  )
}
