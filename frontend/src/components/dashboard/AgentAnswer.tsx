import { useState, type CSSProperties } from 'react'
import { HelperSteps, useHelperState } from './HelperSetup'
import {
  AlertTriangle, Ban, CheckCircle, XCircle, Clock, Bug, Wrench, Database, Lightbulb, ArrowRight, Copy, Check, WifiOff, Info,
  CornerDownRight, RotateCw, Play, FolderPlus, ExternalLink, Loader2,
} from 'lucide-react'
import type { AgentPoint, AgentPointKind, AgentProposedRequest, AgentResult, AgentSuggestedRequest, AgentVerdict } from '../../types/api'

/* Shared visual language for AI answers: one colour per HTTP status class, typed points. Used by the
   request agent side panel and the Forge AI workspace page. */

export const VERDICT_STYLE: Record<AgentVerdict, { color: string; label: string; icon: typeof CheckCircle }> = {
  success: { color: '#16a34a', label: 'Success', icon: CheckCircle },
  redirect: { color: '#2563eb', label: 'Redirect', icon: CornerDownRight },
  client_error: { color: '#d97706', label: 'Client error', icon: AlertTriangle },
  server_error: { color: '#dc2626', label: 'Server error', icon: XCircle },
  network_error: { color: '#7c3aed', label: 'Network error', icon: WifiOff },
  not_sent: { color: '#d97706', label: 'Not sent', icon: Ban },
  info: { color: 'var(--accent, #16a34a)', label: 'Answer', icon: Info },
}

export const STATUS_LABELS: Record<number, string> = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content',
  301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect',
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
  408: 'Request Timeout', 409: 'Conflict', 413: 'Payload Too Large', 415: 'Unsupported Media Type',
  422: 'Unprocessable Entity', 429: 'Too Many Requests',
  500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
}

const POINT_STYLE: Record<AgentPointKind, { icon: typeof Bug; color: string; label: string }> = {
  cause: { icon: Bug, color: '#dc2626', label: 'Cause' },
  fix: { icon: Wrench, color: '#16a34a', label: 'Fix' },
  data: { icon: Database, color: '#2563eb', label: 'Data' },
  insight: { icon: Lightbulb, color: '#ca8a04', label: 'Insight' },
  next_step: { icon: ArrowRight, color: '#4f46e5', label: 'Next' },
  warning: { icon: AlertTriangle, color: '#ea580c', label: 'Warning' },
}

