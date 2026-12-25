import { useState, useCallback, useMemo, useEffect, useRef } from 'react'
import { GlobalsCard } from './GlobalsCard'
import { Plus, Trash2, Edit2, Search, Check, MoreVertical, Filter, Eye, EyeOff, Lock, Upload, Download, ArrowRightLeft, Copy } from 'lucide-react'
import { confirmDialog } from './ConfirmDialog'
import type { EnvironmentSummary, EnvironmentDetail, EnvironmentVariable } from '../../types/api'
import { api } from '../../api'
import { useOptionalWorkspace } from '../../workspaces'

type EnvironmentPanelProps = {
  environments: EnvironmentSummary[]
  onRefresh: () => void
  /** Move or copy an environment to another workspace */
  onMove?: (item: { id: string; name: string }, mode: 'move' | 'copy') => void
}

const ENV_COLORS: Record<string, string> = {
  local: '#22c55e',
  development: '#3b82f6',
  staging: '#f59e0b',
  production: '#ef4444'
}

function getEnvColor(name: string) {
  const n = name.toLowerCase()
  if (n.includes('local')) return ENV_COLORS.local
  if (n.includes('dev')) return ENV_COLORS.development
  if (n.includes('stage') || n.includes('staging')) return ENV_COLORS.staging
  if (n.includes('prod')) return ENV_COLORS.production
  return '#94a3b8'
}

