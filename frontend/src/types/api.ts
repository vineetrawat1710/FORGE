import type { BodyType, RequestAuthorization, RequestEditorValue, RequestRow } from '../RequestEditor'

export type CollectionVariable = { key: string; value: string; enabled: boolean }

export type CollectionSummary = {
  id: string
  name: string
  description?: string | null
  /** Shared by requests and folders whose auth is "Inherit auth from parent". */
  auth?: RequestAuthorization | null
  /** {{name}} values for every request in the collection (an active environment's value wins). */
  variables?: CollectionVariable[]
  /** Run before every request in the collection, before folder scripts and the request's own. */
  pre_request_script?: string | null
  test_script?: string | null
}

/** A folder inside a collection. Folders nest (up to 5 deep) and have their own auth and scripts. */
export type FolderItem = {
  id: string
  collection_id: string
  parent_id: string | null
  name: string
  description?: string | null
  /** null = inherit from the parent folder or the collection */
  auth?: RequestAuthorization | null
  pre_request_script?: string | null
  test_script?: string | null
  position?: number | null
  created_at?: string
}

export type EnvironmentSummary = {
  id: string
  name: string
  description?: string | null
  is_active: boolean
  created_at?: string
  updated_at?: string
}

export type EnvironmentVariable = {
  value: string
  enabled: boolean
  secret: boolean
  description?: string
}

export type EnvironmentDetail = EnvironmentSummary & {
  variables: Record<string, EnvironmentVariable>
}

export type RequestItem = {
  kind?: 'http' | 'websocket'
  ws_config?: WsConfig | null
  id: string
  name: string
  description?: string | null
  method: string
  url: string
  collection_id?: string | null
  /** Place among its siblings after a drag (null = not moved yet: oldest first, after the placed ones). */
  position?: number | null
  folder_id?: string | null
  created_at?: string
  updated_at?: string
  /** who made it and who changed it last (shown in team workspaces) */
  user_id?: string
  updated_by?: string | null
  environment_id?: string | null
  body?: string | null
  body_type?: BodyType
  timeout?: number
  follow_redirects?: boolean
  verify_ssl?: boolean
  is_favorite?: boolean
  pre_request_script?: string | null
  test_script?: string | null
  headers?: RequestRow[] | null
  query_parameters?: RequestRow[] | null
  authorization?: RequestAuthorization | null
}

export type ConsoleLog = {
  timestamp: string
  level: 'INFO' | 'REQUEST' | 'SUCCESS' | 'WARNING' | 'ERROR'
  message: string
  details?: string | null
}

export type ExecutionResult = {
  status_code: number | null
  reason_phrase?: string | null
  status_text?: string | null
  headers: Record<string, string>
  body: string | null
  response_size?: number | null
  duration_ms: number
  content_type?: string | null
  cookies?: Record<string, string>
  redirect_count?: number
  error?: string | null
  console_logs?: ConsoleLog[]
  test_results?: TestResult[]
  script_error?: string | null
  refreshed_auth?: { scope: 'request' | 'collection'; token: string; options: Record<string, string> } | null  // OAuth token renewed before this send
  helper_needed?: boolean  // the target is on the user's computer and the local helper is not running
  helper_url?: string
}

export type TestResult = { name: string; passed: boolean; skipped?: boolean; error?: string | null }
export type WrittenTest = { name: string; code: string }
export type WriteTestsResult = { tests: WrittenTest[]; script: string; rejected: { name: string; reason: string }[] }

export type ImportSummary = {
  source_type: string
  collections_created: number
  requests_created: number
  environments_created: number
  skipped_items: number
  collection_id: string | null
  environment_id: string | null
  notes: string[]
}

export type OpenAPIPreviewResponse = {
  kind?: 'openapi' | 'postman'
  name: string
  requests_count: number
  base_url: string
  auth: string
  variables: string[]
  examples_count: number
  limit: number
  content?: string | null
  source_url?: string | null
}

