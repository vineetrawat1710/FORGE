import { api } from './api'
import type { CollectionSummary } from './types/api'
import { getPrefs } from './prefs'
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { BinaryBody, GraphQLBody, MultipartBody } from './components/dashboard/BodyFiles'
import { Copy, Plus, Sparkles, Trash2 } from 'lucide-react'

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS'
export type BodyType = 'none' | 'json' | 'text' | 'form' | 'multipart' | 'xml' | 'graphql' | 'binary'
export type AuthorizationType = 'none' | 'bearer' | 'basic' | 'api_key' | 'inherit' | 'oauth2' | 'digest' | 'awsv4'

export type RequestRow = { id?: string; client_id?: string; enabled: boolean; key: string; value: string; description?: string | null }
export type RequestAuthorization = {
  type: AuthorizationType
  token?: string | null
  username?: string | null
  password?: string | null
  api_key_name?: string | null
  api_key_value?: string | null
  api_key_in?: 'header' | 'query' | null
  options?: Record<string, string> | null // oauth2 / awsv4 settings
}
export type RequestEditorValue = {
  description?: string | null
  headers: RequestRow[]
  query_parameters: RequestRow[]
  authorization: RequestAuthorization
  body: string | null
  body_type: BodyType
  timeout: number
  follow_redirects: boolean
  verify_ssl: boolean
  pre_request_script: string
  test_script: string
}

type TableKind = 'parameter' | 'header' | 'form'
type EditorRow = RequestRow & { client_id: string; secret?: boolean }

export const defaultEditorValue = (): RequestEditorValue => ({
  description: null,
  headers: [],
  query_parameters: [],
  authorization: { type: 'inherit' },
  body: null,
  body_type: 'none',
  timeout: getPrefs().timeout,
  follow_redirects: getPrefs().followRedirects,
  verify_ssl: getPrefs().verifySsl,
  pre_request_script: '',
  test_script: '',
})

const emptyRow = (): EditorRow => ({ client_id: crypto.randomUUID(), enabled: true, key: '', value: '', description: '' })
const rowKey = (row: EditorRow) => row.id || row.client_id
const toEditorRows = (rows: RequestRow[]) => [...rows.map(row => ({ ...row, client_id: row.client_id || row.id || crypto.randomUUID(), description: row.description || '', secret: row.key.toLowerCase() === 'authorization' })), emptyRow()]
const toRequestRows = (rows: EditorRow[]): RequestRow[] => rows.filter(row => row.key.trim() || row.value.trim() || (row.description || '').trim()).map(row => ({ id: row.id, client_id: row.client_id, enabled: row.enabled, key: row.key, value: row.value, description: row.description || null }))
const patchValue = (value: RequestEditorValue, patch: Partial<RequestEditorValue>) => ({ ...value, ...patch })

const rowsFromUrlEncodedBody = (body: string): RequestRow[] => {
  const params = new URLSearchParams(body)
  return Array.from(params.entries()).map(([key, value]) => ({ enabled: true, key, value, description: '' }))
}


const rowsToUrlEncodedBody = (rows: RequestRow[]) => {
  const params = new URLSearchParams()
  rows.filter(row => row.enabled !== false && row.key.trim()).forEach(row => params.append(row.key.trim(), row.value || ''))
  return params.toString()
}


function VariableText({ value }: { value: string }) {
  const parts = value.split(/(\{\{[^}]+\}\})/g)
  return <>{parts.map((part, index) => part.startsWith('{{') ? <span className="editor-variable" key={index}>{part}</span> : part)}</>
}

