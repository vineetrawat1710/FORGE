import type { AgentResult, ExecutionResult, CollectionVariable, StoredCookie, ExampleSummary, RequestExample, ExampleInput, MockSummary, MockDetail, WriteTestsResult, OpenAPIPreviewResponse, FolderItem, WorkspaceSummary, WorkspaceDetail, WorkspaceRole, WorkspaceMember, WorkspaceInvite, WorkspaceActivity, MyInvite, InvitePreview, SavedRun, SavedRunDetail, RunReport, ApiCheck, ApiCheckSummary, ApiCheckFix, MonitorItem, NotificationItem, CollectionDocs, DocsDraft, CollectionOverview, ForkCompare } from './types/api'
import { helperReady, helperSend, type RelayJob } from './localHelper'
const API_BASE = import.meta.env.VITE_API_BASE_URL || ''

// The workspace the app is showing: sent with every call, so the server answers for that workspace.
const WORKSPACE_KEY = 'forge_workspace_id'
export const currentWorkspaceId = () => localStorage.getItem(WORKSPACE_KEY) || ''
export const setCurrentWorkspaceId = (id: string | null) => { if (id) localStorage.setItem(WORKSPACE_KEY, id); else localStorage.removeItem(WORKSPACE_KEY) }

export type ApiEnvelope<T> = { success?: boolean; data?: T; message?: string; request_id?: string }
export type RunTest = { name: string; passed: boolean; skipped?: boolean; error?: string | null }
export type RunResult = { iteration: number; request_id: string; name: string; method: string; url: string; status_code: number | null; duration_ms: number; response_size: number | null; error: string | null; script_error: string | null; tests: RunTest[]; passed: number; failed: number }
export type RunSummary = { run_id?: string | null; collection_name: string; environment: string | null; iterations: number; total_requests: number; failed_requests: number; tests_passed: number; tests_failed: number; duration_ms: number; stopped_early: string | null }
export type RunEvent =
  | { type: 'start'; collection: string; environment: string | null; iterations: number; requests: { id: string; name: string; method: string }[] }
  | ({ type: 'result' } & RunResult)
  | { type: 'done'; summary: RunSummary }
  | { type: 'error'; message: string }
export type CheckEvent = RunEvent | { type: 'status'; message: string } | { type: 'report'; check: ApiCheck }
export type Token = { access_token: string; refresh_token: string; token_type: string }
type ErrorField = { field?: string; message?: string }
type ValidationDetail = { loc?: Array<string | number>; msg?: string }
type ApiErrorPayload = {
  error?: { fields?: ErrorField[]; message?: string }
  detail?: string | ValidationDetail[]
}

type ApiRequestOptions = RequestInit & { skipAuth?: boolean; noRetry?: boolean; timeoutMs?: number }

function unwrap<T>(payload: ApiEnvelope<T> | T): T {
  if (payload && typeof payload === 'object' && 'data' in payload && payload.data !== undefined) return payload.data as T
  return payload as T
}
function errorMessage(payload: ApiErrorPayload): string {
  const fields = payload.error?.fields
  if (Array.isArray(fields) && fields.length) return fields.map(field => `${field.field || 'field'}: ${field.message || 'Invalid value'}`).join(' ')
  if (Array.isArray(payload.detail)) return payload.detail.map(item => `${(item.loc || []).join('.') || 'field'}: ${item.msg || 'Invalid value'}`).join(' ')
  return payload.error?.message || (typeof payload.detail === 'string' ? payload.detail : undefined) || 'The API request failed.'
}

function logoutOnUnauthorized() {
  if (localStorage.getItem('api_studio_access_token')) {
    localStorage.removeItem('api_studio_access_token')
    localStorage.removeItem('api_studio_refresh_token')
    window.location.reload()
  }
}

async function refreshAccessToken(): Promise<boolean> {
  const refresh = localStorage.getItem('api_studio_refresh_token')
  if (!refresh) return false

  try {
    const token = await request<Token>('/api/v1/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: refresh }),
      skipAuth: true,
      noRetry: true,
    })
    localStorage.setItem('api_studio_access_token', token.access_token)
    localStorage.setItem('api_studio_refresh_token', token.refresh_token)
    return true
  } catch {
    return false
  }
}