export type PostmanPreviewResponse = {
  name: string
  requests_count: number
  folders_count: number
  variables_count: number
}

export type WsFormat = 'json' | 'text' | 'binary'
export type WsSavedMessage = { name: string; body: string; format: WsFormat }
/** A WebSocket request's saved messages and connection settings. */
export type WsConfig = { messages: WsSavedMessage[]; protocols: string[]; reconnect: boolean; format: WsFormat }

export type RequestDraft = {
  name: string
  method: string
  url: string
  collection_id?: string | null
  folder_id?: string | null
  editor: RequestEditorValue
  /** "websocket": editor.body is the message being written, ws holds saved messages and settings */
  kind?: 'http' | 'websocket'
  ws?: WsConfig
}

export type RequestSavePayload = {
  name: string
  method: string
  url: string
  collection_id: string | null
  folder_id: string | null
  environment_id: string | null
  is_favorite: boolean
  description: string | null
  headers: Array<Omit<RequestRow, 'id'>>
  query_parameters: Array<Omit<RequestRow, 'id'>>
  authorization: RequestAuthorization
  body: string | null
  body_type: BodyType
  timeout: number
  follow_redirects: boolean
  verify_ssl: boolean
  pre_request_script?: string | null
  test_script?: string | null
  kind?: 'http' | 'websocket'
  ws_config?: WsConfig | null
}

export type AgentVerdict = 'success' | 'redirect' | 'client_error' | 'server_error' | 'network_error' | 'not_sent' | 'info'
export type AgentPointKind = 'cause' | 'fix' | 'insight' | 'data' | 'next_step' | 'warning'
export type AgentPoint = { kind: AgentPointKind; text: string; code?: string | null }
export type AgentStep = {
  tool: string
  summary: string
  method?: string | null
  url?: string | null
  status_code?: number | null
  duration_ms?: number | null
  error?: string | null
}
export type AgentSuggestedRequest = {
  method?: string | null
  url?: string | null
  headers?: Array<{ key: string; value: string }> | null
  query_parameters?: Array<{ key: string; value: string }> | null
  body?: string | null
  body_type?: BodyType | null
  pre_request_script?: string | null
  test_script?: string | null
}
export type AgentProposedRequest = {
  name: string
  method: string
  url: string
  description?: string | null
  headers?: Array<{ key: string; value: string }> | null
  query_parameters?: Array<{ key: string; value: string }> | null
  body?: string | null
  body_type?: BodyType | null
  pre_request_script?: string | null
  test_script?: string | null
}
export type AgentResult = {
  reply: string
  verdict: AgentVerdict
  title: string
  points: AgentPoint[]
  status_code: number | null
  steps: AgentStep[]
  execution: ExecutionResult | null
  suggested_request: AgentSuggestedRequest | null
  needs_confirmation: { method: string; url: string; summary?: string | null; button?: string | null } | null
  proposed_requests: AgentProposedRequest[]
  proposed_collection: string | null
  conversation_id?: string | null
  /** a request to localhost / the local network was not sent: the Forge local helper is needed */
  needs_helper?: boolean
}
export type ForgeConversation = { id: string; title: string | null; agent_type: string; created_at: string; updated_at: string }
export type ForgeStoredMessage = { id: string; role: string; content: string; created_at: string; metadata?: { result?: AgentResult; prompt?: string } | null }
export type AgentChatMessage =
  | { role: 'user'; content: string }
  | { role: 'ai'; content: string; result?: AgentResult; prompt?: string }

export type StoredCookie = {
  name: string
  value: string
  domain: string
  path: string
  host_only: boolean
  secure: boolean
  http_only: boolean
  expires: number | null // unix seconds; null = session cookie
}

