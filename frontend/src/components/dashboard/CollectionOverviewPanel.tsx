import { useEffect, useState } from 'react'
import Markdown from 'react-markdown'
import { Activity, BookOpen, Copy, GitFork, Pencil, Pin, Play, Plus, Share2 } from 'lucide-react'
import { api } from '../../api'
import type { CollectionOverview } from '../../types/api'
import { notify } from '../../workspaces'
import { RunDots, SOURCE_LABEL, ago, fmtDuration } from './RunViews'

export const PINS_CHANGED_EVENT = 'forge:pins-changed'

const AUTH_LABEL: Record<string, string> = { bearer: 'Bearer token', basic: 'Basic auth', api_key: 'API key', oauth2: 'OAuth 2.0', digest: 'Digest', awsv4: 'AWS Signature', none: 'None' }
const METHOD_ORDER = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
const every = (m: number) => m < 60 ? `every ${m} min` : m === 60 ? 'hourly' : m === 1440 ? 'daily' : `every ${Math.round(m / 60)} h`

type Props = {
  collectionId: string
  onRun: (id: string) => void
  onDocs: (id: string) => void
  onMonitor: (id: string) => void
  onShare: (id: string, name: string) => void
  onFork: (id: string, name: string) => void
  onCompare: (id: string) => void
  onOpenCollection: (id: string) => void
  onAddRequest: (id: string) => void
  onOpenRun: (runId: string) => void
  onChanged: () => void
}

