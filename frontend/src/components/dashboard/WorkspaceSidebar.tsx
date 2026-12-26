import { Bot, Folder, FolderOpen, History, Layers, Plus, Settings, ChevronDown, MoreVertical, Play, Server, ListChecks, Activity, BookOpen, Pin } from 'lucide-react'
import { CollectionActions, IMPORT_COLLECTION_EVENT, NEW_COLLECTION_EVENT } from './EmptyBits'
import { useState, useEffect, useMemo } from 'react'
import { openExample } from './ExampleModal'
import type { CollectionSummary, ExampleSummary, FolderItem, RequestItem } from '../../types/api'
import { bySidebarOrder, childFolders, folderHeight, folderPath, MAX_FOLDER_DEPTH, subtreeIds } from '../../utils/folders'
import { confirmDialog } from './ConfirmDialog'
import { MoveToModal, type MoveTarget } from './MoveToModal'
import { WORKSPACE_CHANGED_EVENT, addSampleCollection } from '../../utils/sampleCollection'
import { ImportModal } from './ImportModal'
import { api } from '../../api'
import { notify, useOptionalWorkspace } from '../../workspaces'

type WorkspaceSidebarProps = {
  activeNav: string
  collections: CollectionSummary[]
  requests: RequestItem[]
  folders?: FolderItem[]
  examples?: ExampleSummary[]
  activeRequestId?: string
  onActiveNavChange: (value: string) => void
  onNewRequest: () => void
  onNewGraphQL?: () => void
  onNewWebSocket?: () => void
  onOpenRequest: (request: RequestItem) => void
  onOpenAI: () => void
  onRefresh?: () => void
  onCreateRequestInCollection?: (collectionId: string, folderId?: string | null) => void
  onDuplicateRequest?: (requestId: string) => void
  onRunCollection?: (collectionId: string) => void
  onMockCollection?: (collectionId: string) => void
  onMonitorCollection?: (collectionId: string) => void
  onDocsCollection?: (collectionId: string) => void
  onOverviewCollection?: (collectionId: string) => void
  onShareCollection?: (collectionId: string, name: string) => void
  onForkCollection?: (collectionId: string, name: string) => void
  /** Move or copy the collection to another workspace (Postman's "Move" / "Copy to workspace") */
  onMoveCollection?: (collectionId: string, name: string, mode: 'move' | 'copy') => void
  onOpenCollectionSettings?: (collectionId: string) => void
  onOpenFolderSettings?: (folderId: string) => void
  onRunFolder?: (collectionId: string, folderId: string) => void
  /** A request or folder was moved, renamed or deleted (the open tabs may need to know). */
  onRequestsChanged?: (change: { deleted?: string[]; moved?: { id: string; collection_id: string | null; folder_id: string | null }[] }) => void
}

const INDENT = 14  // px per folder level

const menuStyle = { position: 'absolute' as const, right: '12px', top: '100%', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '4px', zIndex: 50, padding: '4px 0', boxShadow: '0 2px 8px rgba(0,0,0,0.1)', minWidth: '140px' }
const iconButtonStyle = { display: 'flex', alignItems: 'center', marginLeft: '4px', padding: '2px', cursor: 'pointer', borderRadius: '4px' }

const nav = [
  { label: 'Collections', icon: Folder },
  { label: 'Environments', icon: Layers },
  { label: 'History', icon: History },
  { label: 'Runner', icon: Play },
  { label: 'API Check', icon: ListChecks },
  { label: 'Monitors', icon: Activity },
  { label: 'Docs', icon: BookOpen },
  { label: 'Mocks', icon: Server },
  { label: 'AI Assistant', icon: Bot },
]