export type ExampleSummary = { id: string; request_id: string; name: string; status_code: number | null; created_at: string }
export type ExampleHeader = { key: string; value: string }
export type RequestExample = ExampleSummary & {
  reason_phrase: string | null
  response_headers: ExampleHeader[]
  response_body: string | null
  request_snapshot: { method?: string; url?: string; headers?: ExampleHeader[]; query_parameters?: ExampleHeader[]; body_type?: string; body?: string | null } | null
  updated_at: string
}
export type ExampleInput = { name: string; status_code: number | null; reason_phrase: string | null; response_headers: ExampleHeader[]; response_body: string | null; request_snapshot?: Record<string, unknown> | null }

export type MockSummary = {
  id: string; collection_id: string; collection_name: string; name: string; slug: string; url: string
  is_active: boolean; delay_ms: number; is_private: boolean; mock_key: string | null
  endpoint_count: number; example_count: number; created_at: string
}
export type MockEndpoint = { request_id: string; request_name: string; method: string; path: string; examples: { id: string; name: string; status_code: number | null; path: string }[] }
export type MockCall = { at: string; method: string; path: string; status: number; example: string | null; example_id: string | null; ms: number }
export type MockDetail = MockSummary & { endpoints: MockEndpoint[]; requests_without_examples: number; calls: MockCall[] }

// ------------------------------------------------------------------ workspaces and teams
export type WorkspaceRole = 'admin' | 'editor' | 'viewer'
export type WorkspaceSummary = { id: string; name: string; description: string | null; is_personal: boolean; role: WorkspaceRole; member_count: number; created_at: string }
export type WorkspaceMember = { user_id: string; username: string; email: string; role: WorkspaceRole; joined_at: string; is_you: boolean }
export type WorkspaceInvite = { id: string; email: string; role: WorkspaceRole; invited_by: string | null; created_at: string; expires_at: string; expired: boolean }
export type WorkspaceDetail = WorkspaceSummary & { members: WorkspaceMember[]; invites: WorkspaceInvite[]; counts: Record<string, number> }
export type WorkspaceActivity = { id: string; user_id: string | null; username: string | null; action: string; target_type: string; target_id: string | null; target_name: string; detail: string | null; created_at: string }
export type MyInvite = { id: string; workspace_id: string; workspace_name: string; role: WorkspaceRole; invited_by: string | null; created_at: string; expires_at: string }
export type InvitePreview = { workspace_name: string; role: WorkspaceRole; invited_by: string | null; email: string; email_matches: boolean; already_member: boolean }

// ---------------------------------------------------------------- saved runs, API checks, monitors, notifications
export type RunSource = 'manual' | 'ai' | 'monitor' | 'check'
export type SavedRun = {
  id: string; collection_id: string | null; collection_name: string; folder_name: string | null; source: RunSource
  monitor_id: string | null; environment: string | null; iterations: number; total_requests: number; failed_requests: number
  tests_passed: number; tests_failed: number; duration_ms: number; stopped_early: string | null; passed: boolean
  run_by: string | null; created_at: string; has_ai_summary: boolean
}
export type RunReportPoint = { kind: string; text: string; requests?: string[] }
export type RunReport = { title: string; points: RunReportPoint[]; by_ai: boolean }
export type SavedRunResult = {
  iteration: number; request_id: string; name: string; method: string; url: string; status_code: number | null; duration_ms: number
  response_size: number | null; error: string | null; script_error: string | null
  tests: { name: string; passed: boolean; skipped?: boolean; error?: string | null }[]; passed: number; failed: number
}
export type SavedRunDetail = SavedRun & { results: SavedRunResult[]; ai_summary: RunReport | null }

