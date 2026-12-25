import { useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { api } from '../../api'
import { AuthorizationEditor, defaultEditorValue, ScriptEditor, type RequestAuthorization, type RequestEditorValue } from '../../RequestEditor'
import type { CollectionSummary, RequestItem } from '../../types/api'
import { confirmDialog } from './ConfirmDialog'
import { useVariableRows, VariablesTable } from './VariablesTable'

export type CollectionSettingsTab = 'variables' | 'auth' | 'scripts'

/** Variables, auth and scripts shared by every request in a collection (Postman's collection settings). */
export function CollectionSettingsModal({ collection, requests, initialTab = 'variables', onClose, onSaved }: {
  collection: CollectionSummary
  requests: RequestItem[]
  initialTab?: CollectionSettingsTab
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const [tab, setTab] = useState<CollectionSettingsTab>(initialTab)
  const startAuth = useMemo<RequestAuthorization>(() => collection.auth ? { ...collection.auth } : { type: 'none' }, [collection])
  const vars = useVariableRows(collection.variables)
  const [auth, setAuth] = useState<RequestAuthorization>(startAuth)
  const [scripts, setScripts] = useState<RequestEditorValue>(() => ({ ...defaultEditorValue(), pre_request_script: collection.pre_request_script || '', test_script: collection.test_script || '' }))
  const hasScripts = !!(scripts.pre_request_script.trim() || scripts.test_script.trim())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const filled = vars.filled
  const dirty = vars.isDirty(collection.variables) || JSON.stringify(auth) !== JSON.stringify(startAuth)
    || scripts.pre_request_script !== (collection.pre_request_script || '')
    || scripts.test_script !== (collection.test_script || '')
  const inRequests = requests.filter(r => r.collection_id === collection.id)
  const inheriting = inRequests.filter(r => !r.authorization || r.authorization.type === 'inherit').length

  const close = async () => {
    if (dirty && !(await confirmDialog({ title: 'Discard changes?', message: `Your changes to "${collection.name}" are not saved.`, confirmLabel: 'Discard', danger: true }))) return
    onClose()
  }

  const save = async () => {
    if (vars.problem) { setTab('variables'); setError(vars.problem); return }
    setSaving(true); setError('')
    try {
      await api.collections.update(collection.id, {
        variables: vars.payload(),
        auth: auth.type === 'none' ? null : auth,
        pre_request_script: scripts.pre_request_script,
        test_script: scripts.test_script,
      })
      await onSaved()
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the collection.')
    } finally {
      setSaving(false)
    }
  }

  return <div className="modal-backdrop code-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) void close() }}>
    <div className="code-modal collection-settings" role="dialog" aria-modal="true" aria-label={`${collection.name} settings`}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); void close() } }}>
      <header>
        <div><strong>{collection.name}</strong><span>Shared by the {inRequests.length} request{inRequests.length === 1 ? '' : 's'} in this collection</span></div>
        <button className="icon-button" aria-label="Close" onClick={() => void close()}><X size={16} /></button>
      </header>
      <div className="code-modal-body">
        <nav>
          <button className={tab === 'variables' ? 'active' : ''} onClick={() => setTab('variables')}>Variables{filled.length ? <small>{filled.length}</small> : null}</button>
          <button className={tab === 'auth' ? 'active' : ''} onClick={() => setTab('auth')}>Authorization{auth.type !== 'none' ? <small>on</small> : null}</button>
          <button className={tab === 'scripts' ? 'active' : ''} onClick={() => setTab('scripts')}>Scripts{hasScripts ? <small>on</small> : null}</button>
        </nav>
        <div className="collection-settings-pane">
          {tab === 'variables' ? <>
            <p className="collection-settings-intro">Use them as <code>{'{{name}}'}</code> in any request in this collection: URL, headers, params, body or auth. If the active environment has a value with the same name, the environment's value is used.</p>
            <VariablesTable state={vars} onEdit={() => setError('')} />
            <p className="collection-settings-note">Values are saved with the collection and included when you export it. Keep real secrets in an environment instead.</p>
          </> : tab === 'scripts' ? <>
            <p className="collection-settings-intro">Run for every request in this collection, before any folder's scripts and the request's own. A good place for a shared login: <code>pm.sendRequest</code> can fetch a token and <code>pm.environment.set</code> keep it.</p>
            <ScriptEditor value={scripts} onChange={value => { setError(''); setScripts(value) }} />
          </> : <>
            <p className="collection-settings-intro">Requests and folders whose auth is set to <b>Inherit auth from parent</b> use this (unless a folder they are in has its own). {inRequests.length ? <>Right now that is <b>{inheriting} of {inRequests.length}</b> request{inRequests.length === 1 ? '' : 's'}.</> : null}</p>
            <AuthorizationEditor value={auth} onChange={value => { setError(''); setAuth(value) }} allowInherit={false} collection={collection} />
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
