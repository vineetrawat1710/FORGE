import { useMemo, useState } from 'react'
import { Folder } from 'lucide-react'
import type { CollectionSummary, FolderItem, RequestItem } from '../../types/api'
import { flatFolders, folderHeight, MAX_FOLDER_DEPTH, subtreeIds } from '../../utils/folders'

export type MoveTarget = { kind: 'request' | 'folder'; id: string; name: string }

/** Pick where a request or folder goes: the top of a collection, or one of its folders. */
export function MoveToModal({ item, collections, folders, requests, onClose, onMove }: {
  item: MoveTarget
  collections: CollectionSummary[]
  folders: FolderItem[]
  requests: RequestItem[]
  onClose: () => void
  onMove: (collectionId: string, folderId: string | null) => void | Promise<void>
}) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string | null>(null)  // "collectionId|folderId"

  const here = useMemo(() => {
    if (item.kind === 'request') {
      const r = requests.find(x => x.id === item.id)
      return r ? `${r.collection_id || ''}|${r.folder_id || ''}` : ''
    }
    const f = folders.find(x => x.id === item.id)
    return f ? `${f.collection_id}|${f.parent_id || ''}` : ''
  }, [item, requests, folders])

  const blocked = useMemo(() => item.kind === 'folder' ? subtreeIds(folders, item.id) : new Set<string>(), [item, folders])
  const height = item.kind === 'folder' ? folderHeight(folders, item.id) : 0

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const out: { key: string; collectionId: string; folderId: string | null; name: string; depth: number; disabled: boolean }[] = []
    for (const c of collections) {
      const list = flatFolders(folders, c.id)
        .filter(({ folder }) => !blocked.has(folder.id))
        .map(({ folder, depth }) => ({ key: `${c.id}|${folder.id}`, collectionId: c.id, folderId: folder.id, name: folder.name, depth: depth + 1, disabled: depth + 1 + height > MAX_FOLDER_DEPTH }))
      const top = { key: `${c.id}|`, collectionId: c.id, folderId: null, name: c.name, depth: 0, disabled: false }
      if (!q) { out.push(top, ...list); continue }
      const hits = list.filter(r => r.name.toLowerCase().includes(q))
      if (c.name.toLowerCase().includes(q) || hits.length) out.push(top, ...hits)
    }
    return out
  }, [collections, folders, blocked, height, query])

  const choice = rows.find(r => r.key === picked)

  return <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }} onClick={onClose}>
    <div role="dialog" aria-modal="true" aria-label={`Move ${item.name}`} onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape') onClose() }}
      style={{ background: 'var(--surface)', padding: '20px', borderRadius: '8px', width: '380px', border: '1px solid var(--border)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }}>
      <h3 style={{ margin: '0 0 4px 0', fontSize: '14px', color: 'var(--text)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Move "{item.name}"</h3>
      <div style={{ marginBottom: '12px', fontSize: '12px', color: 'var(--muted)' }}>{item.kind === 'folder' ? 'The folder moves with everything inside it.' : 'Pick a collection or a folder.'}</div>
      <input autoFocus type="text" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search collections and folders"
        style={{ width: '100%', padding: '8px', border: '1px solid var(--border)', borderRadius: '4px', marginBottom: '8px', boxSizing: 'border-box', background: 'var(--bg)', color: 'var(--text)' }} />
      <div className="move-to-list" role="listbox" aria-label="Destinations" style={{ maxHeight: '280px', overflowY: 'auto', border: '1px solid var(--border)', borderRadius: '4px', padding: '4px', marginBottom: '20px' }}>
        {rows.length ? rows.map(r => {
          const current = r.key === here
          return <button key={r.key} type="button" role="option" aria-selected={picked === r.key} disabled={r.disabled || current}
            className={`explorer-request ${picked === r.key ? 'active' : ''}`}
            onClick={() => setPicked(r.key)} onDoubleClick={() => { if (!r.disabled && !current) void onMove(r.collectionId, r.folderId) }}
            title={r.disabled ? `Folders can be nested ${MAX_FOLDER_DEPTH} levels deep` : r.name}
            style={{ paddingLeft: `${10 + r.depth * 14}px`, opacity: r.disabled ? 0.45 : 1, cursor: r.disabled || current ? 'default' : 'pointer', fontSize: '12px' }}>
            <Folder size={13} style={{ flexShrink: 0, color: 'var(--muted)' }} />
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left', fontWeight: r.depth === 0 ? 600 : 400 }}>{r.name}</span>
            {current && <small style={{ color: 'var(--muted)', fontSize: '11px' }}>current</small>}
          </button>
        }) : <div style={{ padding: '10px', fontSize: '12px', color: 'var(--muted)' }}>Nothing matches "{query}".</div>}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
        <button onClick={onClose} style={{ padding: '6px 12px', background: 'transparent', border: '1px solid var(--border)', borderRadius: '4px', cursor: 'pointer', color: 'var(--text)' }}>Cancel</button>
        <button onClick={() => { if (choice) void onMove(choice.collectionId, choice.folderId) }} disabled={!choice}
          style={{ padding: '6px 12px', background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: '4px', cursor: choice ? 'pointer' : 'not-allowed', opacity: choice ? 1 : 0.7 }}>Move</button>
      </div>
    </div>
  </div>
}