export function EnvironmentPanel({ environments, onRefresh, onMove }: EnvironmentPanelProps) {
  const team = useOptionalWorkspace()
  const canMove = !!onMove && (team?.workspaces.length || 0) > 1
  const [selectedId, setSelectedId] = useState<string | null>((environments.find(e => e.is_active) || environments[0])?.id || null)
  // Like Postman: always show one. When none is picked (the list loaded late, or the open one was deleted), open the active one, else the first.
  useEffect(() => {
    if (selectedId && environments.some(e => e.id === selectedId)) return
    const next = (environments.find(e => e.is_active) || environments[0])?.id || null
    if (next !== selectedId) setSelectedId(next)
  }, [environments, selectedId])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [createName, setCreateName] = useState('')
  // starter variables for a new environment: names filled in, values left to you
  const STARTER_VARS = () => [{ key: 'base_url', value: '', secret: false }, { key: 'token', value: '', secret: true }]
  const [createVars, setCreateVars] = useState<{ key: string; value: string; secret: boolean }[]>(STARTER_VARS)
  const startCreating = () => { setIsCreating(true); setIsRenaming(false); setCreateName(''); setCreateVars(STARTER_VARS()); setError('') }
  const [isRenaming, setIsRenaming] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [importNote, setImportNote] = useState('')

  // Postman environment files (.postman_environment.json): bring one in, or download the open one
  const importFile = async (file: File | undefined) => {
    if (!file) return
    setError(''); setImportNote('')
    try {
      const made = await api.imports.environment(await file.text())
      await onRefresh()
      setIsCreating(false)
      setSelectedId(made.environment_id)
      setImportNote(`Imported "${file.name}". ${(made.notes || []).join(' ')}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not import that file.')
    } finally {
      if (fileInput.current) fileInput.current.value = ''
    }
  }
  const exportEnv = async () => {
    if (!selectedEnv) return
    const hasSecrets = Object.values(selectedDetail?.variables || {}).some(v => (v as EnvironmentVariable)?.secret)
    const withSecrets = hasSecrets && await confirmDialog({
      title: 'Include secret values?',
      message: 'This environment has secret variables. Leave them out and the file has their names with empty values, which is safer to share.',
      confirmLabel: 'Include secrets', cancelLabel: 'Leave them out',
    })
    try {
      const res = await api.exports.environment(selectedEnv.id, withSecrets)
      const url = URL.createObjectURL(new Blob([res.content], { type: 'application/json' }))
      const a = document.createElement('a')
      a.href = url; a.download = res.filename
      document.body.appendChild(a); a.click(); a.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not export the environment.')
    }
  }
  const [renameValue, setRenameValue] = useState('')
  const [activeTab, setActiveTab] = useState<'overview' | 'variables'>('overview')

  const selectedEnv = environments.find(e => e.id === selectedId)
  
  const [selectedDetail, setSelectedDetail] = useState<EnvironmentDetail | null>(null)
  const [variablesDraft, setVariablesDraft] = useState<Array<{ key: string } & EnvironmentVariable>>([])
  const [revealedSecrets, setRevealedSecrets] = useState<Set<number>>(new Set())
  const [isSavingVariables, setIsSavingVariables] = useState(false)
  const [varsError, setVarsError] = useState('')

  useEffect(() => {
    if (!selectedId) {
      setSelectedDetail(null)
      setVariablesDraft([])
      setRevealedSecrets(new Set())
      return
    }
    
    let active = true
    api.environments.get(selectedId).then((detail: EnvironmentDetail) => {
      if (active) {
        setSelectedDetail(detail)
        const draft = Object.entries(detail.variables || {}).map(([key, val]) => ({
          key,
          value: val.value || '',
          enabled: val.enabled ?? true,
          secret: val.secret || false,
          description: val.description || ''
        }))
        setVariablesDraft(draft)
        setRevealedSecrets(new Set())
      }
    }).catch(err => {
      if (active) setVarsError(err.message || 'Failed to load environment variables')
    })

    return () => { active = false }
  }, [selectedId, environments]) // Also re-fetch if environments changes (like after a refresh/update)

  const hasUnsavedChanges = useMemo(() => {
    if (!selectedDetail) return false
    
    const draftKeys = variablesDraft.map(v => v.key.trim()).filter(Boolean)
    const detailKeys = Object.keys(selectedDetail.variables || {})
    
    if (draftKeys.length !== detailKeys.length) return true
    
    for (const v of variablesDraft) {
      const key = v.key.trim()
      if (!key) continue
      const existing = selectedDetail.variables[key]
      if (!existing) return true
      if (v.value !== existing.value || v.enabled !== existing.enabled || v.secret !== existing.secret || v.description !== existing.description) {
        return true
      }
    }
    return false
  }, [variablesDraft, selectedDetail])

  const handleSaveVariables = async () => {
    if (!selectedId) return
    setIsSavingVariables(true)
    setVarsError('')
    
    const variables: Record<string, EnvironmentVariable> = {}
    for (const v of variablesDraft) {
      const k = v.key.trim()
      if (k) {
        if (variables[k]) {
          setVarsError(`Duplicate variable name found: "${k}". Variable names must be unique.`)
          setIsSavingVariables(false)
          return
        }
        variables[k] = {
          value: v.value,
          enabled: v.enabled,
          secret: v.secret,
          description: v.description
        }
      }
    }
    
    try {
      await api.environments.update(selectedId, { variables })
      await onRefresh()
      // Note: onRefresh will update environments array which triggers the useEffect to reload detail and reset draft
    } catch (e: any) {
      setVarsError(e.message || 'Failed to save variables')
    } finally {
      setIsSavingVariables(false)
    }
  }

  const updateDraft = (index: number, updates: Partial<{ key: string } & EnvironmentVariable>) => {
    setVariablesDraft(prev => {
      const copy = [...prev]
      copy[index] = { ...copy[index], ...updates }
      return copy
    })
  }

  const removeDraft = (index: number) => {
    setVariablesDraft(prev => prev.filter((_, i) => i !== index))
  }

  const toggleReveal = (index: number) => {
    setRevealedSecrets(prev => {
      const copy = new Set(prev)
      if (copy.has(index)) copy.delete(index)
      else copy.add(index)
      return copy
    })
  }

  const filtered = useMemo(() => {
    if (!search) return environments
    const lower = search.toLowerCase()
    return environments.filter(e => e.name.toLowerCase().includes(lower))
  }, [environments, search])

  const handleCreate = async () => {
    if (!createName.trim()) return
    setLoading(true)
    setError('')
    try {
      const variables: Record<string, { value: string; enabled: boolean; secret: boolean }> = {}
      for (const v of createVars) if (v.key.trim()) variables[v.key.trim()] = { value: v.value, enabled: true, secret: v.secret }
      const created = await api.environments.create({ name: createName.trim(), variables }) as EnvironmentSummary
      await onRefresh()
      setSelectedId(created.id)
      setIsCreating(false)
      setCreateName('')
    } catch (e: any) {
      setError(e.message || 'Failed to create environment')
    } finally {
      setLoading(false)
    }
  }

  const handleRename = async () => {
    if (!selectedId || !renameValue.trim() || !selectedEnv) return
    setLoading(true)
    setError('')
    try {
      await api.environments.update(selectedId, { name: renameValue.trim() })
      await onRefresh()
      setIsRenaming(false)
    } catch (e: any) {
      setError(e.message || 'Failed to rename environment')
    } finally {
      setLoading(false)
    }
  }

  const handleDelete = async () => {
    if (!selectedId || !selectedEnv) return
    if (!(await confirmDialog({ title: `Delete environment "${selectedEnv.name}"?`, message: 'Its variables are deleted too. Requests that use them will no longer resolve. This cannot be undone.', confirmLabel: 'Delete environment' }))) return
    
    setLoading(true)
    setError('')
    try {
      if (selectedEnv.is_active) {
        await api.environments.deactivate()
      }
      await api.environments.remove(selectedId)
      await onRefresh()
      setSelectedId(null)
    } catch (e: any) {
      setError(e.message || 'Failed to delete environment')
    } finally {
      setLoading(false)
    }
  }

  const handleActivate = async (id: string) => {
    setLoading(true)
    setError('')
    try {
      await api.environments.activate(id)
      await onRefresh()
    } catch (e: any) {
      setError(e.message || 'Failed to activate environment')
    } finally {
      setLoading(false)
    }
  }

  const formatDate = (dateString?: string) => {
    if (!dateString) return 'Never'
    const d = new Date(dateString)
    return d.toLocaleString()
  }

  return (
    <div className="env-panel" style={{ flex: 1, padding: '32px 48px', overflowY: 'auto', background: 'var(--bg)', color: 'var(--text)' }}>
      <div style={{ maxWidth: '1200px', margin: '0 auto' }}>
        
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '24px' }}>
          <div>
            <h1 style={{ fontSize: '22px', fontWeight: 700, margin: '0 0 8px 0' }}>Environments</h1>
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: '13px' }}>Manage your environments and their variables</p>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
          <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={e => void importFile(e.target.files?.[0])} />
          <button
            onClick={() => fileInput.current?.click()}
            title="Import a Postman environment file (.postman_environment.json)"
            style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 14px', background: 'var(--surface)', color: 'var(--bright)', border: '1px solid var(--border)', borderRadius: '6px', fontSize: '13px', fontWeight: 500, cursor: 'pointer' }}
          >
            <Upload size={15} /> Import
          </button>
          <button 
            className="primary-button" 
            onClick={startCreating}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 14px', background: 'var(--accent-solid)', color: '#fff', border: 0, borderRadius: '6px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}
          >
            <Plus size={16} /> New environment
          </button>
          </div>
        </div>
        {importNote && <div role="status" style={{ margin: '-12px 0 16px', fontSize: '12px', color: 'var(--muted)' }}>{importNote}</div>}
        {error && environments.length === 0 && !isCreating && <div role="alert" style={{ margin: '-12px 0 16px', fontSize: '12px', color: '#e05a5a' }}>{error}</div>}

        <GlobalsCard />

        {/* Card or Empty State */}
        {environments.length === 0 && !isCreating ? (
          <div className="empty-split env-empty">
            <div className="es-text">
              <strong>No environments yet</strong>
              <p>An environment is a named set of variables. Write <code>{'{{base_url}}'}</code> in a request, then switch between Local, Staging and Production from the top bar without editing the request.</p>
              <ul>
                <li><span>Secrets</span>tokens and passwords can be masked on screen</li>
                <li><span>Order</span>an environment's value wins over a global with the same name</li>
              </ul>
              <p className="es-hint">Use <b>New environment</b> above to make the first one, or <b>Import</b> a Postman environment file.</p>
            </div>
            <div className="es-ghost" aria-hidden="true">
              <div className="es-ghost-head"><strong>Staging</strong><span>3 variables</span><span className="es-sample">Sample</span></div>
              <div className="es-var"><span>base_url</span><span>https://staging.api.example.com</span></div>
              <div className="es-var"><span>token</span><span>••••••••••••</span></div>
              <div className="es-var"><span>user_id</span><span>42</span></div>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', border: '1px solid var(--border)', borderRadius: '8px', background: 'var(--surface)', height: '600px', overflow: 'hidden' }}>
          
          {/* Left Pane - List */}
          <div style={{ width: '300px', minWidth: '300px', borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '16px', display: 'flex', gap: '8px', borderBottom: '1px solid var(--border)' }}>
              <div style={{ position: 'relative', flex: 1 }}>
                <Search size={14} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--muted)' }} />
                <input 
                  type="text" 
                  placeholder="Search environments..." 
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px 8px 32px', border: '1px solid var(--border)', borderRadius: '4px', fontSize: '12px' }}
                />
              </div>
              <button style={{ width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--border)', borderRadius: '4px', background: 'var(--surface)', cursor: 'pointer', color: 'var(--muted)' }}>
                <Filter size={14} />
              </button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto' }}>
              {isCreating && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '14px 16px', borderBottom: '1px solid var(--border)', background: 'var(--surface-2)', boxShadow: 'inset 3px 0 0 var(--accent-solid)' }}>
                  <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: getEnvColor(createName || 'new') }} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--bright)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{createName.trim() || 'New environment'}</div>
                    <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Not saved yet</div>
                  </div>
                </div>
              )}

              {filtered.map(env => {
                const color = getEnvColor(env.name)
                return (
                  <div 
                    key={env.id} 
                    onClick={() => { setSelectedId(env.id); setIsCreating(false); setIsRenaming(false); }}
                    style={{ 
                      padding: '16px', 
                      cursor: 'pointer',
                      background: selectedId === env.id ? 'var(--surface-2)' : 'var(--surface)',
                      borderBottom: '1px solid var(--border)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      position: 'relative',
                    }}
                  >
                    {selectedId === env.id && <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '3px', background: 'var(--accent-solid)' }} />}
                    
                    <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: color }} />
                    
                    <div style={{ flex: 1, overflow: 'hidden' }}>
                      <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--bright)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginBottom: '4px' }}>
                        {env.name}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--muted)' }}>
                        {/* We don't have count directly on summary, this requires counting keys from variables if added to summary backend, else we just say "variables" */}
                        Variables
                      </div>
                    </div>

                    {env.is_active && (
                      <div style={{ background: 'color-mix(in srgb, var(--accent) 16%, transparent)', color: 'var(--accent)', padding: '2px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 600 }}>
                        Active
                      </div>
                    )}

                    <button style={{ background: 'transparent', border: 0, color: 'var(--muted)', cursor: 'pointer' }}>
                      <MoreVertical size={16} />
                    </button>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Right Pane - Details */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
            {error && (
              <div style={{ margin: '16px', padding: '12px', background: 'color-mix(in srgb, #dc2626 13%, transparent)', color: '#e05a5a', fontSize: '12px', borderRadius: '4px', border: '1px solid rgba(179,58,58,0.2)' }}>
                <strong>Error:</strong> {error}
              </div>
            )}
            
            {isCreating ? (
              <div style={{ padding: '32px', flex: 1, overflowY: 'auto' }}>
                <h2 style={{ fontSize: '20px', fontWeight: 700, margin: '0 0 6px 0', color: 'var(--bright)' }}>New environment</h2>
                <p style={{ margin: '0 0 24px 0', color: 'var(--muted)', fontSize: '13px' }}>Give it a name and the values your requests need. You can change everything later.</p>

                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: 'var(--bright)', marginBottom: '6px' }} htmlFor="new-env-name">Name</label>
                <input
                  id="new-env-name"
                  autoFocus
                  type="text"
                  value={createName}
                  maxLength={100}
                  onChange={e => setCreateName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') void handleCreate(); if (e.key === 'Escape') setIsCreating(false) }}
                  placeholder="e.g. Staging"
                  style={{ width: '100%', maxWidth: '420px', border: '1px solid var(--border)', borderRadius: '6px', padding: '8px 10px', fontSize: '13px', background: 'var(--bg)', color: 'var(--text)', boxSizing: 'border-box' }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', margin: '8px 0 28px 0', fontSize: '12px', color: 'var(--muted)' }}>
                  <span>Quick pick:</span>
                  {['Local', 'Staging', 'Production'].filter(n => !environments.some(e => e.name.toLowerCase() === n.toLowerCase())).map(n => (
                    <button key={n} type="button" onClick={() => setCreateName(n)}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 10px', fontSize: '12px', borderRadius: '999px', cursor: 'pointer', border: '1px solid ' + (createName === n ? 'var(--accent-solid)' : 'var(--border)'), background: createName === n ? 'var(--surface-2)' : 'transparent', color: 'var(--text)' }}>
                      <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: getEnvColor(n) }} />{n}
                    </button>
                  ))}
                </div>

                <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--bright)', margin: '0 0 4px 0' }}>Variables</h3>
                <p style={{ margin: '0 0 12px 0', color: 'var(--muted)', fontSize: '12px' }}>Use them as <code>{'{{base_url}}'}</code> in any request. Rows without a name are skipped; a value can be filled in later.</p>
                <div style={{ border: '1px solid var(--border)', borderRadius: '6px', overflow: 'hidden' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
                    <thead style={{ background: 'var(--surface-2)', color: 'var(--muted)', fontWeight: 600 }}>
                      <tr>
                        <th style={{ padding: '8px 12px', width: '180px' }}>Variable</th>
                        <th style={{ padding: '8px 12px' }}>Value</th>
                        <th style={{ padding: '8px 12px', width: '80px' }}>Secret</th>
                        <th style={{ padding: '8px 12px', width: '40px' }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {createVars.map((v, i) => (
                        <tr key={i}>
                          <td style={{ padding: '6px 12px', borderTop: '1px solid var(--border)' }}><input aria-label="Variable name" value={v.key} placeholder="name" spellCheck={false} onChange={e => setCreateVars(rows => rows.map((r, j) => j === i ? { ...r, key: e.target.value.replace(/[^A-Za-z0-9_.-]/g, '') } : r))} style={{ width: '100%', border: 0, background: 'transparent', fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, monospace)', fontSize: '12px', outline: 'none', color: 'var(--bright)', padding: '4px 0' }} /></td>
                          <td style={{ padding: '6px 12px', borderTop: '1px solid var(--border)' }}><input aria-label={`Value of ${v.key || 'variable'}`} type={v.secret ? 'password' : 'text'} value={v.value} placeholder={v.key === 'base_url' ? 'https://api.example.com' : v.key === 'token' ? 'paste a token' : 'value'} spellCheck={false} autoComplete="off" onChange={e => setCreateVars(rows => rows.map((r, j) => j === i ? { ...r, value: e.target.value } : r))} style={{ width: '100%', border: 0, background: 'transparent', fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, monospace)', fontSize: '12px', outline: 'none', color: 'var(--bright)', padding: '4px 0' }} /></td>
                          <td style={{ padding: '6px 12px', borderTop: '1px solid var(--border)' }}><input type="checkbox" aria-label="Mask this value" checked={v.secret} onChange={e => setCreateVars(rows => rows.map((r, j) => j === i ? { ...r, secret: e.target.checked } : r))} /></td>
                          <td style={{ padding: '6px 12px', borderTop: '1px solid var(--border)' }}><button type="button" aria-label="Remove row" onClick={() => setCreateVars(rows => rows.filter((_, j) => j !== i))} style={{ border: 0, background: 'transparent', color: 'var(--muted)', cursor: 'pointer', display: 'flex' }}><Trash2 size={13} /></button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <button type="button" onClick={() => setCreateVars(rows => [...rows, { key: '', value: '', secret: false }])}
                  style={{ marginTop: '12px', padding: '8px 12px', fontSize: '12px', fontWeight: 600, color: 'var(--accent)', background: 'transparent', border: '1px dashed #cdd9cf', borderRadius: '4px', cursor: 'pointer', width: '100%' }}>
                  + Add variable
                </button>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '24px', paddingTop: '16px', borderTop: '1px solid var(--border)' }}>
                  <button type="button" className="outline-button" onClick={() => setIsCreating(false)} style={{ padding: '7px 14px', fontSize: '13px' }}>Cancel</button>
                  <button type="button" className="primary-button" onClick={() => void handleCreate()} disabled={loading || !createName.trim()}
                    style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '7px 14px', background: 'var(--accent-solid)', color: '#fff', border: 0, borderRadius: '6px', fontSize: '13px', fontWeight: 600, cursor: createName.trim() ? 'pointer' : 'not-allowed', opacity: createName.trim() ? 1 : 0.6 }}>
                    <Check size={14} /> {loading ? 'Creating…' : 'Create environment'}
                  </button>
                </div>
              </div>
            ) : selectedEnv ? (
              <div style={{ padding: '32px', flex: 1, overflowY: 'auto' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '16px' }}>
                  
                  {isRenaming ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <input
                        autoFocus
                        type="text"
                        value={renameValue}
                        onChange={e => setRenameValue(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') handleRename()
                          if (e.key === 'Escape') setIsRenaming(false)
                        }}
                        style={{ fontSize: '20px', fontWeight: 700, padding: '4px 8px', border: '1px solid var(--border)', borderRadius: '4px', width: '250px' }}
                      />
                      <button style={{ padding: '6px 12px', background: 'var(--accent-solid)', color: '#fff', border: 0, borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }} onClick={handleRename} disabled={loading || !renameValue.trim()}>Save</button>
                      <button style={{ padding: '6px 12px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }} onClick={() => setIsRenaming(false)}>Cancel</button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <div style={{ width: '12px', height: '12px', borderRadius: '50%', background: getEnvColor(selectedEnv.name) }} />
                      <h2 style={{ fontSize: '20px', fontWeight: 700, margin: 0, color: 'var(--bright)' }}>{selectedEnv.name}</h2>
                    </div>
                  )}
                  
                  {!isRenaming && (
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button 
                        style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontWeight: 500, color: 'var(--bright)' }}
                        onClick={() => { setRenameValue(selectedEnv.name); setIsRenaming(true); }}
                      >
                        <Edit2 size={14} /> Rename
                      </button>
                      <button
                        style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontWeight: 500, color: 'var(--bright)' }}
                        onClick={() => void exportEnv()}
                        title="Download as a Postman environment file"
                      >
                        <Download size={14} /> Export
                      </button>
                      {canMove && team?.canEdit && <button style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontWeight: 500, color: 'var(--bright)' }} onClick={() => onMove!({ id: selectedEnv.id, name: selectedEnv.name }, 'move')} title="Move it to another workspace">
                        <ArrowRightLeft size={14} /> Move to…
                      </button>}
                      {canMove && <button style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontWeight: 500, color: 'var(--bright)' }} onClick={() => onMove!({ id: selectedEnv.id, name: selectedEnv.name }, 'copy')} title="Copy it to another workspace">
                        <Copy size={14} /> Copy to…
                      </button>}
                      <button 
                        style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', background: 'var(--surface)', border: '1px solid color-mix(in srgb, #dc2626 35%, var(--border))', color: '#dc2626', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontWeight: 500 }}
                        onClick={handleDelete}
                        disabled={loading}
                      >
                        <Trash2 size={14} /> Delete
                      </button>
                    </div>
                  )}
                </div>

                <div style={{ color: 'var(--muted)', fontSize: '12px', marginBottom: '32px' }}>
                  {selectedDetail ? Object.keys(selectedDetail.variables || {}).length : 0} variables • Updated {formatDate(selectedEnv.updated_at)}
                </div>

                <div style={{ display: 'flex', gap: '24px', borderBottom: '1px solid var(--border)', marginBottom: '24px' }}>
                  <button 
                    onClick={() => setActiveTab('overview')}
                    style={{ background: 'transparent', border: 0, padding: '0 0 12px 0', fontSize: '13px', fontWeight: 600, color: activeTab === 'overview' ? 'var(--bright)' : 'var(--muted)', borderBottom: activeTab === 'overview' ? '2px solid #347043' : '2px solid transparent', cursor: 'pointer', marginBottom: '-1px' }}
                  >
                    Overview
                  </button>
                  <button 
                    onClick={() => setActiveTab('variables')}
                    style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'transparent', border: 0, padding: '0 0 12px 0', fontSize: '13px', fontWeight: activeTab === 'variables' ? 600 : 500, color: activeTab === 'variables' ? 'var(--bright)' : 'var(--muted)', borderBottom: activeTab === 'variables' ? '2px solid #347043' : '2px solid transparent', cursor: 'pointer', marginBottom: '-1px' }}
                  >
                    Variables <span style={{ background: 'var(--surface-2)', color: 'var(--muted)', padding: '2px 6px', borderRadius: '12px', fontSize: '11px', fontWeight: 500 }}>{selectedDetail ? Object.keys(selectedDetail.variables || {}).length : 0}</span>
                  </button>
                </div>

                {activeTab === 'overview' ? (
                  <div>
                    <div style={{ marginBottom: '24px' }}>
                      <div style={{ fontSize: '13px', color: 'var(--muted)', marginBottom: '4px' }}>Description</div>
                      <div style={{ fontSize: '13px', color: 'var(--muted)', fontStyle: 'italic' }}>
                        {selectedEnv.description || 'No description'}
                      </div>
                    </div>
                    
                    <div>
                      <div style={{ fontSize: '13px', color: 'var(--muted)', marginBottom: '4px' }}>Last updated</div>
                      <div style={{ fontSize: '13px', color: 'var(--muted)' }}>
                        {formatDate(selectedEnv.updated_at)}
                      </div>
                    </div>
                    
                    {!selectedEnv.is_active && (
                      <div style={{ marginTop: '32px' }}>
                        <button 
                          className="primary-button" 
                          onClick={() => handleActivate(selectedEnv.id)} 
                          disabled={loading}
                          style={{ padding: '8px 16px', background: 'var(--accent-solid)', color: '#fff', border: 0, borderRadius: '4px', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
                        >
                          <Check size={14} /> Set as active environment
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
                      <div>
                        <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--bright)', margin: '0 0 4px 0' }}>Variables</h3>
                        <p style={{ margin: 0, color: 'var(--muted)', fontSize: '12px' }}>Manage values used by requests in this environment.</p>
                      </div>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        {hasUnsavedChanges && (
                          <button 
                            className="primary-button" 
                            onClick={handleSaveVariables} 
                            disabled={isSavingVariables}
                            style={{ padding: '6px 12px', background: 'var(--accent-solid)', color: '#fff', border: 0, borderRadius: '4px', cursor: 'pointer', fontSize: '12px', fontWeight: 600 }}
                          >
                            {isSavingVariables ? 'Saving...' : 'Save variables'}
                          </button>
                        )}
                      </div>
                    </div>

                    {varsError && (
                      <div style={{ margin: '0 0 16px 0', padding: '12px', background: 'color-mix(in srgb, #dc2626 13%, transparent)', color: '#e05a5a', fontSize: '12px', borderRadius: '4px', border: '1px solid rgba(179,58,58,0.2)' }}>
                        <strong>Error:</strong> {varsError}
                      </div>
                    )}

                    <div style={{ border: '1px solid var(--border)', borderRadius: '6px', overflow: 'hidden' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
                        <thead style={{ background: 'var(--surface-2)', color: 'var(--muted)', fontWeight: 600 }}>
                          <tr>
                            <th style={{ padding: '8px 12px', width: '32px', textAlign: 'center' }}></th>
                            <th style={{ padding: '8px 12px', width: '180px' }}>Variable</th>
                            <th style={{ padding: '8px 12px' }}>Value</th>
                            <th style={{ padding: '8px 12px' }}>Description</th>
                            <th style={{ padding: '8px 12px', width: '40px', textAlign: 'center' }}>Secret</th>
                            <th style={{ padding: '8px 12px', width: '40px', textAlign: 'center' }}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {variablesDraft.map((v, i) => (
                            <tr key={i} style={{ borderTop: '1px solid var(--border)', background: v.enabled ? 'var(--surface)' : 'var(--surface-2)', opacity: v.enabled ? 1 : 0.6 }}>
                              <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                                <input 
                                  type="checkbox" 
                                  checked={v.enabled} 
                                  onChange={e => updateDraft(i, { enabled: e.target.checked })} 
                                  style={{ margin: 0, cursor: 'pointer' }}
                                />
                              </td>
                              <td style={{ padding: '8px 12px' }}>
                                <input 
                                  type="text" 
                                  placeholder="key_name"
                                  value={v.key} 
                                  onChange={e => updateDraft(i, { key: e.target.value })} 
                                  style={{ width: '100%', border: '0', background: 'transparent', fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, monospace)', fontSize: '12px', outline: 'none', color: 'var(--bright)' }}
                                />
                              </td>
                              <td style={{ padding: '8px 12px' }}>
                                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                                  <input 
                                    type={v.secret && !revealedSecrets.has(i) ? "password" : "text"} 
                                    placeholder="Value"
                                    value={v.value} 
                                    onChange={e => updateDraft(i, { value: e.target.value })} 
                                    style={{ width: '100%', border: '0', background: 'transparent', fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, monospace)', fontSize: '12px', outline: 'none', color: 'var(--bright)', paddingRight: v.secret ? '24px' : '0' }}
                                  />
                                  {v.secret && (
                                    <button 
                                      onClick={() => toggleReveal(i)} 
                                      style={{ position: 'absolute', right: 0, background: 'transparent', border: 0, color: 'var(--muted)', cursor: 'pointer', padding: 0 }}
                                    >
                                      {revealedSecrets.has(i) ? <EyeOff size={14} /> : <Eye size={14} />}
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td style={{ padding: '8px 12px' }}>
                                <input 
                                  type="text" 
                                  placeholder="Description..."
                                  value={v.description || ''} 
                                  onChange={e => updateDraft(i, { description: e.target.value })} 
                                  style={{ width: '100%', border: '0', background: 'transparent', fontSize: '12px', outline: 'none', color: 'var(--muted)' }}
                                />
                              </td>
                              <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                                <button 
                                  onClick={() => updateDraft(i, { secret: !v.secret })} 
                                  style={{ background: 'transparent', border: 0, color: v.secret ? 'var(--accent)' : 'var(--border)', cursor: 'pointer' }}
                                  title="Toggle secret"
                                >
                                  <Lock size={14} />
                                </button>
                              </td>
                              <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                                <button 
                                  onClick={() => removeDraft(i)} 
                                  style={{ background: 'transparent', border: 0, color: '#b33a3a', cursor: 'pointer' }}
                                  title="Delete variable"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </td>
                            </tr>
                          ))}
                          {variablesDraft.length === 0 && (
                            <tr>
                              <td colSpan={6} style={{ padding: '48px', textAlign: 'center', color: 'var(--muted)' }}>
                                No variables yet.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    
                    <button 
                      onClick={() => setVariablesDraft(prev => [...prev, { key: '', value: '', enabled: true, secret: false, description: '' }])}
                      style={{ marginTop: '12px', padding: '8px 12px', fontSize: '12px', fontWeight: 600, color: 'var(--accent)', background: 'transparent', border: '1px dashed #cdd9cf', borderRadius: '4px', cursor: 'pointer', width: '100%' }}
                    >
                      + Add variable
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)', fontSize: '13px', padding: '48px', textAlign: 'center' }}>
                <div style={{ width: '40px', height: '40px', borderRadius: '50%', background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '16px', color: 'var(--muted)' }}>
                  <Check size={20} />
                </div>
                <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--bright)', margin: '0 0 8px 0' }}>Select an environment</h3>
                <p style={{ margin: 0, color: 'var(--muted)', maxWidth: '280px', lineHeight: '1.5' }}>Choose an environment from the list to view its details and variables.</p>
              </div>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  )
}
