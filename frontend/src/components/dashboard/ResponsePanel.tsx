import { getPrefs } from '../../prefs'
import { openCookies } from './CookiesModal'
import { useMemo, useState, useRef, useEffect } from 'react'
import { Info, ArrowRight, CheckCircle2, AlertTriangle, XCircle, ChevronRight, ChevronDown, BookmarkPlus, Sparkles, CircleHelp } from 'lucide-react'
import type { ExecutionResult, ConsoleLog, RequestDraft, WriteTestsResult, WrittenTest } from '../../types/api'
import { DiagnosisCard, type Diagnosis, type DiagnosisFix } from './Diagnosis'
import { WRITE_TESTS_EVENT, WrittenTests } from './WriteTests'
import { HelperNeeded } from './HelperSetup'

type ResponsePanelProps = {
  sent: ExecutionResult | null
  loading: boolean
  onClear: () => void
  onSaveExample?: () => void  // missing: the request is not saved yet
  onClearConsole?: () => void
  onRetry?: () => void  // send again (after the local helper starts)
  onWriteTests?: () => Promise<WriteTestsResult>  // AI writes pm.test checks for this response
  onAddTests?: (tests: WrittenTest[]) => void
  draft?: RequestDraft
  onDiagnose?: () => Promise<Diagnosis>  // why did this send fail
  onApplyFixes?: (fixes: DiagnosisFix[], send: boolean) => void
}

type ResponseTab = 'Pretty' | 'Raw' | 'Headers' | 'Cookies' | 'Tests' | 'Timeline' | 'Console'

const responseTabs: ResponseTab[] = ['Pretty', 'Raw', 'Headers', 'Cookies', 'Tests', 'Timeline', 'Console']

const LogIcon = ({ level }: { level: string }) => {
  switch (level) {
    case 'INFO': return <Info size={14} style={{ color: 'var(--text-muted)' }} />
    case 'REQUEST': return <ArrowRight size={14} style={{ color: 'var(--text-muted)' }} />
    case 'SUCCESS': return <CheckCircle2 size={14} style={{ color: 'var(--success, #4CAF50)' }} />
    case 'WARNING': return <AlertTriangle size={14} style={{ color: 'var(--warning, #FFC107)' }} />
    case 'ERROR': return <XCircle size={14} style={{ color: 'var(--error, #F44336)' }} />
    default: return <Info size={14} style={{ color: 'var(--text-muted)' }} />
  }
}

