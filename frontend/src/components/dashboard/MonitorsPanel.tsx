import { useEffect, useState } from 'react'
import { Folder, Pause, Play, Plus, Trash2 } from 'lucide-react'
import { api, type RunResult } from '../../api'
import type { CollectionSummary, EnvironmentSummary, MonitorItem, RequestItem, SavedRunDetail } from '../../types/api'
import { notify } from '../../workspaces'
import { CollectionActions } from './EmptyBits'
import { RunDots, RunReportCard, RunResultList, ago, fmtDuration } from './RunViews'

type Props = {
  collections: CollectionSummary[]
  environments: EnvironmentSummary[]
  requests: RequestItem[]
  canEdit: boolean
  initialCollectionId?: string | null
  onOpenRequest?: (request: RequestItem) => void
}

const SCHEDULES: [number, string][] = [[5, 'Every 5 minutes'], [15, 'Every 15 minutes'], [60, 'Every hour'], [360, 'Every 6 hours'], [1440, 'Every day'], [10080, 'Every week']]
const NOTIFY: [MonitorItem['notify'], string][] = [['change', 'When it starts failing or recovers'], ['failure', 'Every failed run'], ['always', 'Every run']]

type Draft = { collection_id: string; environment_id: string; interval_minutes: number; webhook_url: string; notify: MonitorItem['notify']; name: string }

