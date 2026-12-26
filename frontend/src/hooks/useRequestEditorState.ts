import { useCallback, useState } from 'react'
import { canEditWorkspace, currentWorkspaceName, notify, personalWorkspaceId } from '../workspaces'
import { confirmDialog } from '../components/dashboard/ConfirmDialog'
import { api, executeWithHelper } from '../api'
import { helperReady } from '../localHelper'
import { getPrefs } from '../prefs'
import type { ExecutionResult, RequestDraft, RequestItem } from '../types/api'
import { defaultDraft, graphqlDraft, websocketDraft, draftFromRequest, executionPayloadFromDraft, fingerprint, savePayloadFromDraft } from '../utils/requestSerialization'

export type EditorTab = {
  tabId: string
  active: RequestItem | null
  draft: RequestDraft
  savedFingerprint: string
  sent: ExecutionResult | null
}

/** "/users/42" style name for a request saved by sending it (the tab already shows the method). */
function nameFromUrl(draft: RequestDraft): string {
  if (draft.editor.body_type === 'graphql') {
    // a GraphQL request is named after its operation (query GetUser → "GetUser"), or its first field
    let query = ''
    try { query = String(JSON.parse(draft.editor.body || '{}').query || '') } catch { query = draft.editor.body || '' }
    const op = /\b(?:query|mutation|subscription)\s+([_A-Za-z][_0-9A-Za-z]*)/.exec(query)?.[1]
    const field = /\{\s*([_A-Za-z][_0-9A-Za-z]*)/.exec(query)?.[1]
    if (op && !/^My(Query|Mutation)$/.test(op)) return op
    if (field) return field
  }
  const raw = draft.url.trim().replace(/^[a-z]+:\/\//i, '')
  const slash = raw.indexOf('/')
  const path = slash >= 0 ? raw.slice(slash).split('?')[0] : ''
  const label = path && path !== '/' ? path : raw.split('?')[0]
  return label.slice(0, 80) || 'Untitled request'
}

export function useRequestEditorState(loadWorkspace: () => Promise<void>, setGlobalError: (value: string) => void) {
  const initialDraft = defaultDraft()
  const initialTabId = crypto.randomUUID()
  const [tabs, setTabs] = useState<EditorTab[]>(() => [{
    tabId: initialTabId,
    active: null,
    draft: initialDraft,
    savedFingerprint: fingerprint(initialDraft),
    sent: null,
  }])
  const [activeTabId, setActiveTabId] = useState<string | null>(initialTabId)
  const [editorLoading, setEditorLoading] = useState(false)
  const [working, setWorking] = useState(false)

  const activeTab = tabs.find(t => t.tabId === activeTabId) || null

  const openRequest = useCallback(async (item: RequestItem) => {
    // Check if a tab for this request already exists
    const existing = tabs.find(t => t.active?.id === item.id)
    if (existing) {
      setActiveTabId(existing.tabId)
      return
    }

    setEditorLoading(true)
    setGlobalError('')
    try {
      const loaded = (await api.requests.get(item.id)) as RequestItem
      const nextDraft = draftFromRequest(loaded)
      const newTab: EditorTab = {
        tabId: crypto.randomUUID(),
        active: loaded,
        draft: nextDraft,
        savedFingerprint: fingerprint(nextDraft),
        sent: null,
      }
      setTabs(prev => [...prev, newTab])
      setActiveTabId(newTab.tabId)
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : 'Unable to load request.')
    } finally {
      setEditorLoading(false)
    }
  }, [tabs, setGlobalError])

  const reset = useCallback((collectionId?: string | null, folderId?: string | null, kind: 'http' | 'graphql' | 'websocket' = 'http') => {
    const nextDraft = kind === 'graphql' ? graphqlDraft(collectionId, folderId) : kind === 'websocket' ? websocketDraft(collectionId, folderId) : defaultDraft(collectionId, folderId)
    const newTab: EditorTab = {
      tabId: crypto.randomUUID(),
      active: null,
      draft: nextDraft,
      savedFingerprint: fingerprint(nextDraft),
      sent: null,
    }
    setTabs(prev => [...prev, newTab])
    setActiveTabId(newTab.tabId)
  }, [])

  /** Open an unsaved request (e.g. one proposed by the AI) in a new tab. */
  const openDraft = useCallback((draft: RequestDraft) => {
    const newTab: EditorTab = {
      tabId: crypto.randomUUID(),
      active: null,
      draft,
      savedFingerprint: fingerprint(defaultDraft(draft.collection_id)),
      sent: null,
    }
    setTabs(prev => [...prev, newTab])
    setActiveTabId(newTab.tabId)
  }, [])

  const closeTab = useCallback((tabId: string) => {
    setTabs(prev => {
      const nextTabs = prev.filter(t => t.tabId !== tabId)
      if (activeTabId === tabId) {
        if (nextTabs.length > 0) {
          // Switch to the previous tab or the first available
          const closedIndex = prev.findIndex(t => t.tabId === tabId)
          const fallback = nextTabs[closedIndex - 1] || nextTabs[0]
          setActiveTabId(fallback.tabId)
        } else {
          setActiveTabId(null)
        }
      }
      return nextTabs
    })
  }, [activeTabId])

  const setDraft = useCallback((nextDraft: RequestDraft) => {
    if (!activeTabId) return
    setTabs(prev => prev.map(t => t.tabId === activeTabId ? { ...t, draft: nextDraft } : t))
  }, [activeTabId])

  const setSent = useCallback((result: ExecutionResult | null) => {
    if (!activeTabId) return
    setTabs(prev => prev.map(t => t.tabId === activeTabId ? { ...t, sent: result } : t))
  }, [activeTabId])

  const save = useCallback(async () => {
    if (!activeTab) return
    if (!canEditWorkspace()) {
      // a viewer can't change the team's requests: offer a private copy instead (Postman's "Save as")
      const ok = await confirmDialog({
        title: `You’re a viewer in ${currentWorkspaceName()}`,
        message: 'You can’t change requests here. Save a copy of this request to your personal workspace instead?',
        confirmLabel: 'Save a copy',
      })
      if (!ok) return
      setWorking(true)
      try {
        await api.requests.create({ ...savePayloadFromDraft(activeTab.draft, null), collection_id: null, folder_id: null }, personalWorkspaceId() || undefined)
        notify(`Saved a copy of “${activeTab.draft.name || 'Untitled request'}” to your personal workspace.`)
      } catch (error) {
        setGlobalError(error instanceof Error ? error.message : 'Unable to save a copy.')
      } finally {
        setWorking(false)
      }
      return
    }
    setWorking(true)
    setGlobalError('')
    try {
      const payload = savePayloadFromDraft(activeTab.draft, activeTab.active)
      const saved = activeTab.active 
        ? await api.requests.update(activeTab.active.id, payload) 
        : await api.requests.create(payload)
        
      const reloaded = (await api.requests.get((saved as RequestItem).id)) as RequestItem
      const nextDraft = draftFromRequest(reloaded)
      
      setTabs(prev => prev.map(t => t.tabId === activeTabId ? {
        ...t,
        active: reloaded,
        draft: nextDraft,
        savedFingerprint: fingerprint(nextDraft),
      } : t))
      
      await loadWorkspace()
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : 'Unable to save request.')
    } finally {
      setWorking(false)
    }
  }, [activeTab, activeTabId, loadWorkspace, setGlobalError])

  /** Send = save + run. The saved copy is what the collection runner and the assistant use, so
   *  a request you have sent is saved first: changes to a saved request are written back, and a new
   *  request is saved under a name taken from its URL (rename it any time). */
  const execute = useCallback(async () => {
    if (!activeTab) return
    if (activeTab.draft.kind === 'websocket') return  // WebSocket tabs connect and send from their own panel
    if (!activeTab.draft.url.trim()) {
      setGlobalError('Enter a URL to send this request.')
      return
    }
    const tabId = activeTab.tabId
    const sentDraft = activeTab.draft
    let draft = sentDraft
    let active = activeTab.active
    setWorking(true)
    setGlobalError('')
    try {
      if (getPrefs().autoSaveOnSend && canEditWorkspace() && (!active || fingerprint(draft) !== activeTab.savedFingerprint)) {
        try {
          if (!active && (!draft.name.trim() || /^Untitled (GraphQL )?request$/.test(draft.name.trim()))) draft = { ...draft, name: nameFromUrl(draft) }
          const saved = active
            ? await api.requests.update(active.id, savePayloadFromDraft(draft, active))
            : await api.requests.create(savePayloadFromDraft(draft, null))
          active = (await api.requests.get((saved as RequestItem).id)) as RequestItem
          const savedDraft = draftFromRequest(active)
          const savedActive = active
          // Keep anything typed while the save was in flight; otherwise show the saved copy.
          setTabs(prev => prev.map(t => t.tabId === tabId ? {
            ...t,
            active: savedActive,
            draft: t.draft === sentDraft ? savedDraft : t.draft,
            savedFingerprint: fingerprint(savedDraft),
          } : t))
          void loadWorkspace()
        } catch (error) {
          // A failed save must not block the send; say so and carry on.
          setGlobalError(`Sent, but not saved: ${error instanceof Error ? error.message : 'unable to save.'}`)
        }
      }
      const payload = executionPayloadFromDraft(draft, active)
      const result = await helperReady() ? await executeWithHelper(payload) : await api.requests.executeDraft(payload)
      const renewed = result.refreshed_auth
      setTabs(prev => prev.map(t => {
        if (t.tabId !== tabId) return t
        if (renewed?.scope !== 'request' || t.draft.editor.authorization?.type !== 'oauth2') return { ...t, sent: result }
        // the server renewed this request's OAuth token and saved it: show it, so an old copy is never saved back
        // (providers often hand out a new refresh token each time and retire the old one)
        const wasClean = fingerprint(t.draft) === t.savedFingerprint
        const nextDraft = { ...t.draft, editor: { ...t.draft.editor, authorization: { ...t.draft.editor.authorization, token: renewed.token, options: renewed.options } } }
        return { ...t, sent: result, draft: nextDraft, savedFingerprint: wasClean ? fingerprint(nextDraft) : t.savedFingerprint }
      }))
      if (renewed?.scope === 'collection') void loadWorkspace()  // the collection's auth now holds the new token
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Request execution failed.'
      if (/not allowed/i.test(message) && !(await helperReady())) {
        // a local address and no helper: the response area offers to start it, then sends again by itself
        const details = (error as { details?: { console_logs?: ExecutionResult['console_logs'] } } | null)?.details
        const needed: ExecutionResult = { status_code: null, headers: {}, body: null, duration_ms: 0, error: message, console_logs: details?.console_logs || [], test_results: [], helper_needed: true, helper_url: draft.url }
        setTabs(prev => prev.map(t => t.tabId === tabId ? { ...t, sent: needed } : t))
        return
      }
      const details = (error as { details?: { console_logs?: ExecutionResult['console_logs']; duration_ms?: number } } | null)?.details
      if (details?.console_logs?.length) {
        // The request failed before a response (DNS, connection, unresolved variable…): show it in the response pane with its console.
        const failed: ExecutionResult = { status_code: null, headers: {}, body: null, duration_ms: details.duration_ms ?? 0, error: message, console_logs: details.console_logs, test_results: [] }
        setTabs(prev => prev.map(t => t.tabId === tabId ? { ...t, sent: failed } : t))
      } else {
        setGlobalError(message)
      }
    } finally {
      setWorking(false)
    }
  }, [activeTab, loadWorkspace, setGlobalError])

  /** Put a response into a specific tab's response pane (used when the AI agent sends the request). */
  const setSentForTab = useCallback((tabId: string, result: ExecutionResult | null) => {
    setTabs(prev => prev.map(t => t.tabId === tabId ? { ...t, sent: result } : t))
  }, [])

  const setDraftForTab = useCallback((tabId: string, nextDraft: RequestDraft) => {
    setTabs(prev => prev.map(t => t.tabId === tabId ? { ...t, draft: nextDraft } : t))
  }, [])

  /** Requests were moved or deleted from the sidebar: keep open tabs in step (a move is not an unsaved change). */
  const syncRequests = useCallback((change: { deleted?: string[]; moved?: { id: string; collection_id: string | null; folder_id: string | null }[] }) => {
    const deleted = new Set(change.deleted || [])
    const moved = new Map((change.moved || []).map(m => [m.id, m]))
    setTabs(prev => {
      const next = prev.flatMap(t => {
        const id = t.active?.id
        if (!id) return [t]
        if (deleted.has(id)) return []
        const m = moved.get(id)
        if (!m) return [t]
        const place = { collection_id: m.collection_id, folder_id: m.folder_id }
        let saved = t.savedFingerprint
        try { saved = fingerprint({ ...JSON.parse(t.savedFingerprint), ...place }) } catch { /* keep */ }
        return [{ ...t, active: { ...t.active!, ...place }, draft: { ...t.draft, ...place }, savedFingerprint: saved }]
      })
      if (activeTabId && !next.some(t => t.tabId === activeTabId)) setActiveTabId(next[next.length - 1]?.tabId || null)
      return next
    })
  }, [activeTabId])

  return {
    tabs,
    activeTabId,
    syncRequests,
    setActiveTabId,
    closeTab,
    
    active: activeTab?.active || null,
    draft: activeTab?.draft || defaultDraft(),
    savedFingerprint: activeTab?.savedFingerprint || '',
    sent: activeTab?.sent || null,
    
    setDraft,
    setSent,
    setSentForTab,
    setDraftForTab,
    
    editorLoading,
    working,
    openRequest,
    openDraft,
    reset,
    save,
    execute,
  }
}
