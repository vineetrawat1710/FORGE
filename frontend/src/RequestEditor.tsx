import { api } from './api'
import { builtinProviders, signIn, refreshToken, callbackUrl, type TokenResult } from './oauthSignIn'
import type { CollectionSummary } from './types/api'
import { getPrefs } from './prefs'
import { Suspense, lazy, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { BinaryBody, GraphQLBody, MultipartBody } from './components/dashboard/BodyFiles'
import type { SchemaFetch } from './graphql/GraphQLEditor'
// the GraphQL editor (schema, autocomplete, explorer) loads only when a GraphQL body is opened
const GraphQLEditor = lazy(() => import('./graphql/GraphQLEditor'))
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

export const AUTH_LABELS: Record<string, string> = { none: 'No Auth', bearer: 'Bearer Token', basic: 'Basic Auth', api_key: 'API Key', oauth2: 'OAuth 2.0', digest: 'Digest Auth', awsv4: 'AWS Signature', inherit: 'Inherit auth from parent' }

/** Where inherited auth comes from: the nearest folder with auth of its own, else the collection. */
export type AuthSource = { kind: 'folder' | 'collection'; id: string; name: string; auth: RequestAuthorization | null }

function InheritNote({ collection, source, onEdit, subject = 'request' }: { collection?: CollectionSummary | null; source?: AuthSource | null; onEdit?: () => void; subject?: 'request' | 'folder' }) {
  const from: AuthSource | null = source || (collection ? { kind: 'collection', id: collection.id, name: collection.name, auth: collection.auth || null } : null)
  const auth = from?.auth
  const has = !!auth && auth.type !== 'none' && auth.type !== 'inherit'
  const where = from?.kind === 'folder' ? 'folder' : 'collection'
  return <div className="inherit-note">
    {!from
      ? <p>This {subject} is not in a collection, so no auth is sent. Save it to a collection to share that collection's auth.</p>
      : has
        ? <p>Uses <b>{AUTH_LABELS[auth!.type]}</b> from the {where} <b>{from.name}</b>.</p>
        : <p>The {where} <b>{from.name}</b> has no auth set, so none is sent.</p>}
    {from && onEdit && <button type="button" className="outline-button" onClick={onEdit}>{has ? `Edit ${where} auth` : `Set ${where} auth`}</button>}
  </div>
}

export function AuthorizationEditor({ value, onChange, allowInherit = true, collection, onEditCollection, inheritSource, subject }: { value: RequestAuthorization; onChange: (value: RequestAuthorization) => void; allowInherit?: boolean; collection?: CollectionSummary | null; onEditCollection?: () => void; inheritSource?: AuthSource | null; subject?: 'request' | 'folder' }) {
  const type = value.type || 'none'
  const set = (patch: Partial<RequestAuthorization>) => onChange({ ...value, ...patch })
  const text = (label: string, key: 'token' | 'username' | 'password' | 'api_key_name' | 'api_key_value', props: { placeholder?: string; secret?: boolean } = {}) =>
    <label className="editor-field">{label}<input type={props.secret ? 'password' : 'text'} value={value[key] || ''} onChange={event => set({ [key]: event.target.value })} placeholder={props.placeholder} spellCheck={false} autoComplete="off" /></label>
  const types: AuthorizationType[] = [...(allowInherit ? ['inherit' as const] : []), 'none', 'bearer', 'api_key', 'basic', 'oauth2', 'digest', 'awsv4']
  return <div className="editor-panel authorization-editor">
    <label className="editor-select-label">Authorization type<select value={type} onChange={event => onChange({ type: event.target.value as AuthorizationType })}>{types.map(t => <option key={t} value={t}>{AUTH_LABELS[t]}</option>)}</select></label>
    {type === 'inherit' && <InheritNote collection={collection} source={inheritSource} onEdit={onEditCollection} subject={subject} />}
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

const OAUTH_PRESETS: Record<string, { label: string; auth_url: string; token_url: string; scope: string; help: string }> = {
  github: { label: 'GitHub', auth_url: 'https://github.com/login/oauth/authorize', token_url: 'https://github.com/login/oauth/access_token', scope: 'read:user user:email', help: 'GitHub → Settings → Developer settings → OAuth Apps' },
  google: { label: 'Google', auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent', token_url: 'https://oauth2.googleapis.com/token', scope: 'openid email profile', help: 'Google Cloud console → APIs & Services → Credentials → OAuth client (Web application)' },
}

function OAuth2Editor({ value, onChange, collectionId }: { value: RequestAuthorization; onChange: (value: RequestAuthorization) => void; collectionId: string | null }) {
  const options = value.options || {}
  const setOpt = (patch: Record<string, string>) => onChange({ ...value, options: { grant_type: grant, ...options, ...patch } })
  // a new setup starts with sign-in; one that already has a token URL keeps the grant it was made with
  const grant = options.grant_type || (options.token_url ? 'client_credentials' : 'authorization_code')
  const signInGrant = grant === 'authorization_code'
  const usePkce = options.use_pkce !== 'false'
  const [busy, setBusy] = useState<'' | 'token' | 'signin' | 'refresh'>('')
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const cancelRef = useRef<AbortController | null>(null)
  const [builtins, setBuiltins] = useState<Record<string, { label: string; scope: string }>>({})
  useEffect(() => { let live = true; void builtinProviders().then(p => { if (live) setBuiltins(p) }); return () => { live = false } }, [])
  // the first edit writes down the grant on screen, so typing a token URL cannot flip a new setup to another grant
  const f = (name: string, label: string, extra: { placeholder?: string; secret?: boolean; hint?: string } = {}) => <OptionField value={value} onChange={next => { setMessage(null); onChange({ ...next, options: { grant_type: grant, ...next.options } }) }} name={name} label={label} {...extra} />
  const expiresAt = Number(options.expires_at || 0)
  const expired = expiresAt > 0 && expiresAt * 1000 < Date.now()
  const clientAuth = (options.client_auth as 'header' | 'body') || (signInGrant ? 'body' : 'header')
  const validFor = (seconds: number | null) => seconds ? `, valid for ${seconds >= 3600 ? `${Math.round(seconds / 360) / 10} h` : `${Math.round(seconds / 60)} min`}` : ''

  const store = (res: TokenResult, extra: Record<string, string> = {}) => {
    const next: Record<string, string> = { ...options, ...extra }
    if (res.expires_at) next.expires_at = String(res.expires_at); else delete next.expires_at
    if (res.refresh_token) next.refresh_token = res.refresh_token
    onChange({ ...value, token: res.access_token, options: next })
  }

  const getToken = async () => {
    if (!options.token_url?.trim()) { setMessage({ kind: 'error', text: 'Enter the token URL first.' }); return }
    setBusy('token'); setMessage(null)
    try {
      const res = await api.oauth2.token({
        grant_type: grant as 'client_credentials' | 'password', token_url: options.token_url, client_id: options.client_id || '', client_secret: options.client_secret || '',
        scope: options.scope || '', username: options.username || '', password: options.password || '', client_auth: clientAuth, collection_id: collectionId,
      })
      store(res)
      setMessage({ kind: 'ok', text: `Got a new ${res.token_type || 'access'} token${validFor(res.expires_in)}. Save to keep it.` })
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Could not get a token.' })
    } finally { setBusy('') }
  }

  const startSignIn = async () => {
    const missing = useBuiltin ? [] : [!options.auth_url?.trim() && 'authorization URL', !options.token_url?.trim() && 'token URL', !options.client_id?.trim() && 'client ID'].filter(Boolean)
    if (missing.length) { setMessage({ kind: 'error', text: `Enter the ${missing.join(', ')} first.` }); return }
    const controller = new AbortController()
    cancelRef.current = controller
    setBusy('signin'); setMessage(null)
    try {
      const res = await signIn({ auth_url: options.auth_url, token_url: options.token_url, client_id: options.client_id, client_secret: options.client_secret || '',
        scope: options.scope || '', audience: options.audience || '', client_auth: clientAuth, use_pkce: useBuiltin || usePkce, collection_id: collectionId,
        builtin: useBuiltin ? provider : null }, controller.signal)
      store(res, { grant_type: 'authorization_code' })
      setMessage({ kind: 'ok', text: `Signed in${validFor(res.expires_in)}.${res.refresh_token ? ' Forge renews it by itself when it expires.' : ''} Save to keep it.` })
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Sign-in failed.' })
    } finally { setBusy(''); cancelRef.current = null }
  }

  const refresh = async () => {
    setBusy('refresh'); setMessage(null)
    try {
      const res = await refreshToken({ token_url: options.token_url, client_id: options.client_id || '', client_secret: options.client_secret || '', client_auth: clientAuth,
        refresh_token: options.refresh_token, collection_id: collectionId, builtin: useBuiltin ? provider : null })
      store(res)
      setMessage({ kind: 'ok', text: `Token renewed${validFor(res.expires_in)}. Save to keep it.` })
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Could not renew the token.' })
    } finally { setBusy('') }
  }

  const preset = (key: string) => {
    const p = OAUTH_PRESETS[key]
    setMessage(null)
    if (!p) { setOpt({ provider: 'custom', builtin: 'false' }); return }
    setOpt({ provider: key, auth_url: p.auth_url, token_url: p.token_url, scope: p.scope, client_auth: 'body', builtin: builtins[key] ? 'true' : 'false' })
  }
  const provider = options.provider || ''
  // Forge's own GitHub/Google app: pick the provider and sign in, nothing to register or paste
  const useBuiltin = signInGrant && !!builtins[provider] && options.builtin !== 'false'

  return <>
    <div className="editor-field-grid">
      <label className="editor-field oauth-token-field">Access token<input type="text" value={value.token || ''} onChange={event => { setMessage(null); onChange({ ...value, token: event.target.value, options: (({ expires_at: _drop, ...rest }) => rest)(options) }) }} placeholder={signInGrant ? 'Sign in below, or paste a token' : 'Paste a token or get a new one below'} spellCheck={false} autoComplete="off" />
        {expiresAt > 0 && <small className={expired ? 'auth-expired' : ''}>{expired ? 'Expired ' : 'Expires '}{new Date(expiresAt * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}{options.refresh_token ? (expired ? ' · renewed on the next send' : ' · renews by itself') : ''}</small>}
      </label>
      <label className="editor-field">Add token to<select value={options.add_to || 'header'} onChange={event => setOpt({ add_to: event.target.value })}><option value="header">Authorization header</option><option value="query">Query params (access_token)</option></select></label>
      {(options.add_to || 'header') === 'header' && <label className="editor-field">Header prefix<input value={options.header_prefix ?? 'Bearer'} onChange={event => setOpt({ header_prefix: event.target.value })} spellCheck={false} /></label>}
    </div>
    <fieldset className="oauth-get-token">
      <legend>Get new access token</legend>
      <div className="editor-field-grid">
        <label className="editor-field">Grant type<select value={grant} onChange={event => { setMessage(null); setOpt({ grant_type: event.target.value }) }}>
          <option value="authorization_code">Authorization code (sign in)</option>
          <option value="client_credentials">Client credentials</option>
          <option value="password">Password credentials</option>
        </select></label>
        {signInGrant && <label className="editor-field">Provider<select value={provider} onChange={event => preset(event.target.value)}>
          <option value="" disabled>Choose to fill in the URLs</option>
          {Object.entries(OAUTH_PRESETS).map(([key, p]) => <option key={key} value={key}>{p.label}</option>)}
          <option value="custom">Other (fill in yourself)</option>
        </select>{OAUTH_PRESETS[provider] && !useBuiltin && <small>Create the app in {OAUTH_PRESETS[provider].help}.</small>}</label>}
        {signInGrant && !useBuiltin && f('auth_url', 'Authorization URL', { placeholder: 'https://auth.example.com/authorize' })}
        {!useBuiltin && f('token_url', 'Token URL', { placeholder: 'https://auth.example.com/oauth/token' })}
        {!useBuiltin && f('client_id', 'Client ID')}
        {!useBuiltin && f('client_secret', signInGrant ? 'Client secret (optional with PKCE)' : 'Client secret', { secret: true, placeholder: '{{CLIENT_SECRET}}' })}
        {f('scope', 'Scope', { placeholder: signInGrant ? 'openid email' : 'read write' })}
        {grant === 'password' && f('username', 'Username')}
        {grant === 'password' && f('password', 'Password', { secret: true })}
        {!useBuiltin && <label className="editor-field">Client authentication<select value={clientAuth} onChange={event => setOpt({ client_auth: event.target.value })}><option value="body">In the request body</option><option value="header">Basic auth header</option></select></label>}
      </div>
      {signInGrant && builtins[provider] && <p className="oauth-builtin">{useBuiltin
        ? <>Signs in with Forge's own {builtins[provider].label} app: nothing to register or paste. <button type="button" className="link-button" onClick={() => setOpt({ builtin: 'false' })}>Use my own OAuth app</button></>
        : <>Using your own OAuth app. <button type="button" className="link-button" onClick={() => setOpt({ builtin: 'true', client_auth: 'body' })}>Use Forge's {builtins[provider].label} app instead</button></>}</p>}
      {signInGrant && !useBuiltin && <>
        <div className="oauth-callback">
          <span>Callback URL</span>
          <code>{callbackUrl()}</code>
          <button type="button" className="outline-button" onClick={() => { void navigator.clipboard.writeText(callbackUrl()); setCopied(true); window.setTimeout(() => setCopied(false), 1500) }}>{copied ? 'Copied' : 'Copy'}</button>
          <small>Add it to your OAuth app's allowed callback (redirect) URLs, once.</small>
        </div>
        <label className="oauth-pkce"><input type="checkbox" checked={usePkce} onChange={event => setOpt({ use_pkce: event.target.checked ? 'true' : 'false' })} /> Use PKCE (recommended; turn off only if your provider rejects it)</label>
      </>}
      <div className="oauth-actions">
        {signInGrant
          ? busy === 'signin'
            ? <><button type="button" className="primary-button" disabled>Waiting for sign-in…</button><button type="button" className="quiet-button" onClick={() => cancelRef.current?.abort()}>Cancel</button></>
            : <button type="button" className="primary-button" disabled={!!busy} onClick={() => void startSignIn()}>{value.token ? 'Sign in again' : 'Sign in & get token'}</button>
          : <button type="button" className="primary-button" disabled={!!busy} onClick={() => void getToken()}>{busy === 'token' ? 'Getting token…' : 'Get new access token'}</button>}
        {options.refresh_token && (options.token_url || useBuiltin) && <button type="button" className="outline-button" disabled={!!busy} onClick={() => void refresh()}>{busy === 'refresh' ? 'Renewing…' : 'Refresh token'}</button>}
        {message && <span className={message.kind === 'error' ? 'auth-error' : 'auth-ok'} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</span>}
      </div>
      <p className="auth-hint">{signInGrant
        ? <>A window opens {useBuiltin ? `${builtins[provider].label}'s` : "the provider's own"} sign-in page; Forge never sees your password. The code it sends back is swapped for a token by the Forge server, so the client secret stays out of this page.</>
        : <><code>{'{{variables}}'}</code> work in every field. The token request is made by the Forge server, like your other requests.</>}</p>
    </fieldset>
  </>
}

const BODY_MODES: Array<[BodyType, string]> = [['json', 'Raw JSON'], ['text', 'Text'], ['xml', 'XML'], ['multipart', 'Form Data'], ['form', 'x-www-form-urlencoded'], ['graphql', 'GraphQL'], ['binary', 'Binary']]
const STRUCTURED: BodyType[] = ['multipart', 'graphql', 'binary']

function BodyEditor({ value, onChange, disabled, url = '', fetchSchema }: { value: RequestEditorValue; onChange: (value: RequestEditorValue) => void; disabled?: boolean; url?: string; fetchSchema?: SchemaFetch }) {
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
      : mode === 'graphql' ? <Suspense fallback={<GraphQLBody body={value.body} onChange={setBody} />}><GraphQLEditor body={value.body} onChange={setBody} url={url} fetchSchema={fetchSchema} /></Suspense>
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
  ['Fetch a token first', "pm.sendRequest({\n  url: pm.variables.replaceIn('{{base_url}}/login'),\n  method: 'POST',\n  header: { 'Content-Type': 'application/json' },\n  body: { mode: 'raw', raw: JSON.stringify({ username: 'user', password: pm.environment.get('password') }) }\n}, (err, res) => {\n  if (err) return console.error(err)\n  pm.environment.set('token', res.json().token)\n})"],
]

export function ScriptEditor({ value, onChange, onAskAI }: { value: RequestEditorValue; onChange: (value: RequestEditorValue) => void; onAskAI?: (prompt: string) => void }) {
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

export default function RequestEditor({ method, activeTab, value, onChange, loading = false, onAskAI, collection, onEditCollection, inheritSource, url, fetchSchema }: { method: string; activeTab: string; value: RequestEditorValue; onChange: (value: RequestEditorValue) => void; loading?: boolean; onAskAI?: (prompt: string) => void; collection?: CollectionSummary | null; onEditCollection?: () => void; inheritSource?: AuthSource | null; url?: string; fetchSchema?: SchemaFetch }) {
  const isGet = method.toUpperCase() === 'GET'
  if (loading) return <div className="editor-panel"><div className="editor-note">Loading request...</div></div>
  if (activeTab === 'Authorization') return <AuthorizationEditor value={value.authorization || { type: 'none' }} onChange={authorization => onChange(patchValue(value, { authorization }))} collection={collection} onEditCollection={onEditCollection} inheritSource={inheritSource} />
  if (activeTab === 'Headers') return <div className="editor-panel"><div className="editor-heading"><div><strong>Request headers</strong><span>Define metadata sent with the request.</span></div></div><EditorTable kind="header" rows={value.headers} onChange={headers => onChange(patchValue(value, { headers }))} /></div>
  if (activeTab === 'Body') return <BodyEditor value={value} onChange={onChange} disabled={isGet} url={url} fetchSchema={fetchSchema} />
  if (activeTab === 'Scripts') return <ScriptEditor value={value} onChange={onChange} onAskAI={onAskAI} />
  if (activeTab === 'Settings') return <div className="editor-panel settings-editor"><label><input type="checkbox" checked={value.follow_redirects} onChange={event => onChange(patchValue(value, { follow_redirects: event.target.checked }))} /> Follow redirects</label><label><input type="checkbox" checked={value.verify_ssl} onChange={event => onChange(patchValue(value, { verify_ssl: event.target.checked }))} /> Verify SSL</label><label>Timeout <input type="number" min={1} max={300} value={value.timeout} onChange={event => onChange(patchValue(value, { timeout: Number(event.target.value) || 30 }))} /></label></div>
  return <div className="editor-panel"><div className="editor-heading"><div><strong>Query parameters</strong><span>Parameters are appended to the request URL.</span></div></div><EditorTable kind="parameter" rows={value.query_parameters} onChange={query_parameters => onChange(patchValue(value, { query_parameters }))} /></div>
}