async function request<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { skipAuth, noRetry, timeoutMs = 10000, ...fetchOptions } = options
  const headers = new Headers(fetchOptions.headers)
  headers.set('Content-Type', 'application/json')

  if (!skipAuth) {
    const access = localStorage.getItem('api_studio_access_token')
    if (access) headers.set('Authorization', `Bearer ${access}`)
    const ws = currentWorkspaceId()
    if (ws && !headers.has('X-Workspace-Id')) headers.set('X-Workspace-Id', ws)
  }

  const controller = new AbortController(); const timeout = window.setTimeout(() => controller.abort(), timeoutMs)
  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, { ...fetchOptions, headers, signal: controller.signal })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw new Error(timeoutMs > 10000 ? 'This took too long and was cancelled. Try again or simplify the request.' : 'The backend took too long to respond. Check that PostgreSQL is running.')
    throw error
  } finally {
    window.clearTimeout(timeout)
  }

  if (response.status === 204) return undefined as T
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    if (response.status === 401 && !noRetry) {
      const refreshed = await refreshAccessToken()
      if (refreshed) {
        return request<T>(path, { ...options, noRetry: true })
      }
      logoutOnUnauthorized()
    }
    const message = errorMessage(payload)
    const error = new Error(message) as Error & { details?: unknown; status?: number }
    error.details = (payload as { error?: { details?: unknown } }).error?.details
    error.status = response.status
    throw error
  }

  return unwrap(payload)
}

const body = (value: unknown): RequestInit => ({ body: JSON.stringify(value) })

/** A streamed run (collection runner, API check): POST, then NDJSON events as they arrive. When the local helper
 * is ready the server may also stream `relay` jobs (requests to localhost); the helper sends them from this computer. */
export async function streamEvents<E>(
  path: string,
  payload: unknown,
  onEvent: (event: E) => void,
  signal?: AbortSignal,
  retried = false,
): Promise<void> {
  const useHelper = await helperReady().catch(() => false)
  const headers = new Headers({ 'Content-Type': 'application/json' })
  const access = localStorage.getItem('api_studio_access_token')
  if (access) headers.set('Authorization', `Bearer ${access}`)
  const ws = currentWorkspaceId()
  if (ws) headers.set('X-Workspace-Id', ws)
  const url = `${API_BASE}${path}${useHelper ? (path.includes('?') ? '&' : '?') + 'helper=true' : ''}`
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal })
  if (!response.ok) {
    if (response.status === 401 && !retried && await refreshAccessToken()) return streamEvents(path, payload, onEvent, signal, true)
    throw new Error(errorMessage(await response.json().catch(() => ({}))))
  }
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done })
    let newline: number
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      const event = JSON.parse(line) as { type: string } & Record<string, unknown>
      if (event.type === 'relay') {
        const answer = await helperSend(event as unknown as RelayJob)
        await request(`/api/v1/relay/${encodeURIComponent(String(event.id))}`, { method: 'POST', body: JSON.stringify(answer), timeoutMs: 60000 })
      } else onEvent(event as unknown as E)
    }
    if (done) break
  }
}

/** Collection runner: start, result..., done (with the saved run's id). */
export function runCollection(collectionId: string, options: unknown, onEvent: (event: RunEvent) => void, signal?: AbortSignal): Promise<void> {
  return streamEvents<RunEvent>(`/api/v1/collections/${collectionId}/run`, options, onEvent, signal)
}

/** API check run: the runner's events, then `status` and the finished `report`. */
export function runApiCheck(checkId: string, options: { values: Record<string, string>; include_destructive: boolean; only?: string[] | null }, onEvent: (event: CheckEvent) => void, signal?: AbortSignal): Promise<void> {
  return streamEvents<CheckEvent>(`/api/v1/checks/${checkId}/run`, options, onEvent, signal)
}
/** Send through the Forge local helper: the server streams `relay` jobs for hops to localhost or the local
 * network, the helper sends them from this computer, and the answers go back to the same run. */
