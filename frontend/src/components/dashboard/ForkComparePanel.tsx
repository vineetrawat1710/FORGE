import { useEffect, useMemo, useState } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, ChevronRight, GitFork } from 'lucide-react'
import { api } from '../../api'
import type { ForkChange, ForkCompare } from '../../types/api'
import { notify } from '../../workspaces'
import { ago } from './RunViews'

const SECRET = new Set(['token', 'password', 'api_key_value'])
const CHANGE_LABEL = { added: 'Added', changed: 'Changed', removed: 'Removed' } as const
const KIND_LABEL = { collection: 'Settings', folder: 'Folder', request: 'Request' } as const

/** Shows a stored value as lines a person can read (headers as "key: value", auth with secrets masked...). */
function asText(field: string, value: unknown, folders: Record<string, string>): string {
  if (value === null || value === undefined || value === '') return ''
  if (field === 'folder' || field === 'parent') return folders[String(value)] || 'a folder'
  if (field === 'headers' || field === 'query') {
    return (value as [string, string, boolean, string | null][]).map(([k, v, on, d]) => `${k}: ${v}${on ? '' : '   (off)'}${d ? `   # ${d}` : ''}`).join('\n')
  }
  if (field === 'auth' && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== null && v !== '' && v !== undefined)
      .map(([k, v]) => `${k}: ${SECRET.has(k) ? `••••${String(v).slice(-4)}` : typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join('\n')
  }
  if (field === 'variables' && Array.isArray(value)) {
    return value.map(v => { const o = v as Record<string, unknown>; return `${o.key} = ${o.value ?? ''}${o.enabled === false ? '   (off)' : ''}` }).join('\n')
  }
  if (field === 'body' && typeof value === 'string') { try { return JSON.stringify(JSON.parse(value), null, 2) } catch { return value } }
  if (typeof value === 'object') return JSON.stringify(value, null, 2)
  return String(value)
}

type Row = { left: string | null; right: string | null; kind: 'same' | 'del' | 'add' | 'mod' }

/** A line diff (LCS) for side-by-side display; long texts fall back to showing both whole. */
function lineDiff(a: string, b: string): Row[] {
  const x = a ? a.split('\n') : [], y = b ? b.split('\n') : []
  if (x.length * y.length > 250000) return [{ left: a, right: b, kind: 'mod' }]
  const dp = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0))
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const rows: Row[] = []
  let i = 0, j = 0
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { rows.push({ left: x[i], right: y[j], kind: 'same' }); i++; j++ }
    else if (j < y.length && (i === x.length || dp[i][j + 1] >= dp[i + 1][j])) { rows.push({ left: null, right: y[j], kind: 'add' }); j++ }
    else { rows.push({ left: x[i], right: null, kind: 'del' }); i++ }
  }
  // pair a removed line with the added line right after it: shown as one changed row
  const out: Row[] = []
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k], n = rows[k + 1]
    if (r.kind === 'del' && n?.kind === 'add') { out.push({ left: r.left, right: n.right, kind: 'mod' }); k++ } else out.push(r)
  }
  return out
}

function FieldDiff({ label, before, after }: { label: string; before: string; after: string }) {
  const rows = useMemo(() => lineDiff(before, after), [before, after])
  const single = !before.includes('\n') && !after.includes('\n')
  return (
    <div className="fork-field">
      <div className="fork-field-label">{label}</div>
      {single ? (
        <div className="fork-inline"><span className="was">{before || <i>empty</i>}</span><span className="arrow">→</span><span className="now">{after || <i>empty</i>}</span></div>
      ) : (
        <div className="fork-diff" role="table">
          {rows.map((r, n) => (
            <div key={n} className={`fork-diff-row ${r.kind}`} role="row">
              <code className="l">{r.left ?? ''}</code><code className="r">{r.right ?? ''}</code>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ChangeRow({ c, checked, onToggle, folders, side, disabled }: { c: ForkChange; checked: boolean; onToggle: () => void; folders: Record<string, string>; side: 'yours' | 'theirs'; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const whole = c.after || c.before
  return (
    <li className={`fork-change ${c.conflict ? 'conflict' : ''}`}>
      <div className="fork-change-head">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={onToggle} aria-label={`Include ${c.name}`} />
        <button type="button" className="fork-change-title" onClick={() => setOpen(v => !v)} aria-expanded={open}>
          <ChevronRight size={13} className={open ? 'open' : ''} />
          <span className={`fork-badge ${c.change}`}>{CHANGE_LABEL[c.change]}</span>
          <span className="fork-kind">{KIND_LABEL[c.kind]}</span>
          {c.method && <b className={`method-${c.method.toLowerCase()}`}>{c.method}</b>}
          <span className="fork-name">{c.name}</span>
          {c.change === 'changed' && <small>{c.fields.map(f => f.label).join(', ')}</small>}
        </button>
        {c.conflict && <span className="fork-conflict" title="Both sides changed this. Tick it to take this side's version.">{side === 'yours' ? 'also changed in the original' : 'also changed in your fork'}</span>}
      </div>
      {open && (
        <div className="fork-change-body">
          {c.change === 'changed' ? c.fields.map(f => (
            <FieldDiff key={f.field} label={f.label} before={asText(f.field, f.before, folders)} after={asText(f.field, f.after, folders)} />
          )) : whole ? (
            <div className="fork-whole">
              {c.kind === 'request' && <code>{String(whole.method || '')} {String(whole.url || '')}</code>}
              {whole.description ? <p>{String(whole.description)}</p> : null}
              {c.kind === 'request' && whole.folder ? <p>In {folders[String(whole.folder)] || 'a folder'}</p> : null}
              <p className="muted">{c.change === 'added' ? (side === 'yours' ? 'New in your fork.' : 'New in the original.') : (side === 'yours' ? 'Deleted in your fork.' : 'Deleted in the original.')}</p>
            </div>
          ) : null}
        </div>
      )}
    </li>
  )
}

type Props = { collectionId: string; onOpenCollection: (id: string) => void; onChanged: () => void }

/** A fork beside its original: what changed on each side since the fork was made (or last synced), to merge or pull. */
export function ForkComparePanel({ collectionId, onOpenCollection, onChanged }: Props) {
  const [data, setData] = useState<ForkCompare | null>(null)
  const [error, setError] = useState('')
  const [pickYours, setPickYours] = useState<Set<string>>(new Set())
  const [pickTheirs, setPickTheirs] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<'merge' | 'pull' | null>(null)

  const load = async () => {
    try {
      const d = await api.collections.compare(collectionId)
      setData(d); setError('')
      setPickYours(new Set(d.yours.filter(c => !c.conflict).map(c => c.key)))
      setPickTheirs(new Set(d.theirs.filter(c => !c.conflict).map(c => c.key)))
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not compare.') }
  }
  useEffect(() => { setData(null); void load() }, [collectionId]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, key: string) => { const n = new Set(set); if (n.has(key)) n.delete(key); else n.add(key); setter(n) }
  const apply = async (kind: 'merge' | 'pull') => {
    if (!data) return
    const keys = [...(kind === 'merge' ? pickYours : pickTheirs)]
    const clash = (kind === 'merge' ? data.yours : data.theirs).filter(c => c.conflict && keys.includes(c.key))
    if (clash.length && !window.confirm(`${clash.length} of these ${clash.length === 1 ? 'was' : 'were'} changed on both sides. ${kind === 'merge' ? 'Your fork’s version replaces the original’s' : 'The original’s version replaces your fork’s'}. Go on?`)) return
    setBusy(kind)
    try {
      const r = kind === 'merge' ? await api.collections.merge(collectionId, keys) : await api.collections.pull(collectionId, keys)
      notify(kind === 'merge' ? `Merged ${r.applied} change${r.applied === 1 ? '' : 's'} into ${data.original.name}.` : `Pulled ${r.applied} change${r.applied === 1 ? '' : 's'} from ${data.original.name}.`)
      onChanged(); await load()
    } catch (e) { notify(e instanceof Error ? e.message : 'That did not work.') } finally { setBusy(null) }
  }

  if (error) return <main className="runner-panel fork-panel"><div className="fork-error"><strong>Can’t compare this fork</strong><p>{error}</p></div></main>
  if (!data) return <main className="runner-panel fork-panel"><p className="docs-loading">Comparing…</p></main>

  const section = (side: 'yours' | 'theirs') => {
    const list = side === 'yours' ? data.yours : data.theirs
    const picked = side === 'yours' ? pickYours : pickTheirs
    const setter = side === 'yours' ? setPickYours : setPickTheirs
    const allowed = side === 'yours' ? data.original.can_edit : data.fork.can_edit
    const count = list.filter(c => picked.has(c.key)).length
    return (
      <section className="fork-section">
        <header>
          <div>
            <h2>{side === 'yours' ? 'Changes in your fork' : `Changes in ${data.original.name}`}</h2>
            <p>{side === 'yours'
              ? (allowed ? `Merge sends the ticked ones to ${data.original.name}.` : `You can’t edit ${data.original.name}${data.original.workspace ? ` in ${data.original.workspace}` : ''}, so these stay in your fork. An editor there can merge them.`)
              : (allowed ? 'Pull brings the ticked ones into your fork.' : 'You can’t edit this fork.')}</p>
          </div>
          {list.length > 0 && allowed && (
            <button type="button" className="primary-button" disabled={!count || busy !== null} onClick={() => void apply(side === 'yours' ? 'merge' : 'pull')}>
              {side === 'yours' ? <ArrowUpFromLine size={13} /> : <ArrowDownToLine size={13} />}
              {busy === (side === 'yours' ? 'merge' : 'pull') ? 'Working…' : `${side === 'yours' ? 'Merge' : 'Pull'} ${count} change${count === 1 ? '' : 's'}`}
            </button>
          )}
        </header>
        {list.length ? (
          <ul className="fork-changes">
            {list.map(c => <ChangeRow key={c.key} c={c} side={side} folders={data.folder_names} disabled={!allowed} checked={picked.has(c.key)} onToggle={() => toggle(picked, setter, c.key)} />)}
          </ul>
        ) : <p className="fork-none">{side === 'yours' ? 'Nothing changed in your fork since it was last in sync.' : `${data.original.name} hasn’t changed since your fork was last in sync.`}</p>}
      </section>
    )
  }

  const conflicts = data.yours.filter(c => c.conflict).length
  return (
    <main className="runner-panel fork-panel">
      <header className="runner-head fork-head">
        <div>
          <h1><GitFork size={17} /> Compare &amp; merge</h1>
          <p>
            <button type="button" className="link-button" onClick={() => onOpenCollection(data.fork.id)}>{data.fork.name}</button>
            {data.fork.workspace ? ` (${data.fork.workspace})` : ''} is a fork of{' '}
            <button type="button" className="link-button" onClick={() => onOpenCollection(data.original.id)}>{data.original.name}</button>
            {data.original.workspace ? ` (${data.original.workspace})` : ''}. Last in sync {ago(data.synced_at)}.
            {conflicts > 0 && ` ${conflicts} item${conflicts === 1 ? ' was' : 's were'} changed on both sides: they start unticked.`}
          </p>
        </div>
      </header>
      <div className="fork-body">
        {section('yours')}
        {section('theirs')}
      </div>
    </main>
  )
}