function MonitorForm({ draft, setDraft, collections, environments, busy, error, submit, cancel, editing }: {
  draft: Draft; setDraft: (d: Draft) => void; collections: CollectionSummary[]; environments: EnvironmentSummary[]
  busy: boolean; error: string; submit: () => void; cancel?: () => void; editing?: boolean
}) {
  return (
    <div className="monitor-form">
      {!editing && (
        <label className="runner-field">
          <span>Collection</span>
          <select value={draft.collection_id} onChange={e => setDraft({ ...draft, collection_id: e.target.value })}>
            {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      <label className="runner-field">
        <span>Name</span>
        <input value={draft.name} placeholder={collections.find(c => c.id === draft.collection_id)?.name || 'Monitor'} onChange={e => setDraft({ ...draft, name: e.target.value })} />
      </label>
      <div className="runner-row">
        <label className="runner-field">
          <span>Runs</span>
          <select value={draft.interval_minutes} onChange={e => setDraft({ ...draft, interval_minutes: Number(e.target.value) })}>
            {SCHEDULES.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
          </select>
        </label>
        <label className="runner-field">
          <span>Environment</span>
          <select value={draft.environment_id} onChange={e => setDraft({ ...draft, environment_id: e.target.value })}>
            <option value="">No environment</option>
            {environments.map(env => <option key={env.id} value={env.id}>{env.name}</option>)}
          </select>
        </label>
      </div>
      <label className="runner-field">
        <span>Alert</span>
        <select value={draft.notify} onChange={e => setDraft({ ...draft, notify: e.target.value as Draft['notify'] })}>
          {NOTIFY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <small>Everyone in the workspace gets it under the bell at the top.</small>
      </label>
      <label className="runner-field">
        <span>Webhook (optional)</span>
        <input value={draft.webhook_url} placeholder="https://hooks.slack.com/services/…" onChange={e => setDraft({ ...draft, webhook_url: e.target.value })} />
        <small>A Slack or Discord incoming webhook, or any https URL. Forge posts the result there too.</small>
      </label>
      {error && <small className="runner-error-text">{error}</small>}
      <div className="monitor-form-actions">
        <button type="button" className="runner-start" disabled={busy || !draft.collection_id} onClick={submit}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Create monitor'}</button>
        {cancel && <button type="button" className="link-button" onClick={cancel}>Cancel</button>}
      </div>
      <small className="check-hint">Monitors run on Forge’s servers, so they can’t reach localhost. Point the environment at a deployed URL.</small>
    </div>
  )
}

export function MonitorsPanel({ collections, environments, requests, canEdit, initialCollectionId, onOpenRequest }: Props) {
  const [monitors, setMonitors] = useState<MonitorItem[] | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<MonitorItem | null>(null)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Draft>({ collection_id: initialCollectionId || collections.find(c => requests.some(r => r.collection_id === c.id))?.id || collections[0]?.id || '', environment_id: environments.find(e => e.is_active)?.id || '', interval_minutes: 60, webhook_url: '', notify: 'change', name: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [run, setRun] = useState<SavedRunDetail | null>(null)
  const [runBusy, setRunBusy] = useState(false)

  const load = async (pick?: string | null) => {
    try {
      const list = await api.monitors.list()
      setMonitors(list)
      const id = pick !== undefined ? pick : selected
      const next = id && list.some(m => m.id === id) ? id : list[0]?.id || null
      setSelected(next)
      if (!list.length && canEdit && collections.length) setCreating(true)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load monitors.'); setMonitors([]) }
  }
  useEffect(() => { void load(); if (initialCollectionId && canEdit) setCreating(true) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setRun(null); setEditing(false)
    if (!selected) { setDetail(null); return }
    api.monitors.get(selected).then(setDetail).catch(() => setDetail(null))
  }, [selected])

  const openRun = async (id: string) => { try { setRun(await api.runs.get(id)) } catch { /* gone */ } }

  const create = async () => {
    setBusy(true); setError('')
    try {
      const m = await api.monitors.create({ collection_id: draft.collection_id, name: draft.name.trim() || undefined, interval_minutes: draft.interval_minutes,
        environment_id: draft.environment_id || null, webhook_url: draft.webhook_url.trim() || null, notify: draft.notify })
      setCreating(false); notify(`Monitor created. First run ${ago(m.next_run_at) || 'soon'}.`)
      await load(m.id)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create it.') } finally { setBusy(false) }
  }
  const save = async () => {
    if (!detail) return
    setBusy(true); setError('')
    try {
      const m = await api.monitors.update(detail.id, { name: draft.name.trim() || detail.name, interval_minutes: draft.interval_minutes, environment_id: draft.environment_id || null,
        webhook_url: draft.webhook_url.trim() || null, notify: draft.notify })
      setDetail(m); setEditing(false); void load(m.id)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save.') } finally { setBusy(false) }
  }
  const runNow = async () => {
    if (!detail) return
    setRunBusy(true)
    try {
      const r = await api.monitors.runNow(detail.id)
      const m = await api.monitors.get(detail.id)
      setDetail(m); void load(m.id)
      if (r.run_id) void openRun(r.run_id)
    } catch (e) { notify(e instanceof Error ? e.message : 'The run failed.') } finally { setRunBusy(false) }
  }

  const startEdit = () => {
    if (!detail) return
    setDraft({ collection_id: detail.collection_id, environment_id: detail.environment_id || '', interval_minutes: detail.interval_minutes,
      webhook_url: detail.webhook_url && !detail.webhook_url.startsWith('••') ? detail.webhook_url : '', notify: detail.notify, name: detail.name })
    setEditing(true); setError('')
  }

  const uptime = detail?.recent.length ? Math.round((detail.recent.filter(r => r.passed).length / detail.recent.length) * 100) : null
  const avg = detail?.recent.length ? detail.recent.reduce((n, r) => n + r.duration_ms, 0) / detail.recent.length : null

  return (
    <main className="runner-panel monitors-panel">
      <header className="runner-head">
        <div>
          <h1>Monitors</h1>
          <p>Run a collection on a schedule from Forge’s servers. Failures show up under the bell, with an AI explanation, and can go to Slack or Discord.</p>
        </div>
      </header>
      <div className="runner-body">
        <section className="runner-config" aria-label="Monitors">
          {canEdit && collections.length > 0 && !creating && (
            <button type="button" className="runner-file pick" onClick={() => { setCreating(true); setError(''); setDraft(d => ({ ...d, name: '', webhook_url: '', collection_id: d.collection_id || collections[0].id })) }}><Plus size={14} /> New monitor</button>
          )}
          {!collections.length && (
            <div className="runner-noc">
              <strong>Nothing to monitor yet</strong>
              <p>A monitor runs one collection on a schedule. Make a collection, import one from Postman, or let API Check build one from your docs.</p>
              <CollectionActions />
            </div>
          )}
          {monitors && monitors.length > 0 && (
            <ul className="monitor-list">
              {monitors.map(m => (
                <li key={m.id}>
                  <button type="button" className={selected === m.id && !creating ? 'active' : ''} onClick={() => { setSelected(m.id); setCreating(false) }}>
                    <span className={`monitor-state s-${!m.active ? 'paused' : m.last_status || 'new'}`} aria-hidden="true" />
                    <span className="monitor-name">{m.name}<small>{m.interval_label}{m.environment_name ? ` · ${m.environment_name}` : ''}</small></span>
                    <span className="monitor-when">{!m.active ? 'paused' : m.last_run_at ? ago(m.last_run_at) : 'not run yet'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {monitors && !monitors.length && !creating && collections.length > 0 && <p className="runner-empty">No monitors yet in this workspace.</p>}
          {monitors && !monitors.length && creating && collections.length > 0 && (
            <div className="monitor-pick">
              <strong>Pick what to watch</strong>
              <p>A monitor runs one collection, tests included, from Forge’s servers.</p>
              <ul>
                {collections.map(c => {
                  const n = requests.filter(r => r.collection_id === c.id).length
                  return (
                    <li key={c.id}>
                      <button type="button" disabled={!n} className={draft.collection_id === c.id ? 'active' : ''} onClick={() => setDraft(d => ({ ...d, collection_id: c.id, name: '' }))}>
                        <Folder size={14} /><span>{c.name}</span><small>{n ? `${n} request${n === 1 ? '' : 's'}` : 'no requests'}</small>
                      </button>
                    </li>
                  )
                })}
              </ul>
              <div className="monitor-next">
                <strong>After you create it</strong>
                <ol>
                  <li>The first run starts within a few minutes, then on your schedule.</li>
                  <li>When a run fails, everyone here sees it under the bell with Forge AI’s explanation, and on your webhook if you add one.</li>
                  <li>Every run is kept on this page with its report.</li>
                </ol>
              </div>
            </div>
          )}
        </section>

        <section className={`runner-results ${monitors && !monitors.length && !creating ? 'idle' : ''}`} aria-label="Monitor">
          {creating ? (
            <div className="runner-card fill monitor-card">
              <div className="runner-card-head"><strong>New monitor</strong><span>the first run happens within a few minutes</span></div>
              <MonitorForm draft={draft} setDraft={setDraft} collections={collections} environments={environments} busy={busy} error={error} submit={() => void create()}
                cancel={monitors?.length ? () => setCreating(false) : undefined} />
            </div>
          ) : detail ? <>
            <div className="monitor-head">
              <div>
                <h2>{detail.name}</h2>
                <p>{detail.collection_name} · {detail.interval_label}{detail.environment_name ? ` · ${detail.environment_name}` : ' · no environment'}{detail.active && detail.next_run_at ? ` · next run ${ago(detail.next_run_at)}` : ''}</p>
              </div>
              <div className="monitor-actions">
                <button type="button" className="outline-button" disabled={runBusy} onClick={() => void runNow()}><Play size={13} /> {runBusy ? 'Running…' : 'Run now'}</button>
                {canEdit && <>
                  <button type="button" className="outline-button" onClick={async () => { const m = await api.monitors.update(detail.id, { active: !detail.active }); setDetail({ ...m, recent: detail.recent }); void load(m.id) }}>
                    {detail.active ? <><Pause size={13} /> Pause</> : <><Play size={13} /> Resume</>}
                  </button>
                  <button type="button" className="outline-button" onClick={startEdit}>Edit</button>
                  <button type="button" className="outline-button danger" aria-label="Delete monitor" onClick={async () => { if (!window.confirm(`Delete the monitor “${detail.name}”? Its run history stays in Recent runs.`)) return; await api.monitors.remove(detail.id); void load(null) }}><Trash2 size={13} /></button>
                </>}
              </div>
            </div>
            {editing ? (
              <div className="runner-card fill monitor-card">
                <div className="runner-card-head"><strong>Edit monitor</strong></div>
                <MonitorForm editing draft={draft} setDraft={setDraft} collections={collections} environments={environments} busy={busy} error={error} submit={() => void save()} cancel={() => setEditing(false)} />
              </div>
            ) : <>
              <div className="runner-stats">
                <div className={detail.last_status === 'pass' ? 'ok' : detail.last_status ? 'bad' : ''}><strong>{!detail.active ? 'Paused' : detail.last_status === 'pass' ? 'Passing' : detail.last_status === 'fail' ? 'Failing' : detail.last_status === 'error' ? 'Error' : 'Waiting'}</strong><span>status</span></div>
                <div><strong>{uptime === null ? '—' : `${uptime}%`}</strong><span>passed (last {detail.recent.length})</span></div>
                <div><strong>{avg === null ? '—' : fmtDuration(avg)}</strong><span>average run</span></div>
                <div><strong>{detail.has_webhook ? 'Webhook' : 'In-app'}</strong><span>{NOTIFY.find(([v]) => v === detail.notify)?.[1].toLowerCase()}</span></div>
              </div>
              {detail.last_error && <div className="runner-banner bad">{detail.last_error}</div>}
              <div className="runner-card monitor-history">
                <div className="runner-card-head"><strong>Run history</strong><span>height is run time · click a bar to open the run</span></div>
                {detail.recent.length ? <RunDots runs={detail.recent} onPick={id => void openRun(id)} /> : <p className="runner-empty">No runs yet. {detail.active ? `The first one is ${ago(detail.next_run_at) || 'soon'}.` : 'Resume it to start.'}</p>}
              </div>
              {run && <>
                <div className="runner-viewing">
                  <span>Run from {new Date(run.created_at).toLocaleString()} · {run.total_requests} requests · {fmtDuration(run.duration_ms)}</span>
                  <button type="button" onClick={() => setRun(null)}>Close</button>
                </div>
                <RunReportCard runId={run.id} report={run.ai_summary} failing={!run.passed} />
                <RunResultList results={run.results as RunResult[]} onOpen={onOpenRequest ? (id => { const saved = requests.find(r => r.id === id); if (saved) onOpenRequest(saved) }) : undefined} />
              </>}
            </>}
          </> : monitors && !monitors.length ? <>
            <div className="empty-split runner-empty-split">
              <div className="es-text">
                <strong>Know when your API breaks</strong>
                <p>A monitor runs a collection, with its tests, every few minutes to once a week. When a run fails, everyone in the workspace is told, with Forge AI’s explanation of why.</p>
                <ul className="es-list">
                  <li><span>Schedule</span>every 5 minutes to once a week</li>
                  <li><span>Alerts</span>the bell at the top, Slack, Discord or any webhook</li>
                  <li><span>History</span>every run is kept, with its report</li>
                </ul>
              </div>
              <div className="es-ghost" aria-hidden="true">
                <div className="es-ghost-head"><span>Orders API</span><span>every 15 min</span><span className="es-sample">Sample</span></div>
                {[['Passing', 'status', 'ok'], ['96%', 'passed (last 24)', ''], ['412 ms', 'average run', '']].map(([v, l, k]) => (
                  <div className="es-run es-stat" key={l}><span className={`es-mark ${k}`}>{k ? '●' : ''}</span><b className={k}>{v}</b><span className="es-name">{l}</span></div>
                ))}
              </div>
            </div>
            <div className="runner-card fill">
              <div className="runner-card-ghost" aria-hidden="true">
                <div className="runner-card-head"><strong>Run history</strong><span>height is run time</span><span className="es-sample">Sample</span></div>
                <div className="run-dots ghost">
                  {Array.from({ length: 36 }, (_, i) => <span key={i} className={i === 22 || i === 23 ? 'bad' : 'ok'}><i style={{ height: `${30 + ((i * 37) % 55)}%` }} /></span>)}
                </div>
                <ul className="check-ghost-points">
                  <li><span className="run-kind k-cause">Alert</span><p>Orders API: failing. GET /orders/{'{{id}}'} returns 500 since the 10:15 run. Forge AI: the database pool is exhausted.</p></li>
                  <li><span className="run-kind k-data">Alert</span><p>Orders API recovered: all 12 requests pass again.</p></li>
                </ul>
              </div>
              <div className="runner-card-foot">
                <span>{collections.length ? 'Pick a collection and a schedule; the first run happens within a few minutes.' : 'Monitors need a collection with saved requests: make or import one from the left.'}</span>
                {canEdit && collections.length > 0 && <button type="button" className="primary-button" onClick={() => { setCreating(true); setError('') }}><Plus size={13} /> New monitor</button>}
              </div>
            </div>
          </> : null}
        </section>
      </div>
    </main>
  )
}
