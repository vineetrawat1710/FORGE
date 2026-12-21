import { useRef, useState } from 'react'
import { FileUp, Plus, Trash2, X } from 'lucide-react'

/** A file kept inside the request body (base64), as the backend stores it. */
export type BodyFile = { name: string; type: string; size: number; data: string }
export type MultipartRow = { key: string; value: string; enabled: boolean; type: 'text' | 'file'; file?: BodyFile | null; description?: string | null }

export const MAX_FILE_BYTES = 5 * 1024 * 1024

export const formatBytes = (n: number) => n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(2)} MB`

export function readFile(file: File): Promise<BodyFile> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_FILE_BYTES) { reject(new Error(`"${file.name}" is ${formatBytes(file.size)}. Files can be up to 5 MB.`)); return }
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Could not read "${file.name}".`))
    reader.onload = () => {
      const url = String(reader.result || '')
      resolve({ name: file.name, type: file.type || '', size: file.size, data: url.slice(url.indexOf(',') + 1) })
    }
    reader.readAsDataURL(file)
  })
}

export function parseBinary(body: string | null): BodyFile | null {
  try { const f = JSON.parse(body || ''); return f && typeof f === 'object' && f.name ? { name: String(f.name), type: String(f.type || ''), size: Number(f.size || 0), data: String(f.data || '') } : null } catch { return null }
}

export function parseMultipart(body: string | null): MultipartRow[] {
  try {
    const rows = JSON.parse(body || '[]')
    return Array.isArray(rows) ? rows.map(r => ({ key: String(r.key || ''), value: String(r.value || ''), enabled: r.enabled !== false, type: r.type === 'file' ? 'file' : 'text', file: r.file || null, description: r.description || null })) : []
  } catch { return [] }
}

