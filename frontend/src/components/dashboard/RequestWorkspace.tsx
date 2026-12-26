import { Code2, Plus, Send, Sparkles, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import RequestEditor from '../../RequestEditor'
import type { EnvironmentSummary, CollectionSummary, FolderItem, ExecutionResult, RequestDraft, RequestItem, WriteTestsResult, WrittenTest } from '../../types/api'
import type { Diagnosis, DiagnosisFix } from './Diagnosis'
import { UrlSyntaxLayer } from './UrlSyntaxLayer'
import { ResponsePanel } from './ResponsePanel'
import { EnvironmentPanel } from './EnvironmentPanel'
import { HistoryPanel } from './HistoryPanel'
import { CodeSnippetModal } from './CodeSnippetModal'
import { api, executeWithHelper } from '../../api'
import { helperReady } from '../../localHelper'
import { INTROSPECTION_QUERY } from '../../graphql/introspection'
import { draftFromRequest, executionPayloadFromDraft } from '../../utils/requestSerialization'
import { flatFolders, inheritedAuthSource } from '../../utils/folders'
import { WebSocketRequest } from '../../websocket/WebSocketRequest'
import { prune as pruneSockets } from '../../websocket/sessions'

type RequestWorkspaceProps = {
  onOpenCollectionSettings?: (collectionId: string, tab: 'variables' | 'auth') => void
  tabs: { tabId: string; name: string; method?: string; dirty: boolean }[]
  activeEditorTabId: string | null
  onSelectTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  draft: RequestDraft
  /** the saved request open in this tab, if any */
  activeRequest?: RequestItem | null
  /** "Created by … · edited by …" in team workspaces */
  byline?: string | null
  requests: RequestItem[]
  collections: CollectionSummary[]
  folders?: FolderItem[]
  onOpenFolderSettings?: (folderId: string) => void
  environments: EnvironmentSummary[]
  loading: boolean
  working: boolean
  dirty: boolean
  error: string
  activeNav: string
  activeTab: string
  editorLoading: boolean
  sent: ExecutionResult | null
  onDraftChange: (draft: RequestDraft) => void
  onActiveTabChange: (tab: string) => void
  onNewRequest: () => void
  onShowBuilder?: () => void
  onOpenRequest: (request: RequestItem) => void
  onSave: () => void
  onSend: () => void
  onAskAI?: () => void
  onAskAIPrompt?: (prompt: string) => void
  aiBusy?: boolean
  onClearResponse: () => void
  onSaveExample?: () => void  // only when the request is saved
  onClearConsole: () => void
  onWriteTests?: () => Promise<WriteTestsResult>
  onAddTests?: (tests: WrittenTest[]) => void
  onDiagnose?: () => Promise<Diagnosis>
  onApplyFixes?: (fixes: DiagnosisFix[], send: boolean) => void
  onRefresh: () => void
  onSelectHistory?: (id: string) => void
}

const tabs = ['Params', 'Authorization', 'Headers', 'Body', 'Scripts', 'Settings']

export function RequestWorkspace({
  onOpenCollectionSettings,
  folders = [],
  onOpenFolderSettings,
  tabs: editorTabs,
  activeEditorTabId,
  onSelectTab,
  onCloseTab,
  draft,
  activeRequest = null,
  byline,
  requests,
  collections,
  environments,
  loading,
  working,
  dirty,
  error,
  activeNav,
  activeTab,
  editorLoading,
  sent,
  onDraftChange,
  onActiveTabChange,
  onNewRequest,
  onShowBuilder,
  onOpenRequest,
  onSave,
  onSend,
  onAskAI,
  onAskAIPrompt,
  aiBusy = false,
  onClearResponse,
  onSaveExample,
  onClearConsole,
  onWriteTests,
  onAddTests,
  onDiagnose,
  onApplyFixes,
  onRefresh,
  onSelectHistory
}: RequestWorkspaceProps) {
  const [editingName, setEditingName] = useState(false)
  const collectionFolders = draft.collection_id ? flatFolders(folders, draft.collection_id) : []
  // a folder from another collection (or one that was deleted) counts as none
  const draftFolderId = draft.folder_id && collectionFolders.some(f => f.folder.id === draft.folder_id) ? draft.folder_id : null
  const authSource = inheritedAuthSource(folders, collections.find(c => c.id === draft.collection_id), draftFolderId)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const tabStrip = useRef<HTMLDivElement>(null)
  // keep the active tab visible when it changes (e.g. a new tab opens past the right edge)
  useEffect(() => {
    tabStrip.current?.querySelector<HTMLElement>(`[data-tab-id="${activeEditorTabId}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeEditorTabId, editorTabs.length])
  // a closed tab's WebSocket connection is closed with it
  const tabIds = editorTabs.map(t => t.tabId).join(',')
  useEffect(() => { pruneSockets(tabIds ? tabIds.split(',') : []) }, [tabIds])
  const isWs = draft.kind === 'websocket'
  const [codeOpen, setCodeOpen] = useState(false)
  const [curlOpen, setCurlOpen] = useState(false)
  const [curlText, setCurlText] = useState('')
  const [curlError, setCurlError] = useState('')
  const [curlBusy, setCurlBusy] = useState(false)
  /** Import cURL: parse on the server (same parser as collection import) and fill this tab. Nothing is saved. */
  const importCurl = async () => {
    if (!curlText.trim()) return
    setCurlBusy(true); setCurlError('')
    try {
      const parsed = await api.imports.parseCurl(curlText)
      const next = draftFromRequest({ ...parsed, id: '', collection_id: draft.collection_id || null } as RequestItem)
      onDraftChange({ ...next, name: draft.name && draft.name !== 'Untitled request' ? draft.name : next.name, collection_id: draft.collection_id || null })
      setCurlOpen(false); setCurlText('')
    } catch (error) {
      setCurlError(error instanceof Error ? error.message : 'Could not read that cURL command.')
    } finally {
      setCurlBusy(false)
    }
  }
  const setName = (name: string) => onDraftChange({ ...draft, name })
  const setMethod = (method: string) => onDraftChange({ ...draft, method })
  const setUrl = (url: string) => onDraftChange({ ...draft, url })

  useEffect(() => {
    if (editingName) nameInputRef.current?.focus()
  }, [editingName])

  const showBuilder = activeNav === 'Collections' || activeNav === 'AI Assistant' || !activeNav

  return <main className="main-panel">
    {showBuilder && (
      <>
        <div className="request-tabs-bar">
        <div className="request-tabs" ref={tabStrip} onWheel={event => {
          // a normal mouse wheel scrolls the tab strip sideways
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY
        }}>
          {editorTabs.map(tab => (
            <button 
              key={tab.tabId} 
              data-tab-id={tab.tabId}
              title={`${tab.method || 'GET'} ${tab.name || 'Untitled request'}`}
              className={`request-tab ${activeEditorTabId === tab.tabId ? 'active' : ''}`}
              onClick={() => onSelectTab(tab.tabId)}
            >
              <span className={`tab-method method-${(tab.method || 'GET').toLowerCase()}`}>{tab.method || 'GET'}</span>
              <span className="tab-name">{tab.name || 'Untitled request'}</span>
              {tab.dirty && <span style={{ color: 'var(--accent)', marginLeft: '4px', fontSize: '18px', lineHeight: '0' }}>•</span>}
              {editorTabs.length > 1 && (
                <X 
                  size={13} 
                  onClick={(e) => { e.stopPropagation(); onCloseTab(tab.tabId); }} 
                  style={{ marginLeft: tab.dirty ? '4px' : 'auto' }}
                />
              )}
            </button>
          ))}
        </div>
          <button className="add-tab" onClick={onNewRequest} title="New request" aria-label="New request tab"><Plus size={16}/></button>
        </div>
    <section className="builder">
      <div className="builder-toolbar">
        <div className="crumb">
          Workspace <span>/</span> 
          <select 
            value={draft.collection_id || ''} 
            onChange={e => onDraftChange({ ...draft, collection_id: e.target.value || null, folder_id: null })}
            aria-label="Request collection"
            style={{ background: 'transparent', border: 'none', fontSize: 'inherit', color: 'inherit', outline: 'none', cursor: 'pointer', padding: '0 4px', maxWidth: '150px', textOverflow: 'ellipsis' }}
          >
            <option value="">No collection</option>
            {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {draft.collection_id && collectionFolders.length > 0 && <>
            <span>/</span>
            <select
              value={draftFolderId || ''}
              onChange={e => onDraftChange({ ...draft, folder_id: e.target.value || null })}
              aria-label="Request folder"
              title="Folder"
              style={{ background: 'transparent', border: 'none', fontSize: 'inherit', color: 'inherit', outline: 'none', cursor: 'pointer', padding: '0 4px', maxWidth: '150px', textOverflow: 'ellipsis' }}
            >
              <option value="">No folder</option>
              {collectionFolders.map(({ folder, depth }) => <option key={folder.id} value={folder.id}>{'\u00a0\u00a0'.repeat(depth)}{folder.name}</option>)}
            </select>
          </>}
          <span>/</span> 
          <span className="crumb-name-wrap">{editingName ? <input ref={nameInputRef} value={draft.name} onChange={event => setName(event.target.value)} onBlur={() => { setEditingName(false); if (dirty && !working) onSave(); }} onKeyDown={event => { if (event.key === 'Enter') { setEditingName(false); if (dirty && !working) onSave(); } else if (event.key === 'Escape') setEditingName(false); }} aria-label="Request name" /> : <strong className="crumb-name" role="button" tabIndex={0} onClick={() => setEditingName(true)} onKeyDown={event => { if (event.key === 'Enter') setEditingName(true) }} title="Click to edit request name">{draft.name || 'Untitled request'}</strong>}</span>
        </div>
        {!isWs && <div className="toolbar-actions"><button className="quiet-button" onClick={() => { setCurlError(''); setCurlOpen(true) }} title="Paste a cURL command to fill this request">Import cURL</button><button className="quiet-button" onClick={() => setCodeOpen(true)} title="Copy this request as code"><Code2 size={14}/> Code</button><button className="quiet-button" onClick={onAskAI} disabled={!onAskAI || aiBusy || working} title="Send this request with the AI agent and get the result explained in points"><Sparkles size={14}/> {aiBusy ? 'AI working…' : 'Ask AI'}</button><button className="primary-button" onClick={onSend} disabled={working}><Send size={14}/> {working ? 'Sending…' : 'Send'}</button></div>}
      </div>
      {isWs && activeEditorTabId ? <WebSocketRequest tabId={activeEditorTabId} draft={draft} active={activeRequest} onDraftChange={onDraftChange} onSave={onSave}
        working={working} dirty={dirty} byline={byline} error={error} activeTab={activeTab} onActiveTabChange={onActiveTabChange}
        collection={collections.find(c => c.id === draft.collection_id) || null} inheritSource={authSource}
        onEditCollection={authSource?.kind === 'folder' && onOpenFolderSettings ? () => onOpenFolderSettings(authSource.id)
          : draft.collection_id && onOpenCollectionSettings ? () => onOpenCollectionSettings(draft.collection_id as string, 'auth') : undefined} /> : <>
      <div className="request-line">
        <select value={draft.method} onChange={event => setMethod(event.target.value)} aria-label="HTTP method" className={`method-select method-${draft.method.toLowerCase()}`}><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option></select>
        <UrlSyntaxLayer value={draft.url}/>
        <input value={draft.url} onChange={event => setUrl(event.target.value)} aria-label="Request URL" placeholder="https://api.example.com/users" className={draft.url ? 'url-syntax-input' : ''}/>
        <button className="save-button" onClick={onSave} disabled={working}>{working ? 'Saving...' : dirty ? 'Save *' : 'Saved'}</button>
      </div>
      {byline && <div className="ws-byline" title={byline}>{byline}</div>}
      <div className="section-tabs">{tabs.map(tab => <button key={tab} className={`section-tab ${tab === 'Settings' ? 'settings-tab' : ''} ${activeTab === tab ? 'active' : ''}`} onClick={() => onActiveTabChange(tab)}>{tab}</button>)}</div>
      {error && <div className="auth-error" role="alert">{error}</div>}
      <div className="editor-host">
        <RequestEditor method={draft.method} activeTab={activeTab} value={draft.editor} onChange={editor => onDraftChange({ ...draft, editor })} loading={editorLoading} onAskAI={onAskAIPrompt && !aiBusy ? onAskAIPrompt : undefined}
          collection={collections.find(c => c.id === draft.collection_id) || null}
          inheritSource={authSource}
          url={draft.url}
          fetchSchema={draft.url.trim() ? async () => {
            // the schema query goes out like this request (URL, headers, auth, local helper), but stays out of History
            const payload = { ...executionPayloadFromDraft({ ...draft, method: 'POST', editor: { ...draft.editor, body_type: 'graphql', body: JSON.stringify({ query: INTROSPECTION_QUERY, variables: '' }), test_script: '' } }, null), purpose: 'schema' }
            return await helperReady() ? executeWithHelper(payload) : api.requests.executeDraft(payload)
          } : undefined}
          onEditCollection={authSource?.kind === 'folder' && onOpenFolderSettings ? () => onOpenFolderSettings(authSource.id)
            : draft.collection_id && onOpenCollectionSettings ? () => onOpenCollectionSettings(draft.collection_id as string, 'auth') : undefined} />
      </div>
        <ResponsePanel sent={sent} loading={loading} onClear={onClearResponse} onClearConsole={onClearConsole} onSaveExample={onSaveExample} onRetry={onSend} onWriteTests={onWriteTests} onAddTests={onAddTests} draft={draft} onDiagnose={onDiagnose} onApplyFixes={onApplyFixes} />
      </>}
      </section>
      {activeNav === 'Collections' && <div className="workspace-data-list">{requests.map(item => <button key={item.id} onClick={() => onOpenRequest(item)}><b className={item.kind === 'websocket' ? 'method-ws' : `method-${item.method.toLowerCase()}`}>{item.kind === 'websocket' ? 'WS' : item.method}</b> {item.name}<small>{item.url}</small></button>)}</div>}
    </>
    )}
    {activeNav === 'Environments' && (
      <EnvironmentPanel environments={environments} onRefresh={onRefresh} />
    )}
    {activeNav === 'History' && (
      <HistoryPanel 
        collections={collections}
        environments={environments}
        onSelect={onSelectHistory} 
        onStartRequest={onShowBuilder}
      />
    )}
    {codeOpen && <CodeSnippetModal draft={draft.editor.authorization?.type === 'inherit'
      ? { ...draft, editor: { ...draft.editor, authorization: collections.find(c => c.id === draft.collection_id)?.auth || { type: 'none' } } }
      : draft} onClose={() => setCodeOpen(false)} />}
    {curlOpen && (
      <div className="modal-backdrop code-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setCurlOpen(false) }}>
        <div className="code-modal curl-modal" role="dialog" aria-modal="true" aria-label="Import cURL">
          <header>
            <div><strong>Import cURL</strong><span>Fills this tab. Nothing is saved until you save or send.</span></div>
            <button className="icon-button" aria-label="Close" onClick={() => setCurlOpen(false)}><X size={16} /></button>
          </header>
          <div className="curl-modal-body">
            <textarea autoFocus value={curlText} onChange={event => setCurlText(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setCurlOpen(false); if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) importCurl() }} placeholder={"curl -X POST 'https://api.example.com/items' \\\n  -H 'Content-Type: application/json' \\\n  --data-raw '{\"name\": \"Forge\"}'"} spellCheck={false} />
            {curlError && <p className="curl-error">{curlError}</p>}
            <div className="curl-actions"><button className="quiet-button" onClick={() => setCurlOpen(false)}>Cancel</button><button className="primary-button" disabled={!curlText.trim() || curlBusy} onClick={importCurl}>{curlBusy ? 'Reading…' : 'Import'}</button></div>
          </div>
        </div>
      </div>
    )}
  </main>
}