function EditorTable({ kind, rows: contractRows, onChange }: { kind: TableKind; rows: RequestRow[]; onChange: (rows: RequestRow[]) => void }) {
  const rows = useMemo(() => toEditorRows(contractRows), [contractRows])
  const [editing, setEditing] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const label = kind === 'parameter' ? 'Parameter' : kind === 'header' ? 'Header' : 'Form Field'
  const commitRows = (next: EditorRow[]) => onChange(toRequestRows(next))
  const update = (id: string, field: keyof EditorRow, value: string | boolean) => {
    const next = rows.map(row => rowKey(row) === id ? { ...row, [field]: value } : row)
    commitRows(next)
    if (field === 'key') setErrors(current => ({ ...current, [id]: '' }))
  }
  const validate = (row: EditorRow) => {
    if (!row.key && !row.value) return ''
    if (!row.key) return kind === 'header' ? 'Header name is required' : 'Parameter name is required'
    const duplicate = rows.some(item => rowKey(item) !== rowKey(row) && item.enabled && item.key.trim().toLowerCase() === row.key.trim().toLowerCase() && item.key)
    return duplicate ? `Duplicate ${label.toLowerCase()} name` : ''
  }
  const finish = (row: EditorRow) => setErrors(current => ({ ...current, [rowKey(row)]: validate(row) }))
  const duplicate = (row: EditorRow) => {
    const index = rows.findIndex(item => rowKey(item) === rowKey(row))
    const copy = { ...row, id: undefined, client_id: crypto.randomUUID() }
    commitRows([...rows.slice(0, index + 1), copy, ...rows.slice(index + 1)])
  }
  const remove = (id: string) => commitRows(rows.filter(row => rowKey(row) !== id))
  const handleKey = (event: KeyboardEvent<HTMLInputElement>, row: EditorRow, field: keyof EditorRow) => {
    if (event.key === 'Escape') { setEditing(null); return }
    if (event.key === 'Enter') { event.preventDefault(); finish(row); const index = rows.findIndex(item => rowKey(item) === rowKey(row)); const next = rows[index + 1] || rows[index - 1]; if (next) inputRefs.current[`${rowKey(next)}-${field}`]?.focus() }
    if (event.key === 'Delete' && !row.key && !row.value) remove(rowKey(row))
  }
  return <div className="editor-table-wrap">
    <div className="editor-table" role="table" aria-label={`${label}s`}>
      <div className="editor-table-head" role="row"><span>Enabled</span><span>{label}</span><span>Value</span><span>Description <small>optional</small></span><span>Actions</span></div>
      {rows.map(row => <div className={`editor-table-row ${errors[rowKey(row)] ? 'has-error' : ''}`} role="row" key={rowKey(row)}>
        <label className="editor-check"><input type="checkbox" checked={row.enabled} onChange={event => update(rowKey(row), 'enabled', event.target.checked)} aria-label={`Enable ${label.toLowerCase()}`} /></label>
        {(['key', 'value', 'description'] as const).map(field => <div className={`editor-cell ${editing === `${rowKey(row)}-${field}` ? 'is-editing' : ''}`} key={field}>
          {editing === `${rowKey(row)}-${field}` || row[field] ? <input autoFocus={editing === `${rowKey(row)}-${field}`} ref={element => { inputRefs.current[`${rowKey(row)}-${field}`] = element }} value={row[field] || ''} placeholder={`Add ${field}`} aria-label={`${label} ${field}`} onFocus={() => setEditing(`${rowKey(row)}-${field}`)} onChange={event => update(rowKey(row), field, event.target.value)} onBlur={() => finish(row)} onKeyDown={event => handleKey(event, row, field)} /> : <button className="editor-cell-placeholder" onClick={() => setEditing(`${rowKey(row)}-${field}`)}>Add {field}</button>}
          {field === 'value' && row.secret && row.value && editing !== `${rowKey(row)}-${field}` ? <span className="editor-secret" aria-hidden="true">••••••••</span> : null}
          {field === 'key' && errors[rowKey(row)] ? <small className="editor-field-error">{errors[rowKey(row)]}</small> : null}
          {field === 'value' && row[field]?.endsWith('{{') ? <div className="editor-variable-suggestions" role="listbox">{['BASE_URL', 'TOKEN', 'USER_ID'].map(variable => <button type="button" key={variable} onMouseDown={event => event.preventDefault()} onClick={() => update(rowKey(row), 'value', `${row.value}${variable}}}`)}>{`{{${variable}}}`}</button>)}</div> : null}
        </div>)}
        <div className="editor-row-actions"><button type="button" title={`Duplicate ${label.toLowerCase()}`} aria-label={`Duplicate ${label.toLowerCase()}`} onClick={() => duplicate(row)}><Copy size={13} /></button><button type="button" title={`Delete ${label.toLowerCase()}`} aria-label={`Delete ${label.toLowerCase()}`} onClick={() => remove(rowKey(row))}><Trash2 size={13} /></button></div>
      </div>)}
    </div>
    <button type="button" className="editor-add-button" onClick={() => commitRows([...rows, emptyRow()])}><Plus size={13} /> Add {label}</button>
  </div>
}

