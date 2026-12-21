import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { CollectionSummary, EnvironmentSummary, ExampleSummary, FolderItem, RequestItem } from '../types/api'

export function useWorkspaceData() {
  const [collections, setCollections] = useState<CollectionSummary[]>([])
  const [requests, setRequests] = useState<RequestItem[]>([])
  const [folders, setFolders] = useState<FolderItem[]>([])
  const [environments, setEnvironments] = useState<EnvironmentSummary[]>([])
  const [examples, setExamples] = useState<ExampleSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [nextCollections, nextRequests, nextEnvironments, nextExamples, nextFolders] = await Promise.all([
        api.collections.list(),
        api.requests.list(),
        api.environments.list(),
        api.examples.listAll().catch(() => [] as ExampleSummary[]),  // optional: never blocks the workspace
        api.folders.list().catch(() => [] as FolderItem[]),
      ])
      setFolders(nextFolders)
      setExamples(nextExamples)
      setCollections(nextCollections as CollectionSummary[])
      setRequests(nextRequests as RequestItem[])
      setEnvironments(nextEnvironments as EnvironmentSummary[])
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to load workspace data.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return { collections, requests, folders, environments, examples, loading, error, setError, load }
}
