import React, { useState, useRef } from 'react'
import { FileUp, FileJson, X, ChevronRight, Check } from 'lucide-react'
import { api } from '../../api'
import type { CollectionSummary, PostmanPreviewResponse, ImportSummary } from '../../types/api'

type ImportModalProps = {
  isOpen: boolean
  onClose: () => void
  onSuccess: (summary: ImportSummary) => void
  collections: CollectionSummary[]
}

export function ImportModal({ isOpen, onClose, onSuccess, collections }: ImportModalProps) {
  const [fileContent, setFileContent] = useState<string | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [preview, setPreview] = useState<PostmanPreviewResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  
  const [destType, setDestType] = useState<'new' | 'existing'>('new')
  const [selectedCollectionId, setSelectedCollectionId] = useState<string>('')

  const fileInputRef = useRef<HTMLInputElement>(null)

  if (!isOpen) return null

  const handleReset = () => {
    setFileContent(null)
    setFileName(null)
    setPreview(null)
    setError(null)
    setIsProcessing(false)
    setDestType('new')
    setSelectedCollectionId('')
  }

  const handleClose = () => {
    handleReset()
    onClose()
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    
    setFileName(file.name)
    setError(null)
    setIsProcessing(true)
    
    try {
      const text = await file.text()
      setFileContent(text)
      
      const previewRes = await api.imports.postmanPreview({ content: text })
      setPreview(previewRes)
    } catch (err: any) {
      setError(err.message || 'Failed to parse Postman collection file.')
      setFileContent(null)
      setPreview(null)
    } finally {
      setIsProcessing(false)
    }
  }

  const handleImport = async () => {
    if (!fileContent) return
    setIsProcessing(true)
    setError(null)
    
    try {
      const payload: any = { content: fileContent }
      if (destType === 'existing') {
        if (!selectedCollectionId) {
          throw new Error('Please select a destination collection.')
        }
        payload.collection_id = selectedCollectionId
      } else {
        payload.collection_name = preview?.name || 'Imported Collection'
      }
      
      const res = await api.imports.postman(payload)
      handleReset()
      onSuccess(res as ImportSummary)
    } catch (err: any) {
      setError(err.message || 'Failed to import collection.')
      setIsProcessing(false)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }} onClick={handleClose}>
      <div style={{ background: 'var(--surface)', borderRadius: '8px', width: '480px', border: '1px solid var(--border)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', display: 'flex', flexDirection: 'column', maxHeight: '90vh' }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--border)' }}>
          <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--text)' }}>Import Collection</h2>
          <button onClick={handleClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--muted)', display: 'flex' }}>
            <X size={18} />
          </button>
        </div>
        
        <div style={{ padding: '20px', overflowY: 'auto' }}>
          {error && (
            <div style={{ background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', padding: '10px 14px', borderRadius: '4px', fontSize: '13px', marginBottom: '16px', border: '1px solid rgba(239, 68, 68, 0.2)' }}>
              {error}
            </div>
          )}
          
          {!preview ? (
            <div 
              style={{ border: '2px dashed var(--border)', borderRadius: '6px', padding: '40px 20px', textAlign: 'center', cursor: isProcessing ? 'not-allowed' : 'pointer', background: 'var(--bg)' }}
              onClick={() => !isProcessing && fileInputRef.current?.click()}
            >
              <input type="file" ref={fileInputRef} onChange={handleFileChange} accept=".json" style={{ display: 'none' }} />
              <FileUp size={32} color="var(--muted)" style={{ marginBottom: '12px' }} />
              <div style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text)', marginBottom: '4px' }}>Click to select a file</div>
              <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Postman Collection v2.1 JSON</div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', padding: '12px', background: 'var(--bg)', borderRadius: '6px', border: '1px solid var(--border)' }}>
                <FileJson size={24} color="var(--accent)" style={{ flexShrink: 0, marginTop: '2px' }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text)', marginBottom: '4px' }}>{preview.name}</div>
                  <div style={{ fontSize: '12px', color: 'var(--muted)', display: 'flex', gap: '12px' }}>
                    <span>{preview.requests_count} requests</span>
                    {preview.folders_count > 0 && <span>{preview.folders_count} folders (will be flattened)</span>}
                    {preview.variables_count > 0 && <span>{preview.variables_count} variables</span>}
                  </div>
                </div>
              </div>
              
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 500, color: 'var(--text)', marginBottom: '12px' }}>Destination</label>
                
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', marginBottom: '8px' }}>
                  <input type="radio" checked={destType === 'new'} onChange={() => setDestType('new')} name="destType" />
                  <span style={{ fontSize: '13px', color: 'var(--text)' }}>Create new collection "{preview.name}"</span>
                </label>
                
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                  <input type="radio" checked={destType === 'existing'} onChange={() => setDestType('existing')} name="destType" />
                  <span style={{ fontSize: '13px', color: 'var(--text)' }}>Add to existing collection</span>
                </label>
                
                {destType === 'existing' && (
                  <select 
                    value={selectedCollectionId} 
                    onChange={e => setSelectedCollectionId(e.target.value)}
                    style={{ marginTop: '12px', width: '100%', padding: '8px 10px', borderRadius: '4px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '13px' }}
                  >
                    <option value="" disabled>Select a collection...</option>
                    {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                )}
              </div>
              
              {preview.variables_count > 0 && (
                <div style={{ padding: '12px', background: 'rgba(234, 179, 8, 0.1)', border: '1px solid rgba(234, 179, 8, 0.2)', borderRadius: '6px' }}>
                  <div style={{ fontSize: '13px', fontWeight: 500, color: '#ca8a04', marginBottom: '4px' }}>Variables detected</div>
                  <div style={{ fontSize: '12px', color: 'var(--text)', lineHeight: 1.4 }}>
                    Postman collection variables ({preview.variables_count}) will remain exactly as templates (e.g. <code>{`{{base_url}}`}</code>) and will <strong>not</strong> be automatically converted into an Environment. You can create an Environment later.
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        
        <div style={{ padding: '16px 20px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button 
            onClick={handleClose} 
            disabled={isProcessing}
            style={{ padding: '6px 12px', background: 'transparent', border: '1px solid var(--border)', borderRadius: '4px', color: 'var(--text)', fontSize: '13px', cursor: 'pointer' }}
          >
            Cancel
          </button>
          
          <button 
            onClick={handleImport}
            disabled={!preview || isProcessing || (destType === 'existing' && !selectedCollectionId)}
            style={{ padding: '6px 16px', background: 'var(--accent)', border: 'none', borderRadius: '4px', color: '#fff', fontSize: '13px', fontWeight: 500, cursor: (!preview || isProcessing || (destType === 'existing' && !selectedCollectionId)) ? 'not-allowed' : 'pointer', opacity: (!preview || isProcessing || (destType === 'existing' && !selectedCollectionId)) ? 0.6 : 1 }}
          >
            {isProcessing ? 'Importing...' : 'Import'}
          </button>
        </div>
      </div>
    </div>
  )
}
