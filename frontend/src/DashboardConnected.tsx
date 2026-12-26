import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Eye } from 'lucide-react'
import { applyFixes, type DiagnosisFix } from './components/dashboard/Diagnosis'
import { RequestAgentPanel } from './components/dashboard/AIAssistantPanel'
import { CookiesHost } from './components/dashboard/CookiesModal'
import { ExampleHost, openExample } from './components/dashboard/ExampleModal'
import { CollectionSettingsModal, type CollectionSettingsTab } from './components/dashboard/CollectionSettingsModal'
import { FolderSettingsModal } from './components/dashboard/FolderSettingsModal'
import { EnvironmentPanel } from './components/dashboard/EnvironmentPanel'
import { RequestWorkspace } from './components/dashboard/RequestWorkspace'
import { ExecutionDetailView } from './components/dashboard/ExecutionDetailView'
import { RunnerPanel } from './components/dashboard/RunnerPanel'
import { MocksPanel } from './components/dashboard/MocksPanel'
import { ApiCheckPanel } from './components/dashboard/ApiCheckPanel'
import { MonitorsPanel } from './components/dashboard/MonitorsPanel'
import { DocsPanel } from './components/dashboard/DocsPanel'
import { CollectionOverviewPanel } from './components/dashboard/CollectionOverviewPanel'
import { ForkComparePanel } from './components/dashboard/ForkComparePanel'
import { ForgeAIPanel } from './components/dashboard/ForgeAIPanel'
import { ConfirmHost, confirmDialog } from './components/dashboard/ConfirmDialog'
import { TopNavigation } from './components/dashboard/TopNavigation'
import { WorkspaceSidebar } from './components/dashboard/WorkspaceSidebar'
import { SettingsPanel } from './components/dashboard/SettingsPanel'
import { getPrefs, usePrefs } from './prefs'
import { useDirtyState, useSaveShortcut } from './hooks/useDirtyState'
import { useRequestEditorState } from './hooks/useRequestEditorState'
import { useWorkspaceData } from './hooks/useWorkspaceData'
import { api, setCurrentWorkspaceId } from './api'
import { CreateWorkspaceDialog, InviteBanner, InviteDialog, JoinFromLink, ForkDialog, MoveToWorkspaceDialog, NoticeHost, WorkspaceProvider, notify, personalWorkspaceId, takeOpenInviteFlag, useWorkspaceState } from './workspaces'
import { WorkspaceSettingsPanel } from './components/dashboard/WorkspaceSettingsPanel'
import { executionPayloadFromDraft, fingerprint, savePayloadFromDraft } from './utils/requestSerialization'
import type { AgentChatMessage, AgentSuggestedRequest, RequestDraft, RequestItem, WrittenTest } from './types/api'
import { testsToScript } from './components/dashboard/WriteTests'
import type { BodyType, RequestRow } from './RequestEditor'

