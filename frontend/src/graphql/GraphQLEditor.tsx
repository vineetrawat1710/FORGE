// The GraphQL body: schema status, explorer, query editor and variables. Loaded only when a GraphQL body is opened.
import { useEffect, useMemo, useRef, useState } from 'react'
import { FileUp, ListTree, RefreshCw, Sparkles, Wand2 } from 'lucide-react'
import { parse, print, validate, type GraphQLSchema } from 'graphql'
import { api } from '../api'
import { cached, forget, remember, schemaForAI, schemaFromFile, schemaFromIntrospection, schemaStats, type SchemaState } from './schema'
import QueryInput, { problemsOf } from './QueryInput'
import Explorer from './Explorer'
import { operationsOf, toggleArg, toggleField, type RootKind } from './queryEdit'

export type SchemaFetch = () => Promise<{ status_code: number | null; body: string | null; error?: string | null }>

type Body = { query: string; variables: string; operationName: string }

function readBody(body: string | null): Body {
  try {
    const d = JSON.parse(body || '')
    if (d && typeof d === 'object' && !Array.isArray(d)) {
      return { query: String(d.query || ''), variables: typeof d.variables === 'string' ? d.variables : d.variables ? JSON.stringify(d.variables, null, 2) : '', operationName: String(d.operationName || '') }
    }
  } catch { /* plain query text */ }
  return { query: body || '', variables: '', operationName: '' }
}

/** The AI's variables, with the value of every variable the user had already set kept as it was. */
function keepValues(mine: string, theirs: string): string {
  try {
    const next = JSON.parse(theirs || '{}'), old = mine.trim() ? JSON.parse(mine) : {}
    if (!next || typeof next !== 'object' || Array.isArray(next) || !old || typeof old !== 'object') return theirs
    for (const k of Object.keys(next)) if (k in old && old[k] !== '' && old[k] !== null) next[k] = old[k]
    return Object.keys(next).length ? JSON.stringify(next, null, 2) : ''
  } catch { return theirs }
}

