import { useEffect, useState } from 'react'
import { ChevronDown, Globe } from 'lucide-react'
import { api } from '../../api'
import type { CollectionVariable } from '../../types/api'
import { useVariableRows, VariablesTable } from './VariablesTable'

/** Globals: the lowest {{...}} scope, available to every request whatever environment is active. */
export function GlobalsCard() {
  const [saved, setSaved] = useState<CollectionVariable[] | null>(null)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)
  const vars = useVariableRows([])
  const { reset } = vars

  useEffect(() => {
    api.globals.get()
      .then(res => { setSaved(res.variables); reset(res.variables) })
      .catch(e => setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Could not load globals.' }))
  }, [reset])

  const dirty = saved !== null && vars.isDirty(saved)
  const count = (saved || []).length

  const save = async () => {
    if (vars.problem) { setMessage({ kind: 'error', text: vars.problem }); return }
    setSaving(true); setMessage(null)
    try {
      const res = await api.globals.replace(vars.payload())
      setSaved(res.variables); reset(res.variables)
      setMessage({ kind: 'ok', text: 'Saved.' })
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Could not save globals.' })
    } finally {
      setSaving(false)
    }
  }

  return <section className={`globals-card ${open ? 'open' : ''}`}>
    <button type="button" className="globals-head" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <span className="globals-icon"><Globe size={16} /></span>
      <span className="globals-title">
        <strong>Globals</strong>
        <small>{saved === null ? 'Loading…' : count ? `${count} variable${count === 1 ? '' : 's'} · available in every request` : 'Values every request can use, whatever environment is active'}</small>
      </span>
      {dirty && <span className="globals-unsaved">Unsaved</span>}
      <ChevronDown size={16} className="globals-chevron" />
    </button>
    {open && <div className="globals-body">
      <p className="collection-settings-intro">Use them as <code>{'{{name}}'}</code> anywhere. When the same name exists in a collection or the active environment, that value wins (globals → collection → environment). Scripts can change them with <code>pm.globals.set()</code>.</p>
      <VariablesTable state={vars} onEdit={() => setMessage(null)} placeholder="Add a global" />
      <div className="globals-actions">
        {message ? <span className={message.kind === 'error' ? 'collection-settings-error' : 'globals-ok'} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</span> : <span />}
        <div>
          <button className="outline-button" disabled={!dirty || saving} onClick={() => { reset(saved); setMessage(null) }}>Discard</button>
          <button className="primary-button" disabled={!dirty || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save globals'}</button>
        </div>
      </div>
    </div>}
  </section>
}