export default function DashboardConnected({ onSwitchWorkspace = () => window.location.reload() }: { onSwitchWorkspace?: (id: string) => void } = {}) {
  const [activeNav, setActiveNav] = useState(() => sessionStorage.getItem('forge_open_overview') ? 'Overview' : 'Collections')
  const [runnerCollectionId, setRunnerCollectionId] = useState<string | null>(null)
  const [mockCollectionId, setMockCollectionId] = useState<string | null>(null)
  const [settingsSection, setSettingsSection] = useState({ key: 'general', at: 0 })
  const [activeTab, setActiveTab] = useState('Params')
  const [aiOpen, setAiOpen] = useState(true)
  const [prefs, setPrefs] = usePrefs()
  const lightTheme = prefs.theme !== 'dark'
  const setLightTheme = (next: boolean | ((value: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(lightTheme) : next
    setPrefs({ theme: value ? 'light' : 'dark' })
  }
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null)
  const [aiConversation, setAiConversation] = useState<AgentChatMessage[]>([])
  const [collectionSettings, setCollectionSettings] = useState<{ id: string; tab: CollectionSettingsTab } | null>(null)
  const [folderSettingsId, setFolderSettingsId] = useState<string | null>(null)
  const [runnerFolderId, setRunnerFolderId] = useState<string | null>(null)
  const [runnerKey, setRunnerKey] = useState(0)
  const [monitorCollectionId, setMonitorCollectionId] = useState<string | null>(null)
  const [monitorKey, setMonitorKey] = useState(0)
  const [docsCollectionId, setDocsCollectionId] = useState<string | null>(null)
  const [docsKey, setDocsKey] = useState(0)
  const [overviewId, setOverviewId] = useState<string | null>(() => sessionStorage.getItem('forge_open_overview'))
  useEffect(() => { sessionStorage.removeItem('forge_open_overview') }, [])
  const [forkItem, setForkItem] = useState<{ id: string; name: string } | null>(null)
  const [compareId, setCompareId] = useState<string | null>(null)
  const [runnerRunId, setRunnerRunId] = useState<string | null>(null)
  const [aiLoading, setAiLoading] = useState(false)
  const workspace = useWorkspaceData()
  const team = useWorkspaceState(onSwitchWorkspace)
  const [createWorkspace, setCreateWorkspace] = useState<{ forInvite: boolean } | null>(null)
  const [invitePeople, setInvitePeople] = useState(false)
  const [moveDialog, setMoveDialog] = useState<{ kind: 'collection' | 'environment'; item: { id: string; name: string }; mode: 'move' | 'copy' } | null>(null)
  useEffect(() => { if (team.current && !team.current.is_personal && takeOpenInviteFlag()) setInvitePeople(true) }, [team.current])
  const requestEditor = useRequestEditorState(workspace.load, workspace.setError)
  const dirty = useDirtyState(requestEditor.draft, requestEditor.savedFingerprint)

  useSaveShortcut({ dirty, working: requestEditor.working, onSave: requestEditor.save })

  // Ctrl/⌘ + Enter sends the open request (Postman's shortcut), unless a dialog or the AI box has focus.
  const sendRef = useRef(requestEditor.execute)
  sendRef.current = requestEditor.execute
  const canSend = activeNav === 'Collections' && !activeHistoryId && !requestEditor.working
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key !== 'Enter' || !canSend) return
      const target = event.target as HTMLElement | null
      if (target?.closest('.ai-panel, .code-modal, [role="dialog"]')) return
      event.preventDefault()
      sendRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canSend])

  const logout = useCallback(() => {
    setCurrentWorkspaceId(null)
    localStorage.removeItem('forge_workspace_name')
    localStorage.removeItem('api_studio_access_token')
    localStorage.removeItem('api_studio_refresh_token')
    window.location.reload()
  }, [])

  /** Log out after asking. Mentions unsaved tabs, since logging out discards them. */
  const confirmLogout = useCallback(async () => {
    const unsaved = requestEditor.tabs.filter(t => fingerprint(t.draft) !== t.savedFingerprint).length
    const ok = await confirmDialog({
      title: 'Log out?',
      message: unsaved
        ? `You have ${unsaved} tab${unsaved === 1 ? '' : 's'} with unsaved changes. They will be lost.`
        : 'You will need to sign in again to use your workspace.',
      confirmLabel: 'Log out',
      danger: unsaved > 0,
    })
    if (ok) logout()
  }, [logout, requestEditor.tabs])

  /** Open another workspace. Unsaved tabs belong to this one, so ask first when there are any. */
  const pickWorkspace = useCallback(async (id: string, then?: 'invite') => {
    const unsaved = requestEditor.tabs.filter(t => fingerprint(t.draft) !== t.savedFingerprint).length
    if (unsaved) {
      const target = team.workspaces.find(w => w.id === id)?.name || 'the new workspace'
      const ok = await confirmDialog({ title: `Switch to ${target}?`, message: `You have ${unsaved} tab${unsaved === 1 ? '' : 's'} with unsaved changes. They will be closed.`, confirmLabel: 'Switch', danger: true })
      if (!ok) return
    }
    team.switchTo(id, then)
  }, [requestEditor.tabs, team])

  const byline = useMemo(() => {
    const active = requestEditor.active
    if (!team.isTeam || !active) return null
    const item = workspace.requests.find(r => r.id === active.id) || active
    const creator = team.nameOf(item.user_id)
    const editor = team.nameOf(item.updated_by || item.user_id)
    const edited = item.updated_at && item.created_at && new Date(item.updated_at).getTime() - new Date(item.created_at).getTime() > 60000
    const parts = [creator ? `Created by ${creator}` : null, edited && editor ? `edited by ${editor} ${timeAgo(item.updated_at!)}` : null].filter(Boolean)
    return parts.length ? parts.join(' · ') : null
  }, [requestEditor.active, workspace.requests, team])

  /** Ask the request agent. It sees the editor's current draft and response, may send requests
   *  itself, and answers with typed points. A response it gets is also shown in the response pane. */
  const askAI = useCallback(async (
    prompt: string,
    options: { allowMutations?: boolean; confirmed?: { method: string; url: string }; draftOverride?: RequestDraft; displayText?: string } = {},
  ) => {
    if (!prompt.trim() || aiLoading) return
    const tabId = requestEditor.activeTabId
    const draft = options.draftOverride || requestEditor.draft
    const sent = options.draftOverride ? null : requestEditor.sent
    const history = aiConversation.slice(-6).map(message => message.role === 'user'
      ? { role: 'user' as const, content: message.content }
      : { role: 'assistant' as const, content: message.result
          ? [
              ...message.result.steps.filter(step => step.method && step.url)
                .map(step => `I sent ${step.method} ${step.url}${step.status_code != null ? ` and got ${step.status_code}` : ' but it was not sent'}.`),
              message.result.title.replace(/\.$/, '') + '.',
              ...message.result.points.map(point => point.text),
            ].join(' ').slice(0, 3500)
          : message.content.slice(0, 3500) })

    setAiOpen(true)
    setAiLoading(true)
    setAiConversation(prev => [...prev, { role: 'user', content: options.displayText || prompt }])
    try {
      const result = await api.ai.agent({
        message: prompt,
        draft: draft.url.trim() ? executionPayloadFromDraft(draft, requestEditor.active) : null,
        last_response: sent ? {
          status_code: sent.status_code,
          reason_phrase: sent.reason_phrase,
          headers: sent.headers,
          body: sent.body ? sent.body.slice(0, 20000) : sent.body,
          duration_ms: sent.duration_ms,
          content_type: sent.content_type,
          error: sent.error,
          test_results: sent.test_results || [],
          script_error: sent.script_error || null,
        } : null,
        history,
        allow_mutations: !!options.allowMutations,
        confirmed_request: options.confirmed || null,
      })
      if (result.execution && tabId) requestEditor.setSentForTab(tabId, result.execution)
      setAiConversation(prev => [...prev, { role: 'ai', content: result.title, result, prompt }])
    } catch (error) {
      setAiConversation(prev => [...prev, { role: 'ai', content: error instanceof Error ? error.message : 'AI request failed' }])
    } finally {
      setAiLoading(false)
    }
  }, [aiLoading, aiConversation, requestEditor])

  const confirmAgentExecution = useCallback((message: AgentChatMessage) => {
    if (message.role !== 'ai' || !message.prompt || !message.result?.needs_confirmation) return
    const { method, url, button } = message.result.needs_confirmation
    askAI(message.prompt, { allowMutations: true, confirmed: { method, url }, displayText: button ? `Confirmed: ${button.toLowerCase()} (${url})` : `Confirmed: send ${method} ${url}` })
  }, [askAI])

  const applyAgentSuggestion = useCallback((suggestion: AgentSuggestedRequest, rerun: boolean) => {
    const tabId = requestEditor.activeTabId
    if (!tabId) return
    const draft = requestEditor.draft
    // Suggested rows only list what changes: update matching keys, append new ones, keep the rest (e.g. auth headers).
    const mergeRows = (rows: RequestRow[], changes?: Array<{ key: string; value: string }> | null): RequestRow[] => {
      if (!changes?.length) return rows
      const next = rows.map(row => ({ ...row }))
      for (const change of changes) {
        if (!change?.key?.trim()) continue
        const existing = next.find(row => row.key.trim().toLowerCase() === change.key.trim().toLowerCase())
        if (existing) { existing.value = change.value ?? ''; existing.enabled = true }
        else next.push({ client_id: crypto.randomUUID(), key: change.key.trim(), value: change.value ?? '', enabled: true, description: '' })
      }
      return next
    }
    const bodyType = (suggestion.body_type || (suggestion.body != null ? (draft.editor.body_type === 'none' ? 'json' : draft.editor.body_type) : draft.editor.body_type)) as BodyType
    const nextDraft: RequestDraft = {
      ...draft,
      method: suggestion.method ? suggestion.method.toUpperCase() : draft.method,
      url: suggestion.url || draft.url,
      editor: {
        ...draft.editor,
        headers: mergeRows(draft.editor.headers, suggestion.headers),
        query_parameters: mergeRows(draft.editor.query_parameters, suggestion.query_parameters),
        body: bodyType === 'none' ? null : (suggestion.body ?? draft.editor.body),
        body_type: bodyType,
        pre_request_script: suggestion.pre_request_script ?? draft.editor.pre_request_script,
        test_script: suggestion.test_script ?? draft.editor.test_script,
      },
    }
    requestEditor.setDraftForTab(tabId, nextDraft)
    if (rerun) askAI('I applied your suggested change. Send the updated request and tell me whether the problem is fixed.', { draftOverride: nextDraft, displayText: 'Applied the fix, re-running' })
  }, [requestEditor, askAI])

  // AI writes tests for the response on screen; the server keeps only tests that pass on it
  const handleWriteTests = useCallback(() => {
    const sent = requestEditor.sent
    const draft = requestEditor.draft
    if (!sent || sent.status_code == null) return Promise.reject(new Error('Send the request first.'))
    return api.ai.writeTests({
      method: draft.method,
      url: draft.url,
      response: { status_code: sent.status_code, reason_phrase: sent.reason_phrase || null, headers: sent.headers || {}, body: (sent.body || '').slice(0, 1_900_000), duration_ms: sent.duration_ms || 0, cookies: sent.cookies || {} },
      existing_tests: draft.editor.test_script || null,
    })
  }, [requestEditor.sent, requestEditor.draft])

  const handleDiagnose = useCallback(() => {
    const sent = requestEditor.sent
    if (!sent) return Promise.reject(new Error('Send the request first.'))
    return api.ai.diagnose({
      request: executionPayloadFromDraft(requestEditor.draft, requestEditor.active),
      response: {
        status_code: sent.status_code ?? null, reason_phrase: sent.reason_phrase || null, headers: sent.headers || {}, body: (sent.body || '').slice(0, 1_900_000),
        error: sent.error || null, duration_ms: sent.duration_ms || 0, script_error: sent.script_error || null,
        console_logs: (sent.console_logs || []).slice(-200).map(l => ({ level: l.level, message: String(l.message).slice(0, 3900) })),
        test_results: (sent.test_results || []).slice(0, 400).map(t => ({ name: t.name, passed: t.passed, error: (t as { error?: string | null }).error || null })),
      },
    })
  }, [requestEditor.sent, requestEditor.draft, requestEditor.active])

  // "Apply and send": the fixed request is in the editor on the next render, then it is sent
  const [sendAfterFix, setSendAfterFix] = useState(false)
  const handleApplyFixes = useCallback((fixes: DiagnosisFix[], send: boolean) => {
    requestEditor.setDraft(applyFixes(requestEditor.draft, fixes))
    if (send) setSendAfterFix(true)
  }, [requestEditor])
  useEffect(() => {
    if (!sendAfterFix) return
    setSendAfterFix(false)
    void requestEditor.execute()
  }, [sendAfterFix, requestEditor])

  const handleAddTests = useCallback((tests: WrittenTest[]) => {
    const draft = requestEditor.draft
    const current = (draft.editor.test_script || '').trim()
    const script = testsToScript(tests)
    requestEditor.setDraft({ ...draft, editor: { ...draft.editor, test_script: current ? `${current}\n\n${script}` : script } })
    const sent = requestEditor.sent
    if (sent) requestEditor.setSent({ ...sent, test_results: [...(sent.test_results || []), ...tests.map(t => ({ name: t.name, passed: true }))] })
  }, [requestEditor])

  const handleSelectHistory = useCallback((id: string) => {
    setActiveHistoryId(id)
  }, [])

  const handleOpenAsNewRequest = useCallback(async (snapshot: any) => {
    if (dirty && !(await confirmDialog({ title: 'Discard unsaved changes?', message: 'Opening this run replaces the request in the editor.', confirmLabel: 'Discard & open' }))) {
      return
    }
    requestEditor.setDraft({
      ...requestEditor.draft,
      method: snapshot.method || 'GET',
      url: snapshot.url || '',
      editor: {
        ...requestEditor.draft.editor,
        headers: snapshot.headers || [],
        query_parameters: snapshot.query_parameters || [],
        authorization: snapshot.authorization || { type: 'none' },
        body: snapshot.body || '',
        body_type: snapshot.body_type || 'none',
      }
    })
    requestEditor.setSent(null)
    setActiveHistoryId(null)
  }, [dirty, requestEditor])

  const handleReplay = useCallback(async (snapshot: any, envId: string | null, historyId: string) => {
    if (dirty && !(await confirmDialog({ title: 'Discard unsaved changes?', message: 'Replaying this run replaces the request in the editor.', confirmLabel: 'Discard & replay' }))) {
      return
    }
    
    // We load it into the draft and immediately execute it
    requestEditor.setDraft({
      ...requestEditor.draft,
      method: snapshot.method || 'GET',
      url: snapshot.url || '',
      editor: {
        ...requestEditor.draft.editor,
        headers: snapshot.headers || [],
        query_parameters: snapshot.query_parameters || [],
        authorization: snapshot.authorization || { type: 'none' },
        body: snapshot.body || '',
        body_type: snapshot.body_type || 'none',
      }
    })
    
    workspace.setError('')
    try {
      const result = await api.history.replay(historyId) as any
      requestEditor.setSent(result)
    } catch (e: any) {
      workspace.setError(e.message || 'Failed to replay history item')
    }
    setActiveHistoryId(null)
  }, [dirty, requestEditor, workspace])

  const openRunner = (id: string) => { setRunnerCollectionId(id); setRunnerFolderId(null); setRunnerRunId(null); setRunnerKey(k => k + 1); setActiveNav('Runner'); setActiveHistoryId(null) }
  const openDocs = (id: string) => { setDocsCollectionId(id); setDocsKey(k => k + 1); setActiveNav('Docs'); setActiveHistoryId(null) }
  const openOverview = (id: string) => { setOverviewId(id); setActiveNav('Overview'); setActiveHistoryId(null) }
  const shareCollection = (id: string, name: string) => {
    const current = team.current
    if (current && !current.is_personal) {
      if (current.role === 'admin') setInvitePeople(true)
      else notify(`Everyone in ${current.name} can already see “${name}”. Ask an admin to invite more people.`)
    } else setMoveDialog({ kind: 'collection', item: { id, name }, mode: 'move' })
  }
  const handleCreateRequestInCollection = useCallback((collectionId: string, folderId?: string | null) => {
    requestEditor.reset(collectionId, folderId)
    setActiveNav('Collections')
    setActiveHistoryId(null)
  }, [requestEditor])

  // Save the response on screen as an example of the open (saved) request, then open it to rename/edit.
  const handleSaveExample = useCallback(async () => {
    const active = requestEditor.active, sent = requestEditor.sent
    if (!active || !sent || sent.status_code == null) return
    const sentRequest = executionPayloadFromDraft(requestEditor.draft, active)
    const MAX = 1_000_000
    const body = sent.body ?? null
    try {
      const made = await api.examples.create(active.id, {
        name: `${sent.status_code} ${sent.reason_phrase || ''}`.trim(),
        status_code: sent.status_code,
        reason_phrase: sent.reason_phrase || null,
        response_headers: Object.entries(sent.headers || {}).slice(0, 200).map(([key, value]) => ({ key, value: String(value) })),
        response_body: body && body.length > MAX ? body.slice(0, MAX) : body,
        request_snapshot: { method: sentRequest.method, url: sentRequest.url, headers: sentRequest.headers?.filter(h => h.enabled !== false && h.key).map(h => ({ key: h.key, value: h.value })),
          query_parameters: sentRequest.query_parameters?.filter(q => q.enabled !== false && q.key).map(q => ({ key: q.key, value: q.value })), body_type: sentRequest.body_type, body: sentRequest.body },
      })
      await workspace.load()
      openExample(made.id)
    } catch (e) {
      workspace.setError(e instanceof Error ? e.message : 'Could not save the example.')
    }
  }, [requestEditor.active, requestEditor.sent, requestEditor.draft, workspace])

  const handleDuplicateRequest = useCallback(async (requestId: string) => {
    try {
      const sourceRequest = workspace.requests.find(r => r.id === requestId)
      if (!sourceRequest) return

      const openTab = requestEditor.tabs.find(t => t.active?.id === requestId)
      let payload = undefined
      if (openTab && fingerprint(openTab.draft) !== openTab.savedFingerprint) {
         payload = savePayloadFromDraft(openTab.draft, sourceRequest)
      }
      
      const newReq = await api.requests.duplicate(requestId, payload) as RequestItem
      await workspace.load()
      requestEditor.openRequest(newReq)
      setActiveNav('Collections')
      setActiveHistoryId(null)
    } catch (e: any) {
      workspace.setError(e.message || 'Failed to duplicate request')
    }
  }, [workspace, requestEditor])

  const banner = team.invites.length > 0 || !team.canEdit
  return <WorkspaceProvider value={team}><div className={`app-shell workspace-app ${lightTheme ? 'light-theme' : ''} ${banner ? 'has-ws-banner' : ''}`}>
    <ConfirmHost />
    <NoticeHost />
    <TopNavigation
      lightTheme={lightTheme}
      aiOpen={aiOpen}
      showAIToggle={activeNav === 'Collections' && !activeHistoryId}
      activeNav={activeNav}
      environments={workspace.environments}
      requests={workspace.requests}
      collections={workspace.collections}
      onOpenRequest={request => {
        requestEditor.openRequest(request)
        setActiveNav('Collections')
        setActiveHistoryId(null)
      }}
      onRefreshEnvironments={workspace.load}
      onNavigate={nav => {
        const [page, section] = nav.split(':')
        if (section) setSettingsSection({ key: section, at: Date.now() })
        setActiveNav(page); setActiveHistoryId(null)
      }}
      onNotification={item => {
        // an alert from another team opens that workspace; otherwise the monitors page
        if (item.workspace_id && team.current && item.workspace_id !== team.current.id) { void pickWorkspace(item.workspace_id); return }
        setMonitorCollectionId(null); setMonitorKey(k => k + 1); setActiveNav('Monitors'); setActiveHistoryId(null)
      }}
      onToggleTheme={() => setLightTheme(value => !value)}
      onToggleAI={() => setAiOpen(value => !value)}
      onLogout={confirmLogout}
      onPickWorkspace={id => void pickWorkspace(id)}
      onCreateWorkspace={forInvite => setCreateWorkspace({ forInvite })}
      onInvitePeople={() => setInvitePeople(true)}
    />
    <InviteBanner invites={team.invites} onJoined={ws => void pickWorkspace(ws.id)} onChanged={() => void team.reload()} />
    {!team.canEdit && <div className="ws-banner ws-viewer" role="status"><Eye size={15} /><span>You’re a <b>viewer</b> in {team.current?.name}: you can open, send and run requests, but not change them. Save copies to your personal workspace, or ask an admin for edit access.</span></div>}
    <div className="workspace">
      <WorkspaceSidebar
        activeNav={activeNav}
        collections={workspace.collections}
        requests={workspace.requests}
        folders={workspace.folders}
        examples={workspace.examples}
        activeRequestId={requestEditor.active?.id}
        onActiveNavChange={(nav) => {
          setRunnerRunId(null)
          setActiveNav(nav)
          setActiveHistoryId(null)
        }}
        onNewRequest={() => {
          requestEditor.reset()
          setActiveNav('Collections')
          setActiveHistoryId(null)
        }}
        onNewGraphQL={() => {
          requestEditor.reset(null, null, 'graphql')
          setActiveNav('Collections')
          setActiveHistoryId(null)
          setActiveTab('Body')
        }}
        onNewWebSocket={() => {
          requestEditor.reset(null, null, 'websocket')
          setActiveNav('Collections')
          setActiveHistoryId(null)
          setActiveTab('Message')
        }}
        onOpenRequest={(req) => {
          requestEditor.openRequest(req)
          setActiveNav('Collections')
          setActiveHistoryId(null)
        }}
        onOpenAI={() => setAiOpen(true)}
        onRefresh={workspace.load}
        onCreateRequestInCollection={handleCreateRequestInCollection}
        onDuplicateRequest={handleDuplicateRequest}
        onOpenCollectionSettings={id => setCollectionSettings({ id, tab: 'variables' })}
        onRunCollection={openRunner}
        onOverviewCollection={openOverview}
        onShareCollection={shareCollection}
        onForkCollection={(id, name) => setForkItem({ id, name })}
        onRunFolder={(collectionId, folderId) => { setRunnerCollectionId(collectionId); setRunnerFolderId(folderId); setRunnerRunId(null); setRunnerKey(k => k + 1); setActiveNav('Runner'); setActiveHistoryId(null) }}
        onOpenFolderSettings={setFolderSettingsId}
        onRequestsChanged={requestEditor.syncRequests}
        onMoveCollection={(id, name, mode) => setMoveDialog({ kind: 'collection', item: { id, name }, mode })}
        onMockCollection={id => { setMockCollectionId(id); setActiveNav('Mocks'); setActiveHistoryId(null) }}
        onDocsCollection={openDocs}
        onMonitorCollection={id => { setMonitorCollectionId(id); setMonitorKey(k => k + 1); setActiveNav('Monitors'); setActiveHistoryId(null) }}
      />
      {activeNav === 'AI Assistant' ? (
        <ForgeAIPanel
          requests={workspace.requests}
          collections={workspace.collections}
          environments={workspace.environments}
          onWorkspaceChanged={workspace.load}
          onOpenDraft={draft => {
            requestEditor.openDraft(draft)
            setActiveNav('Collections')
            setActiveHistoryId(null)
          }}
        />
      ) : activeNav === 'Runner' ? (
        <RunnerPanel
          key={runnerKey}
          collections={workspace.collections}
          requests={workspace.requests}
          folders={workspace.folders}
          initialFolderId={runnerFolderId}
          environments={workspace.environments}
          initialCollectionId={runnerCollectionId}
          initialRunId={runnerRunId}
          onOpenRequest={req => { requestEditor.openRequest(req); setActiveNav('Collections'); setActiveHistoryId(null) }}
        />
      ) : activeNav === 'API Check' ? (
        <ApiCheckPanel
          requests={workspace.requests}
          canEdit={team.canEdit}
          onRefresh={workspace.load}
          onOpenRequest={req => { requestEditor.openRequest(req); setActiveNav('Collections'); setActiveHistoryId(null) }}
          onOpenMonitors={() => { setMonitorCollectionId(null); setMonitorKey(k => k + 1); setActiveNav('Monitors') }}
        />
      ) : activeNav === 'Monitors' ? (
        <MonitorsPanel
          key={monitorKey}
          collections={workspace.collections}
          environments={workspace.environments}
          requests={workspace.requests}
          canEdit={team.canEdit}
          initialCollectionId={monitorCollectionId}
          onOpenRequest={req => { requestEditor.openRequest(req); setActiveNav('Collections'); setActiveHistoryId(null) }}
        />
      ) : activeNav === 'Overview' && overviewId ? (
        <CollectionOverviewPanel key={overviewId} collectionId={overviewId} onRun={openRunner} onDocs={openDocs} onShare={shareCollection}
          onFork={(id, name) => setForkItem({ id, name })} onCompare={id => { setCompareId(id); setActiveNav('Compare'); setActiveHistoryId(null) }} onOpenCollection={openOverview}
          onMonitor={id => { setMonitorCollectionId(id); setMonitorKey(k => k + 1); setActiveNav('Monitors'); setActiveHistoryId(null) }}
          onAddRequest={id => handleCreateRequestInCollection(id)}
          onOpenRun={runId => { setRunnerCollectionId(overviewId); setRunnerFolderId(null); setRunnerRunId(runId); setRunnerKey(k => k + 1); setActiveNav('Runner'); setActiveHistoryId(null) }}
          onChanged={() => void workspace.load()} />
      ) : activeNav === 'Compare' && compareId ? (
        <ForkComparePanel key={compareId} collectionId={compareId} onOpenCollection={openOverview} onChanged={() => void workspace.load()} />
      ) : activeNav === 'Docs' ? (
        <DocsPanel key={docsKey} collections={workspace.collections} initialCollectionId={docsCollectionId}
          onAddRequest={id => handleCreateRequestInCollection(id)} onOpenCheck={() => { setActiveNav('API Check'); setActiveHistoryId(null) }} />
      ) : activeNav === 'Mocks' ? (
        <MocksPanel
          collections={workspace.collections}
          initialCollectionId={mockCollectionId}
          onOpenDraft={draft => { requestEditor.openDraft(draft); setActiveNav('Collections'); setActiveHistoryId(null) }}
        />
      ) : activeNav === 'Settings' ? (
        <SettingsPanel key={settingsSection.at} initialSection={settingsSection.key} collections={workspace.collections} onRefresh={workspace.load} onLogout={confirmLogout} onAccountDeleted={logout} />
      ) : activeNav === 'Workspace' ? (
        <WorkspaceSettingsPanel key={team.current?.id} onLeft={() => team.switchTo(personalWorkspaceId())} />
      ) : activeNav === 'Environments' ? (
        <EnvironmentPanel environments={workspace.environments} onRefresh={workspace.load} onMove={(item, mode) => setMoveDialog({ kind: 'environment', item, mode })} />
      ) : activeHistoryId ? (
        <ExecutionDetailView 
          historyId={activeHistoryId}
          environments={workspace.environments}
          onBack={() => setActiveHistoryId(null)}
          onOpenAsNewRequest={handleOpenAsNewRequest}
          onReplay={(snapshot, envId) => handleReplay(snapshot, envId, activeHistoryId)}
        />
      ) : (
        <RequestWorkspace
        onOpenCollectionSettings={(id, tab) => setCollectionSettings({ id, tab })}
        folders={workspace.folders}
        onOpenFolderSettings={setFolderSettingsId}
        tabs={requestEditor.tabs.map(t => ({ tabId: t.tabId, name: t.draft.name, method: t.draft.kind === 'websocket' ? 'WS' : t.draft.editor.body_type === 'graphql' ? 'GQL' : t.draft.method, dirty: fingerprint(t.draft) !== t.savedFingerprint }))}
        activeRequest={requestEditor.active}
        activeEditorTabId={requestEditor.activeTabId}
        onSelectTab={requestEditor.setActiveTabId}
        onCloseTab={async tabId => {
          const tab = requestEditor.tabs.find(t => t.tabId === tabId)
          if (tab && getPrefs().confirmCloseUnsaved && fingerprint(tab.draft) !== tab.savedFingerprint) {
            const ok = await confirmDialog({ title: 'Close without saving?', message: `“${tab.draft.name || 'Untitled request'}” has changes that are not saved.`, confirmLabel: 'Close tab', danger: true })
            if (!ok) return
          }
          requestEditor.closeTab(tabId)
        }}
        draft={requestEditor.draft}
        requests={workspace.requests}
        collections={workspace.collections}
        environments={workspace.environments}
        loading={workspace.loading}
        working={requestEditor.working}
        dirty={dirty}
        error={workspace.error}
        activeNav={activeNav}
        activeTab={activeTab}
        editorLoading={requestEditor.editorLoading}
        sent={requestEditor.sent}
        onDraftChange={requestEditor.setDraft}
        onActiveTabChange={setActiveTab}
        onNewRequest={() => requestEditor.reset()}
        onShowBuilder={() => setActiveNav('Collections')}
        onOpenRequest={requestEditor.openRequest}
        onSave={requestEditor.save}
        byline={byline}
        onSend={requestEditor.execute}
        onAskAI={() => askAI('Send this request and explain the result.')}
        onAskAIPrompt={prompt => askAI(prompt)}
        aiBusy={aiLoading}
        onClearResponse={() => requestEditor.setSent(null)}
        onSaveExample={requestEditor.active ? () => void handleSaveExample() : undefined}
        onClearConsole={() => {
          if (requestEditor.sent) {
            requestEditor.setSent({ ...requestEditor.sent, console_logs: [] })
          }
        }}
        onWriteTests={handleWriteTests}
        onAddTests={handleAddTests}
        onDiagnose={handleDiagnose}
        onApplyFixes={handleApplyFixes}
        onRefresh={workspace.load}
        onSelectHistory={handleSelectHistory}
      />)}
      {activeNav === 'Collections' && !activeHistoryId && (
        <RequestAgentPanel
          open={aiOpen}
          method={requestEditor.draft.kind === 'websocket' ? 'WS' : requestEditor.draft.method}
          url={requestEditor.draft.url}
          hasResponse={!!requestEditor.sent}
          responseStatus={requestEditor.sent?.status_code ?? undefined}
          responseDuration={requestEditor.sent?.duration_ms ?? undefined}
          onClose={() => setAiOpen(false)}
          onAsk={prompt => askAI(prompt)}
          onConfirm={confirmAgentExecution}
          onApplySuggestion={applyAgentSuggestion}
          conversation={aiConversation}
          loading={aiLoading}
        />
      )}
    </div>
    <CookiesHost />
    <ExampleHost onChanged={workspace.load} onOpenRequest={id => { const req = workspace.requests.find(r => r.id === id); if (req) { requestEditor.openRequest(req); setActiveNav('Collections'); setActiveHistoryId(null) } }} />
    {folderSettingsId && workspace.folders.find(f => f.id === folderSettingsId) && (() => {
      const folder = workspace.folders.find(f => f.id === folderSettingsId)!
      return <FolderSettingsModal
        key={folder.id}
        folder={folder}
        folders={workspace.folders}
        collection={workspace.collections.find(c => c.id === folder.collection_id) || null}
        requests={workspace.requests}
        onClose={() => setFolderSettingsId(null)}
        onSaved={workspace.load}
        onOpenParent={(kind, id) => { setFolderSettingsId(null); if (kind === 'folder') setTimeout(() => setFolderSettingsId(id)); else setCollectionSettings({ id, tab: 'auth' }) }}
      />
    })()}
    {collectionSettings && workspace.collections.find(c => c.id === collectionSettings.id) && (
      <CollectionSettingsModal
        key={collectionSettings.id + collectionSettings.tab}
        collection={workspace.collections.find(c => c.id === collectionSettings.id)!}
        requests={workspace.requests}
        initialTab={collectionSettings.tab}
        onClose={() => setCollectionSettings(null)}
        onSaved={workspace.load}
      />
    )}
    {createWorkspace && <CreateWorkspaceDialog forInvite={createWorkspace.forInvite} onClose={() => setCreateWorkspace(null)}
      onCreated={ws => { setCreateWorkspace(null); void pickWorkspace(ws.id, createWorkspace.forInvite ? 'invite' : undefined) }} />}
    {invitePeople && team.current && !team.current.is_personal && <InviteDialog workspace={team.current} onClose={() => setInvitePeople(false)} />}
    {forkItem && <ForkDialog item={forkItem} onClose={() => setForkItem(null)} onDone={fork => {
      setForkItem(null)
      if (team.current && fork.workspace_id !== team.current.id) {
        notify(`Forked into ${team.workspaces.find(w => w.id === fork.workspace_id)?.name || 'the workspace'} as “${fork.name}”.`)
        sessionStorage.setItem('forge_open_overview', fork.collection_id)
        void pickWorkspace(fork.workspace_id)
      } else { notify(`Forked as “${fork.name}”.`); void workspace.load(); openOverview(fork.collection_id) }
    }} />}
    {moveDialog && <MoveToWorkspaceDialog {...moveDialog} onClose={() => setMoveDialog(null)} onDone={text => { setMoveDialog(null); notify(text); void workspace.load(); void team.reload() }} />}
    <JoinFromLink onJoined={ws => void pickWorkspace(ws.id)} />
  </div></WorkspaceProvider>
}

function timeAgo(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`
  return `on ${new Date(iso).toLocaleDateString()}`
}
