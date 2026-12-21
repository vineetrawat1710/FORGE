import { getPrefs } from '../prefs'
import { defaultEditorValue, type RequestEditorValue, type RequestRow } from '../RequestEditor'
import type { RequestDraft, RequestItem, RequestSavePayload } from '../types/api'

export const fingerprint = (value: unknown): string => JSON.stringify(value)

const normalizeRows = (rows?: RequestRow[] | null): RequestRow[] =>
  (rows || []).map(row => ({
    id: row.id,
    client_id: row.client_id,
    enabled: row.enabled !== false,
    key: row.key || '',
    value: row.value || '',
    description: row.description || '',
  }))

/** The saved auth row also carries its own id and request_id; the editor (and the API) only want the auth fields. */
const cleanAuth = (auth?: RequestItem['authorization'] | null): RequestEditorValue['authorization'] => {
  if (!auth) return { type: 'none' }
  const { type, token, username, password, api_key_name, api_key_value, api_key_in, options } = auth
  const kept = options ? Object.fromEntries(Object.entries(options).filter(([, v]) => v !== '' && v != null)) : null
  return { type, token, username, password, api_key_name, api_key_value, api_key_in, options: kept && Object.keys(kept).length ? kept : null }
}

export const editorFromRequest = (request?: RequestItem | null): RequestEditorValue =>
  request
    ? {
        description: request.description || null,
        headers: normalizeRows(request.headers),
        query_parameters: normalizeRows(request.query_parameters),
        authorization: cleanAuth(request.authorization),
        body: request.body || null,
        body_type: request.body_type || 'none',
        timeout: request.timeout || 30,
        follow_redirects: request.follow_redirects !== false,
        verify_ssl: request.verify_ssl !== false,
        pre_request_script: request.pre_request_script || '',
        test_script: request.test_script || '',
      }
    : defaultEditorValue()

const rowsForPayload = (rows: RequestRow[]): Array<Omit<RequestRow, 'id'>> =>
  rows
    .filter(row => row.key.trim())
    .map(row => ({
      key: row.key.trim(),
      value: row.value || '',
      description: row.description?.trim() || null,
      enabled: row.enabled !== false,
    }))

export const editorPayload = (editor: RequestEditorValue) => ({
  description: editor.description || null,
  headers: rowsForPayload(editor.headers),
  query_parameters: rowsForPayload(editor.query_parameters),
  authorization: editor.authorization || { type: 'none' as const },
  body: editor.body_type === 'none' ? null : editor.body || '',
  body_type: editor.body_type,
  timeout: editor.timeout,
  follow_redirects: editor.follow_redirects,
  verify_ssl: editor.verify_ssl,
  pre_request_script: editor.pre_request_script?.trim() ? editor.pre_request_script : null,
  test_script: editor.test_script?.trim() ? editor.test_script : null,
})

export const defaultDraft = (collectionId?: string | null): RequestDraft => ({
  name: 'Untitled request',
  method: 'GET',
  url: '',
  collection_id: collectionId || null,
  editor: defaultEditorValue(),
})

export const draftFromRequest = (request: RequestItem): RequestDraft => ({
  name: request.name,
  method: request.method,
  url: request.url,
  collection_id: request.collection_id || null,
  editor: editorFromRequest(request),
})

export const savePayloadFromDraft = (draft: RequestDraft, active: RequestItem | null): RequestSavePayload => ({
  name: draft.name.trim() || 'Untitled request',
  method: draft.method,
  url: draft.url,
  collection_id: draft.collection_id !== undefined ? draft.collection_id : (active?.collection_id || null),
  environment_id: active?.environment_id || null,
  is_favorite: active?.is_favorite || false,
  ...editorPayload(draft.editor),
})

/** Payload for POST /requests/execute: runs exactly what is in the editor, saved or not. */
export const executionPayloadFromDraft = (draft: RequestDraft, active: RequestItem | null) => ({
  request_id: active?.id || null,
  collection_id: draft.collection_id !== undefined ? draft.collection_id : (active?.collection_id || null),
  method: draft.method,
  url: draft.url.trim(),
  ...editorPayload(draft.editor),
  cookie_jar: getPrefs().useCookieJar,
})
