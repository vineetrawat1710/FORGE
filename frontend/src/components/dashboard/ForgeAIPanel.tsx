import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import {
  Bot, Plus, Send, Trash2, Search, Terminal, FolderOpen, Activity, AlertCircle, Layers, HeartPulse,
  PlayCircle, BookOpen, RotateCw, Loader2, FlaskConical,
} from 'lucide-react'
import { confirmDialog } from './ConfirmDialog'
import { api } from '../../api'
import type {
  AgentProposedRequest, AgentResult, CollectionSummary, EnvironmentSummary, ForgeConversation, ForgeStoredMessage, RequestDraft, RequestItem,
} from '../../types/api'
import { defaultEditorValue, type BodyType } from '../../RequestEditor'
import { AgentResultCard, tint } from './AgentAnswer'

type ForgeAIPanelProps = {
  requests?: RequestItem[]
  collections?: CollectionSummary[]
  environments?: EnvironmentSummary[]
  onWorkspaceChanged?: () => Promise<void> | void
  onOpenDraft?: (draft: RequestDraft) => void
}

type ForgeMessage = {
  role: 'user' | 'assistant'
  content: string
  result?: AgentResult
  prompt?: string
  error?: boolean
  retry?: string
}

const ACCENT = 'var(--accent-solid)'

const SUGGESTIONS = [
  { title: 'Check my whole API', icon: HeartPulse, prompt: 'Check my whole API: run it and tell me what fails, why, and how to fix it.', desc: 'Runs your collections and explains failures' },
  { title: 'Why did a monitor fail?', icon: Activity, prompt: "Why did my monitor's last failed run fail, and how do I fix it?", desc: 'Reads saved monitor runs' },
  { title: 'Make tests for every endpoint', icon: FlaskConical, prompt: 'Make tests for every endpoint of my largest collection.', desc: 'Written from real responses, asks first' },
  { title: 'Find failing requests', icon: AlertCircle, prompt: 'Which of my requests failed recently, why, and how do I fix them?', desc: 'Reads your history and diagnoses errors' },
  { title: 'Monitor a collection', icon: PlayCircle, prompt: 'Set up a daily monitor for my largest collection.', desc: 'Scheduled runs with alerts, asks first' },
  { title: 'Document a collection', icon: BookOpen, prompt: 'Write the docs for my largest collection.', desc: 'Overview and endpoint descriptions, saved' },
]

const LOADING_PHRASES = ['Reading your workspace', 'Looking at requests and history', 'Running checks', 'Writing the answer']

// ---------------------------------------------------------------- helpers

function relativeTime(iso: string): string {
  const then = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`).getTime()
  const diff = Math.max(0, Date.now() - then) / 1000
  if (diff < 60) return 'now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`
  if (diff < 7 * 86400) return `${Math.floor(diff / 86400)}d`
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function groupConversations(list: ForgeConversation[]): Array<[string, ForgeConversation[]]> {
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0)
  const day = 86400000
  const groups: Record<string, ForgeConversation[]> = { Today: [], Yesterday: [], 'Previous 7 days': [], Older: [] }
  for (const c of list) {
    const t = new Date(c.updated_at.endsWith('Z') || c.updated_at.includes('+') ? c.updated_at : `${c.updated_at}Z`).getTime()
    if (t >= startOfToday.getTime()) groups.Today.push(c)
    else if (t >= startOfToday.getTime() - day) groups.Yesterday.push(c)
    else if (t >= startOfToday.getTime() - 7 * day) groups['Previous 7 days'].push(c)
    else groups.Older.push(c)
  }
  return Object.entries(groups).filter(([, items]) => items.length > 0)
}

function toMessages(stored: ForgeStoredMessage[]): ForgeMessage[] {
  return stored.map(m => m.role === 'assistant'
    ? { role: 'assistant', content: m.content, result: m.metadata?.result, prompt: m.metadata?.prompt }
    : { role: 'user', content: m.content })
}

const rows = (items?: Array<{ key: string; value: string }> | null) =>
  (items || []).filter(r => r?.key?.trim()).map(r => ({ key: r.key.trim(), value: r.value ?? '', enabled: true }))

function bodyTypeOf(p: AgentProposedRequest): BodyType {
  if (p.body_type) return p.body_type
  return p.body ? 'json' : 'none'
}