export const AUTH_LABELS: Record<string, string> = { none: 'No Auth', bearer: 'Bearer Token', basic: 'Basic Auth', api_key: 'API Key', oauth2: 'OAuth 2.0', digest: 'Digest Auth', awsv4: 'AWS Signature', inherit: 'Inherit from collection' }

function InheritNote({ collection, onEdit }: { collection?: CollectionSummary | null; onEdit?: () => void }) {
  const auth = collection?.auth
  const has = !!auth && auth.type !== 'none' && auth.type !== 'inherit'
  return <div className="inherit-note">
    {!collection
      ? <p>This request is not in a collection, so no auth is sent. Save it to a collection to share that collection's auth.</p>
      : has
        ? <p>Uses <b>{AUTH_LABELS[auth!.type]}</b> from <b>{collection.name}</b>.</p>
        : <p><b>{collection.name}</b> has no auth set, so none is sent.</p>}
    {collection && onEdit && <button type="button" className="outline-button" onClick={onEdit}>{has ? 'Edit collection auth' : 'Set collection auth'}</button>}
  </div>
}

export function AuthorizationEditor({ value, onChange, allowInherit = true, collection, onEditCollection }: { value: RequestAuthorization; onChange: (value: RequestAuthorization) => void; allowInherit?: boolean; collection?: CollectionSummary | null; onEditCollection?: () => void }) {
  const type = value.type || 'none'
  const set = (patch: Partial<RequestAuthorization>) => onChange({ ...value, ...patch })
  const text = (label: string, key: 'token' | 'username' | 'password' | 'api_key_name' | 'api_key_value', props: { placeholder?: string; secret?: boolean } = {}) =>
    <label className="editor-field">{label}<input type={props.secret ? 'password' : 'text'} value={value[key] || ''} onChange={event => set({ [key]: event.target.value })} placeholder={props.placeholder} spellCheck={false} autoComplete="off" /></label>
  const types: AuthorizationType[] = [...(allowInherit ? ['inherit' as const] : []), 'none', 'bearer', 'api_key', 'basic', 'oauth2', 'digest', 'awsv4']
  return <div className="editor-panel authorization-editor">
    <label className="editor-select-label">Authorization type<select value={type} onChange={event => onChange({ type: event.target.value as AuthorizationType })}>{types.map(t => <option key={t} value={t}>{AUTH_LABELS[t]}</option>)}</select></label>
    {type === 'inherit' && <InheritNote collection={collection} onEdit={onEditCollection} />}
    {type === 'bearer' && text('Token', 'token', { placeholder: '{{TOKEN}}' })}
    {type === 'api_key' && <div className="editor-field-grid">{text('Key', 'api_key_name', { placeholder: 'X-API-Key' })}{text('Value', 'api_key_value', { placeholder: '{{API_KEY}}' })}<label className="editor-field">Add to<select value={value.api_key_in || 'header'} onChange={event => set({ api_key_in: event.target.value as 'header' | 'query' })}><option value="header">Header</option><option value="query">Query params</option></select></label></div>}
    {type === 'basic' && <div className="editor-field-grid">{text('Username', 'username')}{text('Password', 'password', { secret: true })}</div>}
    {type === 'digest' && <>
      <div className="editor-field-grid">{text('Username', 'username')}{text('Password', 'password', { secret: true })}</div>
      <p className="auth-hint">The server answers the first try with a challenge (401); Forge replies with the hashed credentials automatically. Your password is never sent as is.</p>
    </>}
    {type === 'awsv4' && <AwsEditor value={value} onChange={onChange} />}
    {type === 'oauth2' && <OAuth2Editor value={value} onChange={onChange} collectionId={collection?.id || null} />}
  </div>
}

