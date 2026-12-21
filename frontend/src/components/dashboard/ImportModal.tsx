import React, { useState, useRef } from 'react'
import { FileUp, FileJson, X, Link2 } from 'lucide-react'
import { api } from '../../api'
import type { CollectionSummary, PostmanPreviewResponse, OpenAPIPreviewResponse, ImportSummary } from '../../types/api'

type ImportModalProps = {
  isOpen: boolean
  onClose: () => void
  onSuccess: (summary: ImportSummary) => void
  collections: CollectionSummary[]
}

type Kind = 'postman' | 'openapi'
type Loaded =
  | { kind: 'postman'; content: string; preview: PostmanPreviewResponse; sourceUrl?: string }
  | { kind: 'openapi'; content: string; preview: OpenAPIPreviewResponse; sourceUrl?: string }

/** Postman collection or OpenAPI/Swagger, from the text itself. YAML is always OpenAPI. */
function detectKind(text: string): Kind | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return /^(openapi|swagger)\s*:/m.test(trimmed) ? 'openapi' : null
  try {
    const doc = JSON.parse(trimmed)
    if (doc && (doc.openapi || doc.swagger)) return 'openapi'
    if (doc?.info && (String(doc.info.schema || '').includes('postman') || doc.info._postman_id || Array.isArray(doc.item))) return 'postman'
  } catch { /* not JSON */ }
  return null
}

const AUTH_LABEL: Record<string, string> = { bearer: 'Bearer token in {{token}}', basic: 'Basic auth in {{username}} / {{password}}', api_key: 'API key in {{apiKey}}' }