function savePayload(p: AgentProposedRequest, collectionId: string | null) {
  const bodyType = bodyTypeOf(p)
  return {
    name: p.name.slice(0, 120),
    method: p.method,
    url: p.url,
    collection_id: collectionId,
    environment_id: null,
    is_favorite: false,
    description: p.description?.slice(0, 255) || null,
    headers: rows(p.headers).filter(r => r.value),
    query_parameters: rows(p.query_parameters),
    authorization: { type: 'none' as const },
    body: bodyType === 'none' ? null : (p.body || ''),
    body_type: bodyType,
    timeout: 30,
    follow_redirects: true,
    verify_ssl: true,
    pre_request_script: p.pre_request_script || null,
    test_script: p.test_script || null,
  }
}

function draftOf(p: AgentProposedRequest): RequestDraft {
  const bodyType = bodyTypeOf(p)
  return {
    name: p.name,
    method: p.method,
    url: p.url,
    collection_id: null,
    editor: {
      ...defaultEditorValue(),
      description: p.description || null,
      headers: rows(p.headers).map(r => ({ ...r, client_id: crypto.randomUUID(), description: '' })),
      query_parameters: rows(p.query_parameters).map(r => ({ ...r, client_id: crypto.randomUUID(), description: '' })),
      body: bodyType === 'none' ? null : (p.body || ''),
      body_type: bodyType,
      pre_request_script: p.pre_request_script || '',
      test_script: p.test_script || '',
    },
  }
}

// ---------------------------------------------------------------- component

