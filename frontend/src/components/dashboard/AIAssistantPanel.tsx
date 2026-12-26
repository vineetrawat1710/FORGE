import { useEffect, useRef, type ReactNode } from 'react'
import { requestWriteTests } from './WriteTests'
import { Bot, X, Send, Play, CheckCircle, XCircle, Clock, Shield, Zap, Search, FileText, Bug, Wrench, Code, RotateCw, Globe, ArrowRight, Eye } from 'lucide-react'
import type { AgentChatMessage, AgentSuggestedRequest } from '../../types/api'
import { AgentResultCard, STATUS_LABELS, getMethodColor, statusColor } from './AgentAnswer'

type RequestAgentPanelProps = {
  open: boolean
  method: string
  url: string
  hasResponse: boolean
  responseStatus?: number
  responseDuration?: number
  onClose: () => void
  onAsk: (prompt: string) => void
  onConfirm: (message: AgentChatMessage) => void
  onApplySuggestion: (suggestion: AgentSuggestedRequest, rerun: boolean) => void
  conversation: AgentChatMessage[]
  loading: boolean
}

type SuggestionItem = { label: string; hint: string; icon: ReactNode; prompt: string; run?: () => void }

function getContextualSuggestions(url: string, hasResponse: boolean, responseStatus?: number): SuggestionItem[] {
  if (!url) {
    return [
      { label: 'Try a public test API', hint: 'Calls JSONPlaceholder for you', icon: <Globe size={14} />, prompt: 'Call https://jsonplaceholder.typicode.com/users and show me what comes back.' },
      { label: 'Help me build a request', hint: 'Method, URL, headers and body', icon: <Wrench size={14} />, prompt: 'Help me build this request from scratch.' },
      { label: 'Find a saved request', hint: 'Searches your collections', icon: <Search size={14} />, prompt: 'Which saved requests do I have for login or authentication?' },
    ]
  }
  if (hasResponse && responseStatus && responseStatus >= 400) {
    return [
      { label: 'Explain this error', hint: 'Reads the real response, not a guess', icon: <Bug size={14} />, prompt: 'Explain why this request failed and how to fix it.' },
      { label: 'Fix it and retry', hint: 'Tries a fix and reports back', icon: <RotateCw size={14} />, prompt: 'Find the fix for this error, try it, and tell me whether it works.' },
      { label: 'Check auth setup', hint: 'Headers, tokens and variables', icon: <Shield size={14} />, prompt: 'Is my authentication set up correctly for this request?' },
    ]
  }
  if (hasResponse && responseStatus && responseStatus < 400) {
    return [
      { label: 'Explain the response', hint: 'What each field means', icon: <FileText size={14} />, prompt: 'Explain what this response contains.' },
      { label: 'Write tests', hint: 'Checks that pass on this response', icon: <Zap size={14} />, prompt: 'Write tests that check this response.', run: requestWriteTests },
      { label: 'Use this data in code', hint: 'Examples in JavaScript or Python', icon: <Code size={14} />, prompt: 'Show me practical ways to use this response in code.' },
      { label: 'Document the endpoint', hint: 'Parameters and response shape', icon: <FileText size={14} />, prompt: 'Document this endpoint: purpose, parameters and response shape.' },
    ]
  }
  return [
    { label: 'Send and explain', hint: 'Runs it, then explains the result', icon: <Play size={14} />, prompt: 'Send this request and explain the result.' },
    { label: 'Review before sending', hint: 'Finds missing headers and typos', icon: <Search size={14} />, prompt: 'Review this request for problems before I send it.' },
    { label: 'Add authentication', hint: 'Bearer, API key or basic auth', icon: <Shield size={14} />, prompt: 'Help me add authentication to this request.' },
  ]
}

function emptyHeading(url: string, hasResponse: boolean, status?: number): { title: string; text: string } {
  if (!url) return { title: 'Describe the call you want', text: 'Say it in plain words, like “get users from api.github.com”, and the agent builds and sends it.' }
  if (hasResponse && status && status >= 400) return { title: `This request returned ${status}`, text: 'Ask why it failed, or let the agent try a fix and send it again.' }
  if (hasResponse && status) return { title: `${status} ${STATUS_LABELS[status] || 'response'} received`, text: 'Explain it, test it, or turn it into code.' }
  return { title: 'Ready when you are', text: 'Send it with an explanation, or have it checked first.' }
}