export function ImportModal({ isOpen, onClose, onSuccess, collections }: ImportModalProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [link, setLink] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [destType, setDestType] = useState<'new' | 'existing'>('new')
  const [selectedCollectionId, setSelectedCollectionId] = useState<string>('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  if (!isOpen) return null

  const handleReset = () => {
    setLoaded(null); setFileName(null); setLink(''); setError(null); setIsProcessing(false)
    setDestType('new'); setSelectedCollectionId('')
  }
  const handleClose = () => { handleReset(); onClose() }

  const load = async (text: string, sourceUrl?: string) => {
    const kind = detectKind(text)
    if (kind === 'postman') {
      setLoaded({ kind, content: text, preview: await api.imports.postmanPreview({ content: text }), sourceUrl })
    } else if (kind === 'openapi') {
      setLoaded({ kind, content: text, preview: await api.imports.openapiPreview({ content: text, url: sourceUrl }), sourceUrl })
    } else {
      throw new Error('This is not a Postman collection or an OpenAPI / Swagger document.')
    }
  }

  const run = async (work: () => Promise<void>) => {
    setError(null); setIsProcessing(true)
    try { await work() } catch (err: any) { setError(err.message || 'Could not read that.'); setLoaded(null) } finally { setIsProcessing(false) }
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setFileName(file.name)
    void run(async () => load(await file.text()))
  }

  const handleLink = () => {
    const value = link.trim()
    if (!value) return
    if (!/^https?:\/\//i.test(value)) { void run(async () => load(value)); return }  // pasted the document itself
    setFileName(value)
    void run(async () => {
      const res = await api.imports.openapiPreview({ url: value })
      if (res.kind === 'postman') await load(res.content as string, value)
      else setLoaded({ kind: 'openapi', content: res.content as string, preview: res, sourceUrl: value })
    })
  }

  const handleImport = async () => {
    if (!loaded) return
    await run(async () => {
      const payload: any = { content: loaded.content }
      if (destType === 'existing') {
        if (!selectedCollectionId) throw new Error('Please select a destination collection.')
        payload.collection_id = selectedCollectionId
      } else {
        payload.collection_name = loaded.preview.name || 'Imported Collection'
      }
      if (loaded.kind === 'openapi' && loaded.sourceUrl) payload.source_url = loaded.sourceUrl
      const res = loaded.kind === 'openapi' ? await api.imports.openapi(payload) : await api.imports.postman(payload)
      handleReset()
      onSuccess(res as ImportSummary)
    })
  }

  const preview = loaded?.preview
  const blocked = !loaded || isProcessing || (destType === 'existing' && !selectedCollectionId)
  const overLimit = loaded?.kind === 'openapi' && loaded.preview.requests_count > loaded.preview.limit

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }} onClick={handleClose}>
      <div role="dialog" aria-label="Import" style={{ background: 'var(--surface)', borderRadius: '8px', width: '500px', border: '1px solid var(--border)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', display: 'flex', flexDirection: 'column', maxHeight: '90vh' }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--border)' }}>
          <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--text)' }}>Import</h2>
          <button onClick={handleClose} aria-label="Close" style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--muted)', display: 'flex' }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: '20px', overflowY: 'auto' }}>
          {error && (
            <div role="alert" style={{ background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', padding: '10px 14px', borderRadius: '4px', fontSize: '13px', marginBottom: '16px', border: '1px solid rgba(239, 68, 68, 0.2)' }}>
              {error}
            </div>
          )}

          {!loaded ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div
                style={{ border: '2px dashed var(--border)', borderRadius: '6px', padding: '28px 20px', textAlign: 'center', cursor: isProcessing ? 'not-allowed' : 'pointer', background: 'var(--bg)' }}
                onClick={() => !isProcessing && fileInputRef.current?.click()}
              >
                <input type="file" ref={fileInputRef} onChange={handleFileChange} accept=".json,.yaml,.yml" style={{ display: 'none' }} />
                <FileUp size={28} color="var(--muted)" style={{ marginBottom: '10px' }} />
                <div style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text)', marginBottom: '4px' }}>{isProcessing ? 'Reading…' : 'Click to select a file'}</div>
                <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Postman collection, OpenAPI 3 or Swagger 2 (JSON or YAML)</div>
              </div>
              <div>
                <label htmlFor="import-link" style={{ display: 'block', fontSize: '12px', color: 'var(--muted)', marginBottom: '6px' }}>Or paste a link to a spec, or the document itself</label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <div style={{ position: 'relative', flex: 1 }}>
                    <Link2 size={14} color="var(--muted)" style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
                    <input id="import-link" value={link} onChange={e => setLink(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleLink() }} disabled={isProcessing}
                      placeholder="https://petstore3.swagger.io/api/v3/openapi.json"
                      style={{ width: '100%', boxSizing: 'border-box', padding: '8px 10px 8px 30px', borderRadius: '4px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '13px' }} />
                  </div>
                  <button onClick={handleLink} disabled={!link.trim() || isProcessing}
                    style={{ padding: '6px 14px', background: 'transparent', border: '1px solid var(--border)', borderRadius: '4px', color: 'var(--text)', fontSize: '13px', cursor: !link.trim() || isProcessing ? 'not-allowed' : 'pointer', opacity: !link.trim() || isProcessing ? 0.6 : 1 }}>
                    Load
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', padding: '12px', background: 'var(--bg)', borderRadius: '6px', border: '1px solid var(--border)' }}>
                <FileJson size={24} color="var(--accent)" style={{ flexShrink: 0, marginTop: '2px' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text)', marginBottom: '2px' }}>{preview!.name}</div>
                  <div style={{ fontSize: '12px', color: 'var(--muted)', marginBottom: '6px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{loaded.kind === 'openapi' ? 'OpenAPI / Swagger' : 'Postman collection'}{fileName ? ` · ${fileName}` : ''}</div>
                  {loaded.kind === 'postman' ? (
                    <div style={{ fontSize: '12px', color: 'var(--muted)', display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                      <span>{loaded.preview.requests_count} requests</span>
                      {loaded.preview.folders_count > 0 && <span>{loaded.preview.folders_count} folders (will be flattened)</span>}
                      {loaded.preview.variables_count > 0 && <span>{loaded.preview.variables_count} variables</span>}
                    </div>
                  ) : (
                    <div style={{ fontSize: '12px', color: 'var(--text)', display: 'grid', gap: '3px' }}>
                      <span>{loaded.preview.requests_count} requests{loaded.preview.examples_count ? `, ${loaded.preview.examples_count} response examples (ready for a mock server)` : ''}</span>
                      <span style={{ color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Base URL <code>{`{{baseUrl}}`}</code> = {loaded.preview.base_url}</span>
                      {AUTH_LABEL[loaded.preview.auth] && <span style={{ color: 'var(--muted)' }}>Auth: {AUTH_LABEL[loaded.preview.auth]}</span>}
                    </div>
                  )}
                </div>
              </div>

              {overLimit && (
                <div role="alert" style={{ fontSize: '12.5px', color: '#ef4444' }}>One import can bring in at most {loaded.kind === 'openapi' ? loaded.preview.limit : 100} requests; this has {preview!.requests_count}.</div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 500, color: 'var(--text)', marginBottom: '12px' }}>Destination</label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', marginBottom: '8px' }}>
                  <input type="radio" checked={destType === 'new'} onChange={() => setDestType('new')} name="destType" />
                  <span style={{ fontSize: '13px', color: 'var(--text)' }}>Create new collection "{preview!.name}"</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                  <input type="radio" checked={destType === 'existing'} onChange={() => setDestType('existing')} name="destType" />
                  <span style={{ fontSize: '13px', color: 'var(--text)' }}>Add to existing collection</span>
                </label>
                {destType === 'existing' && (
                  <select value={selectedCollectionId} onChange={e => setSelectedCollectionId(e.target.value)}
                    style={{ marginTop: '12px', width: '100%', padding: '8px 10px', borderRadius: '4px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '13px' }}>
                    <option value="" disabled>Select a collection...</option>
                    {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                )}
                {destType === 'existing' && loaded.kind === 'openapi' && (
                  <div style={{ marginTop: '8px', fontSize: '12px', color: 'var(--muted)', lineHeight: 1.45 }}>The requests use <code>{`{{baseUrl}}`}</code>{AUTH_LABEL[loaded.preview.auth] ? ' and the collection\'s auth' : ''}: set them on that collection, since only a new collection gets them filled in.</div>
                )}
              </div>

              {loaded.kind === 'postman' && loaded.preview.variables_count > 0 && (
                <div style={{ padding: '12px', background: 'rgba(234, 179, 8, 0.1)', border: '1px solid rgba(234, 179, 8, 0.2)', borderRadius: '6px' }}>
                  <div style={{ fontSize: '13px', fontWeight: 500, color: '#ca8a04', marginBottom: '4px' }}>Variables detected</div>
                  <div style={{ fontSize: '12px', color: 'var(--text)', lineHeight: 1.4 }}>
                    Postman collection variables ({loaded.preview.variables_count}) will remain exactly as templates (e.g. <code>{`{{base_url}}`}</code>) and will <strong>not</strong> be automatically converted into an Environment. You can create an Environment later.
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div style={{ padding: '16px 20px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          {loaded && <button onClick={handleReset} disabled={isProcessing} style={{ marginRight: 'auto', padding: '6px 12px', background: 'transparent', border: 'none', color: 'var(--muted)', fontSize: '13px', cursor: 'pointer' }}>Choose another</button>}
          <button onClick={handleClose} disabled={isProcessing}
            style={{ padding: '6px 12px', background: 'transparent', border: '1px solid var(--border)', borderRadius: '4px', color: 'var(--text)', fontSize: '13px', cursor: 'pointer' }}>
            Cancel
          </button>
          <button onClick={handleImport} disabled={blocked || overLimit}
            style={{ padding: '6px 16px', background: 'var(--accent)', border: 'none', borderRadius: '4px', color: '#fff', fontSize: '13px', fontWeight: 500, cursor: blocked || overLimit ? 'not-allowed' : 'pointer', opacity: blocked || overLimit ? 0.6 : 1 }}>
            {isProcessing && loaded ? 'Importing...' : 'Import'}
          </button>
        </div>
      </div>
    </div>
  )
}
