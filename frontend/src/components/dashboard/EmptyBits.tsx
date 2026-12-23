import { useState } from 'react'
import { Plus, Sparkles, Upload } from 'lucide-react'
import { addSampleCollection } from '../../utils/sampleCollection'

// The create / import collection dialogs live in the sidebar; other screens ask for them with these events.
export const NEW_COLLECTION_EVENT = 'forge:new-collection'
export const IMPORT_COLLECTION_EVENT = 'forge:import-collection'
export const requestNewCollection = () => window.dispatchEvent(new Event(NEW_COLLECTION_EVENT))
export const requestImportCollection = () => window.dispatchEvent(new Event(IMPORT_COLLECTION_EVENT))

/** "+ New collection / Import collection / Try a sample" as quiet rows, styled like the sidebar's own links. */
export function CollectionActions({ onNew, onImport, sample = true }: { onNew?: () => void, onImport?: () => void, sample?: boolean }) {
  const [adding, setAdding] = useState(false)
  const [failed, setFailed] = useState('')
  const trySample = async () => {
    setAdding(true); setFailed('')
    try { await addSampleCollection() } catch (e) { setFailed(e instanceof Error ? e.message : 'Could not add the sample.') } finally { setAdding(false) }
  }
  return (
    <div className="collection-actions">
      <button type="button" onClick={onNew || requestNewCollection}><Plus size={14} />New collection</button>
      <button type="button" onClick={onImport || requestImportCollection}><Upload size={14} />Import collection</button>
      {sample && <button type="button" onClick={() => void trySample()} disabled={adding} title="Adds a small working collection with folders and tests"><Sparkles size={14} />{adding ? 'Adding sample…' : 'Try a sample collection'}</button>}
      {failed && <small role="alert" style={{ color: 'var(--syntax-delete, #B34C3F)' }}>{failed}</small>}
    </div>
  )
}
