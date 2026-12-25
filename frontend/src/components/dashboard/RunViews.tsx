import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react'
import { api, type RunResult } from '../../api'
import type { RunReport, SavedRun } from '../../types/api'

/** Pieces the runner, API checks and monitors share: the result list, the report and small formatters. */

export const fmtDuration = (ms: number) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`

export function ago(iso: string | null | undefined): string {
  if (!iso) return ''
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 0) {  // in the future: "in 12 min"
    const f = -s
    if (f < 60) return 'in under a minute'
    if (f < 3600) return `in ${Math.round(f / 60)} min`
    if (f < 86400) return `in ${Math.round(f / 3600)} h`
    return `in ${Math.round(f / 86400)} days`
  }
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  const d = Math.floor(s / 86400)
  return d === 1 ? 'yesterday' : d < 7 ? `${d} days ago` : new Date(iso).toLocaleDateString()
}

export const resultBad = (r: RunResult) => !!r.error || (r.status_code ?? 0) >= 400 || r.failed > 0

export const SOURCE_LABEL: Record<SavedRun['source'], string> = { manual: 'Runner', ai: 'AI', monitor: 'Monitor', check: 'API check' }

type ListProps = {
  results: RunResult[]
  filter?: 'all' | 'failed'
  showIteration?: boolean
  onOpen?: (requestId: string) => void
  /** Extra cells per row (API check: "matches docs"). */
  extra?: (r: RunResult) => React.ReactNode
}

export function RunResultList({ results, filter = 'all', showIteration, onOpen, extra }: ListProps) {
  const [open, setOpen] = useState<Set<number>>(new Set())
  useEffect(() => { if (!results.length) setOpen(new Set()) }, [results.length])
  const shown = results.map((r, i) => [r, i] as const).filter(([r]) => filter === 'all' || resultBad(r))
  if (!shown.length) return <p className="runner-empty">{filter === 'failed' ? 'Nothing failed.' : 'No requests ran.'}</p>
  return (
    <ul className="runner-list">
      {shown.map(([r, i]) => {
        const expandable = r.tests.length > 0 || !!r.error || !!r.script_error || !!onOpen
        const isOpen = open.has(i)
        return (
          <li key={i} className={resultBad(r) ? 'bad' : 'ok'}>
            <button type="button" className="runner-item" disabled={!expandable}
              onClick={() => setOpen(prev => { const next = new Set(prev); if (next.has(i)) next.delete(i); else next.add(i); return next })}>
              {expandable ? (isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : <span className="runner-spacer" />}
              {showIteration && <span className="runner-iter">#{r.iteration + 1}</span>}
              <span className={`runner-method m-${r.method.toLowerCase()}`}>{r.method}</span>
              <span className="runner-name">{r.name}</span>
              {extra?.(r)}
              <span className="runner-status">{r.status_code ?? (r.error ? 'Not sent' : '—')}</span>
              <span className="runner-time">{Math.round(r.duration_ms)} ms</span>
              {r.tests.length > 0 ? <span className={`runner-tests ${r.failed ? 'bad' : 'ok'}`}>{r.passed}/{r.tests.length}</span> : <span className="runner-tests none" />}
            </button>
            {isOpen && (
              <div className="runner-detail">
                {r.url && <p className="runner-url">{r.url}</p>}
                {r.error && <p className="runner-error-text">{r.error}</p>}
                {r.script_error && <p className="runner-error-text">Script error: {r.script_error}</p>}
                {r.tests.map((t, k) => (
                  <div key={k} className={`runner-test ${t.skipped ? 'skip' : t.passed ? 'ok' : 'bad'}`}>
                    <span>{t.skipped ? 'SKIP' : t.passed ? 'PASS' : 'FAIL'}</span>
                    <div><strong>{t.name}</strong>{t.error && <code>{t.error}</code>}</div>
                  </div>
                ))}
                {onOpen && <button type="button" className="runner-open" onClick={() => onOpen(r.request_id)}>Open request</button>}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

const KIND_LABEL: Record<string, string> = { cause: 'Cause', fix: 'Fix', data: 'Result', insight: 'Note', warning: 'Watch out', next_step: 'Next' }

/** The run's report: failures grouped by cause with what to do. Asks the AI on demand (saved on the run for everyone). */
export function RunReportCard({ runId, report, failing, onReport }: { runId: string | null | undefined; report: RunReport | null | undefined; failing: boolean; onReport?: (r: RunReport) => void }) {
  const [value, setValue] = useState<RunReport | null>(report ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setValue(report ?? null); setError('') }, [runId, report])
  if (!runId) return null
  if (!value) {
    if (!failing) return null
    return (
      <div className="run-report ask">
        <div>
          <strong>Why did it fail?</strong>
          <span>Forge AI reads every failed request and groups them by cause, with what to change.</span>
        </div>
        {error && <span className="bad">{error}</span>}
        <button type="button" className="outline-button" disabled={busy} onClick={async () => {
          setBusy(true); setError('')
          try { const r = await api.runs.explain(runId); setValue(r); onReport?.(r) } catch (e) { setError(e instanceof Error ? e.message : 'Could not explain it.') } finally { setBusy(false) }
        }}><Sparkles size={13} /> {busy ? 'Reading the failures…' : 'Explain failures'}</button>
      </div>
    )
  }
  return (
    <div className="run-report">
      <div className="run-report-head">
        <strong>{value.title}</strong>
        <span>{value.by_ai ? 'Forge AI' : 'Summary'}</span>
      </div>
      {value.points.length > 0 && (
        <ul>
          {value.points.map((p, i) => (
            <li key={i}>
              <span className={`run-kind k-${p.kind}`}>{KIND_LABEL[p.kind] || p.kind}</span>
              <div>
                <p>{p.text}</p>
                {p.requests && p.requests.length > 0 && <small>{p.requests.slice(0, 6).join(' · ')}{p.requests.length > 6 ? ` · +${p.requests.length - 6} more` : ''}</small>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Pass/fail history as small bars, newest on the right. */
export function RunDots({ runs, onPick }: { runs: { id: string; passed: boolean; created_at: string; duration_ms: number; failed_requests: number; tests_failed: number }[]; onPick?: (id: string) => void }) {
  const ordered = [...runs].reverse()
  const max = Math.max(1, ...ordered.map(r => r.duration_ms))
  return (
    <div className="run-dots" role="list">
      {ordered.map(r => (
        <button key={r.id} type="button" role="listitem" className={r.passed ? 'ok' : 'bad'} onClick={() => onPick?.(r.id)}
          title={`${r.passed ? 'Passed' : `${r.failed_requests} failed request${r.failed_requests === 1 ? '' : 's'}, ${r.tests_failed} failed test${r.tests_failed === 1 ? '' : 's'}`} · ${fmtDuration(r.duration_ms)} · ${new Date(r.created_at).toLocaleString()}`}>
          <i style={{ height: `${Math.max(18, Math.round((r.duration_ms / max) * 100))}%` }} />
        </button>
      ))}
    </div>
  )
}
