import { Plus, Upload } from 'lucide-react'

// The create / import collection dialogs live in the sidebar; other screens ask for them with these events.
export const NEW_COLLECTION_EVENT = 'forge:new-collection'
export const IMPORT_COLLECTION_EVENT = 'forge:import-collection'
export const requestNewCollection = () => window.dispatchEvent(new Event(NEW_COLLECTION_EVENT))
export const requestImportCollection = () => window.dispatchEvent(new Event(IMPORT_COLLECTION_EVENT))

/** "+ New collection / Import collection" as quiet rows, styled like the sidebar's own links. */
export function CollectionActions({ onNew, onImport }: { onNew?: () => void, onImport?: () => void }) {
  return (
    <div className="collection-actions">
      <button type="button" onClick={onNew || requestNewCollection}><Plus size={14} />New collection</button>
      <button type="button" onClick={onImport || requestImportCollection}><Upload size={14} />Import collection</button>
    </div>
  )
}