function OptionField({ value, onChange, name, label, placeholder, secret, hint }: { value: RequestAuthorization; onChange: (value: RequestAuthorization) => void; name: string; label: string; placeholder?: string; secret?: boolean; hint?: string }) {
  const options = value.options || {}
  return <label className="editor-field">{label}<input type={secret ? 'password' : 'text'} value={options[name] || ''} spellCheck={false} autoComplete="off" placeholder={placeholder}
    onChange={event => onChange({ ...value, options: { ...options, [name]: event.target.value } })} />{hint && <small>{hint}</small>}</label>
}

function AwsEditor({ value, onChange }: { value: RequestAuthorization; onChange: (value: RequestAuthorization) => void }) {
  const f = (name: string, label: string, extra: { placeholder?: string; secret?: boolean; hint?: string } = {}) => <OptionField value={value} onChange={onChange} name={name} label={label} {...extra} />
  return <>
    <div className="editor-field-grid">
      {f('access_key', 'Access key', { placeholder: '{{AWS_ACCESS_KEY_ID}}' })}
      {f('secret_key', 'Secret key', { placeholder: '{{AWS_SECRET_ACCESS_KEY}}', secret: true })}
      {f('region', 'Region', { placeholder: 'us-east-1' })}
      {f('service', 'Service name', { placeholder: 'execute-api, s3, es…' })}
      {f('session_token', 'Session token', { placeholder: 'Only for temporary credentials', secret: true })}
    </div>
    <p className="auth-hint">Each send is signed with Signature Version 4 over the final URL and body. Keep the keys in an environment and use <code>{'{{name}}'}</code> here.</p>
  </>
}