/** A collection's overview tab: what it is, what's in it, how its runs and monitors are doing, who changed it. */
export function CollectionOverviewPanel({ collectionId, onRun, onDocs, onMonitor, onShare, onFork, onCompare, onOpenCollection, onAddRequest, onOpenRun, onChanged }: Props) {
  const [data, setData] = useState<CollectionOverview | null>(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = () => api.collections.overview(collectionId).then(d => { setData(d); setError('') }, e => setError(e instanceof Error ? e.message : 'Could not load the collection.'))
  useEffect(() => { setData(null); setEditing(null); void load() }, [collectionId]) // eslint-disable-line react-hooks/exhaustive-deps

  const saveOverview = async () => {
    if (editing === null) return
    setBusy(true)
    try { await api.docs.save(collectionId, { overview: editing }); setEditing(null); await load() } catch (e) { notify(e instanceof Error ? e.message : 'Could not save.') } finally { setBusy(false) }
  }
  const togglePin = async () => {
    if (!data) return
    try {
      const pins = await api.collections.pin(collectionId, !data.pinned)
      window.dispatchEvent(new CustomEvent(PINS_CHANGED_EVENT, { detail: pins }))
      setData({ ...data, pinned: !data.pinned })
    } catch (e) { notify(e instanceof Error ? e.message : 'Could not pin it.') }
  }
  const duplicate = async () => {
    try { const r = await api.collections.duplicate(collectionId); notify(`Made “${r.name}” with ${r.requests} request${r.requests === 1 ? '' : 's'}.`); onChanged() }
    catch (e) { notify(e instanceof Error ? e.message : 'Could not duplicate it.') }
  }

  if (error) return <main className="runner-panel coll-ov"><div className="runner-banner bad" style={{ margin: 28 }}>{error}</div></main>
  if (!data) return <main className="runner-panel coll-ov"><p className="docs-loading">Loading…</p></main>

  const last = data.runs[0]
  const methods = Object.entries(data.methods).sort((a, b) => (METHOD_ORDER.indexOf(a[0]) + 99) % 99 - (METHOD_ORDER.indexOf(b[0]) + 99) % 99)
  return (
    <main className="runner-panel coll-ov">
      <header className="coll-ov-head">
        <div className="coll-ov-title">
          <h1>{data.name}{data.pinned && <Pin size={13} className="pinned-mark" aria-label="Pinned" />}</h1>
          {data.description && <div className="coll-ov-desc"><Markdown>{data.description}</Markdown></div>}
        </div>
        <div className="coll-ov-actions">
          {data.requests > 0 ? <button type="button" className="primary-button" onClick={() => onRun(data.id)}><Play size={13} /> Run</button>
            : data.can_edit && <button type="button" className="primary-button" onClick={() => onAddRequest(data.id)}><Plus size={13} /> Add a request</button>}
          <button type="button" className="outline-button" onClick={() => onDocs(data.id)}><BookOpen size={13} /> Documentation</button>
          <button type="button" className="outline-button" onClick={() => onShare(data.id, data.name)}><Share2 size={13} /> Share</button>
          <button type="button" className="outline-button" onClick={() => onFork(data.id, data.name)}><GitFork size={13} /> Fork</button>
          <button type="button" className="outline-button icon" title={data.pinned ? 'Unpin from the top of the sidebar' : 'Pin to the top of the sidebar'} aria-label={data.pinned ? 'Unpin' : 'Pin to top'} onClick={() => void togglePin()}><Pin size={13} className={data.pinned ? 'on' : ''} /></button>
          {data.can_edit && <button type="button" className="outline-button icon" title="Duplicate" aria-label="Duplicate" onClick={() => void duplicate()}><Copy size={13} /></button>}
        </div>
      </header>

      {data.forked_from && (
        <div className="coll-ov-fork">
          <GitFork size={14} />
          {data.forked_from.available ? <>
            <span>Forked from <button type="button" className="link-button" onClick={() => onOpenCollection(data.forked_from!.id!)}>{data.forked_from.name}</button>{data.forked_from.workspace ? ` in ${data.forked_from.workspace}` : ''}.</span>
            <button type="button" className="outline-button" onClick={() => onCompare(data.id)}>Compare &amp; merge</button>
          </> : <span>Forked from a collection that was deleted or that you can no longer open.</span>}
        </div>
      )}
      <div className="coll-ov-body">
        <div className="coll-ov-main">
          <section>
            <div className="coll-ov-section-head">
              <h2>Overview</h2>
              {data.can_edit && editing === null && data.overview && <button type="button" className="link-button" onClick={() => setEditing(data.overview || '')}><Pencil size={12} /> Edit</button>}
            </div>
            {editing !== null ? (
              <div className="docs-overview-edit">
                <textarea rows={10} value={editing} onChange={e => setEditing(e.target.value)} autoFocus
                  placeholder={'What this collection is for, how to authenticate and how to start.\n\nMarkdown works: ## headings, **bold**, lists, `code`.'} />
                <div><button type="button" className="outline-button" onClick={() => setEditing(null)}>Cancel</button><button type="button" className="primary-button" disabled={busy} onClick={() => void saveOverview()}>{busy ? 'Saving…' : 'Save'}</button></div>
              </div>
            ) : data.overview ? (
              <div className="docs-markdown"><Markdown>{data.overview}</Markdown></div>
            ) : (
              <div className="coll-ov-blank">
                <p>No overview yet. A few lines on what this API does and how to authenticate help whoever opens it next{data.can_edit ? '' : '.'}</p>
                {data.can_edit && <div><button type="button" className="outline-button" onClick={() => setEditing('')}><Pencil size={12} /> Write one</button>
                  {data.requests > 0 && <button type="button" className="link-button" onClick={() => onDocs(data.id)}>or let Forge AI draft it in Documentation</button>}</div>}
              </div>
            )}
          </section>

          <section>
            <div className="coll-ov-section-head"><h2>Runs</h2>{data.runs.length > 0 && <RunDots runs={[...data.runs].reverse()} onPick={onOpenRun} />}</div>
            {data.runs.length ? (
              <ul className="coll-ov-runs">
                {data.runs.slice(0, 6).map(r => (
                  <li key={r.id}><button type="button" onClick={() => onOpenRun(r.id)}>
                    <i className={r.passed ? 'ok' : 'bad'} />
                    <b>{r.passed ? 'Passed' : r.stopped_early ? 'Stopped' : `${r.failed_requests + r.tests_failed} failing`}</b>
                    <span>{r.total_requests} request{r.total_requests === 1 ? '' : 's'} · {r.tests_passed + r.tests_failed} test{r.tests_passed + r.tests_failed === 1 ? '' : 's'} · {fmtDuration(r.duration_ms)}</span>
                    <small>{SOURCE_LABEL[r.source]}{r.run_by ? ` · ${r.run_by}` : ''} · {ago(r.created_at)}</small>
                  </button></li>
                ))}
              </ul>
            ) : (
              <div className="coll-ov-blank">
                <p>{data.requests ? 'Not run yet. A run sends every request in order and checks their tests.' : 'Nothing to run yet: the collection has no requests.'}</p>
                <div>{data.requests ? <button type="button" className="outline-button" onClick={() => onRun(data.id)}><Play size={12} /> Run it now</button>
                  : data.can_edit && <button type="button" className="outline-button" onClick={() => onAddRequest(data.id)}><Plus size={12} /> Add a request</button>}</div>
              </div>
            )}
          </section>
        </div>

        <aside className="coll-ov-side">
          <dl>
            <dt>Requests</dt>
            <dd>{data.requests}{data.folders ? <span> in {data.folders} folder{data.folders === 1 ? '' : 's'}</span> : null}
              {methods.length > 0 && <div className="coll-ov-methods">{methods.map(([m, n]) => <span key={m}><b className={`method-${m.toLowerCase()}`}>{m}</b>{n}</span>)}</div>}
            </dd>
            <dt>Last run</dt>
            <dd>{last ? <span className={last.passed ? 'ok' : 'bad'}>{last.passed ? 'Passed' : 'Failed'} {ago(last.created_at)}</span> : 'Never'}</dd>
            <dt>Auth</dt><dd>{data.auth ? AUTH_LABEL[data.auth] || data.auth : 'None'}</dd>
            <dt>Variables</dt><dd>{data.variables || 'None'}{data.has_scripts ? <span> · has scripts</span> : null}</dd>
            <dt>Documented</dt><dd>{data.requests ? `${data.described} of ${data.requests} requests` : '—'}{data.docs_public_id ? <span> · published</span> : null}</dd>
            {data.forks > 0 && <><dt>Forks</dt><dd>{data.forks}</dd></>}
            <dt>Changed</dt><dd>{ago(data.updated_at)}{data.updated_by ? <span> by {data.updated_by}</span> : null}</dd>
            <dt>Created</dt><dd>{data.created_at ? new Date(data.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''}{data.created_by ? <span> by {data.created_by}</span> : null}</dd>
          </dl>
          <div className="coll-ov-monitors">
            <h3>Monitors</h3>
            {data.monitors.length ? data.monitors.map(m => (
              <div key={m.id} className="coll-ov-monitor"><i className={!m.active ? 'off' : m.last_status === 'pass' ? 'ok' : m.last_status ? 'bad' : 'off'} />
                <span>{m.name}</span><small>{m.active ? every(m.interval_minutes) : 'paused'}</small></div>
            )) : <p>Not watched. A monitor runs it on a schedule and tells you when it breaks.</p>}
            {data.can_edit && data.requests > 0 && <button type="button" className="link-button" onClick={() => onMonitor(data.id)}><Activity size={12} /> {data.monitors.length ? 'Add a monitor' : 'Monitor it'}</button>}
          </div>
        </aside>
      </div>
    </main>
  )
}