/** Mix a colour (hex or var()) with transparency; works for theme variables too. */
export const tint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`

export function getMethodColor(method: string): string {
  const colors: Record<string, string> = {
    GET: '#22c55e', POST: '#f59e0b', PUT: '#3b82f6', PATCH: '#8b5cf6', DELETE: '#ef4444', HEAD: '#6b7280', OPTIONS: '#6b7280', WS: '#0f9aab',
  }
  return colors[method?.toUpperCase()] || '#6b7280'
}

export function statusColor(status?: number | null): string {
  if (!status) return VERDICT_STYLE.info.color
  if (status < 300) return VERDICT_STYLE.success.color
  if (status < 400) return VERDICT_STYLE.redirect.color
  if (status < 500) return VERDICT_STYLE.client_error.color
  return VERDICT_STYLE.server_error.color
}

export const actionButton: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 10px', fontSize: '11.5px', fontWeight: 600,
  borderRadius: '6px', border: '1px solid var(--border)', background: 'transparent', color: 'var(--text)', cursor: 'pointer',
}

/** Renders `inline code` inside point text. */
export function InlineText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g)
  return <>{parts.map((part, i) => part.startsWith('`') && part.endsWith('`') && part.length > 2
    ? <code key={i} style={{ fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: '0.92em', padding: '1px 5px', borderRadius: '4px', background: 'rgba(100,116,139,0.14)', overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{part.slice(1, -1)}</code>
    : <span key={i}>{part}</span>)}</>
}

function CopyButton({ text, label, dark = false }: { text: string; label?: string; dark?: boolean }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      title={copied ? 'Copied' : 'Copy'}
      onClick={() => { navigator.clipboard?.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1200) }}
      style={dark
        ? { position: 'absolute', top: '5px', right: '5px', padding: '3px', border: 'none', borderRadius: '4px', background: 'rgba(255,255,255,0.1)', color: '#cbd5e1', cursor: 'pointer', display: 'flex' }
        : { ...actionButton, padding: '3px 7px', fontWeight: 500, color: 'var(--text-muted)', border: '1px solid transparent' }}
    >
      {copied ? <Check size={11} /> : <Copy size={11} />}{label ? <span>{copied ? 'Copied' : label}</span> : null}
    </button>
  )
}

function CodeBlock({ code }: { code: string }) {
  return (
    <div style={{ position: 'relative', marginTop: '6px' }}>
      <pre style={{
        margin: 0, padding: '8px 10px', paddingRight: '28px', borderRadius: '6px', background: 'rgba(15,23,42,0.92)', color: '#e2e8f0',
        fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: '11px', lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word',
      }}>{code}</pre>
      <CopyButton text={code} dark />
    </div>
  )
}

export function PointRow({ point, size, onAsk }: { point: AgentPoint; size: 'compact' | 'wide'; onAsk?: (text: string) => void }) {
  const style = POINT_STYLE[point.kind] || POINT_STYLE.insight
  const Icon = style.icon
  const askable = point.kind === 'next_step' && onAsk
  return (
    <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start', padding: size === 'wide' ? '8px 0' : '6px 0' }}>
      <span title={style.label} style={{
        flex: '0 0 auto', width: '20px', height: '20px', borderRadius: '6px', display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: `${style.color}1a`, color: style.color, marginTop: '1px',
      }}>
        <Icon size={12} />
      </span>
      <div style={{ minWidth: 0, flex: 1 }}>
        <span style={{ fontSize: '9.5px', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: style.color, marginRight: '6px' }}>{style.label}</span>
        <span style={{ fontSize: size === 'wide' ? '13.5px' : '12px', lineHeight: 1.55, color: 'var(--text)' }}><InlineText text={point.text} /></span>
        {askable && (
          <button type="button" onClick={() => onAsk!(point.text)} title="Ask the AI to do this"
            style={{ marginLeft: '6px', padding: '0 6px', fontSize: '11px', fontWeight: 600, border: 'none', borderRadius: '4px', background: `${style.color}14`, color: style.color, cursor: 'pointer' }}>
            Do it →
          </button>
        )}
        {point.code ? <CodeBlock code={point.code} /> : null}
      </div>
    </li>
  )
}

function ConfirmationCard({ method, url, summary, button, onConfirm, onCancel }: { method: string; url: string; summary?: string | null; button?: string | null; onConfirm: () => void; onCancel: () => void }) {
  if (summary) return (
    // an action in Forge (a monitor, docs, tests), not an HTTP send
    <div className="ai-action-confirm">
      <div className="ai-action-confirm-text">{summary}</div>
      <div style={{ display: 'flex', gap: '8px' }}>
        <button type="button" className="ai-action-confirm-go" onClick={onConfirm}>{button || 'Do it'}</button>
        <button type="button" onClick={onCancel} style={actionButton}>Cancel</button>
      </div>
    </div>
  )
  const destructive = method === 'DELETE'
  const color = destructive ? '#ef4444' : '#f59e0b'
  return (
    <div style={{ marginTop: '10px', padding: '10px', background: `${color}14`, border: `1px solid ${color}4d`, borderRadius: '8px' }}>
      <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginBottom: '8px' }}>
        {destructive ? 'This request may delete server data.' : 'This request may create or change server data.'}
      </div>
      <div style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '11px', padding: '6px 8px', background: 'var(--bg)', borderRadius: '6px', marginBottom: '8px', wordBreak: 'break-all' }}>
        <strong style={{ color: getMethodColor(method) }}>{method}</strong> <span style={{ color: 'var(--text-muted)' }}>{url}</span>
      </div>
      <div style={{ display: 'flex', gap: '8px' }}>
        <button type="button" onClick={onConfirm} style={{ ...actionButton, background: color, color: '#fff', border: 'none' }}><Play size={11} /> Send it</button>
        <button type="button" onClick={onCancel} style={actionButton}>Cancel</button>
      </div>
    </div>
  )
}

function ProposalList({ result, onSave, onOpen }: {
  result: AgentResult
  onSave?: (result: AgentResult) => Promise<void>
  onOpen?: (proposal: AgentProposedRequest) => void
}) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [error, setError] = useState('')
  const count = result.proposed_requests.length
  const target = result.proposed_collection
  return (
    <div style={{ marginTop: '10px', border: '1px solid var(--border)', borderRadius: '8px', overflow: 'hidden', background: 'var(--bg)' }}>
      <div style={{ padding: '8px 10px', fontSize: '10.5px', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-muted)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
        <span>Proposed requests · {count}</span>
        {target ? <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 600, color: 'var(--text)' }}>{target}</span> : null}
      </div>
      {result.proposed_requests.map((p, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 10px', borderTop: i ? '1px solid var(--border)' : 'none', minWidth: 0 }}>
          <strong style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '10.5px', color: getMethodColor(p.method), width: '46px', flex: '0 0 auto' }}>{p.method}</strong>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</div>
            <div style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '10.5px', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.url}</div>
          </div>
          {onOpen && <button type="button" onClick={() => onOpen(p)} style={{ ...actionButton, padding: '3px 8px' }} title="Open in the request editor"><ExternalLink size={11} /> Open</button>}
        </div>
      ))}
      {onSave && (
        <div style={{ padding: '8px 10px', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            disabled={state === 'saving' || state === 'saved'}
            onClick={async () => {
              setState('saving'); setError('')
              try { await onSave(result); setState('saved') } catch (e) { setState('error'); setError(e instanceof Error ? e.message : 'Could not save') }
            }}
            style={{ ...actionButton, background: 'var(--accent-solid)', color: '#fff', border: 'none', opacity: state === 'saved' ? 0.7 : 1 }}
          >
            {state === 'saving' ? <Loader2 size={11} className="forge-spin" /> : state === 'saved' ? <Check size={11} /> : <FolderPlus size={11} />}
            {state === 'saved' ? 'Saved to workspace' : target ? `Save ${count} to “${target}”` : `Save ${count} to workspace`}
          </button>
          {state === 'error' && <span style={{ fontSize: '11px', color: '#dc2626' }}>{error}</span>}
        </div>
      )}
    </div>
  )
}

export function answerAsText(result: AgentResult): string {
  return [result.title, '', ...result.points.map(p => `- ${p.text}${p.code ? `\n\n\`\`\`\n${p.code}\n\`\`\`` : ''}`)].join('\n')
}

export function AgentResultCard({
  result, isLatest, size = 'compact', onConfirm, onApplySuggestion, onAsk, onSaveProposals, onOpenProposal,
}: {
  result: AgentResult
  isLatest: boolean
  size?: 'compact' | 'wide'
  onConfirm: () => void
  onApplySuggestion?: (suggestion: AgentSuggestedRequest, rerun: boolean) => void
  onAsk?: (text: string) => void
  onSaveProposals?: (result: AgentResult) => Promise<void>
  onOpenProposal?: (proposal: AgentProposedRequest) => void
}) {
  const [confirmDismissed, setConfirmDismissed] = useState(false)
  const [applied, setApplied] = useState(false)
  const verdict = VERDICT_STYLE[result.verdict] || VERDICT_STYLE.info
  const VerdictIcon = verdict.icon
  const status = result.status_code
  const color = status ? statusColor(status) : verdict.color
  const duration = result.execution?.duration_ms ?? [...result.steps].reverse().find(s => s.duration_ms != null)?.duration_ms
  const pill = status ? `${status} ${STATUS_LABELS[status] || verdict.label}` : verdict.label
  const suggestion = result.suggested_request
  const wide = size === 'wide'

  // A direct conversational reply (no tools used, nothing structured): show it as a plain message.
  const conversational = result.verdict === 'info' && !result.points.length && !result.steps.length
    && !result.proposed_requests?.length && !suggestion && !result.needs_confirmation && !result.needs_helper
  if (conversational) {
    return (
      <div style={{
        alignSelf: 'flex-start', maxWidth: wide ? '100%' : '92%', padding: wide ? '10px 14px' : '8px 12px', borderRadius: '12px', borderTopLeftRadius: '4px',
        background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', fontSize: wide ? '13.5px' : '12.5px', lineHeight: 1.55,
      }}>
        <InlineText text={result.title} />
      </div>
    )
  }

  return (
    <div style={{
      alignSelf: 'stretch', borderRadius: wide ? '12px' : '10px', border: `1px solid ${tint(color, 25)}`, borderLeft: `3px solid ${color}`,
      background: `linear-gradient(180deg, ${tint(color, 7)}, transparent 72px), var(--surface)`, padding: wide ? '14px 16px' : '10px 12px',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 8px', borderRadius: '999px', background: tint(color, 12), color, fontSize: '11px', fontWeight: 700 }}>
          <VerdictIcon size={12} /> {pill}
        </span>
        {duration != null && (
          <span style={{ fontSize: '11px', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
            <Clock size={10} /> {Math.round(duration)} ms
          </span>
        )}
        <span style={{ marginLeft: 'auto' }}><CopyButton text={answerAsText(result)} label={wide ? 'Copy' : undefined} /></span>
      </div>

      <div style={{ fontSize: wide ? '15px' : '13px', fontWeight: 650, lineHeight: 1.4, color: 'var(--text)', marginBottom: '4px' }}>
        <InlineText text={result.title} />
      </div>

      {result.steps.length > 0 && (
        <div style={{ margin: '6px 0 4px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
          {result.steps.map((step, i) => (
            <div key={i} title={step.error || step.summary} style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '10.5px', color: 'var(--text-muted)', display: 'flex', gap: '5px', alignItems: 'baseline', minWidth: 0 }}>
              <span>→</span>
              {step.method ? <strong style={{ color: getMethodColor(step.method) }}>{step.method}</strong> : null}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                {step.method && step.tool === 'send_request' ? step.url : step.summary.replace(/`/g, '')}
              </span>
              {step.status_code != null && <strong style={{ color: statusColor(step.status_code) }}>{step.status_code}</strong>}
              {step.error && <strong style={{ color: VERDICT_STYLE.not_sent.color }}>{step.status_code == null ? 'not sent' : 'failed'}</strong>}
            </div>
          )).flatMap((row, i) => {
            const error = result.steps[i].error
            return error && result.steps[i].status_code == null
              ? [row, <div key={`e${i}`} style={{ fontSize: '11px', color: 'var(--text-muted)', paddingLeft: '14px', lineHeight: 1.4 }}>{error}</div>]
              : [row]
          })}
        </div>
      )}

      {result.points.length > 0 && (
        <ul style={{ listStyle: 'none', margin: '4px 0 0', padding: 0, borderTop: '1px solid var(--border)' }}>
          {result.points.map((point, i) => <PointRow key={i} point={point} size={size} onAsk={isLatest ? onAsk : undefined} />)}
        </ul>
      )}

      {result.proposed_requests?.length > 0 && <ProposalList result={result} onSave={onSaveProposals} onOpen={onOpenProposal} />}

      {suggestion && (suggestion.test_script || suggestion.pre_request_script) && (
        <div style={{ marginTop: '8px' }}>
          <div style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '4px' }}>
            {suggestion.test_script ? 'Suggested tests' : 'Suggested pre-request script'}
          </div>
          <CodeBlock code={(suggestion.test_script || suggestion.pre_request_script) as string} />
        </div>
      )}
      {suggestion && onApplySuggestion && (
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '8px' }}>
          <button type="button" disabled={applied} style={{ ...actionButton, background: color, color: '#fff', border: 'none', opacity: applied ? 0.6 : 1 }}
            onClick={() => { setApplied(true); onApplySuggestion(suggestion, true) }}>
            <RotateCw size={11} /> {suggestion.test_script || suggestion.pre_request_script ? 'Add & run' : result.verdict === 'success' ? 'Apply & re-run' : 'Apply fix & retry'}
          </button>
          <button type="button" disabled={applied} style={{ ...actionButton, opacity: applied ? 0.6 : 1 }}
            onClick={() => { setApplied(true); onApplySuggestion(suggestion, false) }}>
            <Wrench size={11} /> Apply to request
          </button>
        </div>
      )}
      {result.needs_helper && <HelperForAnswer isLatest={isLatest} wide={wide} onAsk={onAsk} />}
      {result.needs_confirmation && isLatest && !confirmDismissed && (
        <ConfirmationCard
          method={result.needs_confirmation.method}
          url={result.needs_confirmation.url}
          summary={result.needs_confirmation.summary}
          button={result.needs_confirmation.button}
          onConfirm={() => { setConfirmDismissed(true); onConfirm() }}
          onCancel={() => setConfirmDismissed(true)}
        />
      )}
    </div>
  )
}

/** "Not sent": the AI tried to reach localhost without the Forge helper. Set it up right here, then ask again. */
function HelperForAnswer({ isLatest, wide, onAsk }: { isLatest: boolean; wide: boolean; onAsk?: (text: string) => void }) {
  const [open, setOpen] = useState(false)
  return <div className="ai-helper-needed" style={{ fontSize: wide ? '13px' : '12px' }}>
    <div className="ai-helper-head">
      <span><b>Not sent.</b> Forge’s server can’t reach your computer’s localhost. The Forge helper sends these requests from your machine.</span>
      {!open && <button className="outline-button" onClick={() => setOpen(true)}>Set up helper</button>}
    </div>
    {open && <HelperInline onReady={isLatest && onAsk ? () => onAsk('The Forge helper is running now. Try sending it again.') : undefined} />}
  </div>
}

function HelperInline({ onReady }: { onReady?: () => void }) {
  const state = useHelperState()
  return <div className="ai-helper-steps">
    <HelperSteps state={state} />
    {state?.running && onReady && <button className="primary-button" onClick={onReady}>Send it again</button>}
  </div>
}
