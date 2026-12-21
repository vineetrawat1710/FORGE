import type { RequestDraft } from '../../types/api'
import type { RequestRow } from '../../RequestEditor'

export type DiagnosisFix =
  | { target: 'method' | 'url' | 'body_type' | 'auth_type' | 'auth_token'; to: string }
  | { target: 'header' | 'query'; key: string; to: string | null }
  | { target: 'replace'; from: string; to: string }
  | { target: 'verify_ssl'; to: boolean }
  | { target: 'timeout'; to: number }

export type Diagnosis = {
  side: 'request' | 'server' | 'network' | 'unknown'
  cause: string
  evidence: string[]
  fixes: DiagnosisFix[]
  source: 'checks' | 'ai'
}

const AUTH_LABELS: Record<string, string> = { none: 'No auth', bearer: 'Bearer token', basic: 'Basic auth', api_key: 'API key', inherit: 'Inherit auth from parent', oauth2: 'OAuth 2.0', digest: 'Digest', awsv4: 'AWS Signature' }
const BODY_LABELS: Record<string, string> = { none: 'None', json: 'JSON', text: 'Text', form: 'Form URL-encoded', multipart: 'Form data', xml: 'XML', graphql: 'GraphQL', binary: 'Binary' }

const rowValue = (rows: RequestRow[], key: string) => rows.find(r => r.enabled !== false && r.key.trim().toLowerCase() === key.toLowerCase())?.value

/** One line per change, as the editor names things: where, before, after. */
export function describeFix(fix: DiagnosisFix, draft: RequestDraft): { where: string; from: string | null; to: string | null } {
  const e = draft.editor
  switch (fix.target) {
    case 'method': return { where: 'Method', from: draft.method, to: fix.to }
    case 'url': return { where: 'URL', from: draft.url, to: fix.to }
    case 'header': return { where: `Header ${fix.key}`, from: rowValue(e.headers, fix.key) ?? null, to: fix.to }
    case 'query': return { where: `Param ${fix.key}`, from: rowValue(e.query_parameters, fix.key) ?? null, to: fix.to }
    case 'body_type': return { where: 'Body type', from: BODY_LABELS[e.body_type] || e.body_type, to: BODY_LABELS[fix.to] || fix.to }
    case 'auth_type': return { where: 'Auth', from: AUTH_LABELS[e.authorization?.type || 'none'], to: AUTH_LABELS[fix.to] || fix.to }
    case 'auth_token': return { where: 'Auth token', from: e.authorization?.token || null, to: fix.to }
    case 'replace': return { where: 'Variable', from: fix.from, to: fix.to }
    case 'verify_ssl': return { where: 'Verify SSL', from: 'On', to: 'Off (this request)' }
    case 'timeout': return { where: 'Timeout', from: `${e.timeout} s`, to: `${fix.to} s` }
  }
}

function setRow(rows: RequestRow[], key: string, value: string | null): RequestRow[] {
  const i = rows.findIndex(r => r.enabled !== false && r.key.trim().toLowerCase() === key.toLowerCase())
  if (value === null) return rows.filter((_, j) => j !== i)
  if (i >= 0) return rows.map((r, j) => (j === i ? { ...r, value } : r))
  const filled = rows.filter(r => r.key.trim() || r.value)
  return [...filled, { client_id: crypto.randomUUID(), enabled: true, key, value, description: '' }]
}

const swap = (text: string | null | undefined, from: string, to: string) => (text ? text.split(from).join(to) : text)