export function WorkspaceSidebar({
  activeNav,
  collections,
  requests,
  folders = [],
  examples = [],
  activeRequestId,
  onActiveNavChange,
  onNewRequest,
  onNewGraphQL,
  onNewWebSocket,
  onOpenRequest,
  onOpenAI,
  onRefresh,
  onCreateRequestInCollection,
  onDuplicateRequest,
  onRunCollection,
  onMockCollection,
  onMonitorCollection,
  onDocsCollection,
  onOverviewCollection,
  onShareCollection,
  onForkCollection,
  onMoveCollection,
  onOpenCollectionSettings,
  onOpenFolderSettings,
  onRunFolder,
  onRequestsChanged,
}: WorkspaceSidebarProps) {
  const team = useOptionalWorkspace()
  const canEdit = team?.canEdit ?? true
  // pinned collections come first, for each person on their own
  const [pins, setPins] = useState<string[]>([])
  const workspaceKey = team?.current?.id
  useEffect(() => { api.collections.pins().then(setPins, () => setPins([])) }, [workspaceKey])
  useEffect(() => {
    const changed = (e: Event) => setPins((e as CustomEvent<string[]>).detail || [])
    window.addEventListener('forge:pins-changed', changed)
    return () => window.removeEventListener('forge:pins-changed', changed)
  }, [])
  const [sortBy, setSortBy] = useState<'newest' | 'name'>(() => localStorage.getItem('forge_collection_sort') === 'name' ? 'name' : 'newest')
  const pickSort = (value: 'newest' | 'name') => { setSortBy(value); try { localStorage.setItem('forge_collection_sort', value) } catch { /* blocked */ } setMenuOpenId(null) }
  const orderedCollections = useMemo(() => {
    const at = new Map(pins.map((id, i) => [id, i]))
    const rest = collections.filter(c => !at.has(c.id))
    if (sortBy === 'name') rest.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
    return [...collections.filter(c => at.has(c.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!), ...rest]
  }, [collections, pins, sortBy])
  const [addingSample, setAddingSample] = useState(false)
  const addSample = async () => {
    setMenuOpenId(null); setAddingSample(true)
    try { await addSampleCollection() } catch (e) { notify(e instanceof Error ? e.message : 'Could not add the sample.') } finally { setAddingSample(false) }
  }
  const togglePin = async (id: string) => {
    setMenuOpenId(null)
    try { setPins(await api.collections.pin(id, !pins.includes(id))) } catch (e) { notify(e instanceof Error ? e.message : 'Could not pin it.') }
  }
  const duplicateCollection = async (id: string) => {
    setMenuOpenId(null)
    try { const r = await api.collections.duplicate(id); notify(`Made “${r.name}” with ${r.requests} request${r.requests === 1 ? '' : 's'}.`); onRefresh?.() }
    catch (e) { notify(e instanceof Error ? e.message : 'Could not duplicate it.') }
  }
  const duplicateFolder = async (id: string) => {
    setMenuOpenId(null)
    try { const r = await api.folders.duplicate(id); notify(`Made “${r.name}”.`); onRefresh?.() }
    catch (e) { notify(e instanceof Error ? e.message : 'Could not duplicate it.') }
  }
  const toggleMenu = (id: string, _el?: Element) => setMenuOpenId(current => current === id ? null : id)
  // a row's menu opens under the row; near the bottom of the screen it moves up just enough to stay visible
  const fitMenu = (el: HTMLDivElement | null) => {
    if (!el) return
    el.style.transform = ''
    const r = el.getBoundingClientRect()
    const over = r.bottom - (window.innerHeight - 8)
    if (over > 0) el.style.transform = `translateY(-${Math.min(over, Math.max(0, r.top - 8))}px)`
  }
  const [collectionsOpen, setCollectionsOpen] = useState(true)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [openExamples, setOpenExamples] = useState<Set<string>>(new Set())
  const examplesByRequest = useMemo(() => {
    const map = new Map<string, ExampleSummary[]>()
    for (const ex of examples) map.set(ex.request_id, [...(map.get(ex.request_id) || []), ex])
    return map
  }, [examples])
  const toggleExamples = (id: string) => setOpenExamples(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const [modalState, setModalState] = useState<'create' | 'edit' | 'delete' | 'import' | 'folder-create' | 'folder-rename' | null>(null)
  // Folders start closed, like Postman; collections start open.
  const [openFolders, setOpenFolders] = useState<Set<string>>(new Set())
  const [folderTarget, setFolderTarget] = useState<{ collectionId: string; parentId: string | null; folderId?: string } | null>(null)
  const [moving, setMoving] = useState<MoveTarget | null>(null)
  const [dragging, setDragging] = useState<{ kind: 'request' | 'folder'; id: string } | null>(null)
  const [dropOn, setDropOn] = useState<string | null>(null)
  // reorder: a line above or below the row the dragged item will land next to
  const [dropLine, setDropLine] = useState<{ id: string; edge: 'before' | 'after' } | null>(null)
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null)
  const [modalInputValue, setModalInputValue] = useState('')
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null)
  const [newMenu, setNewMenu] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')

  const openImportModal = () => {
    setModalState('import')
    setMenuOpenId(null)
  }

  useEffect(() => {
    const handleClick = () => setMenuOpenId(null)
    const handleEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpenId(null) }
    window.addEventListener('click', handleClick)
    window.addEventListener('keydown', handleEscape)
    return () => {
      window.removeEventListener('click', handleClick)
      window.removeEventListener('keydown', handleEscape)
    }
  }, [])

  const toggleGroup = (id: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleCreate = async () => {
    const name = modalInputValue.trim()
    if (!name) return
    setIsSubmitting(true)
    setErrorMessage('')
    try {
      await api.collections.create({ name })
      setModalState(null)
      onRefresh?.()
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to create collection.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleEdit = async () => {
    const name = modalInputValue.trim()
    if (!name || !activeCollectionId) return
    setIsSubmitting(true)
    setErrorMessage('')
    try {
      await api.collections.update(activeCollectionId, { name })
      setModalState(null)
      onRefresh?.()
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to rename collection.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleDelete = async () => {
    if (!activeCollectionId) return
    setIsSubmitting(true)
    setErrorMessage('')
    try {
      await api.collections.remove(activeCollectionId)
      
      setModalState(null)
      onRefresh?.()
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to delete collection.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const openFolder = (id: string, open = true) => setOpenFolders(prev => { const next = new Set(prev); if (open) next.add(id); else next.delete(id); return next })

  const openNewFolder = (collectionId: string, parentId: string | null) => {
    setFolderTarget({ collectionId, parentId })
    setModalInputValue('')
    setErrorMessage('')
    setModalState('folder-create')
    setMenuOpenId(null)
  }

  const openRenameFolder = (folder: FolderItem) => {
    setFolderTarget({ collectionId: folder.collection_id, parentId: folder.parent_id, folderId: folder.id })
    setModalInputValue(folder.name)
    setErrorMessage('')
    setModalState('folder-rename')
    setMenuOpenId(null)
  }

  const handleFolderSave = async () => {
    const name = modalInputValue.trim()
    if (!name || !folderTarget) return
    setIsSubmitting(true)
    setErrorMessage('')
    try {
      if (modalState === 'folder-create') {
        await api.folders.create({ collection_id: folderTarget.collectionId, parent_id: folderTarget.parentId, name })
        if (folderTarget.parentId) openFolder(folderTarget.parentId)
        setCollapsedGroups(prev => { const next = new Set(prev); next.delete(folderTarget.collectionId); return next })
      } else if (folderTarget.folderId) {
        await api.folders.update(folderTarget.folderId, { name })
      }
      setModalState(null)
      onRefresh?.()
    } catch (err: any) {
      setErrorMessage(err.message || 'Could not save the folder.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleDeleteFolder = async (folder: FolderItem) => {
    setMenuOpenId(null)
    const ids = subtreeIds(folders, folder.id)
    const inside = requests.filter(r => r.folder_id && ids.has(r.folder_id))
    const subfolders = ids.size - 1
    const parts = [inside.length ? `${inside.length} request${inside.length === 1 ? '' : 's'}` : '', subfolders ? `${subfolders} folder${subfolders === 1 ? '' : 's'}` : ''].filter(Boolean)
    const ok = await confirmDialog({
      title: `Delete folder "${folder.name}"?`,
      message: parts.length ? `The ${parts.join(' and ')} inside it will be deleted too. This cannot be undone.` : 'The folder is empty. This cannot be undone.',
      confirmLabel: 'Delete folder',
      danger: true,
    })
    if (!ok) return
    try {
      await api.folders.remove(folder.id)
      onRequestsChanged?.({ deleted: inside.map(r => r.id) })
      onRefresh?.()
    } catch (err: any) {
      alert(err.message || 'Could not delete the folder.')
    }
  }

  /** Move a request or a folder: to the top of a collection (folderId null) or into a folder. */
  const moveTo = async (item: { kind: 'request' | 'folder'; id: string }, collectionId: string, folderId: string | null) => {
    try {
      if (item.kind === 'request') {
        const request = requests.find(r => r.id === item.id)
        if (!request || (request.collection_id === collectionId && (request.folder_id || null) === folderId)) return
        await api.folders.placeRequest(item.id, { collection_id: collectionId, folder_id: folderId, before_id: null })  // at the bottom
        onRequestsChanged?.({ moved: [{ id: item.id, collection_id: collectionId, folder_id: folderId }] })
      } else {
        const folder = folders.find(f => f.id === item.id)
        if (!folder || (folder.collection_id === collectionId && (folder.parent_id || null) === folderId) || folder.id === folderId) return
        await api.folders.place(item.id, { collection_id: collectionId, parent_id: folderId, before_id: null })  // at the bottom
        if (folder.collection_id !== collectionId) {
          const ids = subtreeIds(folders, folder.id)
          onRequestsChanged?.({ moved: requests.filter(r => r.folder_id && ids.has(r.folder_id)).map(r => ({ id: r.id, collection_id: collectionId, folder_id: r.folder_id || null })) })
        }
      }
      if (folderId) openFolder(folderId)
      onRefresh?.()
    } catch (err: any) {
      alert(err.message || 'Could not move it.')
    }
  }

  /** Can what is being dragged be dropped into this collection/folder? */
  const canDrop = (collectionId: string, folderId: string | null) => {
    if (!dragging) return false
    if (dragging.kind === 'request') return true
    const ids = subtreeIds(folders, dragging.id)
    if (folderId && ids.has(folderId)) return false
    const depth = folderId ? folderPath(folders, folderId).length : 0
    return depth + folderHeight(folders, dragging.id) <= MAX_FOLDER_DEPTH
  }

  const dropProps = (key: string, collectionId: string, folderId: string | null) => ({
    onDragOver: (e: React.DragEvent) => { if (canDrop(collectionId, folderId)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; if (dropOn !== key) setDropOn(key); if (dropLine) setDropLine(null) } },
    onDragLeave: (e: React.DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropOn(prev => prev === key ? null : prev) },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault(); e.stopPropagation()
      const item = dragging
      setDragging(null); setDropOn(null); setDropLine(null)
      if (item && canDrop(collectionId, folderId)) void moveTo(item, collectionId, folderId)
    },
  })

  const dragProps = (kind: 'request' | 'folder', id: string) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => { e.stopPropagation(); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); setDragging({ kind, id }); setMenuOpenId(null) },
    onDragEnd: () => { setDragging(null); setDropOn(null); setDropLine(null) },
  })

  /** Drop next to a sibling: `before_id` is the sibling it lands in front of (null = last). */
  const place = async (item: { kind: 'request' | 'folder'; id: string }, collectionId: string, parentId: string | null, target: { id: string }, edge: 'before' | 'after', siblings: { id: string }[]) => {
    const rest = siblings.filter(s => s.id !== item.id)
    const at = rest.findIndex(s => s.id === target.id)
    const beforeId = edge === 'before' ? target.id : (rest[at + 1]?.id ?? null)
    const current = siblings.map(s => s.id)
    const next = rest.map(s => s.id)
    next.splice(beforeId ? next.indexOf(beforeId) : next.length, 0, item.id)
    try {
      if (item.kind === 'request') {
        const request = requests.find(r => r.id === item.id)
        const sameParent = request && request.collection_id === collectionId && (request.folder_id || null) === parentId
        if (sameParent && current.join() === next.join()) return  // dropped where it already was
        await api.folders.placeRequest(item.id, { collection_id: collectionId, folder_id: parentId, before_id: beforeId })
        if (!sameParent) onRequestsChanged?.({ moved: [{ id: item.id, collection_id: collectionId, folder_id: parentId }] })
      } else {
        const folder = folders.find(f => f.id === item.id)
        const sameParent = folder && folder.collection_id === collectionId && (folder.parent_id || null) === parentId
        if (sameParent && current.join() === next.join()) return
        await api.folders.place(item.id, { collection_id: collectionId, parent_id: parentId, before_id: beforeId })
        if (folder && folder.collection_id !== collectionId) {
          const ids = subtreeIds(folders, folder.id)
          onRequestsChanged?.({ moved: requests.filter(r => r.folder_id && ids.has(r.folder_id)).map(r => ({ id: r.id, collection_id: collectionId, folder_id: r.folder_id || null })) })
        }
      }
      if (parentId) openFolder(parentId)
      onRefresh?.()
    } catch (err: any) {
      alert(err.message || 'Could not move it.')
    }
  }

  /** Reorder handlers for a row: the top half drops before it, the bottom half after it.
   *  `edgeOnly` (folder headings): only the outer quarter reorders, the middle drops into the folder. */
  const reorderProps = (kind: 'request' | 'folder', target: { id: string }, collectionId: string, parentId: string | null, siblings: () => { id: string }[], edgeOnly = false) => {
    const edgeAt = (e: React.DragEvent): 'before' | 'after' | null => {
      const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
      const y = (e.clientY - box.top) / Math.max(1, box.height)
      if (!edgeOnly) return y < 0.5 ? 'before' : 'after'
      return y < 0.28 ? 'before' : y > 0.72 ? 'after' : null
    }
    const allowed = () => !!dragging && dragging.kind === kind && dragging.id !== target.id && canDrop(collectionId, parentId)
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!allowed()) return
        const edge = edgeAt(e)
        if (!edge) { if (dropLine?.id === target.id) setDropLine(null); return }  // middle of a folder: "into" is handled by the folder
        e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'
        if (dropOn) setDropOn(null)
        if (dropLine?.id !== target.id || dropLine.edge !== edge) setDropLine({ id: target.id, edge })
      },
      onDragLeave: (e: React.DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropLine(prev => prev?.id === target.id ? null : prev) },
      onDrop: (e: React.DragEvent) => {
        if (!allowed()) return
        const edge = edgeAt(e)
        if (!edge) return
        e.preventDefault(); e.stopPropagation()
        const item = dragging!
        setDragging(null); setDropOn(null); setDropLine(null)
        void place(item, collectionId, parentId, target, edge, siblings())
      },
    }
  }
  const lineClass = (id: string) => dropLine?.id === id ? ` drop-${dropLine.edge}` : ''

  const openCreateModal = () => {
    setModalInputValue('')
    setErrorMessage('')
    setModalState('create')
  }

  // Runner, Mocks and other screens ask for these dialogs by event
  useEffect(() => {
    const onNew = () => { setModalInputValue(''); setErrorMessage(''); setModalState('create') }
    const onImport = () => { setModalState('import'); setMenuOpenId(null) }
    window.addEventListener(NEW_COLLECTION_EVENT, onNew)
    window.addEventListener(IMPORT_COLLECTION_EVENT, onImport)
    return () => { window.removeEventListener(NEW_COLLECTION_EVENT, onNew); window.removeEventListener(IMPORT_COLLECTION_EVENT, onImport) }
  }, [])

  useEffect(() => {
    const onChanged = () => onRefresh?.()
    window.addEventListener(WORKSPACE_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(WORKSPACE_CHANGED_EVENT, onChanged)
  }, [onRefresh])

  const openEditModal = (id: string, currentName: string) => {
    setActiveCollectionId(id)
    setModalInputValue(currentName)
    setErrorMessage('')
    setModalState('edit')
    setMenuOpenId(null)
  }

  const openDeleteModal = (id: string) => {
    setActiveCollectionId(id)
    setErrorMessage('')
    setModalState('delete')
    setMenuOpenId(null)
  }

  const handleExport = async (collectionId: string, collectionName: string) => {
    try {
      const res = await api.exports.postman(collectionId)
      const blob = new Blob([res.content], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = res.filename || `${collectionName}.postman_collection.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (e: any) {
      alert(`Failed to export: ${e.message}`)
    }
  }

  const folderIds = new Set(folders.map(f => f.id))
  const byCollection = new Map<string, RequestItem[]>()
  requests.forEach(item => {
    const key = item.collection_id || 'unfiled'
    byCollection.set(key, [...(byCollection.get(key) || []), item])
  })
  const unfiled = byCollection.get('unfiled') || []
  // a request whose folder is gone (or in another collection) shows at the top of its collection
  // oldest first, new ones at the bottom (as in Postman): the same order the runner uses
  const requestsIn = (collectionId: string, folderId: string | null) => (byCollection.get(collectionId) || []).filter(r => {
    const own = r.folder_id && folderIds.has(r.folder_id) && folders.find(f => f.id === r.folder_id)?.collection_id === collectionId ? r.folder_id : null
    return own === folderId
  }).sort(bySidebarOrder)

  const requestRow = (item: RequestItem, depth: number, parentId: string | null = null) => {
    const exampleCount = (examplesByRequest.get(item.id) || []).length
    const shift = depth * INDENT
    const collectionId = item.collection_id
    return <div key={item.id} className={`explorer-request-container ${dragging?.id === item.id ? 'dragging' : ''}${lineClass(item.id)}`} style={{ position: 'relative' }}
      {...(collectionId ? { ...dragProps('request', item.id), ...reorderProps('request', item, collectionId, parentId, () => requestsIn(collectionId, parentId)) } : {})}>
      {exampleCount > 0 && <button type="button" className={`example-toggle ${openExamples.has(item.id) ? 'open' : ''}`} aria-expanded={openExamples.has(item.id)} style={shift ? { left: 8 + shift } : undefined}
        aria-label={`${openExamples.has(item.id) ? 'Hide' : 'Show'} ${exampleCount} saved example${exampleCount === 1 ? '' : 's'} of ${item.name}`}
        onClick={() => toggleExamples(item.id)}><ChevronDown size={12} /></button>}
      <button type="button" className={`explorer-request ${activeRequestId === item.id ? 'active' : ''}`} onClick={() => onOpenRequest(item)} title={item.name} style={{ paddingLeft: `${26 + shift}px`, paddingRight: '24px' }}>
        {item.kind === 'websocket' ? <b className="method-ws" title="WebSocket">WS</b> : item.body_type === 'graphql' ? <b className="method-gql" title="GraphQL">GQL</b> : <b className={`method-${item.method.toLowerCase()}`}>{item.method}</b>}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, textAlign: 'left' }}>{item.name}</span>
      </button>
      <div
        style={{ position: 'absolute', right: '4px', top: '50%', transform: 'translateY(-50%)', padding: '2px', cursor: 'pointer', borderRadius: '4px', display: 'flex' }}
        onClick={(e) => { e.stopPropagation(); toggleMenu(item.id, e.currentTarget) }}
        className="collection-action-btn"
        tabIndex={0}
        aria-label={`${item.name} options`}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); toggleMenu(item.id, e.currentTarget) } }}
      >
        <MoreVertical size={14} color="var(--muted)" />
      </div>
      {menuOpenId === item.id && (
        <div ref={fitMenu} style={menuStyle} onClick={e => e.stopPropagation()}>
          <div className="ctx-menu-item" tabIndex={0} onClick={() => { onDuplicateRequest?.(item.id); setMenuOpenId(null) }}>Duplicate</div>
          {collections.length > 0 && <div className="ctx-menu-item" tabIndex={0} onClick={() => { setMoving({ kind: 'request', id: item.id, name: item.name }); setMenuOpenId(null) }}>Move to…</div>}
        </div>
      )}
      {openExamples.has(item.id) && <div className="explorer-examples" role="group" aria-label={`Examples of ${item.name}`}>
        {(examplesByRequest.get(item.id) || []).map(ex => <button key={ex.id} type="button" className="explorer-example" title={ex.name} onClick={() => openExample(ex.id)} style={shift ? { paddingLeft: 40 + shift } : undefined}>
          <span className={`example-code ${ex.status_code == null ? '' : ex.status_code < 300 ? 'ok' : ex.status_code < 400 ? 'redirect' : 'bad'}`}>{ex.status_code ?? '—'}</span>
          <span className="example-name">{ex.name}</span>
        </button>)}
      </div>}
    </div>
  }

  /** A collection's or folder's contents: folders first, then its requests. */
  const contents = (collectionId: string, parentId: string | null, depth: number) => <>
    {childFolders(folders, collectionId, parentId).map(folder => folderNode(folder, depth))}
    {requestsIn(collectionId, parentId).map(item => requestRow(item, depth, parentId))}
  </>

  const folderNode = (folder: FolderItem, depth: number) => {
    const open = openFolders.has(folder.id)
    const level = depth + 1  // this folder's level, 1 = top
    const key = `folder:${folder.id}`
    const count = requests.filter(r => r.folder_id === folder.id).length + folders.filter(f => f.parent_id === folder.id).length
    const Icon = open ? FolderOpen : Folder
    return <div className={`explorer-group explorer-folder ${open ? '' : 'collapsed'} ${dropOn === key ? 'drop-target' : ''} ${dragging?.id === folder.id ? 'dragging' : ''}${lineClass(folder.id)}`} key={folder.id}
      {...dropProps(key, folder.collection_id, folder.id)}>
      <button className={`explorer-group-heading ${menuOpenId === folder.id ? 'menu-open' : ''}`} type="button" onClick={() => openFolder(folder.id, !open)} title={folder.name}
        aria-expanded={open} {...dragProps('folder', folder.id)}
        {...reorderProps('folder', folder, folder.collection_id, folder.parent_id || null, () => childFolders(folders, folder.collection_id, folder.parent_id || null), true)}
        style={{ display: 'flex', alignItems: 'center', width: '100%', paddingRight: '8px', paddingLeft: `${10 + level * INDENT}px`, position: 'relative' }}>
        <Icon size={14} style={{ marginRight: '6px', color: 'var(--muted)', flexShrink: 0 }} />
        <div style={{ flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{folder.name}</div>
        <div style={iconButtonStyle} className="collection-action-btn" tabIndex={0} aria-label={`Add request to ${folder.name}`} title="Add request"
          onClick={(e) => { e.stopPropagation(); openFolder(folder.id); onCreateRequestInCollection?.(folder.collection_id, folder.id) }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); openFolder(folder.id); onCreateRequestInCollection?.(folder.collection_id, folder.id) } }}>
          <Plus size={14} color="var(--muted)" />
        </div>
        <div style={iconButtonStyle} className="collection-action-btn" tabIndex={0} aria-label={`${folder.name} options`}
          onClick={(e) => { e.stopPropagation(); toggleMenu(folder.id, e.currentTarget) }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); toggleMenu(folder.id, e.currentTarget) } }}>
          <MoreVertical size={14} color="var(--muted)" />
        </div>
        <span style={{ display: 'flex', alignItems: 'center' }}><ChevronDown size={14} color="var(--muted)" /></span>
        {menuOpenId === folder.id && (
          <div ref={fitMenu} style={menuStyle} onClick={e => e.stopPropagation()}>
            <div className="ctx-menu-item" tabIndex={0} onClick={() => { openFolder(folder.id); onCreateRequestInCollection?.(folder.collection_id, folder.id); setMenuOpenId(null) }}>Add request</div>
            {level < MAX_FOLDER_DEPTH && <div className="ctx-menu-item" tabIndex={0} onClick={() => openNewFolder(folder.collection_id, folder.id)}>Add folder</div>}
            <div className="ctx-menu-item" tabIndex={0} onClick={() => { onRunFolder?.(folder.collection_id, folder.id); setMenuOpenId(null) }}>Run folder</div>
            <div className="ctx-menu-item" tabIndex={0} onClick={() => { onOpenFolderSettings?.(folder.id); setMenuOpenId(null) }}>Auth &amp; scripts</div>
            <div className="ctx-menu-item" tabIndex={0} onClick={() => openRenameFolder(folder)}>Rename</div>
            {canEdit && <div className="ctx-menu-item" tabIndex={0} onClick={() => void duplicateFolder(folder.id)}>Duplicate</div>}
            <div className="ctx-menu-item" tabIndex={0} onClick={() => { setMoving({ kind: 'folder', id: folder.id, name: folder.name }); setMenuOpenId(null) }}>Move to…</div>
            <div className="ctx-menu-item danger" tabIndex={0} onClick={() => void handleDeleteFolder(folder)}>Delete</div>
          </div>
        )}
      </button>
      <div className="explorer-items">
        {open && (count ? contents(folder.collection_id, folder.id, level) : <div className="explorer-folder-empty" style={{ paddingLeft: `${26 + level * INDENT}px` }}>
          This folder is empty. <button type="button" onClick={() => onCreateRequestInCollection?.(folder.collection_id, folder.id)}>Add a request</button>
        </div>)}
      </div>
    </div>
  }

  return <aside className="rail">
    <style>{`
      /* row menus open next to their own row */
      .explorer-group-heading, .explorer-heading, .explorer-request-container { position: relative; }
      /* hidden actions take no room, so names get the full row until you hover or tab to it */
      .explorer-group-heading .collection-action-btn { display: none !important; }
      .explorer-group-heading:hover .collection-action-btn,
      .explorer-group-heading:focus-within .collection-action-btn,
      .explorer-group-heading.menu-open .collection-action-btn { display: flex !important; }
      .explorer-request-container .collection-action-btn { opacity: 0; }
      .explorer-request-container:hover .collection-action-btn,
      .collection-action-btn:focus-visible { opacity: 1; }
      .collection-action-btn:hover { background: var(--border); }
      .ctx-menu-item { padding: 6px 12px; cursor: pointer; font-size: 12px; text-align: left; color: var(--text); }
      .ctx-menu-item:hover { background: var(--surface-2); }
      .ctx-menu-item.danger { color: #ef4444; }
      .ctx-menu-sep { height: 1px; margin: 4px 0; background: var(--border); }
      .ctx-menu-label { padding: 4px 12px 2px; font-size: 10.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); text-align: left; }
      .ctx-menu-item.check { position: relative; padding-left: 26px; }
      .ctx-menu-item.check.on::before { content: '✓'; position: absolute; left: 10px; color: var(--accent); }
      .ctx-menu-note { padding: 4px 12px 2px; font-size: 11px; color: var(--muted); text-align: left; }
      .pinned-mark { flex: none; margin-left: 4px; color: var(--muted); transform: rotate(45deg); }
      .ctx-menu-item:focus-visible { outline: 1px solid var(--accent); background: var(--surface-2); }
      .explorer-heading:after { display: none !important; }
      .explorer-request-container.dragging, .explorer-folder.dragging > .explorer-group-heading { opacity: .45; }
      .explorer-request-container.drop-before, .explorer-folder.drop-before > .explorer-group-heading { box-shadow: inset 0 2px 0 var(--accent); }
      .explorer-request-container.drop-after, .explorer-folder.drop-after > .explorer-group-heading { box-shadow: inset 0 -2px 0 var(--accent); }
      .explorer-group.drop-target > .explorer-group-heading { background: color-mix(in srgb, var(--accent) 8%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent); border-radius: 4px; color: var(--bright); }
      .explorer-folder > .explorer-group-heading { font-weight: 500; }
      .explorer-folder-empty { padding: 4px 8px 6px; font-size: 11px; color: var(--muted); }
      .explorer-folder-empty button { border: 0; background: none; padding: 0; color: var(--accent); font: inherit; cursor: pointer; }
      .explorer-folder-empty button:hover { text-decoration: underline; }
    `}</style>

    <div className="new-request-split">
      <button className="new-request" onClick={onNewRequest}><Plus size={17}/> New request</button>
      {onNewGraphQL && <button className="new-request new-request-more" onClick={() => setNewMenu(o => !o)} aria-haspopup="menu" aria-expanded={newMenu} aria-label="Other request types" title="Other request types"><ChevronDown size={15}/></button>}
      {newMenu && <div className="new-request-menu" role="menu" style={{ ...menuStyle, left: 0, right: 0, top: "calc(100% + 4px)" }} onMouseLeave={() => setNewMenu(false)}>
        <div className="ctx-menu-item" role="menuitem" tabIndex={0} onClick={() => { setNewMenu(false); onNewRequest() }}><b className="method-get">HTTP</b> HTTP request</div>
        <div className="ctx-menu-item" role="menuitem" tabIndex={0} onClick={() => { setNewMenu(false); onNewGraphQL?.() }}><b className="method-gql">GQL</b> GraphQL request</div>
        {onNewWebSocket && <div className="ctx-menu-item" role="menuitem" tabIndex={0} onClick={() => { setNewMenu(false); onNewWebSocket() }}><b className="method-ws">WS</b> WebSocket request</div>}
      </div>}
    </div>
    <nav>{nav.map(({ label, icon: Icon }) => <button key={label} className={`nav-item ${activeNav === label ? 'active' : ''}`} onClick={() => { onActiveNavChange(label) }}><Icon size={16}/>{label}</button>)}</nav>
    <section className={`collection-explorer ${collectionsOpen ? '' : 'collapsed'}`}>
      <button className={`explorer-heading ${activeNav === 'Collections' ? 'active' : ''}`} type="button" aria-expanded={collectionsOpen} onClick={() => { setCollectionsOpen(value => !value); onActiveNavChange('Collections') }} style={{ display: 'flex', alignItems: 'center', width: '100%', paddingRight: '12px' }}>
        <div style={{ flex: 1, textAlign: 'left' }}>Collections</div>
        
        <div 
          style={{ display: 'flex', alignItems: 'center', marginRight: '4px', padding: '2px', cursor: 'pointer', borderRadius: '4px' }}
          onClick={(e) => { e.stopPropagation(); openCreateModal(); }}
          className="collection-action-btn"
          title="Create collection"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); openCreateModal(); } }}
        >
          <Plus size={14} color="var(--muted)" />
        </div>

        <div 
          style={{ display: 'flex', alignItems: 'center', marginRight: '4px', padding: '2px', cursor: 'pointer', borderRadius: '4px' }}
          onClick={(e) => { e.stopPropagation(); toggleMenu('collections_root', e.currentTarget); }}
          className="collection-action-btn"
          title="Collection options"
        >
          <MoreVertical size={14} color="var(--muted)" />
        </div>

        {menuOpenId === 'collections_root' && (
          <div 
            ref={fitMenu} style={{ position: 'absolute', right: '32px', top: '100%', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '4px', zIndex: 50, padding: '4px 0', boxShadow: '0 2px 8px rgba(0,0,0,0.1)', minWidth: '160px' }}
            onClick={e => e.stopPropagation()}
          >
            {canEdit && <>
              <div className="ctx-menu-item" tabIndex={0} onClick={() => { setMenuOpenId(null); openCreateModal() }}>New collection</div>
              <div className="ctx-menu-item" tabIndex={0} onClick={() => openImportModal()}>Import collection</div>
              <div className="ctx-menu-item" tabIndex={0} onClick={() => { setMenuOpenId(null); onActiveNavChange('API Check') }}>Build from API docs</div>
              <div className="ctx-menu-item" tabIndex={0} onClick={() => void addSample()}>{addingSample ? 'Adding sample…' : 'Add a sample collection'}</div>
              <div className="ctx-menu-sep" />
            </>}
            <div className="ctx-menu-item" tabIndex={0} onClick={() => { setMenuOpenId(null); setCollapsedGroups(new Set()); setCollectionsOpen(true) }}>Expand all</div>
            <div className="ctx-menu-item" tabIndex={0} onClick={() => { setMenuOpenId(null); setCollapsedGroups(new Set([...collections.map(c => c.id), 'unfiled'])) }}>Collapse all</div>
            <div className="ctx-menu-sep" />
            <div className="ctx-menu-label">Sort</div>
            <div className={`ctx-menu-item check ${sortBy === 'newest' ? 'on' : ''}`} tabIndex={0} onClick={() => pickSort('newest')}>Newest first</div>
            <div className={`ctx-menu-item check ${sortBy === 'name' ? 'on' : ''}`} tabIndex={0} onClick={() => pickSort('name')}>Name A–Z</div>
            {pins.length > 0 && <div className="ctx-menu-note">Pinned collections stay on top</div>}
          </div>
        )}

        <span style={{ display: 'flex', alignItems: 'center', transform: collectionsOpen ? 'none' : 'rotate(-90deg)', transition: 'transform 150ms ease' }}>
          <ChevronDown size={14} color="var(--muted)" />
        </span>
      </button>
      <div className="explorer-content">
        {!collections.length && !requests.length ? (
          <div className="explorer-none">
            <span>No collections yet</span>
            <CollectionActions onNew={openCreateModal} onImport={openImportModal} />
          </div>
        ) : null}
        
        {orderedCollections.map(collection => (
          <div className={`explorer-group ${collapsedGroups.has(collection.id) ? 'collapsed' : ''} ${dropOn === collection.id ? 'drop-target' : ''}`} key={collection.id} {...dropProps(collection.id, collection.id, null)}>
            <button className={`explorer-group-heading ${menuOpenId === collection.id ? 'menu-open' : ''}`} type="button" onClick={() => toggleGroup(collection.id)} title={collection.name} style={{ display: 'flex', alignItems: 'center', width: '100%', paddingRight: '8px', paddingLeft: '10px', position: 'relative' }}>
              <Folder size={14} style={{ marginRight: '6px', color: 'var(--muted)', flexShrink: 0 }} />
              <div style={{ flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{collection.name}</div>
              {pins.includes(collection.id) && <Pin size={11} className="pinned-mark" aria-label="Pinned" />}
              
              <div 
                style={{ display: 'flex', alignItems: 'center', marginLeft: '4px', padding: '2px', cursor: 'pointer', borderRadius: '4px' }}
                onClick={(e) => { e.stopPropagation(); onCreateRequestInCollection?.(collection.id) }}
                className="collection-action-btn"
                tabIndex={0}
                aria-label="Create request in collection"
                title="Create request in collection"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); onCreateRequestInCollection?.(collection.id) } }}
              >
                <Plus size={14} color="var(--muted)" />
              </div>

              <div 
                style={{ display: 'flex', alignItems: 'center', marginLeft: '4px', padding: '2px', cursor: 'pointer', borderRadius: '4px' }}
                onClick={(e) => { e.stopPropagation(); toggleMenu(collection.id, e.currentTarget) }}
                className="collection-action-btn"
                tabIndex={0}
                aria-label="Collection options"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); toggleMenu(collection.id, e.currentTarget) } }}
              >
                <MoreVertical size={14} color="var(--muted)" />
              </div>

              <span style={{ display: 'flex', alignItems: 'center' }}>
                <ChevronDown size={14} color="var(--muted)" />
              </span>

              {menuOpenId === collection.id && (
                <div 
                  ref={fitMenu} style={{ position: 'absolute', right: '12px', top: '100%', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '4px', zIndex: 50, padding: '4px 0', boxShadow: '0 2px 8px rgba(0,0,0,0.1)', minWidth: '120px' }}
                  onClick={e => e.stopPropagation()}
                >
                  {onOverviewCollection && <div className="ctx-menu-item" tabIndex={0} onClick={() => { onOverviewCollection(collection.id); setMenuOpenId(null) }}>Overview</div>}
                  {onDocsCollection && <div className="ctx-menu-item" tabIndex={0} onClick={() => { onDocsCollection(collection.id); setMenuOpenId(null) }}>View documentation</div>}
                  <div className="ctx-menu-sep" />
                  {canEdit && <div className="ctx-menu-item" tabIndex={0} onClick={() => openNewFolder(collection.id, null)}>Add folder</div>}
                  <div className="ctx-menu-item" tabIndex={0} onClick={() => { onRunCollection?.(collection.id); setMenuOpenId(null) }}>Run collection</div>
                  {onMonitorCollection && <div className="ctx-menu-item" tabIndex={0} onClick={() => { onMonitorCollection(collection.id); setMenuOpenId(null) }}>Monitor collection</div>}
                  <div className="ctx-menu-item" tabIndex={0} onClick={() => { onMockCollection?.(collection.id); setMenuOpenId(null) }}>Mock collection</div>
                  <div className="ctx-menu-sep" />
                  {onShareCollection && <div className="ctx-menu-item" tabIndex={0} onClick={() => { onShareCollection(collection.id, collection.name); setMenuOpenId(null) }}>Share…</div>}
                  {onForkCollection && <div className="ctx-menu-item" tabIndex={0} onClick={() => { onForkCollection(collection.id, collection.name); setMenuOpenId(null) }}>Fork…</div>}
                  <div className="ctx-menu-item" tabIndex={0} onClick={() => void togglePin(collection.id)}>{pins.includes(collection.id) ? 'Unpin' : 'Pin to top'}</div>
                  {canEdit && <div className="ctx-menu-item" tabIndex={0} onClick={() => void duplicateCollection(collection.id)}>Duplicate</div>}
                  {canEdit && <div className="ctx-menu-item" tabIndex={0} onClick={() => openEditModal(collection.id, collection.name)}>Rename</div>}
                  <div className="ctx-menu-item" tabIndex={0} onClick={() => { onOpenCollectionSettings?.(collection.id); setMenuOpenId(null) }}>Variables, auth &amp; scripts</div>
                  <div className="ctx-menu-item" tabIndex={0} onClick={() => { handleExport(collection.id, collection.name); setMenuOpenId(null); }}>Export collection</div>
                  {onMoveCollection && <>
                    {canEdit && <div className="ctx-menu-item" tabIndex={0} onClick={() => { onMoveCollection(collection.id, collection.name, 'move'); setMenuOpenId(null) }}>Move to workspace…</div>}
                    <div className="ctx-menu-item" tabIndex={0} onClick={() => { onMoveCollection(collection.id, collection.name, 'copy'); setMenuOpenId(null) }}>Copy to workspace…</div>
                  </>}
                  {canEdit && <>
                    <div className="ctx-menu-sep" />
                    <div className="ctx-menu-item danger" tabIndex={0} onClick={() => openDeleteModal(collection.id)}>Delete</div>
                  </>}
                </div>
              )}
            </button>
            <div className="explorer-items">
              {contents(collection.id, null, 0)}
            </div>
          </div>
        ))}

        {unfiled.length ? (
          <div className={`explorer-group ${collapsedGroups.has('unfiled') ? 'collapsed' : ''}`}>
            <button className="explorer-group-heading" type="button" onClick={() => toggleGroup('unfiled')} style={{ display: 'flex', alignItems: 'center', width: '100%', paddingRight: '8px', paddingLeft: '10px' }}>
              <Folder size={14} style={{ marginRight: '6px', color: 'var(--muted)', flexShrink: 0 }} />
              <div style={{ flex: 1, textAlign: 'left' }}>Drafts</div>
              <span style={{ display: 'flex', alignItems: 'center' }}>
                <ChevronDown size={14} color="var(--muted)" />
              </span>
            </button>
            <div className="explorer-items">
              {unfiled.map(item => requestRow(item, 0))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
    <div className="rail-bottom"><button className={`nav-item ${activeNav === 'Settings' ? 'active' : ''}`} onClick={() => onActiveNavChange('Settings')}><Settings size={16}/>Settings</button></div>

    {modalState === 'folder-create' || modalState === 'folder-rename' ? (
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }} onClick={() => setModalState(null)}>
        <div style={{ background: 'var(--surface)', padding: '20px', borderRadius: '8px', width: '320px', border: '1px solid var(--border)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }} onClick={e => e.stopPropagation()}>
          <h3 style={{ margin: '0 0 16px 0', fontSize: '14px', color: 'var(--text)', fontWeight: 600 }}>
            {modalState === 'folder-create' ? 'New folder' : 'Rename folder'}
          </h3>
          {errorMessage && <div style={{ color: '#ef4444', fontSize: '12px', marginBottom: '8px' }}>{errorMessage}</div>}
          <div style={{ marginBottom: '4px', fontSize: '12px', color: 'var(--muted)' }}>
            {modalState === 'folder-create' && folderTarget
              ? <>In {[collections.find(c => c.id === folderTarget.collectionId)?.name, ...folderPath(folders, folderTarget.parentId).map(f => f.name)].filter(Boolean).join(' / ')}</>
              : 'Folder name'}
          </div>
          <input
            autoFocus
            type="text"
            value={modalInputValue}
            maxLength={120}
            onChange={e => setModalInputValue(e.target.value)}
            disabled={isSubmitting}
            placeholder="Folder name"
            onKeyDown={e => {
              if (e.key === 'Enter' && !isSubmitting) void handleFolderSave()
              else if (e.key === 'Escape') setModalState(null)
            }}
            style={{ width: '100%', padding: '8px', border: '1px solid var(--border)', borderRadius: '4px', marginBottom: '20px', boxSizing: 'border-box', background: 'var(--bg)', color: 'var(--text)' }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button onClick={() => setModalState(null)} disabled={isSubmitting} style={{ padding: '6px 12px', background: 'transparent', border: '1px solid var(--border)', borderRadius: '4px', cursor: 'pointer', color: 'var(--text)' }}>Cancel</button>
            <button onClick={() => void handleFolderSave()} disabled={isSubmitting || !modalInputValue.trim()} style={{ padding: '6px 12px', background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: '4px', cursor: modalInputValue.trim() && !isSubmitting ? 'pointer' : 'not-allowed', opacity: modalInputValue.trim() && !isSubmitting ? 1 : 0.7 }}>
              {modalState === 'folder-create' ? 'Create folder' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    ) : null}

    {moving && <MoveToModal item={moving} collections={collections} folders={folders} requests={requests}
      onClose={() => setMoving(null)}
      onMove={async (collectionId, folderId) => { const item = moving; setMoving(null); await moveTo(item, collectionId, folderId) }} />}

    {modalState === 'create' || modalState === 'edit' ? (
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }} onClick={() => setModalState(null)}>
        <div style={{ background: 'var(--surface)', padding: '20px', borderRadius: '8px', width: '320px', border: '1px solid var(--border)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }} onClick={e => e.stopPropagation()}>
          <h3 style={{ margin: '0 0 16px 0', fontSize: '14px', color: 'var(--text)', fontWeight: 600 }}>
            {modalState === 'create' ? 'New collection' : 'Rename collection'}
          </h3>
          {errorMessage && <div style={{ color: '#ef4444', fontSize: '12px', marginBottom: '8px' }}>{errorMessage}</div>}
          <div style={{ marginBottom: '4px', fontSize: '12px', color: 'var(--muted)' }}>
            {modalState === 'create' ? 'Collection name' : 'Current collection name'}
          </div>
          <input
            autoFocus
            type="text"
            value={modalInputValue}
            onChange={e => setModalInputValue(e.target.value)}
            disabled={isSubmitting}
            onKeyDown={e => {
              if (e.key === 'Enter' && !isSubmitting) {
                modalState === 'create' ? handleCreate() : handleEdit();
              } else if (e.key === 'Escape') {
                setModalState(null);
              }
            }}
            style={{ width: '100%', padding: '8px', border: '1px solid var(--border)', borderRadius: '4px', marginBottom: '20px', boxSizing: 'border-box', background: 'var(--bg)', color: 'var(--text)' }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button onClick={() => setModalState(null)} disabled={isSubmitting} style={{ padding: '6px 12px', background: 'transparent', border: '1px solid var(--border)', borderRadius: '4px', cursor: 'pointer', color: 'var(--text)' }}>Cancel</button>
            <button onClick={modalState === 'create' ? handleCreate : handleEdit} disabled={isSubmitting || !modalInputValue.trim()} style={{ padding: '6px 12px', background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: '4px', cursor: modalInputValue.trim() && !isSubmitting ? 'pointer' : 'not-allowed', opacity: modalInputValue.trim() && !isSubmitting ? 1 : 0.7 }}>
              {modalState === 'create' ? 'Create collection' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    ) : null}

    {modalState === 'delete' ? (
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }} onClick={() => setModalState(null)}>
        <div style={{ background: 'var(--surface)', padding: '20px', borderRadius: '8px', width: '360px', border: '1px solid var(--border)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }} onClick={e => e.stopPropagation()}>
          <h3 style={{ margin: '0 0 16px 0', fontSize: '14px', color: 'var(--text)', fontWeight: 600 }}>Delete collection "{collections.find(c => c.id === activeCollectionId)?.name}"?</h3>
          <p style={{ margin: '0 0 8px 0', fontSize: '13px', color: 'var(--text)' }}>The requests inside this collection will become ungrouped drafts{folders.some(f => f.collection_id === activeCollectionId) ? ' and its folders will be removed' : ''}.</p>
          <p style={{ margin: '0 0 20px 0', fontSize: '13px', color: 'var(--muted)' }}>This action cannot be undone.</p>
          
          {errorMessage && <div style={{ color: '#ef4444', fontSize: '12px', marginBottom: '16px' }}>{errorMessage}</div>}
          
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button onClick={() => setModalState(null)} disabled={isSubmitting} style={{ padding: '6px 12px', background: 'transparent', border: '1px solid var(--border)', borderRadius: '4px', cursor: 'pointer', color: 'var(--text)' }}>Cancel</button>
            <button onClick={handleDelete} disabled={isSubmitting} style={{ padding: '6px 12px', background: '#ef4444', color: '#fff', border: 'none', borderRadius: '4px', cursor: isSubmitting ? 'not-allowed' : 'pointer', opacity: isSubmitting ? 0.7 : 1 }}>Delete collection</button>
          </div>
        </div>
      </div>
    ) : null}

    <ImportModal 
      isOpen={modalState === 'import'} 
      onClose={() => setModalState(null)} 
      onSuccess={() => { setModalState(null); onRefresh?.(); }} 
      collections={collections} 
    />
  </aside>
}