function StatusBadge({ status, duration }: { status?: number; duration?: number }) {
  if (!status) return null
  const color = statusColor(status)
  const Icon = status < 400 ? CheckCircle : XCircle
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', background: `${color}12`, border: `1px solid ${color}33`, borderRadius: '8px', marginTop: '8px' }}>
      <Icon size={13} style={{ color }} />
      <span style={{ fontSize: '12px', fontWeight: 700, color }}>{status} {STATUS_LABELS[status] || ''}</span>
      {duration !== undefined && (
        <span style={{ fontSize: '11px', color: 'var(--text-muted)', marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '3px' }}>
          <Clock size={10} /> {Math.round(duration)} ms
        </span>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- panel

export function RequestAgentPanel({
  open, method, url, hasResponse, responseStatus, responseDuration,
  onClose, onAsk, onConfirm, onApplySuggestion, conversation, loading,
}: RequestAgentPanelProps) {
  const conversationEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    conversationEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [conversation.length, loading])

  // a WebSocket tab: its own AI (Write with AI, Explain with AI) sits next to the messages; the agent here answers questions
  const isWs = method === 'WS'
  const suggestions: SuggestionItem[] = isWs ? [
    { label: 'How do I authenticate?', hint: 'Headers, a token in the URL, or a first message', icon: <Shield size={14} />, prompt: 'How should I authenticate this WebSocket connection: a header, a token in the URL, or a first message? Explain the options for this server.' },
    { label: 'Find a saved request', hint: 'Searches your collections', icon: <Search size={14} />, prompt: 'Which saved requests do I have for this API?' },
  ] : getContextualSuggestions(url, hasResponse, responseStatus)
  const lastIndex = conversation.length - 1
  const heading = isWs
    ? { title: 'WebSocket request', text: 'In the request, Write with AI drafts your next message and Explain with AI reads the conversation. Ask here about the connection.' }
    : emptyHeading(url, hasResponse, responseStatus)
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <aside
      className={`ai-panel ${open ? '' : 'ai-closed'}`}
      style={{
        display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg)', borderLeft: '1px solid var(--border)',
        width: open ? '360px' : '0px', minWidth: open ? '360px' : '0px', overflow: 'hidden', transition: 'width 0.2s ease, min-width 0.2s ease',
      }}
    >
      <header className="agent-header">
        <div className="agent-header-title">
          <span className="agent-header-icon"><Bot size={14} /></span>
          <div>
            <h2>AI Assistant</h2>
            <span className="agent-header-sub">{loading ? 'Working…' : 'Works on the open tab'}</span>
          </div>
        </div>
        <div className="agent-header-actions">
          <button type="button" className="agent-header-btn" onClick={onClose} aria-label="Close AI panel" title="Close">
            <X size={15} />
          </button>
        </div>
      </header>

      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
        {conversation.length === 0 ? (
          <div className="agent-empty">
            <div className="agent-empty-head">
              <span className="agent-empty-icon"><Bot size={18} /></span>
              <h3>{heading.title}</h3>
              <p>{heading.text}</p>
            </div>

            <div className="agent-context" title={url || undefined}>
              <span className="agent-context-label">Working on</span>
              <div className="agent-context-request">
                <strong style={{ color: getMethodColor(method), flex: 'none', whiteSpace: 'nowrap' }}>{method}</strong>
                <span className={url ? '' : 'muted'}>{url || 'No URL yet'}</span>
              </div>
              <StatusBadge status={responseStatus} duration={responseDuration} />
            </div>

            <div className="agent-suggestions">
              {suggestions.map(item => (
                <button key={item.label} type="button" className="agent-suggestion" onClick={() => item.run ? item.run() : onAsk(item.prompt)} disabled={loading}>
                  <span className="agent-suggestion-icon">{item.icon}</span>
                  <span className="agent-suggestion-text"><b>{item.label}</b><small>{item.hint}</small></span>
                  <ArrowRight size={13} className="agent-suggestion-arrow" />
                </button>
              ))}
            </div>

            <ul className="agent-abilities">
              <li><Eye size={12} /> Reads this request and its last response</li>
              <li><Play size={12} /> Sends requests for you, and asks first when it should</li>
              <li><Wrench size={12} /> Suggests fixes you apply with one click</li>
            </ul>
          </div>
        ) : (
          <div style={{ margin: '12px 12px 0', padding: '10px 12px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px' }}>
            <div style={{ fontSize: '10px', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '4px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Current Request</div>
            <div style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '12px', wordBreak: 'break-all', lineHeight: '1.4' }}>
              <strong style={{ color: getMethodColor(method) }}>{method}</strong>{' '}
              <span style={{ color: url ? 'var(--text)' : 'var(--text-muted)' }}>{url || 'No URL yet'}</span>
            </div>
            <StatusBadge status={responseStatus} duration={responseDuration} />
          </div>
        )}

        {conversation.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px' }}>
            {conversation.map((msg, idx) => {
              if (msg.role === 'user') {
                return (
                  <div key={idx} style={{
                    alignSelf: 'flex-end', maxWidth: '88%', padding: '7px 11px', borderRadius: '10px', borderBottomRightRadius: '3px',
                    background: 'var(--accent-solid)', color: '#fff', fontSize: '12px', lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
                  }}>{msg.content}</div>
                )
              }
              if (msg.result) {
                return (
                  <AgentResultCard
                    key={idx}
                    result={msg.result}
                    isLatest={idx === lastIndex && !loading}
                    onConfirm={() => onConfirm(msg)}
                    onApplySuggestion={onApplySuggestion}
                    onAsk={onAsk}
                  />
                )
              }
              return (
                <div key={idx} style={{
                  alignSelf: 'stretch', padding: '8px 12px', borderRadius: '10px', fontSize: '12px', lineHeight: 1.5,
                  background: 'rgba(220,38,38,0.06)', border: '1px solid rgba(220,38,38,0.25)', color: 'var(--text)', display: 'flex', gap: '8px',
                }}>
                  <XCircle size={14} style={{ color: '#dc2626', flex: '0 0 auto', marginTop: '2px' }} />
                  <span>{msg.content}</span>
                </div>
              )
            })}

            {loading && (
              <div style={{ fontSize: '12px', color: 'var(--text-muted)', display: 'flex', gap: '6px', alignItems: 'center', padding: '8px 12px', background: 'var(--surface)', borderRadius: '10px', border: '1px solid var(--border)' }}>
                <Bot size={13} />
                <span>Sending and reading responses</span>
                <span style={{ display: 'inline-flex', gap: '2px' }}>
                  <span className="dot-pulse">•</span><span className="dot-pulse" style={{ animationDelay: '0.15s' }}>•</span><span className="dot-pulse" style={{ animationDelay: '0.3s' }}>•</span>
                </span>
              </div>
            )}
            <div ref={conversationEndRef} />
          </div>
        )}
      </div>

      <form
        style={{ borderTop: '1px solid var(--border)', padding: '12px' }}
        onSubmit={e => {
          e.preventDefault()
          const input = e.currentTarget.elements.namedItem('agentPrompt') as HTMLInputElement
          if (!input.value.trim()) return
          onAsk(input.value)
          input.value = ''
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '20px', padding: '3px 6px' }}>
          <input
            ref={inputRef}
            name="agentPrompt"
            aria-label="Ask Request Agent"
            placeholder={url ? 'e.g. "send it and explain", "why 401?"' : 'e.g. "get users from api.github.com"'}
            disabled={loading}
            style={{ flex: 1, background: 'transparent', border: 'none', outline: 'none', padding: '6px 10px', fontSize: '12px', color: 'var(--text)' }}
          />
          <button
            type="submit"
            disabled={loading}
            aria-label="Send to AI"
            style={{ padding: '5px', background: 'var(--accent-solid)', color: '#fff', border: 'none', borderRadius: '50%', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '28px', height: '28px' }}
          >
            <Send size={13} />
          </button>
        </div>
        <div className="agent-input-hint">Enter to send · it works on the open tab</div>
      </form>
    </aside>
  )
}