/** The open request with the fixes applied (not saved: the user sees it and saves as usual). */
export function applyFixes(draft: RequestDraft, fixes: DiagnosisFix[]): RequestDraft {
  let next: RequestDraft = { ...draft, editor: { ...draft.editor, authorization: { ...draft.editor.authorization } } }
  for (const fix of fixes) {
    const e = next.editor
    switch (fix.target) {
      case 'method': next = { ...next, method: fix.to }; break
      case 'url': next = { ...next, url: fix.to }; break
      case 'header': next = { ...next, editor: { ...e, headers: setRow(e.headers, fix.key, fix.to) } }; break
      case 'query': next = { ...next, editor: { ...e, query_parameters: setRow(e.query_parameters, fix.key, fix.to) } }; break
      case 'body_type': next = { ...next, editor: { ...e, body_type: fix.to as typeof e.body_type } }; break
      case 'auth_type': next = { ...next, editor: { ...e, authorization: { ...e.authorization, type: fix.to as typeof e.authorization.type } } }; break
      case 'auth_token': next = { ...next, editor: { ...e, authorization: { ...e.authorization, token: fix.to } } }; break
      case 'verify_ssl': next = { ...next, editor: { ...e, verify_ssl: fix.to } }; break
      case 'timeout': next = { ...next, editor: { ...e, timeout: fix.to } }; break
      case 'replace': {
        const rows = (list: RequestRow[]) => list.map(r => ({ ...r, key: swap(r.key, fix.from, fix.to) || '', value: swap(r.value, fix.from, fix.to) || '' }))
        const a = e.authorization
        next = {
          ...next,
          url: swap(next.url, fix.from, fix.to) || '',
          editor: {
            ...e, headers: rows(e.headers), query_parameters: rows(e.query_parameters), body: swap(e.body, fix.from, fix.to) ?? null,
            authorization: { ...a, token: swap(a.token, fix.from, fix.to), username: swap(a.username, fix.from, fix.to), password: swap(a.password, fix.from, fix.to), api_key_value: swap(a.api_key_value, fix.from, fix.to) },
          },
        }
      }
    }
  }
  return next
}

const SIDE_LABEL: Record<Diagnosis['side'], string> = { request: 'In the request', server: 'On the server', network: 'Connection', unknown: 'Unclear' }

type CardProps = {
  diagnosis: Diagnosis
  draft: RequestDraft
  applied: boolean
  onApply: (send: boolean) => void
  onDismiss: () => void
}

export function DiagnosisCard({ diagnosis, draft, applied, onApply, onDismiss }: CardProps) {
  const changes = diagnosis.fixes.map(fix => describeFix(fix, draft))
  return <section className={`diagnosis diagnosis-${diagnosis.side}`} aria-label="Why this request failed">
    <header>
      <span className="diagnosis-side">{SIDE_LABEL[diagnosis.side]}</span>
      <button type="button" className="diagnosis-close" onClick={onDismiss} aria-label="Close">×</button>
    </header>
    <p className="diagnosis-cause">{diagnosis.cause}</p>
    {diagnosis.evidence.length > 0 && <ul className="diagnosis-evidence">{diagnosis.evidence.map((line, i) => <li key={i}>{line}</li>)}</ul>}
    {changes.length > 0 && !applied && <>
      <table className="diagnosis-changes">
        <tbody>{changes.map((c, i) => <tr key={i}>
          <th scope="row">{c.where}</th>
          <td>{c.from == null ? <span className="unset">not set</span> : <code className="was">{c.from}</code>}</td>
          <td className="arrow" aria-hidden="true">→</td>
          <td>{c.to == null ? <span className="unset">removed</span> : <code>{c.to}</code>}</td>
        </tr>)}</tbody>
      </table>
      <div className="diagnosis-actions">
        <button type="button" className="primary-button" onClick={() => onApply(true)}>Apply and send</button>
        <button type="button" className="quiet-button" onClick={() => onApply(false)}>Apply</button>
      </div>
    </>}
    {applied && <p className="diagnosis-applied">Applied to the request. It is not saved yet.</p>}
    <footer>{diagnosis.source === 'ai' ? 'Written by AI from this response, with secrets hidden. Check the changes before sending.' : "From Forge's checks of this send."}</footer>
  </section>
}