const ConsoleRow = ({ log, expanded, toggle }: { log: ConsoleLog, expanded: boolean, toggle: () => void }) => {
  const time = new Date(log.timestamp).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
  
  return (
    <div style={{ display: 'flex', flexDirection: 'column', borderBottom: '1px solid var(--border)', padding: '8px 0' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', fontSize: '13px', fontFamily: 'monospace' }}>
        <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{time}</span>
        <span style={{ paddingTop: '2px' }}><LogIcon level={log.level} /></span>
        <span style={{ flex: 1, color: log.level === 'ERROR' ? 'var(--error, #F44336)' : 'var(--text)', wordBreak: 'break-all' }}>{log.message}</span>
        {log.details && (
          <button className="icon-button" onClick={toggle} style={{ padding: '2px' }}>
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        )}
      </div>
      {expanded && log.details && (
        <div style={{ marginTop: '8px', marginLeft: '66px', padding: '12px', background: 'var(--surface-sunken)', borderRadius: '6px', fontSize: '12px', fontFamily: 'monospace', color: 'var(--text-muted)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', border: '1px solid var(--border)' }}>
          {log.details}
        </div>
      )}
    </div>
  )
}

/** GraphQL errors in a response body: `{"errors": [{message, path, locations}]}` (data may sit next to them). */
function graphqlErrors(body: string | null | undefined, isGraphQL: boolean): Array<{ message: string; path?: string; where?: string }> {
  if (!body || !body.includes('"errors"')) return []
  try {
    const d = JSON.parse(body)
    if (!d || typeof d !== 'object' || !Array.isArray(d.errors) || (!isGraphQL && !('data' in d))) return []
    return d.errors.filter((e: unknown) => e && typeof e === 'object').map((e: { message?: unknown; path?: unknown[]; locations?: Array<{ line?: number; column?: number }> }) => ({
      message: String(e.message ?? 'Unknown error'),
      path: Array.isArray(e.path) && e.path.length ? e.path.join('.') : undefined,
      where: e.locations?.[0]?.line ? `${e.locations[0].line}:${e.locations[0].column ?? 1}` : undefined,
    }))
  } catch { return [] }
}

export function ResponsePanel({ sent, loading, onClear, onClearConsole, onSaveExample, onRetry, onWriteTests, onAddTests, draft, onDiagnose, onApplyFixes }: ResponsePanelProps) {
  const [activeTab, setActiveTab] = useState<ResponseTab>('Pretty')
  const [writing, setWriting] = useState(false)
  const [written, setWritten] = useState<WriteTestsResult | null>(null)
  const [writeError, setWriteError] = useState('')
  const [justAdded, setJustAdded] = useState(0)
  const canWrite = Boolean(onWriteTests && sent && sent.status_code != null)
  const sendKey = sent ? `${sent.status_code}|${sent.duration_ms}|${sent.body?.length ?? 0}` : ''
  useEffect(() => { setWritten(null); setWriteError(''); setJustAdded(0); setDiagnosis(null); setDiagError(''); setApplied(false) }, [sendKey])  // a new send: start over
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null)
  const [diagnosing, setDiagnosing] = useState(false)
  const [diagError, setDiagError] = useState('')
  const [applied, setApplied] = useState(false)
  // GraphQL reports failures in the body's `errors` list, usually with a 200
  const gqlErrors = useMemo(() => graphqlErrors(sent?.body, draft?.editor.body_type === 'graphql'), [sent?.body, draft?.editor.body_type])
  const failed = Boolean(sent && !sent.helper_needed && (sent.status_code == null || sent.status_code >= 400 || sent.script_error || gqlErrors.length || (sent.test_results || []).some(t => !t.passed)))
  const diagnose = async () => {
    if (!onDiagnose || diagnosing) return
    setDiagnosing(true); setDiagError(''); setDiagnosis(null); setApplied(false)
    try { setDiagnosis(await onDiagnose()) }
    catch (error) { setDiagError(error instanceof Error ? error.message : 'Could not check this response.') }
    finally { setDiagnosing(false) }
  }
  const writeTests = async () => {
    if (!onWriteTests || writing) return
    setActiveTab('Tests'); setWriting(true); setWriteError(''); setWritten(null); setJustAdded(0)
    try { setWritten(await onWriteTests()) }
    catch (error) { setWriteError(error instanceof Error ? error.message : 'Could not write tests.') }
    finally { setWriting(false) }
  }
  const writeRef = useRef(writeTests)
  writeRef.current = writeTests
  useEffect(() => {
    const listen = () => { void writeRef.current() }
    window.addEventListener(WRITE_TESTS_EVENT, listen)
    return () => window.removeEventListener(WRITE_TESTS_EVENT, listen)
  }, [])
  const addTests = (tests: WrittenTest[]) => { onAddTests?.(tests); setWritten(null); setJustAdded(tests.length) }
  const writeButton = (label: string) => <button type="button" className="quiet-button write-tests-button" onClick={() => void writeTests()} disabled={writing}><Sparkles size={13} /> {writing ? 'Writing tests…' : label}</button>
  const [expandedLogs, setExpandedLogs] = useState<Set<number>>(new Set())
  const consoleEndRef = useRef<HTMLDivElement>(null)
  
  const size = new Blob([sent?.body || '']).size
  const statusCode = sent?.status_code ?? 'Error'
  const statusText = sent?.reason_phrase || sent?.status_text || ''
  const duration = sent ? `${Math.round(sent.duration_ms || 0)} ms` : ''
  const bytes = sent ? `${size} B` : ''
  const statusClass = typeof statusCode === 'number' && statusCode >= 200 && statusCode < 300 ? (gqlErrors.length ? 'warn' : 'success') : 'error'

  const prettyBody = useMemo(() => {
    const body = sent?.body || sent?.error || 'Empty response'
    try {
      return JSON.stringify(JSON.parse(body || ''), null, 2)
    } catch {
      return body
    }
  }, [sent])

  useEffect(() => {
    if (activeTab === 'Console' && consoleEndRef.current) {
      consoleEndRef.current.scrollIntoView({ behavior: 'smooth' })
    }
  }, [sent?.console_logs, activeTab])

  const toggleLog = (index: number) => {
    const newExpanded = new Set(expandedLogs)
    if (newExpanded.has(index)) {
      newExpanded.delete(index)
    } else {
      newExpanded.add(index)
    }
    setExpandedLogs(newExpanded)
  }

  const toggleAllLogs = () => {
    if (expandedLogs.size > 0) {
      setExpandedLogs(new Set())
    } else if (sent?.console_logs) {
      const all = new Set(sent.console_logs.map((_, i) => i))
      setExpandedLogs(all)
    }
  }

  const renderContent = () => {
    if (!sent) return null

    if (activeTab === 'Pretty') {
      return <div>
        <div className="response-view-note">Formatted JSON view — readable, indented output.</div>
        <pre className="json-response pretty">{prettyBody}</pre>
      </div>
    }

    if (activeTab === 'Raw') {
      const rawText = sent.body || sent.error || 'Empty response'
      const rawLines = rawText.split('\n')
      return <div>
        <div className="response-view-note">Raw response body — exactly as received from the server.</div>
        <div className="raw-response">
          {rawLines.map((line, index) => <div key={index} className="raw-response-line"><span className="raw-response-line-number">{index + 1}</span><span className="raw-response-line-text">{line || '\u00a0'}</span></div>)}
        </div>
      </div>
    }

    if (activeTab === 'Headers') {
      const headers = Object.entries(sent.headers || {})
      if (!headers.length) return <div className="response-empty">No headers returned.</div>
      return <div className="response-details">{headers.map(([key, value]) => <div key={key} className="response-detail-row"><span>{key}</span><span>{value}</span></div>)}</div>
    }

    if (activeTab === 'Cookies') {
      const cookies = Object.entries(sent.cookies || {})
      const jarOn = getPrefs().useCookieJar
      const manage = <button type="button" className="link-button" onClick={() => openCookies()}>Manage cookies</button>
      if (!cookies.length) return <div className="response-empty">
        <strong style={{ display: 'block', marginBottom: '6px' }}>No cookies set by this response</strong>
        <span>{jarOn ? 'Cookies a server sets are kept in your cookie jar and sent with later requests to that site. ' : 'The cookie jar is off in Settings, so cookies are neither saved nor sent. '}</span>{manage}
      </div>
      return <>
        <div className="response-view-note">{jarOn ? 'Set by this response and saved to your cookie jar.' : 'Set by this response. Not saved: the cookie jar is off in Settings.'} {manage}</div>
        <div className="response-details">{cookies.map(([key, value]) => <div key={key} className="response-detail-row"><span>{key}</span><span>{value}</span></div>)}</div>
      </>
    }
    
    if (activeTab === 'Tests') {
      const results = sent.test_results || []
      if (writing) return <div className="response-empty written-wait" role="status">
        <strong>Writing tests…</strong>
        <span>The AI reads this response, then Forge runs every test it writes against it and keeps only the ones that pass.</span>
      </div>
      if (written) return <WrittenTests result={written} onAdd={addTests} onDiscard={() => setWritten(null)} />
      const errorNote = writeError ? <div className="written-error" role="alert">{writeError}</div> : null
      if (!results.length && !sent.script_error) return <div className="response-empty tests-empty">
        <strong style={{ display: 'block', marginBottom: '6px' }}>No tests in this request</strong>
        <span>Tests are pm.test checks that run after every send, for example “status is 200” or “body has an id”. Let the AI write them from this response, or add your own in Scripts → Tests.</span>
        {canWrite && <div className="written-cta">{writeButton('Write tests with AI')}</div>}
        {errorNote}
      </div>
      const passed = results.filter(t => t.passed).length
      return <div className="test-results">
        <div className="response-view-note">Results of the pm.test checks in this request's Scripts → Tests, run against this response.</div>
        <div className={`test-summary ${passed === results.length && !sent.script_error ? 'all-passed' : 'has-failures'}`}>
          <strong>{passed}/{results.length} passed</strong>{results.length - passed > 0 && <span>{results.length - passed} failed</span>}
          {canWrite && <span className="test-summary-action">{writeButton('Write more tests')}</span>}
        </div>
        {justAdded > 0 && <div className="written-added" role="status">Added {justAdded} test{justAdded === 1 ? '' : 's'} to Scripts → Tests. They run on every send; save the request to keep them.</div>}
        {errorNote}
        {sent.script_error && <div className="test-row failed"><span className="test-badge">ERROR</span><div><strong>Test script error</strong><code>{sent.script_error}</code></div></div>}
        {results.map((t, i) => <div key={i} className={`test-row ${t.skipped ? 'skipped' : t.passed ? 'passed' : 'failed'}`}>
          <span className="test-badge">{t.skipped ? 'SKIP' : t.passed ? 'PASS' : 'FAIL'}</span>
          <div><strong>{t.name}</strong>{t.error && <code>{t.error}</code>}</div>
        </div>)}
      </div>
    }

    if (activeTab === 'Console') {
      if (!sent.console_logs || sent.console_logs.length === 0) {
        return <div className="response-empty">
          <strong style={{ display: 'block', marginBottom: '8px' }}>No activity yet</strong>
          <span>Run a request to see execution details.</span>
        </div>
      }
      
      return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', paddingBottom: '12px', borderBottom: '1px solid var(--border)' }}>
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>What happened during this send: variables, scripts, console.log output and errors.</span>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button className="quiet-button" onClick={toggleAllLogs} style={{ fontSize: '12px' }}>
                {expandedLogs.size > 0 ? 'Collapse All' : 'Expand All'}
              </button>
              <button className="quiet-button" onClick={onClearConsole} style={{ fontSize: '12px' }}>Clear</button>
            </div>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', paddingRight: '8px' }}>
            {sent.console_logs.map((log, index) => (
              <ConsoleRow key={index} log={log} expanded={expandedLogs.has(index)} toggle={() => toggleLog(index)} />
            ))}
            <div ref={consoleEndRef} />
          </div>
        </div>
      )
    }

    return <TimelineView sent={sent} />
  }

  return <>
    <div className="response-header">
      <div>
        <span className="eyebrow">Response</span>
        <span className="response-meta">
          {sent ? <span className={`response-status ${statusClass}`}>
            <strong>Status</strong>
            <span>{statusCode}{statusText ? ` ${statusText}` : ''}{gqlErrors.length ? ` · ${gqlErrors.length} GraphQL error${gqlErrors.length === 1 ? '' : 's'}` : ''}</span>
          </span> : loading ? <span className="response-status"><span>Sending…</span></span> : null}
          {sent ? <span className="response-metric"><strong>Time</strong><span>{duration}</span></span> : null}
          {sent ? <span className="response-metric"><strong>Size</strong><span>{bytes}</span></span> : null}
        </span>
      </div>
      {sent ? <div className="response-actions">
        {failed && onDiagnose && <button className="quiet-button" onClick={() => void diagnose()} disabled={diagnosing}><CircleHelp size={13} /> {diagnosing ? 'Checking…' : 'Why did this fail?'}</button>}
        {canWrite && writeButton('Write tests')}
        {sent.status_code != null && <button className="quiet-button" disabled={!onSaveExample} title={onSaveExample ? 'Keep this response as a documented example of the request' : 'Save the request first, then save its responses as examples'} onClick={onSaveExample}><BookmarkPlus size={13} /> Save as example</button>}
        <button className="quiet-button" onClick={onClear}>Clear</button>
      </div> : null}
      <div className="response-tabs">{responseTabs.map(label => <button key={label} type="button" className={label === activeTab ? 'active' : ''} onClick={() => setActiveTab(label)}>{label}{label === 'Tests' && sent && (sent.test_results?.length || sent.script_error) ? <span className={`tab-count ${(sent.test_results || []).every(t => t.passed) && !sent.script_error ? 'ok' : 'bad'}`}>{(sent.test_results || []).filter(t => t.passed).length}/{sent.test_results?.length || 0}</span> : null}</button>)}</div>
    </div>
    {diagnosis && draft && <DiagnosisCard diagnosis={diagnosis} draft={draft} applied={applied}
      onApply={send => { onApplyFixes?.(diagnosis.fixes, send); setApplied(true) }} onDismiss={() => setDiagnosis(null)} />}
    {diagError && <p className="diagnosis-error" role="alert">{diagError}</p>}
    {gqlErrors.length > 0 && (activeTab === 'Pretty' || activeTab === 'Raw') && <div className="gql-errors" role="alert">
      <strong>{gqlErrors.length === 1 ? 'The query failed' : `${gqlErrors.length} GraphQL errors`}{sent?.status_code && sent.status_code < 400 ? `, although the status is ${sent.status_code}` : ''}</strong>
      <ul>{gqlErrors.slice(0, 6).map((e, i) => <li key={i}>
        <span>{e.message}</span>
        {(e.path || e.where) && <small>{e.path ? `at ${e.path}` : ''}{e.path && e.where ? ' · ' : ''}{e.where ? `query line ${e.where}` : ''}</small>}
      </li>)}{gqlErrors.length > 6 && <li><small>and {gqlErrors.length - 6} more in the body below</small></li>}</ul>
    </div>}
    <div className="response-view-label">{activeTab} view</div>
    <div className="response-viewer" style={activeTab === 'Console' ? { padding: '16px 24px', overflow: 'hidden', display: 'flex', flexDirection: 'column' } : undefined}>
      {sent?.helper_needed && onRetry && activeTab !== 'Console' ? <HelperNeeded url={sent.helper_url} onReady={onRetry} /> : sent ? renderContent() : (
        activeTab === 'Console' ? (
          <div className="empty-split">
            <div className="es-text">
              <strong>No activity yet</strong>
              <p>Each send is logged here: the final URL after variables, the headers that went out, script output and test results.</p>
            </div>
            <div className="es-ghost" aria-hidden="true">
              <div className="es-ghost-head"><span>Sample</span></div>
              <div className="es-log"><b className="method-get">GET</b> https://api.example.com/users/42</div>
              <div className="es-log ok">200 OK in 84 ms</div>
              <div className="es-log">console.log  user loaded: Ada</div>
              <div className="es-log ok">✓ status is 200</div>
            </div>
          </div>
        ) : (
          <div className="empty-split">
            <div className="es-text">
              <strong>{loading ? 'Loading workspace…' : 'No response yet'}</strong>
              <p>Enter a URL and press <b>Send</b>, or <kbd>Ctrl</kbd> + <kbd>Enter</kbd>. The response shows up here.</p>
              <ul>
                <li><span>Body</span>formatted JSON, raw text or a preview</li>
                <li><span>Headers</span>and cookies the server sent back</li>
                <li><span>Timeline</span>where the time went</li>
              </ul>
            </div>
            <div className="es-ghost" aria-hidden="true">
              <div className="es-ghost-head"><span className="ok">200 OK</span><span>84 ms</span><span>1.2 KB</span><span className="es-sample">Sample</span></div>
              <pre>{'{\n  "id": 42,\n  "name": "Ada Lovelace",\n  "email": "ada@example.com",\n  "active": true\n}'}</pre>
            </div>
          </div>
        )
      )}
    </div>
  </>
}