function FilePick({ onPick, label, onError }: { onPick: (f: BodyFile) => void; label: string; onError: (m: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return <>
    <button type="button" className="outline-button body-file-pick" onClick={() => input.current?.click()}><FileUp size={14} /> {label}</button>
    <input ref={input} type="file" hidden onChange={async event => {
      const f = event.target.files?.[0]; event.target.value = ''
      if (!f) return
      try { onPick(await readFile(f)) } catch (e) { onError(e instanceof Error ? e.message : 'Could not read the file.') }
    }} />
  </>
}

/** Binary body: one file sent as the raw request body. */
export function BinaryBody({ body, onChange }: { body: string | null; onChange: (body: string | null) => void }) {
  const file = parseBinary(body)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const pick = (f: BodyFile) => { setError(''); onChange(JSON.stringify(f)) }
  return <div className={`binary-body ${dragging ? 'dragging' : ''}`}
    onDragOver={e => { e.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)}
    onDrop={async e => { e.preventDefault(); setDragging(false); const f = e.dataTransfer.files?.[0]; if (f) { try { pick(await readFile(f)) } catch (err) { setError(err instanceof Error ? err.message : 'Could not read the file.') } } }}>
    {file ? <div className="binary-file">
      <div className="binary-file-info">
        <strong>{file.name}</strong>
        <span>{file.data ? `${formatBytes(file.size)} · ${file.type || 'unknown type, sent as application/octet-stream'}` : 'Not attached: imported requests keep only the file name. Choose the file again to send it.'}</span>
      </div>
      <FilePick label="Replace" onPick={pick} onError={setError} />
      <button type="button" className="icon-button" aria-label="Remove file" onClick={() => { setError(''); onChange(null) }}><X size={15} /></button>
    </div> : <div className="binary-empty">
      <FileUp size={22} />
      <strong>Send a file as the request body</strong>
      <span>Images, PDFs, archives… up to 5 MB. Its content type is used unless you set a Content-Type header.</span>
      <FilePick label="Choose file" onPick={pick} onError={setError} />
      <small>or drop it here</small>
    </div>}
    {error && <span className="collection-settings-error" role="alert">{error}</span>}
  </div>
}

/** Form data rows: text values or files (multipart/form-data). */
export function MultipartBody({ body, onChange }: { body: string | null; onChange: (body: string) => void }) {
  const rows = parseMultipart(body)
  const [error, setError] = useState('')
  const view = [...rows, { key: '', value: '', enabled: true, type: 'text' as const, file: null }]
  const commit = (next: MultipartRow[]) => { setError(''); onChange(JSON.stringify(next.filter(r => r.key.trim() || r.value || r.file))) }
  const update = (i: number, patch: Partial<MultipartRow>) => commit(view.map((r, j) => j === i ? { ...r, ...patch } : r))
  return <div className="multipart-body">
    <div className="cvar-table mp-table" role="table">
      <div className="cvar-row mp-row cvar-head" role="row"><span /><span>Key</span><span>Type</span><span>Value</span><span /></div>
      {view.map((row, i) => {
        const empty = i === rows.length
        return <div className={`cvar-row mp-row ${row.enabled ? '' : 'off'}`} role="row" key={i}>
          <input type="checkbox" aria-label="Enabled" checked={row.enabled} disabled={empty} onChange={e => update(i, { enabled: e.target.checked })} />
          <input aria-label="Field name" placeholder={empty ? 'Add a field' : ''} value={row.key} spellCheck={false} onChange={e => update(i, { key: e.target.value })} />
          <select aria-label="Field type" value={row.type} onChange={e => update(i, { type: e.target.value as 'text' | 'file', ...(e.target.value === 'text' ? { file: null } : { value: '' }) })}>
            <option value="text">Text</option><option value="file">File</option>
          </select>
          {row.type === 'file'
            ? <div className="mp-file">{row.file ? <span className={row.file.data ? '' : 'mp-missing'} title={row.file.data ? formatBytes(row.file.size) : 'Not attached: choose it again'}>{row.file.name}{row.file.data ? ` · ${formatBytes(row.file.size)}` : ' (choose again)'}</span> : null}
                <FilePick label={row.file ? 'Replace' : 'Choose file'} onPick={file => update(i, { file })} onError={setError} /></div>
            : <input aria-label="Field value" placeholder={empty ? 'Value' : ''} value={row.value} spellCheck={false} onChange={e => update(i, { value: e.target.value })} />}
          {empty ? <span /> : <button type="button" className="icon-button" aria-label={`Delete ${row.key || 'field'}`} onClick={() => commit(rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button>}
        </div>
      })}
    </div>
    <button type="button" className="editor-add-button" onClick={() => commit([...rows, { key: `field${rows.length + 1}`, value: '', enabled: true, type: 'text' }])}><Plus size={13} /> Add field</button>
    {error && <span className="collection-settings-error" role="alert">{error}</span>}
  </div>
}

/** GraphQL body: query + variables (JSON), stored as {"query", "variables"}. */
export function GraphQLBody({ body, onChange }: { body: string | null; onChange: (body: string) => void }) {
  let query = '', variables = ''
  try { const d = JSON.parse(body || ''); if (d && typeof d === 'object' && !Array.isArray(d)) { query = String(d.query || ''); variables = typeof d.variables === 'string' ? d.variables : d.variables ? JSON.stringify(d.variables, null, 2) : '' } else query = body || '' } catch { query = body || '' }
  const set = (patch: { query?: string; variables?: string }) => onChange(JSON.stringify({ query, variables, ...patch }))
  let varError = ''
  if (variables.trim() && !/\{\{[^}]+\}\}/.test(variables)) {
    try { const v = JSON.parse(variables); if (!v || typeof v !== 'object' || Array.isArray(v)) varError = 'Variables must be a JSON object, like {"id": 1}' } catch (e) { varError = `Not valid JSON: ${(e as Error).message}` }
  }
  return <div className="graphql-body">
    <label className="graphql-pane"><span>Query</span>
      <textarea aria-label="GraphQL query" value={query} spellCheck={false} placeholder={'query GetUser($id: ID!) {\n  user(id: $id) {\n    id\n    name\n  }\n}'} onChange={e => set({ query: e.target.value })} />
    </label>
    <label className="graphql-pane"><span>Variables <small>JSON</small></span>
      <textarea aria-label="GraphQL variables" className={varError ? 'invalid' : ''} value={variables} spellCheck={false} placeholder={'{\n  "id": "1"\n}'} onChange={e => set({ variables: e.target.value })} />
      {varError && <small className="editor-field-error">{varError}</small>}
    </label>
    <p className="auth-hint">Sent as a JSON POST: <code>{'{"query": …, "variables": …}'}</code>. <code>{'{{variables}}'}</code> from your environment work in both boxes.</p>
  </div>
}
