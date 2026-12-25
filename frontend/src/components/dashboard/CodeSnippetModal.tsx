import { useEffect, useMemo, useState } from 'react'
import { Check, Copy, X } from 'lucide-react'
import type { RequestDraft } from '../../types/api'
import { parseBinary, parseMultipart } from './BodyFiles'

export type Lang = 'curl' | 'fetch' | 'python' | 'httpie'
const LANGS: { key: Lang; label: string }[] = [
  { key: 'curl', label: 'cURL' },
  { key: 'fetch', label: 'JavaScript – fetch' },
  { key: 'python', label: 'Python – requests' },
  { key: 'httpie', label: 'HTTPie' },
]

type Special = { kind: 'digest'; user: string; pass: string } | { kind: 'aws'; key: string; secret: string; region: string; service: string }
export type Built = { method: string; url: string; headers: [string, string][]; body: string | null; form: [string, string, boolean?][] | null; special?: Special; file?: string | null }

/** What would be sent, minus scripts. {{variables}} are left as they are, so copying a snippet
 *  never copies a secret value out of an environment. */
function build(draft: RequestDraft): Built {
  const e = draft.editor
  let url = draft.url.trim()
  if (url && !url.includes('://') && !url.startsWith('{{')) url = `https://${url}`
  const params = e.query_parameters.filter(p => p.enabled !== false && p.key.trim())
  const auth = e.authorization
  if (auth.type === 'api_key' && auth.api_key_in === 'query' && auth.api_key_name) params.push({ key: auth.api_key_name, value: auth.api_key_value || '', enabled: true })
  const o = auth.options || {}
  if (auth.type === 'oauth2' && o.add_to === 'query' && auth.token) params.push({ key: 'access_token', value: auth.token, enabled: true })
  if (params.length) {
    const qs = params.map(p => `${encodeURIComponent(p.key.trim()).replace(/%7B/g, '{').replace(/%7D/g, '}')}=${encodeURIComponent(p.value || '').replace(/%7B/g, '{').replace(/%7D/g, '}')}`).join('&')
    url += (url.includes('?') ? '&' : '?') + qs
  }
  const headers: [string, string][] = e.headers.filter(h => h.enabled !== false && h.key.trim()).map(h => [h.key.trim(), h.value || ''])
  const has = (name: string) => headers.some(([k]) => k.toLowerCase() === name)
  if (auth.type === 'bearer' && auth.token) headers.push(['Authorization', `Bearer ${auth.token}`])
  if (auth.type === 'basic') headers.push(['Authorization', `Basic ${btoa(`${auth.username || ''}:${auth.password || ''}`.replace(/[^\x00-\xff]/g, '?'))}`])
  if (auth.type === 'api_key' && auth.api_key_in !== 'query' && auth.api_key_name) headers.push([auth.api_key_name, auth.api_key_value || ''])
  if (auth.type === 'oauth2' && o.add_to !== 'query' && auth.token) headers.push(['Authorization', `${o.header_prefix ?? 'Bearer'} ${auth.token}`.trim()])
  let special: Special | undefined
  if (auth.type === 'digest') special = { kind: 'digest', user: auth.username || '', pass: auth.password || '' }
  if (auth.type === 'awsv4') {
    special = { kind: 'aws', key: o.access_key || '', secret: o.secret_key || '', region: o.region || '', service: o.service || '' }
    if (o.session_token) headers.push(['X-Amz-Security-Token', o.session_token])
  }

  let body: string | null = null
  let form: [string, string, boolean?][] | null = null
  let file: string | null = null
  const method = draft.method.toUpperCase()
  if (method !== 'GET' && e.body_type !== 'none' && e.body) {
    if (e.body_type === 'multipart') {
      form = parseMultipart(e.body).filter(r => r.enabled && r.key).map(r => r.type === 'file' ? [r.key, r.file?.name || 'file', true] : [r.key, r.value])
      for (let i = headers.length - 1; i >= 0; i--) if (headers[i][0].toLowerCase() === 'content-type') headers.splice(i, 1)  // the tool sets multipart + boundary
    } else if (e.body_type === 'binary') {
      const f = parseBinary(e.body)
      file = f?.name || 'file'
      if (!has('content-type')) headers.push(['Content-Type', f?.type || 'application/octet-stream'])
    } else if (e.body_type === 'graphql') {
      let query = '', variables: unknown
      try { const d = JSON.parse(e.body); query = d.query || ''; if (typeof d.variables === 'string' && d.variables.trim()) { try { variables = JSON.parse(d.variables) } catch { variables = undefined } } } catch { query = e.body }
      body = JSON.stringify(variables !== undefined ? { query, variables } : { query })
      if (!has('content-type')) headers.push(['Content-Type', 'application/json'])
    } else {
      body = e.body
      const type = { json: 'application/json', form: 'application/x-www-form-urlencoded', xml: 'application/xml', text: 'text/plain' }[e.body_type as 'json' | 'form' | 'xml' | 'text']
      if (type && !has('content-type')) headers.push(['Content-Type', type])
    }
  }
  return { method, url, headers, body, form, special, file }
}

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const js = (s: string) => JSON.stringify(s)
const py = (s: string) => JSON.stringify(s)

