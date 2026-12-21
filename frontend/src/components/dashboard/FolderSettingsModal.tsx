import { useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { api } from '../../api'
import { AuthorizationEditor, defaultEditorValue, ScriptEditor, type RequestAuthorization, type RequestEditorValue } from '../../RequestEditor'
import type { CollectionSummary, FolderItem, RequestItem } from '../../types/api'
import { folderPath, inheritedAuthSource, subtreeIds } from '../../utils/folders'
import { confirmDialog } from './ConfirmDialog'

export type FolderSettingsTab = 'auth' | 'scripts'

/** A folder's auth and scripts. Same dialog as the collection's "Variables & auth". */
export function FolderSettingsModal({ folder, folders, collection, requests, initialTab = 'auth', onClose, onSaved, onOpenParent }: {
  folder: FolderItem
  folders: FolderItem[]
  collection: CollectionSummary | null
  requests: RequestItem[]
  initialTab?: FolderSettingsTab
  onClose: () => void
  onSaved: () => void | Promise<void>
  /** Open the settings of whatever this folder inherits auth from. */
  onOpenParent?: (kind: 'folder' | 'collection', id: string) => void
}) {
  const [tab, setTab] = useState<FolderSettingsTab>(initialTab)
  const startAuth = useMemo<RequestAuthorization>(() => folder.auth && folder.auth.type ? { ...folder.auth } : { type: 'inherit' }, [folder])
  const [auth, setAuth] = useState<RequestAuthorization>(startAuth)
  const [scripts, setScripts] = useState<RequestEditorValue>(() => ({ ...defaultEditorValue(), pre_request_script: folder.pre_request_script || '', test_script: folder.test_script || '' }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const parentSource = inheritedAuthSource(folders, collection, folder.parent_id)
  const path = folderPath(folders, folder.id)
  const ids = subtreeIds(folders, folder.id)
  const inside = requests.filter(r => r.folder_id && ids.has(r.folder_id)).length
  const hasScripts = !!(scripts.pre_request_script.trim() || scripts.test_script.trim())

  const dirty = JSON.stringify(auth) !== JSON.stringify(startAuth)
    || scripts.pre_request_script !== (folder.pre_request_script || '')
    || scripts.test_script !== (folder.test_script || '')

  const close = async () => {
    if (dirty && !(await confirmDialog({ title: 'Discard changes?', message: `Your changes to "${folder.name}" are not saved.`, confirmLabel: 'Discard', danger: true }))) return
    onClose()
  }

  const save = async () => {
    setSaving(true); setError('')
    try {
      await api.folders.update(folder.id, {
        auth: auth.type === 'inherit' ? null : auth,
        pre_request_script: scripts.pre_request_script,
        test_script: scripts.test_script,
      })
      await onSaved()
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the folder.')
    } finally {
      setSaving(false)
    }
  }

  return <div className="modal-backdrop code-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) void close() }}>
    <div className="code-modal collection-settings" role="dialog" aria-modal="true" aria-label={`${folder.name} settings`}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); void close() } }}>
      <header>
        <div><strong>{folder.name}</strong><span>{[collection?.name, ...path.slice(0, -1).map(f => f.name)].filter(Boolean).join(' / ')} · {inside} request{inside === 1 ? '' : 's'} inside</span></div>
        <button className="icon-button" aria-label="Close" onClick={() => void close()}><X size={16} /></button>
      </header>
      <div className="code-modal-body">
        <nav>
          <button className={tab === 'auth' ? 'active' : ''} onClick={() => setTab('auth')}>Authorization{auth.type !== 'inherit' ? <small>own</small> : null}</button>
          <button className={tab === 'scripts' ? 'active' : ''} onClick={() => setTab('scripts')}>Scripts{hasScripts ? <small>on</small> : null}</button>
        </nav>
        <div className="collection-settings-pane">
          {tab === 'auth' ? <>
            <p className="collection-settings-intro">Requests in this folder (and its folders) whose auth is <b>Inherit auth from parent</b> use this. Leave it on inherit to use {parentSource?.kind === 'folder' ? <>the folder <b>{parentSource.name}</b>'s auth</> : <>the collection's auth</>}.</p>
            <AuthorizationEditor value={auth} onChange={value => { setError(''); setAuth(value) }} collection={collection} subject="folder"
              inheritSource={parentSource} onEditCollection={parentSource && onOpenParent ? () => onOpenParent(parentSource.kind, parentSource.id) : undefined} />
          </> : <>
            <p className="collection-settings-intro">Run for every request in this folder: the pre-request script before the request's own, the tests after its own. Parent folders' scripts run first.</p>
            <ScriptEditor value={scripts} onChange={setScripts} />
          </>}
        </div>
      </div>
      <footer className="collection-settings-footer">
        {error ? <span className="collection-settings-error" role="alert">{error}</span> : <span />}
        <div>
          <button className="outline-button" onClick={() => void close()}>Cancel</button>
          <button className="primary-button" disabled={saving || !dirty} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </footer>
    </div>
  </div>
}