export type ApiCheckEndpoint = {
  key: string; name: string; method: string; url: string; description: string | null; expected_status: number | null
  expected_fields: string[]; sets: string | null; destructive: boolean; folder: string | null
}
export type ApiCheckInput = { key: string; label: string; value: string; secret: boolean; required: boolean; hint: string; set_by_run: boolean }
export type ApiCheck = {
  id: string; title: string; source: string | null; status: 'planned' | 'ran'; kind: 'openapi' | 'ai' | null
  endpoints: ApiCheckEndpoint[]; inputs: ApiCheckInput[]; notes: string[]; collection_id: string | null; environment_id: string | null
  run_id: string | null; request_ids: Record<string, string>; created_at: string | null; run?: SavedRunDetail
}
export type ApiCheckSummary = {
  id: string; title: string; source: string | null; status: string; endpoints: number; created_at: string
  last_run: { passed: boolean; total: number; failed: number; tests_failed: number; at: string } | null
}
export type ApiCheckFix = { changes: { request: string; changed: boolean; why: string; what?: string[] }[]; keys: string[]; message?: string }

export type MonitorRunDot = { id: string; passed: boolean; failed_requests: number; tests_failed: number; total_requests: number; duration_ms: number; created_at: string }
export type MonitorItem = {
  id: string; name: string; collection_id: string; collection_name: string | null; environment_id: string | null; environment_name: string | null
  interval_minutes: number; interval_label: string; active: boolean; notify: 'change' | 'failure' | 'always'
  webhook_url: string | null; has_webhook: boolean; last_run_at: string | null; next_run_at: string | null
  last_status: 'pass' | 'fail' | 'error' | null; last_error: string | null; recent: MonitorRunDot[]
}
export type NotificationItem = { id: string; kind: string; title: string; body: string | null; link: string | null; workspace_id: string | null; workspace_name: string | null; read: boolean; created_at: string }

// ---------------------------------------------------------------- collection documentation
export type DocsAuth = { type: string; name?: string | null; in?: string | null } | null
export type DocsRequest = {
  id: string; folder_id: string | null; name: string; method: string; url: string; description: string | null
  headers: { key: string; value: string; description: string | null }[]
  query: { key: string; value: string; description: string | null; enabled: boolean }[]
  body: string | null; body_type: string; auth: DocsAuth
  examples: { name: string; status_code: number | null; reason: string | null; body: string | null }[]
}
export type CollectionDocs = {
  collection: { id: string; name: string; description: string | null; overview: string | null; auth: DocsAuth; variables: { key: string; value: string }[]; updated_at: string | null; public_id: string | null }
  folders: { id: string; parent_id: string | null; name: string; description: string | null }[]
  requests: DocsRequest[]
  can_edit: boolean
}
export type DocsDraft = { overview: string | null; descriptions: { id: string; name: string; description: string }[]; message?: string }

// ---------------------------------------------------------------- collection overview tab
export type CollectionOverview = {
  id: string; name: string; description: string | null; overview: string | null
  created_at: string | null; created_by: string | null; updated_at: string | null; updated_by: string | null
  requests: number; folders: number; described: number; methods: Record<string, number>
  auth: string | null; variables: number; has_scripts: boolean; docs_public_id: string | null
  runs: SavedRun[]
  monitors: { id: string; name: string; interval_minutes: number; active: boolean; last_status: string | null; last_run_at: string | null }[]
  pinned: boolean; can_edit: boolean
  forked_from: { id: string | null; name: string | null; workspace?: string | null; available: boolean } | null
  forks: number
}

// ---------------------------------------------------------------- forks
export type ForkChange = {
  key: string; kind: 'collection' | 'folder' | 'request'; name: string; method: string | null
  change: 'added' | 'changed' | 'removed'; conflict: boolean
  fields: { field: string; label: string; before: unknown; after: unknown }[]
  before: Record<string, unknown> | null; after: Record<string, unknown> | null
}
export type ForkCompare = {
  fork: { id: string; name: string; workspace: string | null; can_edit: boolean }
  original: { id: string; name: string; workspace: string | null; can_edit: boolean }
  synced_at: string | null
  folder_names: Record<string, string>
  yours: ForkChange[]
  theirs: ForkChange[]
}