export function render(lang: Lang, b: Built): string {
  if (lang === 'curl') {
    const lines = [`curl -X ${b.method} ${sq(b.url)}`]
    if (b.special?.kind === 'digest') lines.push(`  --digest -u ${sq(`${b.special.user}:${b.special.pass}`)}`)
    if (b.special?.kind === 'aws') lines.push(`  --aws-sigv4 ${sq(`aws:amz:${b.special.region}:${b.special.service}`)}`, `  -u ${sq(`${b.special.key}:${b.special.secret}`)}`)
    b.headers.forEach(([k, v]) => lines.push(`  -H ${sq(`${k}: ${v}`)}`))
    if (b.form) b.form.forEach(([k, v, isFile]) => lines.push(`  -F ${sq(`${k}=${isFile ? '@' : ''}${v}`)}`))
    if (b.file) lines.push(`  --data-binary ${sq('@' + b.file)}`)
    if (b.body !== null) lines.push(`  --data-raw ${sq(b.body)}`)
    return lines.join(' \\\n')
  }
  if (lang === 'fetch') {
    const out: string[] = []
    if (b.special) out.push(b.special.kind === 'digest' ? '// Digest auth: fetch cannot answer the challenge itself; use a library such as digest-fetch.' : '// AWS Signature v4: sign this request with @aws-sdk/signature-v4 (aws4fetch in browsers) before sending.', '')
    if (b.form) {
      out.push('const form = new FormData()')
      b.form.forEach(([k, v, isFile]) => out.push(isFile ? `form.append(${js(k)}, fileInput.files[0], ${js(v)}) // pick ${v} with <input type="file">` : `form.append(${js(k)}, ${js(v)})`))
      out.push('')
    }
    const opts = [`  method: ${js(b.method)},`]
    if (b.headers.length) opts.push(`  headers: {\n${b.headers.map(([k, v]) => `    ${js(k)}: ${js(v)},`).join('\n')}\n  },`)
    if (b.form) opts.push('  body: form,')
    else if (b.file) opts.push(`  body: file, // the File or Blob for ${b.file}`)
    else if (b.body !== null) opts.push(`  body: ${js(b.body)},`)
    out.push(`const response = await fetch(${js(b.url)}, {\n${opts.join('\n')}\n})`)
    out.push('console.log(response.status, await response.text())')
    return out.join('\n')
  }
  if (lang === 'python') {
    const out = ['import requests', ...(b.special?.kind === 'digest' ? ['from requests.auth import HTTPDigestAuth'] : []),
      ...(b.special?.kind === 'aws' ? ['# AWS Signature v4: pip install requests-aws4auth', 'from requests_aws4auth import AWS4Auth'] : []), '']
    const args = [`    ${py(b.method)},`, `    ${py(b.url)},`]
    if (b.special?.kind === 'digest') args.push(`    auth=HTTPDigestAuth(${py(b.special.user)}, ${py(b.special.pass)}),`)
    if (b.special?.kind === 'aws') args.push(`    auth=AWS4Auth(${py(b.special.key)}, ${py(b.special.secret)}, ${py(b.special.region)}, ${py(b.special.service)}),`)
    if (b.headers.length) args.push(`    headers={\n${b.headers.map(([k, v]) => `        ${py(k)}: ${py(v)},`).join('\n')}\n    },`)
    if (b.form) args.push(`    files=[\n${b.form.map(([k, v, isFile]) => isFile ? `        (${py(k)}, (${py(v)}, open(${py(v)}, "rb"))),` : `        (${py(k)}, (None, ${py(v)})),`).join('\n')}\n    ],`)
    else if (b.file) args.push(`    data=open(${py(b.file)}, "rb"),`)
    else if (b.body !== null) args.push(`    data=${py(b.body)}.encode("utf-8"),`)
    out.push(`response = requests.request(\n${args.join('\n')}\n)`)
    out.push('print(response.status_code, response.text)')
    return out.join('\n')
  }
  // httpie
  const authFlag = b.special?.kind === 'digest' ? `-A digest -a ${sq(`${b.special.user}:${b.special.pass}`)} ` : ''
  const parts = [`${b.special?.kind === 'aws' ? '# AWS Signature v4: pip install httpie-aws-authv4, then add  -A aws4 \n' : ''}http ${authFlag}${b.form ? '--multipart ' : ''}${b.method} ${sq(b.url)}`]
  b.headers.forEach(([k, v]) => parts.push(`  ${sq(`${k}:${v}`)}`))
  if (b.form) b.form.forEach(([k, v, isFile]) => parts.push(`  ${sq(`${k}${isFile ? '@' : '='}${v}`)}`))
  const cmd = parts.join(' \\\n')
  if (b.file) return `${cmd} < ${sq(b.file)}`
  return b.body !== null ? `printf %s ${sq(b.body)} | ${cmd}` : cmd
}

export function CodeSnippetModal({ draft, onClose }: { draft: RequestDraft; onClose: () => void }) {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem('forge_code_lang') as Lang) || 'curl')
  const [copied, setCopied] = useState(false)
  const code = useMemo(() => render(lang, build(draft)), [lang, draft])
  const hasVars = /\{\{[^}]+\}\}/.test(code)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const pick = (next: Lang) => { setLang(next); localStorage.setItem('forge_code_lang', next); setCopied(false) }
  const copy = async () => {
    await navigator.clipboard.writeText(code).catch(() => {})
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }
  return <div className="modal-backdrop code-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="code-modal" role="dialog" aria-modal="true" aria-label="Code snippet">
      <header>
        <div><strong>Code snippet</strong><span>{draft.method} {draft.url || 'no URL yet'}</span></div>
        <button className="icon-button" aria-label="Close" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="code-modal-body">
        <nav>{LANGS.map(l => <button key={l.key} className={l.key === lang ? 'active' : ''} onClick={() => pick(l.key)}>{l.label}</button>)}</nav>
        <div className="code-modal-code">
          <button className="code-copy" onClick={copy}>{copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}</button>
          <pre><code>{code}</code></pre>
          {hasVars && <p className="code-note">{'{{variables}}'} are left as they are. Replace them with real values before running this outside Forge.</p>}
        </div>
      </div>
    </div>
  </div>
}