export function ForgeAIPanel({ requests = [], collections = [], environments = [], onWorkspaceChanged, onOpenDraft }: ForgeAIPanelProps) {
  const [conversations, setConversations] = useState<ForgeConversation[]>([])
  const [searchQuery, setSearchQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ForgeMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingConversation, setLoadingConversation] = useState(false)
  const [phrase, setPhrase] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const skipNextLoad = useRef(false)

  const loadConversations = useCallback(async () => {
    try {
      const list = await api.ai.conversations.list('forge') as ForgeConversation[]
      setConversations(list || [])
    } catch (e) { console.error(e) }
  }, [])

  useEffect(() => { loadConversations() }, [loadConversations])

  useEffect(() => {
    if (skipNextLoad.current) { skipNextLoad.current = false; return }
    if (!activeId) { setMessages([]); return }
    let cancelled = false
    setLoadingConversation(true)
    api.ai.conversations.get(activeId)
      .then(conv => { if (!cancelled) setMessages(toMessages(((conv as { messages?: ForgeStoredMessage[] }).messages) || [])) })
      .catch(e => { if (!cancelled) setMessages([{ role: 'assistant', content: `Could not load this conversation: ${e.message}`, error: true }]) })
      .finally(() => { if (!cancelled) setLoadingConversation(false) })
    return () => { cancelled = true }
  }, [activeId])

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, loading])

  useEffect(() => {
    if (!loading) return
    setPhrase(0)
    const timer = window.setInterval(() => setPhrase(p => Math.min(p + 1, LOADING_PHRASES.length - 1)), 2200)
    return () => window.clearInterval(timer)
  }, [loading])

  // Auto-grow the composer.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`
  }, [input])

  const handleNew = () => {
    setActiveId(null)
    setMessages([])
    inputRef.current?.focus()
  }

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    const title = conversations.find(c => c.id === id)?.title
    if (!(await confirmDialog({ title: 'Delete this conversation?', message: `${title ? `"${title}" and all its messages` : 'All its messages'} will be deleted. This cannot be undone.`, confirmLabel: 'Delete chat' }))) return
    try {
      await api.ai.conversations.remove(id)
      setConversations(list => list.filter(c => c.id !== id))
      if (activeId === id) handleNew()
    } catch (err) { console.error(err) }
  }

  const handleSend = async (text: string, options: { allowMutations?: boolean; confirmed?: { method: string; url: string }; displayText?: string } = {}) => {
    if (!text.trim() || loading) return
    setInput('')
    setMessages(prev => [...prev, { role: 'user', content: options.displayText || text }])
    setLoading(true)
    try {
      const result = await api.ai.workspaceAgent({
        message: text,
        conversation_id: activeId,
        allow_mutations: !!options.allowMutations,
        confirmed_request: options.confirmed || null,
        display_text: options.displayText || null,
      })
      setMessages(prev => [...prev, { role: 'assistant', content: result.title, result, prompt: text }])
      if (result.conversation_id && result.conversation_id !== activeId) {
        skipNextLoad.current = true
        setActiveId(result.conversation_id)
      }
      loadConversations()
    } catch (e) {
      const message = e instanceof Error ? e.message : 'The AI request failed.'
      setMessages(prev => [...prev, { role: 'assistant', content: message, error: true, retry: text }])
    } finally {
      setLoading(false)
    }
  }

  const saveProposals = async (result: AgentResult) => {
    let collectionId: string | null = null
    if (result.proposed_collection) {
      const created = await api.collections.create({ name: result.proposed_collection.slice(0, 120) }) as { id: string }
      collectionId = created.id
    }
    for (const proposal of result.proposed_requests) {
      await api.requests.create(savePayload(proposal, collectionId))
    }
    await onWorkspaceChanged?.()
  }

  const filtered = conversations.filter(c => (c.title || '').toLowerCase().includes(searchQuery.toLowerCase()))
  const grouped = useMemo(() => groupConversations(filtered), [filtered])
  const activeTitle = conversations.find(c => c.id === activeId)?.title
  const lastIndex = messages.length - 1

  return (
    <div style={{ display: 'flex', height: '100%', width: '100%', background: 'var(--bg)', color: 'var(--text)', minWidth: 0 }}>
      {/* ---------------------------------------------------- sidebar */}
      <aside style={{ width: '272px', borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column', background: 'var(--surface)', flexShrink: 0 }}>
        <div style={{ padding: '18px 14px 12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
            <div style={{ width: '30px', height: '30px', borderRadius: '8px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: tint(ACCENT, 14), color: 'var(--accent)' }}>
              <Bot size={17} />
            </div>
            <div>
              <div style={{ fontSize: '14px', fontWeight: 650, color: 'var(--bright, var(--text))' }}>Forge AI</div>
              <div style={{ fontSize: '10.5px', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 600 }}>Workspace agent</div>
            </div>
          </div>
          <button onClick={handleNew} style={{
            width: '100%', padding: '9px 12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '7px',
            background: ACCENT, color: 'var(--on-accent)', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 600, fontSize: '13px',
          }}>
            <Plus size={15} /> New chat
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px', marginTop: '10px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: '7px', padding: '6px 9px', color: 'var(--text-muted)' }}>
            <Search size={13} />
            <input placeholder="Search chats" value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
              style={{ background: 'transparent', border: 'none', outline: 'none', width: '100%', fontSize: '12.5px', color: 'var(--text)' }} />
          </div>
        </div>

        <nav style={{ flex: 1, overflowY: 'auto', padding: '0 8px 12px' }} aria-label="Conversations">
          {conversations.length === 0 ? (
            <div style={{ padding: '14px 8px', color: 'var(--text-muted)', fontSize: '12.5px', lineHeight: 1.5 }}>
              <div style={{ color: 'var(--text)', fontWeight: 600, marginBottom: '2px' }}>No chats yet</div>
              Start one with New chat, or pick a suggestion on the right. Chats are kept here so you can pick them up later.
            </div>
          ) : grouped.length === 0 ? (
            <div style={{ padding: '24px 14px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '12.5px' }}>No chats match “{searchQuery}”</div>
          ) : grouped.map(([label, items]) => (
            <div key={label}>
              <div style={{ padding: '12px 8px 4px', fontSize: '10.5px', fontWeight: 650, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</div>
              {items.map(c => {
                const active = activeId === c.id
                return (
                  <div key={c.id} role="button" tabIndex={0} onClick={() => setActiveId(c.id)} onKeyDown={e => { if (e.key === 'Enter') setActiveId(c.id) }}
                    className={`forge-conv-item${active ? ' active' : ''}`}
                    style={{
                      position: 'relative', display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 8px 8px 10px', borderRadius: '7px', cursor: 'pointer',
                      background: active ? tint(ACCENT, 11) : undefined,
                    }}>
                    {active && <span style={{ position: 'absolute', left: 0, top: '8px', bottom: '8px', width: '3px', borderRadius: '3px', background: ACCENT }} />}
                    <span style={{ flex: 1, minWidth: 0, fontSize: '13px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: active ? 'var(--bright, var(--text))' : 'var(--text)', fontWeight: active ? 600 : 400 }}>
                      {c.title || 'Untitled'}
                    </span>
                    <span style={{ fontSize: '10.5px', color: 'var(--text-muted)', flexShrink: 0 }}>{relativeTime(c.updated_at)}</span>
                    <button onClick={e => handleDelete(c.id, e)} className="forge-conv-delete" title="Delete conversation" aria-label="Delete conversation"
                      style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '3px', borderRadius: '4px', display: 'flex' }}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                )
              })}
            </div>
          ))}
        </nav>
      </aside>

      {/* ---------------------------------------------------- main */}
      <main style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <header style={{ height: '48px', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '12px', padding: '0 24px', borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: '13.5px', fontWeight: 600, color: 'var(--bright, var(--text))', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {activeId ? (activeTitle || 'Conversation') : 'New conversation'}
          </span>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: '6px', flexShrink: 0 }}>
            {[
              { icon: FolderOpen, value: collections.length, label: collections.length === 1 ? 'collection' : 'collections' },
              { icon: Terminal, value: requests.length, label: requests.length === 1 ? 'request' : 'requests' },
              { icon: Layers, value: environments.length, label: environments.length === 1 ? 'environment' : 'environments' },
            ].map(chip => (
              <span key={chip.label} title={`${chip.value} ${chip.label} the AI can see`} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: 'var(--text-muted)', padding: '3px 8px', border: '1px solid var(--border)', borderRadius: '999px' }}>
                <chip.icon size={11} /> {chip.value} {chip.label}
              </span>
            ))}
          </span>
        </header>

        <div ref={scrollRef} style={{ flex: 1, overflowY: 'auto', padding: '32px 32px 24px' }}>
          <div style={{ maxWidth: '780px', margin: '0 auto', width: '100%' }}>
            {loadingConversation ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-muted)', fontSize: '13px', padding: '40px 0', justifyContent: 'center' }}>
                <Loader2 size={15} className="forge-spin" /> Loading conversation
              </div>
            ) : messages.length === 0 ? (
              <EmptyState onPick={prompt => handleSend(prompt)} counts={{ collections: collections.length, requests: requests.length, environments: environments.length }} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                {messages.map((m, i) => m.role === 'user' ? (
                  <div key={i} className="forge-fade-in" style={{ alignSelf: 'flex-end', maxWidth: '78%', padding: '9px 13px', borderRadius: '12px', borderBottomRightRadius: '4px', background: tint(ACCENT, 12), border: `1px solid ${tint(ACCENT, 22)}`, color: 'var(--bright, var(--text))', fontSize: '13.5px', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
                    {m.content}
                  </div>
                ) : (
                  <div key={i} className="forge-fade-in" style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                    <Avatar />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      {m.error ? (
                        <div style={{ padding: '11px 14px', borderRadius: '10px', background: 'rgba(220,38,38,0.06)', border: '1px solid rgba(220,38,38,0.25)', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <AlertCircle size={15} style={{ color: '#dc2626', flexShrink: 0 }} />
                          <span style={{ flex: 1 }}>{m.content}</span>
                          {m.retry && i === lastIndex && (
                            <button onClick={() => { setMessages(prev => prev.slice(0, -2)); handleSend(m.retry!) }} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '4px 10px', fontSize: '12px', fontWeight: 600, borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', cursor: 'pointer' }}>
                              <RotateCw size={12} /> Retry
                            </button>
                          )}
                        </div>
                      ) : m.result ? (
                        <AgentResultCard
                          result={m.result}
                          size="wide"
                          isLatest={i === lastIndex && !loading}
                          onConfirm={() => m.prompt && m.result?.needs_confirmation && handleSend(m.prompt, {
                            allowMutations: true,
                            confirmed: { method: m.result.needs_confirmation.method, url: m.result.needs_confirmation.url },
                            displayText: m.result.needs_confirmation.button
                              ? `Confirmed: ${m.result.needs_confirmation.button.toLowerCase()} (${m.result.needs_confirmation.url})`
                              : `Confirmed: send ${m.result.needs_confirmation.method} ${m.result.needs_confirmation.url}`,
                          })}
                          onAsk={text => handleSend(text)}
                          onSaveProposals={saveProposals}
                          onOpenProposal={onOpenDraft ? p => onOpenDraft(draftOf(p)) : undefined}
                        />
                      ) : (
                        <div style={{ fontSize: '13.5px', lineHeight: 1.6, whiteSpace: 'pre-wrap', color: 'var(--text)' }}>{m.content}</div>
                      )}
                    </div>
                  </div>
                ))}
                {loading && (
                  <div className="forge-fade-in" style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                    <Avatar />
                    <div style={{ display: 'flex', alignItems: 'center', gap: '9px', padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--border)', background: 'var(--surface)', fontSize: '13px', color: 'var(--text-muted)' }}>
                      <Loader2 size={14} className="forge-spin" style={{ color: 'var(--accent)' }} />
                      {LOADING_PHRASES[phrase]}…
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* ---------------------------------------------------- composer */}
        <div style={{ padding: '12px 32px 16px', borderTop: '1px solid var(--border)', background: 'var(--bg)' }}>
          <div style={{ maxWidth: '780px', margin: '0 auto' }}>
            <div className="forge-composer" style={{ display: 'flex', alignItems: 'flex-end', gap: '8px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px', padding: '8px 8px 8px 14px', transition: 'border-color .15s, box-shadow .15s' }}>
              <textarea
                ref={inputRef}
                value={input}
                rows={1}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(input) } }}
                placeholder="Ask about your collections, failures, environments, or ask it to design requests…"
                disabled={loading}
                aria-label="Message Forge AI"
                style={{ flex: 1, resize: 'none', background: 'transparent', border: 'none', outline: 'none', padding: '6px 0', fontSize: '13.5px', lineHeight: 1.5, color: 'var(--text)', fontFamily: 'inherit', maxHeight: '168px' }}
              />
              <button onClick={() => handleSend(input)} disabled={!input.trim() || loading} aria-label="Send"
                style={{
                  flexShrink: 0, height: '34px', padding: '0 14px', borderRadius: '8px', border: 'none', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 600,
                  background: input.trim() && !loading ? ACCENT : 'var(--surface-2)', color: input.trim() && !loading ? 'var(--on-accent)' : 'var(--text-muted)',
                  cursor: input.trim() && !loading ? 'pointer' : 'not-allowed', transition: 'background .15s',
                }}>
                {loading ? <Loader2 size={14} className="forge-spin" /> : <Send size={14} />} Send
              </button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '7px', fontSize: '11px', color: 'var(--text-muted)' }}>
              <span>Enter to send · Shift+Enter for a new line</span>
              <span>Reads real workspace data · asks before changing anything</span>
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}

function Avatar() {
  return (
    <div style={{ width: '28px', height: '28px', borderRadius: '8px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: tint(ACCENT, 14), color: 'var(--accent)' }}>
      <Bot size={16} />
    </div>
  )
}

function EmptyState({ onPick, counts }: { onPick: (prompt: string) => void; counts: { collections: number; requests: number; environments: number } }) {
  const empty = counts.requests === 0 && counts.collections === 0
  return (
    <div className="forge-fade-in" style={{ paddingTop: '12px' }}>
      <div style={{ width: '42px', height: '42px', borderRadius: '11px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: tint(ACCENT, 14), color: 'var(--accent)', marginBottom: '18px' }}>
        <Activity size={21} />
      </div>
      <h1 style={{ margin: '0 0 8px', fontSize: '26px', fontWeight: 650, letterSpacing: '-0.02em', color: 'var(--bright, var(--text))' }}>
        Ask anything about your workspace
      </h1>
      <p style={{ margin: '0 0 28px', fontSize: '14.5px', color: 'var(--text-muted)', lineHeight: 1.6, maxWidth: '560px' }}>
        {empty
          ? 'Your workspace is empty. Ask Forge AI to design requests for an API and save them in one click.'
          : `Forge AI reads your ${counts.requests} ${counts.requests === 1 ? 'request' : 'requests'}, ${counts.collections} ${counts.collections === 1 ? 'collection' : 'collections'}, runs and monitors. It runs them when you ask, and asks before it adds a monitor, docs or tests.`}
      </p>

      <div style={{ fontSize: '10.5px', fontWeight: 650, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '10px' }}>Try</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '10px' }}>
        {SUGGESTIONS.map(s => (
          <button key={s.title} onClick={() => onPick(s.prompt)} className="forge-suggestion"
            style={{ textAlign: 'left', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '13px 14px', cursor: 'pointer', display: 'flex', gap: '11px', alignItems: 'flex-start', color: 'var(--text)' }}>
            <span style={{ width: '28px', height: '28px', borderRadius: '7px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: tint(ACCENT, 12), color: 'var(--accent)' }}>
              <s.icon size={15} />
            </span>
            <span>
              <span style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--bright, var(--text))', marginBottom: '2px' }}>{s.title}</span>
              <span style={{ display: 'block', fontSize: '12px', color: 'var(--text-muted)', lineHeight: 1.45 }}>{s.desc}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
