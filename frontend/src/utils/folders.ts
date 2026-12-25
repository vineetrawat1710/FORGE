import type { RequestAuthorization } from '../RequestEditor'
import type { CollectionSummary, FolderItem, RequestItem } from '../types/api'

export const MAX_FOLDER_DEPTH = 5

type Ordered = { created_at?: string; position?: number | null }

/** Sidebar order, the same on the server (runner, export): dragged items by position, then the rest oldest first. */
export const bySidebarOrder = (a: Ordered, b: Ordered) => {
  const pa = a.position ?? null, pb = b.position ?? null
  if (pa !== null && pb !== null && pa !== pb) return pa - pb
  if ((pa === null) !== (pb === null)) return pa === null ? 1 : -1
  return String(a.created_at || '').localeCompare(String(b.created_at || ''))
}
const byCreated = bySidebarOrder

/** Folders directly inside a collection (parentId null) or inside a folder, in sidebar order. */
export function childFolders(folders: FolderItem[], collectionId: string, parentId: string | null): FolderItem[] {
  return folders.filter(f => f.collection_id === collectionId && (f.parent_id || null) === parentId).sort(byCreated)
}

/** The folder and its parents, outermost first. */
export function folderPath(folders: FolderItem[], folderId: string | null | undefined): FolderItem[] {
  const out: FolderItem[] = []
  const seen = new Set<string>()
  let id = folderId || null
  while (id && !seen.has(id) && out.length <= MAX_FOLDER_DEPTH) {
    seen.add(id)
    const folder = folders.find(f => f.id === id)
    if (!folder) break
    out.unshift(folder)
    id = folder.parent_id
  }
  return out
}

/** Every folder of a collection in sidebar order, with its depth (0 = top level). */
export function flatFolders(folders: FolderItem[], collectionId: string): { folder: FolderItem; depth: number }[] {
  const out: { folder: FolderItem; depth: number }[] = []
  const walk = (parentId: string | null, depth: number) => {
    for (const folder of childFolders(folders, collectionId, parentId)) {
      out.push({ folder, depth })
      walk(folder.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

/** The folder and every folder under it. */
export function subtreeIds(folders: FolderItem[], folderId: string): Set<string> {
  const ids = new Set([folderId])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders) if (f.parent_id && ids.has(f.parent_id) && !ids.has(f.id)) { ids.add(f.id); grew = true }
  }
  return ids
}

/** How many levels a folder has under it, itself included. */
export function folderHeight(folders: FolderItem[], folderId: string): number {
  const kids = folders.filter(f => f.parent_id === folderId)
  return 1 + Math.max(0, ...kids.map(k => folderHeight(folders, k.id)))
}

/** Requests of a collection (or one folder and everything under it) in run order: folder by folder, as the sidebar groups them. */
export function requestsInOrder(requests: RequestItem[], folders: FolderItem[], collectionId: string, folderId: string | null = null): RequestItem[] {
  const out: RequestItem[] = []
  const inFolder = (id: string | null) => requests
    .filter(r => r.collection_id === collectionId && ((r.folder_id && folders.some(f => f.id === r.folder_id && f.collection_id === collectionId)) ? r.folder_id : null) === id)
    .sort(byCreated)  // sidebar order: the runner runs them as they are listed
  const walk = (id: string | null) => {  // folders first, then the loose requests: as the sidebar shows them
    for (const folder of childFolders(folders, collectionId, id)) walk(folder.id)
    out.push(...inFolder(id))
  }
  walk(folderId)
  return out
}

export type InheritSource = { kind: 'folder' | 'collection'; id: string; name: string; auth: RequestAuthorization | null }

/** Where "Inherit auth from parent" gets its auth: the nearest folder with auth of its own, else the collection. */
export function inheritedAuthSource(folders: FolderItem[], collection: CollectionSummary | null | undefined, folderId: string | null | undefined): InheritSource | null {
  if (!collection) return null
  const path = folderPath(folders, folderId).filter(f => f.collection_id === collection.id)
  for (let i = path.length - 1; i >= 0; i--) {
    const auth = path[i].auth
    if (auth && auth.type && auth.type !== 'inherit') return { kind: 'folder', id: path[i].id, name: path[i].name, auth }
  }
  return { kind: 'collection', id: collection.id, name: collection.name, auth: collection.auth || null }
}