// ---------------------------------------------------------------- timeline

const PHASES = [
  { key: 'prepare', label: 'Preparing', hint: 'variables, auth and pre-request script', color: '#9aa39d' },
  { key: 'network', label: 'Waiting for the server', hint: 'connect, send and download', color: '#477255' },
  { key: 'after', label: 'After the response', hint: 'tests and post-response scripts', color: '#d98a00' },
] as const

function TimelineView({ sent }: { sent: ExecutionResult }) {
  const logs = sent.console_logs || []
  if (!logs.length) return <div className="response-empty"><strong style={{ display: 'block', marginBottom: '6px' }}>No timeline for this response</strong><span>Send the request again to record one.</span></div>
  const t0 = new Date(logs[0].timestamp).getTime()
  const at = (log: ConsoleLog) => Math.max(0, new Date(log.timestamp).getTime() - t0)
  const sentIdx = logs.findIndex(l => l.level === 'REQUEST' && l.message === 'Request sent')
  const end = Math.max(at(logs[logs.length - 1]), sent.duration_ms || 0)
  const sentAt = sentIdx >= 0 ? at(logs[sentIdx]) : null
  const network = sentAt != null ? Math.round(sent.duration_ms || 0) : 0
  const prepare = sentAt ?? end
  const reached = sent.status_code != null
  const after = reached ? Math.max(0, end - prepare - network) : 0
  const parts = { prepare, network, after }
  const total = Math.max(1, prepare + network + after)
  return <div className="timeline">
    <div className="response-view-note">How the time was spent, and every step in order. Times are counted from when you pressed Send.</div>
    <div className="timeline-summary">
      <span><strong>{Math.round(total)} ms</strong> total</span>
      {sent.status_code != null ? <span><strong>{sent.status_code}</strong> {sent.reason_phrase || ''}</span> : <span className="bad"><strong>No response</strong></span>}
      {sent.redirect_count ? <span><strong>{sent.redirect_count}</strong> redirect{sent.redirect_count > 1 ? 's' : ''}</span> : null}
    </div>
    <div className="timeline-bar" aria-hidden>
      {PHASES.map(p => parts[p.key] > 0 ? <i key={p.key} style={{ flexGrow: parts[p.key], background: p.key === 'network' && !reached ? '#c0503f' : p.color }} /> : null)}
    </div>
    <div className="timeline-phases">
      {PHASES.filter(p => reached || p.key !== 'after').filter(p => p.key !== 'network' || sentAt != null).map(p => <div key={p.key}>
        <i style={{ background: p.key === 'network' && !reached ? '#c0503f' : p.color }} />
        <span><b>{p.key === 'network' && !reached ? 'Trying to reach the server' : p.label}</b> {Math.round(parts[p.key])} ms
          <small>{p.key === 'network' && !reached ? 'no response came back' : p.hint}</small></span>
      </div>)}
    </div>
    <ol className="timeline-events">
      {logs.map((log, i) => <li key={i} className={`lvl-${log.level.toLowerCase()}`}>
        <time>+{Math.round(at(log))} ms</time><span className="dot" /><span className="msg">{log.message}</span>
      </li>)}
    </ol>
  </div>
}