function OAuth2Editor({ value, onChange, collectionId }: { value: RequestAuthorization; onChange: (value: RequestAuthorization) => void; collectionId: string | null }) {
  const options = value.options || {}
  const setOpt = (patch: Record<string, string>) => onChange({ ...value, options: { ...options, ...patch } })
  const grant = options.grant_type || 'client_credentials'
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const f = (name: string, label: string, extra: { placeholder?: string; secret?: boolean; hint?: string } = {}) => <OptionField value={value} onChange={next => { setMessage(null); onChange(next) }} name={name} label={label} {...extra} />
  const expiresAt = Number(options.expires_at || 0)
  const expired = expiresAt > 0 && expiresAt * 1000 < Date.now()

  const getToken = async () => {
    if (!options.token_url?.trim()) { setMessage({ kind: 'error', text: 'Enter the token URL first.' }); return }
    setBusy(true); setMessage(null)
    try {
      const res = await api.oauth2.token({
        grant_type: grant as 'client_credentials' | 'password', token_url: options.token_url, client_id: options.client_id || '', client_secret: options.client_secret || '',
        scope: options.scope || '', username: options.username || '', password: options.password || '', client_auth: (options.client_auth as 'header' | 'body') || 'header', collection_id: collectionId,
      })
      const next = { ...options }
      if (res.expires_at) next.expires_at = String(res.expires_at); else delete next.expires_at
      onChange({ ...value, token: res.access_token, options: next })
      setMessage({ kind: 'ok', text: `Got a new ${res.token_type || 'access'} token${res.expires_in ? `, valid for ${res.expires_in >= 3600 ? `${Math.round(res.expires_in / 360) / 10} h` : `${Math.round(res.expires_in / 60)} min`}` : ''}. Save the request to keep it.` })
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Could not get a token.' })
    } finally {
      setBusy(false)
    }
  }

  return <>
    <div className="editor-field-grid">
      <label className="editor-field oauth-token-field">Access token<input type="text" value={value.token || ''} onChange={event => { setMessage(null); onChange({ ...value, token: event.target.value, options: (({ expires_at: _drop, ...rest }) => rest)(options) }) }} placeholder="Paste a token or get a new one below" spellCheck={false} autoComplete="off" />
        {expiresAt > 0 && <small className={expired ? 'auth-expired' : ''}>{expired ? 'Expired ' : 'Expires '}{new Date(expiresAt * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small>}
      </label>
      <label className="editor-field">Add token to<select value={options.add_to || 'header'} onChange={event => setOpt({ add_to: event.target.value })}><option value="header">Authorization header</option><option value="query">Query params (access_token)</option></select></label>
      {(options.add_to || 'header') === 'header' && <label className="editor-field">Header prefix<input value={options.header_prefix ?? 'Bearer'} onChange={event => setOpt({ header_prefix: event.target.value })} spellCheck={false} /></label>}
    </div>
    <fieldset className="oauth-get-token">
      <legend>Get new access token</legend>
      <div className="editor-field-grid">
        <label className="editor-field">Grant type<select value={grant} onChange={event => setOpt({ grant_type: event.target.value })}><option value="client_credentials">Client credentials</option><option value="password">Password credentials</option></select></label>
        {f('token_url', 'Token URL', { placeholder: 'https://auth.example.com/oauth/token' })}
        {f('client_id', 'Client ID')}
        {f('client_secret', 'Client secret', { secret: true, placeholder: '{{CLIENT_SECRET}}' })}
        {f('scope', 'Scope', { placeholder: 'read write' })}
        {grant === 'password' && f('username', 'Username')}
        {grant === 'password' && f('password', 'Password', { secret: true })}
        <label className="editor-field">Client authentication<select value={options.client_auth || 'header'} onChange={event => setOpt({ client_auth: event.target.value })}><option value="header">Basic auth header</option><option value="body">In the request body</option></select></label>
      </div>
      <div className="oauth-actions">
        <button type="button" className="primary-button" disabled={busy} onClick={() => void getToken()}>{busy ? 'Getting token…' : 'Get new access token'}</button>
        {message && <span className={message.kind === 'error' ? 'auth-error' : 'auth-ok'} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</span>}
      </div>
      <p className="auth-hint"><code>{'{{variables}}'}</code> work in every field. The token request is made by the Forge server, like your other requests.</p>
    </fieldset>
  </>
}

const BODY_MODES: Array<[BodyType, string]> = [['json', 'Raw JSON'], ['text', 'Text'], ['xml', 'XML'], ['multipart', 'Form Data'], ['form', 'x-www-form-urlencoded'], ['graphql', 'GraphQL'], ['binary', 'Binary']]
const STRUCTURED: BodyType[] = ['multipart', 'graphql', 'binary']

function BodyEditor({ value, onChange, disabled }: { value: RequestEditorValue; onChange: (value: RequestEditorValue) => void; disabled?: boolean }) {
  const mode = value.body_type
  const body = value.body || ''
  // each mode keeps its own text while you switch around (one body is saved: the selected mode's)
  const kept = useRef<Partial<Record<BodyType, string | null>>>({})
  const formRows = mode === 'form' ? rowsFromUrlEncodedBody(body) : []
  const lines = body.split('\n')
  const jsonError = useMemo(() => { if (mode !== 'json' || !body.trim()) return ''; try { JSON.parse(body); return '' } catch { return 'Invalid JSON' } }, [body, mode])
  const setMode = (body_type: BodyType) => {
    kept.current[mode] = value.body
    let next: string | null = kept.current[body_type] ?? null
    if (next === null && !STRUCTURED.includes(body_type) && !STRUCTURED.includes(mode)) next = value.body  // text-like modes share the text
    onChange(patchValue(value, { body_type, body: body_type === 'none' ? null : next }))
  }
  const setBody = (next: string | null) => onChange(patchValue(value, { body: next }))
  return <div className="editor-panel body-editor">
    {disabled ? <div className="editor-note">GET requests do not support a request body. Use another method to send body content.</div>
      : <div className="editor-mode-tabs" role="tablist">{BODY_MODES.map(([key, label]) => <button key={key} className={mode === key ? 'active' : ''} onClick={() => setMode(key)}>{label}</button>)}</div>}
    {disabled ? null
      : mode === 'json' || mode === 'xml' || mode === 'text' ? <div className="code-editor"><div className="code-lines" aria-hidden="true">{lines.map((_, index) => <span key={index}>{index + 1}</span>)}</div><textarea aria-label="Request body" value={body} onChange={event => setBody(event.target.value)} spellCheck={false} /></div>
      : mode === 'form' ? <EditorTable kind="form" rows={formRows} onChange={rows => setBody(rowsToUrlEncodedBody(rows))} />
      : mode === 'multipart' ? <MultipartBody body={value.body} onChange={setBody} />
      : mode === 'graphql' ? <GraphQLBody body={value.body} onChange={setBody} />
      : mode === 'binary' ? <BinaryBody body={value.body} onChange={setBody} />
      : null}
    {jsonError && !disabled ? <small className="editor-field-error code-error">{jsonError}</small> : null}
  </div>
}

const TEST_SNIPPETS: Array<[string, string]> = [
  ['Status code is 200', "pm.test('Status code is 200', () => {\n  pm.response.to.have.status(200)\n})"],
  ['Response time below 500ms', "pm.test('Response time is below 500ms', () => {\n  pm.expect(pm.response.responseTime).to.be.below(500)\n})"],
  ['Response is JSON', "pm.test('Response is JSON', () => {\n  pm.response.to.be.json\n})"],
  ['Body has a property', "pm.test('Body has an id', () => {\n  const body = pm.response.json()\n  pm.expect(body).to.have.property('id')\n})"],
  ['Check a JSON value', "pm.test('Name is correct', () => {\n  pm.expect(pm.response.json().name).to.eql('expected name')\n})"],
  ['Body contains text', "pm.test('Body contains text', () => {\n  pm.expect(pm.response.text()).to.include('some text')\n})"],
  ['Header is present', "pm.test('Content-Type is present', () => {\n  pm.response.to.have.header('Content-Type')\n})"],
  ['Save value to environment', "pm.environment.set('token', pm.response.json().token)"],
]
const PRE_SNIPPETS: Array<[string, string]> = [
  ['Set an environment variable', "pm.environment.set('key', 'value')"],
  ['Set a request variable', "pm.variables.set('timestamp', Date.now())"],
  ['Add a header', "pm.request.headers.upsert({ key: 'X-Request-Id', value: String(Date.now()) })"],
  ['Log a message', "console.log('Sending', pm.request.method, pm.request.url.toString())"],
]

function ScriptEditor({ value, onChange, onAskAI }: { value: RequestEditorValue; onChange: (value: RequestEditorValue) => void; onAskAI?: (prompt: string) => void }) {
  const [mode, setMode] = useState<'test' | 'pre'>(value.test_script || !value.pre_request_script ? 'test' : 'pre')
  const field = mode === 'test' ? 'test_script' : 'pre_request_script'
  const script = value[field] || ''
  const set = (next: string) => onChange(patchValue(value, { [field]: next } as Partial<RequestEditorValue>))
  const insert = (snippet: string) => set(script.trim() ? `${script.replace(/\s+$/, '')}\n\n${snippet}\n` : `${snippet}\n`)
  const snippets = mode === 'test' ? TEST_SNIPPETS : PRE_SNIPPETS
  const count = (s: string) => (s.match(/pm\.test\(/g) || []).length
  return <div className="editor-panel script-editor">
    <div className="script-toolbar">
      <div className="editor-mode-tabs" role="tablist">
        <button role="tab" aria-selected={mode === 'pre'} className={mode === 'pre' ? 'active' : ''} onClick={() => setMode('pre')}>Pre-request{value.pre_request_script?.trim() ? ' •' : ''}</button>
        <button role="tab" aria-selected={mode === 'test'} className={mode === 'test' ? 'active' : ''} onClick={() => setMode('test')}>Tests{count(value.test_script || '') ? ` (${count(value.test_script || '')})` : ''}</button>
      </div>
      {onAskAI && <div className="script-ai">
        {mode === 'test' ? <>
          <button type="button" onClick={() => onAskAI(script.trim() ? 'Run this request with its tests and explain any failing tests and how to fix them.' : 'Send this request, then write Postman tests for it based on the real response, check them with run_tests, and suggest the test script.')}><Sparkles size={13}/> {script.trim() ? 'Explain test results' : 'Write tests with AI'}</button>
          {script.trim() && <button type="button" onClick={() => onAskAI('Improve the tests for this request: send it, check the current test script with run_tests, add missing checks (status, response time, body shape, key values) and suggest the full improved test script.')}><Sparkles size={13}/> Improve tests</button>}
        </> : <button type="button" onClick={() => onAskAI('Write a pre-request script for this request (for example to set needed variables or headers) and suggest it as pre_request_script. Explain what it does.')}><Sparkles size={13}/> Write with AI</button>}
      </div>}
    </div>
    <div className="script-body">
      <textarea aria-label={mode === 'test' ? 'Test script' : 'Pre-request script'} value={script} onChange={event => set(event.target.value)} spellCheck={false}
        placeholder={mode === 'test' ? "// Runs after the response arrives.\n// pm.test('Status code is 200', () => pm.response.to.have.status(200))" : '// Runs before the request is sent.\n// pm.environment.set(\'key\', \'value\')'} />
      <aside className="script-snippets" aria-label="Snippets">
        <strong>Snippets</strong>
        {snippets.map(([label, code]) => <button type="button" key={label} onClick={() => insert(code)}>{label}</button>)}
        <small>Postman-compatible <code>pm</code> API: pm.test, pm.expect, pm.response, pm.environment, pm.variables, console.log.</small>
      </aside>
    </div>
  </div>
}

export default function RequestEditor({ method, activeTab, value, onChange, loading = false, onAskAI, collection, onEditCollection }: { method: string; activeTab: string; value: RequestEditorValue; onChange: (value: RequestEditorValue) => void; loading?: boolean; onAskAI?: (prompt: string) => void; collection?: CollectionSummary | null; onEditCollection?: () => void }) {
  const isGet = method.toUpperCase() === 'GET'
  if (loading) return <div className="editor-panel"><div className="editor-note">Loading request...</div></div>
  if (activeTab === 'Authorization') return <AuthorizationEditor value={value.authorization || { type: 'none' }} onChange={authorization => onChange(patchValue(value, { authorization }))} collection={collection} onEditCollection={onEditCollection} />
  if (activeTab === 'Headers') return <div className="editor-panel"><div className="editor-heading"><div><strong>Request headers</strong><span>Define metadata sent with the request.</span></div></div><EditorTable kind="header" rows={value.headers} onChange={headers => onChange(patchValue(value, { headers }))} /></div>
  if (activeTab === 'Body') return <BodyEditor value={value} onChange={onChange} disabled={isGet} />
  if (activeTab === 'Scripts') return <ScriptEditor value={value} onChange={onChange} onAskAI={onAskAI} />
  if (activeTab === 'Settings') return <div className="editor-panel settings-editor"><label><input type="checkbox" checked={value.follow_redirects} onChange={event => onChange(patchValue(value, { follow_redirects: event.target.checked }))} /> Follow redirects</label><label><input type="checkbox" checked={value.verify_ssl} onChange={event => onChange(patchValue(value, { verify_ssl: event.target.checked }))} /> Verify SSL</label><label>Timeout <input type="number" min={1} max={300} value={value.timeout} onChange={event => onChange(patchValue(value, { timeout: Number(event.target.value) || 30 }))} /></label></div>
  return <div className="editor-panel"><div className="editor-heading"><div><strong>Query parameters</strong><span>Parameters are appended to the request URL.</span></div></div><EditorTable kind="parameter" rows={value.query_parameters} onChange={query_parameters => onChange(patchValue(value, { query_parameters }))} /></div>
}