const writeBody = (b: Body) => JSON.stringify(b.operationName ? b : { query: b.query, variables: b.variables })
const looksLikeUrl = (url: string) => /^(https?:\/\/[^\s/]+|\{\{[^}]+\}\})/i.test(url.trim())
const ago = (at: number) => { const s = Math.round((Date.now() - at) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago` }

export default function GraphQLEditor({ body, onChange, url, fetchSchema }: { body: string | null; onChange: (body: string) => void; url: string; fetchSchema?: SchemaFetch }) {
  const value = readBody(body)
  const key = url.trim()
  const [state, setState] = useState<SchemaState>(() => cached(key) || { status: 'idle' })
  const [showExplorer, setShowExplorer] = useState(true)
  const [kindPick, setKindPick] = useState<RootKind | null>(null)
  const [ai, setAi] = useState<{ open: boolean; prompt: string; busy: boolean; note: string; undo: Body | null }>({ open: false, prompt: '', busy: false, note: '', undo: null })
  const fileInput = useRef<HTMLInputElement>(null)
  const latest = useRef(key)
  const schema: GraphQLSchema | null = state.status === 'ready' ? state.schema : null

  const set = (patch: Partial<Body>) => onChange(writeBody({ ...value, ...patch }))

  const load = async (force = false) => {
    if (!fetchSchema || !looksLikeUrl(key)) { setState({ status: 'idle' }); return }
    if (!force) { const hit = cached(key); if (hit) { setState(hit); return } }
    const forKey = key
    setState({ status: 'loading' })
    try {
      const res = await fetchSchema()
      if (latest.current !== forKey) return
      if (res.error && !res.body) throw new Error(res.error)
      if ((res.status_code || 0) >= 400 && !(res.body || '').includes('__schema')) throw new Error(`The server answered ${res.status_code}. Check the URL and auth.`)
      const ready = { status: 'ready' as const, schema: schemaFromIntrospection(res.body || ''), source: 'fetched' as const, at: Date.now() }
      remember(forKey, ready)
      setState(ready)
    } catch (err) {
      if (latest.current !== forKey) return
      setState({ status: 'error', message: err instanceof Error ? err.message : 'Could not load the schema.', introspectionOff: (err as { introspectionOff?: boolean }).introspectionOff })
    }
  }

  // fetch the schema for this URL, a moment after it stops changing
  useEffect(() => {
    latest.current = key
    const hit = cached(key)
    if (hit) { setState(hit); return }
    if (!looksLikeUrl(key)) { setState({ status: 'idle' }); return }
    const t = setTimeout(() => { void load() }, 700)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const onFile = async (file: File) => {
    try {
      const ready = { status: 'ready' as const, schema: schemaFromFile(await file.text()), source: 'file' as const, at: Date.now(), name: file.name }
      remember(key, ready)
      setState(ready)
    } catch (err) {
      setState({ status: 'error', message: `That file is not a schema: ${err instanceof Error ? err.message : 'unreadable'}` })
    }
  }

  const problems = useMemo(() => problemsOf(value.query, schema), [value.query, schema])
  const operations = useMemo(() => operationsOf(value.query), [value.query])
  const currentOp = operations.find(o => o.name === value.operationName) || operations[0]
  const kind: RootKind = kindPick || (currentOp?.kind === 'mutation' ? 'mutation' : 'query')

  let varError = ''
  if (value.variables.trim() && !/\{\{[^}]+\}\}/.test(value.variables)) {
    try { const v = JSON.parse(value.variables); if (!v || typeof v !== 'object' || Array.isArray(v)) varError = 'Variables must be a JSON object, like {"id": 1}' } catch (e) { varError = `Not valid JSON: ${(e as Error).message}` }
  }

  const prettify = () => { try { set({ query: print(parse(value.query)) }) } catch { /* the problems list already says why */ } }

  const applyEdit = (r: { query: string; variables: string | null } | null) => {
    if (!r) return
    const ops = operationsOf(r.query)
    onChange(writeBody({ query: r.query, variables: r.variables ?? value.variables, operationName: ops.length > 1 ? (value.operationName || ops[0].name) : '' }))
  }

  const writeWithAI = async () => {
    if (!schema || !ai.prompt.trim()) return
    setAi(a => ({ ...a, busy: true, note: '' }))
    const before = value
    try {
      const sdl = schemaForAI(schema, ai.prompt)
      let out = await api.ai.graphqlQuery({ prompt: ai.prompt.trim(), schema_sdl: sdl, query: value.query.trim() || null })
      // check it against the full schema; one more try with the errors if it does not fit
      const check = (q: string) => { try { return validate(schema, parse(q)).map(e => e.message) } catch (e) { return [(e as Error).message] } }
      let errors = out.query ? check(out.query) : []
      if (out.query && errors.length) {
        out = await api.ai.graphqlQuery({ prompt: ai.prompt.trim(), schema_sdl: sdl, query: out.query, errors })
        errors = out.query ? check(out.query) : []
      }
      if (!out.query) { setAi(a => ({ ...a, busy: false, note: out.explanation || 'No query came back.' })); return }
      // formatted like the rest of the editor, and the values you already set win over the AI's examples
      let query = out.query
      try { query = print(parse(out.query)) } catch { /* keep it as written; the problems list says why */ }
      const ops = operationsOf(query)
      onChange(writeBody({ query, variables: keepValues(before.variables, out.variables || ''), operationName: ops.length > 1 ? ops[0].name : '' }))
      setKindPick(null)
      setAi(a => ({ ...a, busy: false, open: false, undo: before,
        note: errors.length ? `${out.explanation} It still has ${errors.length} problem${errors.length === 1 ? '' : 's'}, shown under the query.` : out.explanation || 'Done.' }))
    } catch (err) {
      setAi(a => ({ ...a, busy: false, note: err instanceof Error ? err.message : 'The AI could not write it.' }))
    }
  }

  const stats = schema ? schemaStats(schema) : null
  return <div className={`gq-body${showExplorer && schema ? ' with-explorer' : ''}`}>
    <div className="gq-bar">
      <div className={`gq-schema gq-schema-${state.status}`}>
        {state.status === 'ready' && stats && <>
          <span className="gq-dot" /> <b>Schema</b>
          <span>{stats.types} types · {stats.queries} queries{stats.mutations ? ` · ${stats.mutations} mutations` : ''}</span>
          <span className="gq-muted">{state.source === 'file' ? `from ${state.name || 'a file'}` : `fetched ${ago(state.at)}`}</span>
          {fetchSchema && looksLikeUrl(key) && <button type="button" className="gq-link" onClick={() => { forget(key); void load(true) }}><RefreshCw size={12} /> Refresh</button>}
        </>}
        {state.status === 'loading' && <><span className="gq-dot spin" /> Fetching the schema…</>}
        {state.status === 'idle' && <span className="gq-muted">Enter the GraphQL endpoint URL above and Forge fetches its schema.</span>}
        {state.status === 'error' && <>
          <span className="gq-dot bad" /> <b>No schema.</b> <span className="gq-muted">{state.message}</span>
          {fetchSchema && looksLikeUrl(key) && <button type="button" className="gq-link" onClick={() => void load(true)}>Try again</button>}
        </>}
        <button type="button" className="gq-link" onClick={() => fileInput.current?.click()} title="Introspection JSON or SDL (.graphql)"><FileUp size={12} /> Load schema file</button>
        <input ref={fileInput} type="file" accept=".json,.graphql,.graphqls,.gql,.sdl,.txt" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = '' }} />
      </div>
      <div className="gq-actions">
        {operations.length > 1 && <label className="gq-op">Run
          <select value={currentOp?.name || ''} onChange={e => { set({ operationName: e.target.value }); setKindPick(null) }} aria-label="Operation to run">
            {operations.map((o, i) => <option key={i} value={o.name} disabled={!o.name}>{o.name || '(unnamed)'} · {o.kind}</option>)}
          </select>
        </label>}
        {schema && <button type="button" className={`gq-btn${showExplorer ? ' on' : ''}`} onClick={() => setShowExplorer(s => !s)} title="Show or hide the schema explorer"><ListTree size={13} /> Explorer</button>}
        <button type="button" className="gq-btn" onClick={prettify} disabled={!value.query.trim()} title="Format the query"><Wand2 size={13} /> Prettify</button>
        <button type="button" className="gq-btn" onClick={() => setAi(a => ({ ...a, open: !a.open, note: '' }))} disabled={!schema} title={schema ? 'Describe the query and the AI writes it from the schema' : 'Load the schema first'}><Sparkles size={13} /> Write with AI</button>
      </div>
    </div>
    {ai.open && schema && <form className="gq-ai" onSubmit={e => { e.preventDefault(); void writeWithAI() }}>
      <input autoFocus value={ai.prompt} onChange={e => setAi(a => ({ ...a, prompt: e.target.value }))} disabled={ai.busy}
        placeholder={value.query.trim() ? 'Say what to change, e.g. “also get each order’s items”' : 'Describe the query, e.g. “the last 5 orders of user 1 with their totals”'} aria-label="Describe the query" />
      <button type="submit" className="gq-ai-go" disabled={ai.busy || !ai.prompt.trim()}>{ai.busy ? 'Writing…' : value.query.trim() ? 'Change query' : 'Write query'}</button>
    </form>}
    {ai.note && !ai.open && <div className="gq-ai-note"><Sparkles size={12} /> {ai.note}
      {ai.undo && <button type="button" className="gq-link" onClick={() => { onChange(writeBody(ai.undo!)); setAi(a => ({ ...a, undo: null, note: '' })) }}>Undo</button>}</div>}
    <div className="gq-panes">
      {showExplorer && schema && <Explorer schema={schema} query={value.query} opName={currentOp?.name} kind={kind} onKind={setKindPick}
        onField={(path, on) => applyEdit(toggleField(value.query, value.variables, schema, kind, currentOp?.kind === kind ? currentOp?.name : undefined, path, on))}
        onArg={(path, arg, on) => applyEdit(toggleArg(value.query, value.variables, schema, kind, currentOp?.kind === kind ? currentOp?.name : undefined, path, arg, on))} />}
      <div className="gq-pane gq-pane-query">
        <span className="gq-pane-label">Query</span>
        <QueryInput value={value.query} onChange={query => set({ query })} schema={schema} problems={problems}
          placeholder={schema ? 'Start typing, or tick fields in the explorer. Ctrl+Space suggests fields.' : 'query GetUser($id: ID!) {\n  user(id: $id) {\n    id\n    name\n  }\n}'} />
        {problems.length > 0 && <ul className="gq-problems" role="alert">
          {problems.slice(0, 4).map((p, i) => <li key={i}><b>Line {p.line + 1}</b> {p.message}</li>)}
          {problems.length > 4 && <li className="gq-muted">and {problems.length - 4} more</li>}
        </ul>}
      </div>
      <div className="gq-pane gq-pane-vars">
        <span className="gq-pane-label">Variables <small>JSON</small></span>
        <textarea aria-label="GraphQL variables" className={varError ? 'invalid' : ''} value={value.variables} spellCheck={false} placeholder={'{\n  "id": "1"\n}'} onChange={e => set({ variables: e.target.value })} />
        {varError && <small className="editor-field-error">{varError}</small>}
        <p className="gq-muted gq-hint">Sent as a JSON POST. <code>{'{{variables}}'}</code> from your environment work in both boxes.</p>
      </div>
    </div>
  </div>
}