export function executeWithHelper(draft: unknown): Promise<ExecutionResult> {
  return streamWithHelper<ExecutionResult>('/api/v1/requests/execute/stream', draft)
}

/** Same protocol for any call that may send requests (the AI agents): relay jobs go to the helper. */
async function streamWithHelper<T>(path: string, payload: unknown, retried = false): Promise<T> {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  const access = localStorage.getItem('api_studio_access_token')
  if (access) headers.set('Authorization', `Bearer ${access}`)
  const ws = currentWorkspaceId()
  if (ws) headers.set('X-Workspace-Id', ws)
  const response = await fetch(`${API_BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(payload) })
  if (!response.ok) {
    if (response.status === 401 && !retried && await refreshAccessToken()) return streamWithHelper<T>(path, payload, true)
    throw new Error(errorMessage(await response.json().catch(() => ({}))))
  }
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done })
    let newline: number
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      const event = JSON.parse(line) as ({ type: 'relay' } & RelayJob) | { type: 'result'; data: T } | { type: 'error'; status: number; body: ApiErrorPayload & { error?: { details?: unknown } } }
      if (event.type === 'relay') {
        const answer = await helperSend(event)
        await request(`/api/v1/relay/${encodeURIComponent(event.id)}`, { method: 'POST', body: JSON.stringify(answer), timeoutMs: 60000 })
      } else if (event.type === 'result') {
        return event.data
      } else if (event.type === 'error') {
        const error = new Error(errorMessage(event.body)) as Error & { details?: unknown; status?: number }
        error.details = event.body.error?.details
        error.status = event.status
        throw error
      }
    }
    if (done) break
  }
  throw new Error('The send ended without a result.')
}

export const api = {
  auth: { register: (value: unknown) => request('/api/v1/auth/register', { method: 'POST', ...body(value) }), login: (value: unknown) => request<Token>('/api/v1/auth/login', { method: 'POST', ...body(value) }), refresh: (value: unknown) => request<Token>('/api/v1/auth/refresh', { method: 'POST', ...body(value) }), me: () => request<{ id: string; email: string; username: string; created_at?: string; has_password?: boolean; linked_providers?: string[] }>('/api/v1/auth/me'),
    providers: () => request<{ providers: string[] }>('/api/v1/auth/oauth/providers'),
    exchange: (ticket: string) => request<Token>('/api/v1/auth/oauth/exchange', { method: 'POST', ...body({ ticket }) }),
    updateMe: (value: { username: string }) => request<{ id: string; email: string; username: string }>('/api/v1/auth/me', { method: 'PATCH', ...body(value) }),
    changePassword: (value: { current_password: string; new_password: string }) => request('/api/v1/auth/change-password', { method: 'POST', ...body(value) }),
    deleteAccount: (value: { password: string }) => request('/api/v1/auth/delete-account', { method: 'POST', ...body(value) }) },
  mocks: {
    list: () => request<MockSummary[]>('/api/v1/mocks'),
    get: (id: string) => request<MockDetail>(`/api/v1/mocks/${id}`),
    create: (payload: { collection_id: string; name?: string; delay_ms?: number; is_private?: boolean }) => request<MockDetail>('/api/v1/mocks', { method: 'POST', ...body(payload) }),
    update: (id: string, payload: { name?: string; delay_ms?: number; is_active?: boolean; is_private?: boolean; regenerate_key?: boolean }) => request<MockDetail>(`/api/v1/mocks/${id}`, { method: 'PATCH', ...body(payload) }),
    clearCalls: (id: string) => request<null>(`/api/v1/mocks/${id}/calls`, { method: 'DELETE' }),
    remove: (id: string) => request<null>(`/api/v1/mocks/${id}`, { method: 'DELETE' }),
  },
  examples: {
    listAll: () => request<ExampleSummary[]>('/api/v1/examples'),
    get: (id: string) => request<RequestExample>(`/api/v1/examples/${id}`),
    create: (requestId: string, payload: ExampleInput) => request<RequestExample>(`/api/v1/requests/${requestId}/examples`, { method: 'POST', ...body(payload) }),
    update: (id: string, payload: Partial<ExampleInput>) => request<RequestExample>(`/api/v1/examples/${id}`, { method: 'PATCH', ...body(payload) }),
    remove: (id: string) => request<null>(`/api/v1/examples/${id}`, { method: 'DELETE' }),
  },
  oauth2: {
    builtin: () => request<{ providers: Record<string, { label: string; scope: string }> }>('/api/v1/oauth2/builtin'),
    authorizeUrl: (payload: { auth_url: string; client_id: string; scope: string; audience: string; redirect_uri: string; state: string; code_challenge: string; collection_id: string | null; builtin?: string | null }) =>
      request<{ url: string }>('/api/v1/oauth2/authorize-url', { method: 'POST', ...body(payload) }),
    prepareLocal: (payload: Record<string, unknown>) => request<{ url: string; body: string; headers: Record<string, string> }>('/api/v1/oauth2/token/local', { method: 'POST', ...body(payload) }),
    readAnswer: (payload: { status: number; body: string }) => request<{ access_token: string; token_type: string | null; expires_in: number | null; expires_at: number | null; refresh_token: string | null; scope: string | null }>('/api/v1/oauth2/token/read', { method: 'POST', ...body(payload) }),
    token: (payload: { grant_type: 'client_credentials' | 'password' | 'authorization_code' | 'refresh_token'; token_url: string; client_id: string; client_secret: string; scope?: string; username?: string; password?: string; client_auth: 'header' | 'body'; collection_id: string | null; code?: string; code_verifier?: string; redirect_uri?: string; refresh_token?: string; builtin?: string | null }) =>
      request<{ access_token: string; token_type: string | null; expires_in: number | null; expires_at: number | null; refresh_token: string | null; scope: string | null }>('/api/v1/oauth2/token', { method: 'POST', ...body(payload) }),
  },
  cookies: {
    get: () => request<{ cookies: StoredCookie[] }>('/api/v1/cookies'),
    replace: (cookies: StoredCookie[]) => request<{ cookies: StoredCookie[] }>('/api/v1/cookies', { method: 'PUT', ...body({ cookies }) }),
  },
  globals: {
    get: () => request<{ variables: CollectionVariable[] }>('/api/v1/globals'),
    replace: (variables: CollectionVariable[]) => request<{ variables: CollectionVariable[] }>('/api/v1/globals', { method: 'PUT', ...body({ variables }) }),
  },
  collections: { list: () => request('/api/v1/collections'), get: (id: string) => request(`/api/v1/collections/${id}`), create: (value: unknown) => request('/api/v1/collections', { method: 'POST', ...body(value) }), update: (id: string, value: unknown) => request(`/api/v1/collections/${id}`, { method: 'PATCH', ...body(value) }), remove: (id: string) => request(`/api/v1/collections/${id}`, { method: 'DELETE' }), favorite: (id: string, active: boolean) => request(`/api/v1/collections/${id}/favorite`, { method: active ? 'POST' : 'DELETE' }), duplicate: (id: string) => request<{ collection_id: string; name: string; requests: number; folders: number }>(`/api/v1/collections/${id}/duplicate`, { method: 'POST', timeoutMs: 60000 }), pins: () => request<string[]>('/api/v1/collections/pins'), pin: (id: string, on: boolean) => request<string[]>(`/api/v1/collections/${id}/pin`, { method: on ? 'POST' : 'DELETE' }), overview: (id: string) => request<CollectionOverview>(`/api/v1/collections/${id}/overview`),
    fork: (id: string, value: { workspace_id?: string | null; name?: string }) => request<{ collection_id: string; workspace_id: string; name: string }>(`/api/v1/collections/${id}/fork`, { method: 'POST', timeoutMs: 60000, ...body(value) }),
    forks: (id: string) => request<{ id: string; name: string; by: string | null; workspace: string | null; forked_at: string | null }[]>(`/api/v1/collections/${id}/forks`),
    compare: (id: string) => request<ForkCompare>(`/api/v1/collections/${id}/compare`, { timeoutMs: 30000 }),
    merge: (id: string, keys?: string[]) => request<{ applied: number }>(`/api/v1/collections/${id}/merge`, { method: 'POST', timeoutMs: 60000, ...body(keys ? { keys } : {}) }),
    pull: (id: string, keys?: string[]) => request<{ applied: number }>(`/api/v1/collections/${id}/pull`, { method: 'POST', timeoutMs: 60000, ...body(keys ? { keys } : {}) }) },
  folders: { list: () => request<FolderItem[]>('/api/v1/folders'), create: (value: { collection_id: string; parent_id?: string | null; name: string }) => request<FolderItem>('/api/v1/folders', { method: 'POST', ...body(value) }), update: (id: string, value: unknown) => request<FolderItem>(`/api/v1/folders/${id}`, { method: 'PATCH', ...body(value) }), remove: (id: string) => request<{ requests_deleted: number }>(`/api/v1/folders/${id}`, { method: 'DELETE' }), place: (id: string, value: { collection_id: string; parent_id: string | null; before_id: string | null }) => request<FolderItem>(`/api/v1/folders/${id}/place`, { method: 'POST', ...body(value) }), placeRequest: (id: string, value: { collection_id: string; folder_id: string | null; before_id: string | null }) => request<{ placed: boolean }>(`/api/v1/folders/requests/${id}/place`, { method: 'POST', ...body(value) }), duplicate: (id: string) => request<{ folder_id: string; name: string; requests: number; folders: number }>(`/api/v1/folders/${id}/duplicate`, { method: 'POST', timeoutMs: 60000 }) },
  requests: { list: () => request('/api/v1/requests'), get: (id: string) => request(`/api/v1/requests/${id}`), create: (value: unknown, workspaceId?: string) => request('/api/v1/requests', { method: 'POST', ...body(value), ...(workspaceId ? { headers: { 'X-Workspace-Id': workspaceId } } : {}) }), duplicate: (id: string, value?: unknown) => request(`/api/v1/requests/${id}/duplicate`, { method: 'POST', ...(value ? body(value) : {}) }), update: (id: string, value: unknown) => request(`/api/v1/requests/${id}`, { method: 'PATCH', ...body(value) }), remove: (id: string) => request(`/api/v1/requests/${id}`, { method: 'DELETE' }), executeDraft: (value: unknown) => request<ExecutionResult>('/api/v1/requests/execute', { method: 'POST', timeoutMs: 330000, ...body(value) }), execute: (id: string, value?: unknown) => request(`/api/v1/requests/${id}/execute`, { method: 'POST', ...body(value || {}) }), history: (id: string) => request(`/api/v1/requests/${id}/history`) },
  environments: { list: () => request('/api/v1/environments'), get: (id: string) => request<any>(`/api/v1/environments/${id}`), create: (value: unknown) => request('/api/v1/environments', { method: 'POST', ...body(value) }), update: (id: string, value: unknown) => request(`/api/v1/environments/${id}`, { method: 'PATCH', ...body(value) }), remove: (id: string) => request(`/api/v1/environments/${id}`, { method: 'DELETE' }), activate: (id: string) => request(`/api/v1/environments/${id}/activate`, { method: 'POST' }), deactivate: () => request('/api/v1/environments/deactivate', { method: 'POST' }) },
  history: {
    list: (params?: any) => {
      const query = new URLSearchParams()
      if (params) {
        Object.entries(params).forEach(([k, v]) => {
          if (v !== undefined && v !== null) {
            if (Array.isArray(v)) {
              v.forEach(val => query.append(k, String(val)))
            } else {
              query.append(k, String(v))
            }
          }
        })
      }
      return request(`/api/v1/history?${query.toString()}`)
    },
    get: (id: string) => request(`/api/v1/history/${id}`),
    replay: (id: string) => request(`/api/v1/history/${id}/replay`, { method: 'POST' }),
    remove: (id: string) => request(`/api/v1/history/${id}`, { method: 'DELETE' }),
    clear: (failedOnly = false) => request<{ deleted: number }>(`/api/v1/history${failedOnly ? '?failed_only=true' : ''}`, { method: 'DELETE' }),
  },
  runs: {
    list: (params: { collection_id?: string; monitor_id?: string; limit?: number } = {}) => {
      const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]))
      return request<SavedRun[]>(`/api/v1/runs${q.toString() ? `?${q}` : ''}`)
    },
    get: (id: string) => request<SavedRunDetail>(`/api/v1/runs/${id}`),
    explain: (id: string) => request<RunReport>(`/api/v1/runs/${id}/explain`, { method: 'POST', timeoutMs: 90000 }),
    remove: (id: string) => request<void>(`/api/v1/runs/${id}`, { method: 'DELETE' }),
  },
  checks: {
    list: () => request<ApiCheckSummary[]>('/api/v1/checks'),
    get: (id: string) => request<ApiCheck>(`/api/v1/checks/${id}`),
    read: (value: { url?: string; content?: string; filename?: string }) => request<ApiCheck>('/api/v1/checks/read', { method: 'POST', timeoutMs: 240000, ...body(value) }),
    fix: (id: string) => request<ApiCheckFix>(`/api/v1/checks/${id}/fix`, { method: 'POST', timeoutMs: 180000 }),
    remove: (id: string) => request<void>(`/api/v1/checks/${id}`, { method: 'DELETE' }),
  },
  monitors: {
    list: (collectionId?: string) => request<MonitorItem[]>(`/api/v1/monitors${collectionId ? `?collection_id=${collectionId}` : ''}`),
    get: (id: string) => request<MonitorItem>(`/api/v1/monitors/${id}`),
    create: (value: { collection_id: string; name?: string; interval_minutes: number; environment_id?: string | null; webhook_url?: string | null; notify?: string }) =>
      request<MonitorItem>('/api/v1/monitors', { method: 'POST', ...body(value) }),
    update: (id: string, value: Partial<{ name: string; interval_minutes: number; environment_id: string | null; webhook_url: string | null; notify: string; active: boolean }>) =>
      request<MonitorItem>(`/api/v1/monitors/${id}`, { method: 'PATCH', ...body(value) }),
    remove: (id: string) => request<void>(`/api/v1/monitors/${id}`, { method: 'DELETE' }),
    runNow: (id: string) => request<{ monitor: MonitorItem; run_id: string | null }>(`/api/v1/monitors/${id}/run`, { method: 'POST', timeoutMs: 190000 }),
  },
  docs: {
    get: (collectionId: string) => request<CollectionDocs>(`/api/v1/collections/${collectionId}/docs`),
    save: (collectionId: string, value: { overview?: string | null; descriptions?: Record<string, string> }) =>
      request<{ saved: number }>(`/api/v1/collections/${collectionId}/docs`, { method: 'PUT', ...body(value) }),
    draft: (collectionId: string) => request<DocsDraft>(`/api/v1/collections/${collectionId}/docs/draft`, { method: 'POST', timeoutMs: 180000 }),
    publish: (collectionId: string) => request<{ public_id: string }>(`/api/v1/collections/${collectionId}/docs/publish`, { method: 'POST' }),
    unpublish: (collectionId: string) => request<void>(`/api/v1/collections/${collectionId}/docs/publish`, { method: 'DELETE' }),
    public: (publicId: string) => request<CollectionDocs>(`/api/v1/public/docs/${encodeURIComponent(publicId)}`, { skipAuth: true, noRetry: true }),
  },
  notifications: {
    list: () => request<{ unread: number; items: NotificationItem[] }>('/api/v1/notifications'),
    read: (id?: string) => request<void>('/api/v1/notifications/read', { method: 'POST', ...body(id ? { id } : {}) }),
  },
  ai: { 
    // With the Forge local helper running, the AI's sends to localhost go from this computer (like Send does)
    agent: async (value: unknown) => (await helperReady()) ? streamWithHelper<AgentResult>('/api/v1/ai/agent/stream', value) : request<AgentResult>('/api/v1/ai/agent', { method: 'POST', timeoutMs: 190000, ...body(value) }),
    workspaceAgent: async (value: unknown) => (await helperReady()) ? streamWithHelper<AgentResult>('/api/v1/ai/workspace-agent/stream', value) : request<AgentResult>('/api/v1/ai/workspace-agent', { method: 'POST', timeoutMs: 190000, ...body(value) }),
    chat: (value: unknown) => request('/api/v1/ai/chat', { method: 'POST', ...body(value) }), 
    generateRequest: (value: unknown) => request('/api/v1/ai/generate-request', { method: 'POST', ...body(value) }), 
    diagnose: (payload: { request: unknown; response: unknown }) => request<import('./components/dashboard/Diagnosis').Diagnosis>('/api/v1/ai/diagnose', { method: 'POST', ...body(payload) }),
    websocket: (value: { mode: 'explain' | 'write'; url: string; messages: Array<{ dir: string; data: string }>; prompt?: string | null }) =>
      request<{ title?: string; points?: Array<{ kind: string; text: string }>; message?: string; format?: 'json' | 'text'; explanation?: string }>('/api/v1/ai/websocket', { method: 'POST', timeoutMs: 90000, ...body(value) }),
    graphqlQuery: (value: { prompt: string; schema_sdl: string; query?: string | null; errors?: string[] }) => request<{ query: string; variables: string; explanation: string }>('/api/v1/ai/graphql-query', { method: 'POST', timeoutMs: 90000, ...body(value) }),
    writeTests: (value: unknown) => request<WriteTestsResult>('/api/v1/ai/write-tests', { method: 'POST', timeoutMs: 90000, ...body(value) }),
    explainResponse: (value: unknown) => request('/api/v1/ai/explain-response', { method: 'POST', ...body(value) }), 
    generateCode: (value: unknown) => request('/api/v1/ai/generate-code', { method: 'POST', ...body(value) }), 
    document: (value: unknown) => request('/api/v1/ai/document', { method: 'POST', ...body(value) }), 
    search: (value: unknown) => request('/api/v1/ai/search', { method: 'POST', ...body(value) }),
    conversations: {
      list: (agentType?: string) => request(`/api/v1/ai/conversations${agentType ? `?agent_type=${agentType}` : ''}`),
      create: (value: unknown) => request('/api/v1/ai/conversations', { method: 'POST', ...body(value) }),
      get: (id: string) => request(`/api/v1/ai/conversations/${id}`),
      remove: (id: string) => request(`/api/v1/ai/conversations/${id}`, { method: 'DELETE' }),
    }
  },
  workspaces: {
    list: () => request<WorkspaceSummary[]>('/api/v1/workspaces'),
    create: (value: { name: string; description?: string | null }) => request<WorkspaceSummary>('/api/v1/workspaces', { method: 'POST', ...body(value) }),
    get: (id: string) => request<WorkspaceDetail>(`/api/v1/workspaces/${id}`),
    update: (id: string, value: { name?: string; description?: string | null }) => request<WorkspaceSummary>(`/api/v1/workspaces/${id}`, { method: 'PATCH', ...body(value) }),
    remove: (id: string) => request<Record<string, number>>(`/api/v1/workspaces/${id}`, { method: 'DELETE' }),
    leave: (id: string) => request(`/api/v1/workspaces/${id}/leave`, { method: 'POST' }),
    setRole: (id: string, userId: string, role: WorkspaceRole) => request<WorkspaceMember>(`/api/v1/workspaces/${id}/members/${userId}`, { method: 'PATCH', ...body({ role }) }),
    removeMember: (id: string, userId: string) => request(`/api/v1/workspaces/${id}/members/${userId}`, { method: 'DELETE' }),
    invite: (id: string, email: string, role: WorkspaceRole) => request<WorkspaceInvite & { token: string; emailed?: boolean }>(`/api/v1/workspaces/${id}/invites`, { method: 'POST', ...body({ email, role }) }),
    revokeInvite: (id: string, inviteId: string) => request(`/api/v1/workspaces/${id}/invites/${inviteId}`, { method: 'DELETE' }),
    activity: (id: string, limit = 100) => request<WorkspaceActivity[]>(`/api/v1/workspaces/${id}/activity?limit=${limit}`),
    myInvites: () => request<MyInvite[]>('/api/v1/workspaces/invites/mine'),
    preview: (token: string) => request<InvitePreview>('/api/v1/workspaces/invites/preview', { method: 'POST', ...body({ token }) }),
    acceptLink: (token: string) => request<WorkspaceSummary>('/api/v1/workspaces/invites/accept', { method: 'POST', ...body({ token }) }),
    accept: (inviteId: string) => request<WorkspaceSummary>(`/api/v1/workspaces/invites/${inviteId}/accept`, { method: 'POST' }),
    decline: (inviteId: string) => request(`/api/v1/workspaces/invites/${inviteId}/decline`, { method: 'POST' }),
    moveCollection: (collectionId: string, workspaceId: string, mode: 'move' | 'copy') => request<{ collection_id: string; workspace_id: string; name: string }>(`/api/v1/workspaces/move/collection/${collectionId}`, { method: 'POST', timeoutMs: 60000, ...body({ workspace_id: workspaceId, mode }) }),
    moveEnvironment: (environmentId: string, workspaceId: string, mode: 'move' | 'copy') => request<{ environment_id: string; workspace_id: string; name: string }>(`/api/v1/workspaces/move/environment/${environmentId}`, { method: 'POST', ...body({ workspace_id: workspaceId, mode }) }),
  },
  imports: { parseCurl: (content: string) => request<any>('/api/v1/import/curl/parse', { method: 'POST', ...body({ content }) }), postman: (value: unknown) => request('/api/v1/import/postman', { method: 'POST', ...body(value) }), postmanPreview: (value: unknown) => request<any>('/api/v1/import/postman/preview', { method: 'POST', ...body(value) }), openapi: (value: unknown) => request('/api/v1/import/openapi', { method: 'POST', ...body(value) }), openapiPreview: (value: unknown) => request<OpenAPIPreviewResponse>('/api/v1/import/openapi/preview', { method: 'POST', timeoutMs: 40000, ...body(value) }), curl: (value: unknown) => request('/api/v1/import/curl', { method: 'POST', ...body(value) }), environment: (content: string) => request<{ environment_id: string; notes: string[] }>('/api/v1/import/environment', { method: 'POST', ...body({ content }) }) },
  exports: { environment: (id: string, includeSecrets = false) => request<{ filename: string; content: string }>(`/api/v1/export/environment/${id}${includeSecrets ? '?include_secrets=true' : ''}`), postman: (id: string) => request<any>(`/api/v1/export/postman/${id}`), openapi: (id: string) => request<any>(`/api/v1/export/openapi/${id}`), curl: (id: string) => request<any>(`/api/v1/export/curl/${id}`) },
}

/** WebSocket requests: Forge's server opens the connection (see app/routers/ws_router.py). */
export const wsApi = {
  /** Checks the request (and refreshes the sign-in if needed); gives the URL with variables and params filled in. */
  resolve: (draft: unknown) => request<{ url: string }>('/api/v1/ws/resolve', { method: 'POST', body: JSON.stringify({ request: draft }) }),
  /** The address of Forge's relay, ws:// or wss:// like the page. */
  relayUrl: () => {
    const base = API_BASE ? new URL(API_BASE, window.location.href) : new URL(window.location.href)
    return `${base.protocol === 'https:' ? 'wss:' : 'ws:'}//${base.host}/api/v1/ws/connect`
  },
  token: () => localStorage.getItem('api_studio_access_token') || '',
}

