import { currentWorkspaceId, wsApi } from '../api'
import { accessBlocked } from '../localHelper'
import type { WsFormat } from '../types/api'

/** One WebSocket connection per editor tab. Kept outside React so it survives switching tabs. */
export type WsItem = {
  id: string
  dir: 'sent' | 'received' | 'event'
  data: string
  binary?: boolean
  size?: number
  at: string
  level?: 'ok' | 'error' | 'info'
}

export type WsStatus = 'idle' | 'connecting' | 'open' | 'closed'

export type WsSession = {
  status: WsStatus
  items: WsItem[]
  openedAt: number | null
  sent: number
  received: number
  /** forge: through Forge's server (headers, auth, variables). browser: straight from this browser (local addresses). */
  via: 'forge' | 'browser' | null
  protocol: string | null
  headers: Record<string, string>
  retries: number
}

export type ConnectSpec = {
  url: string
  request: Record<string, unknown>
  protocols: string[]
  reconnect: boolean
  hasHeadersOrAuth: boolean
}

const MAX_ITEMS = 2000
const MAX_RETRIES = 5
const empty = (): WsSession => ({ status: 'idle', items: [], openedAt: null, sent: 0, received: 0, via: null, protocol: null, headers: {}, retries: 0 })

type Live = { session: WsSession; socket: WebSocket | null; spec: ConnectSpec | null; closing: boolean; retryTimer: number | null }
const live = new Map<string, Live>()
const listeners = new Set<() => void>()
let version = 0

function entry(tabId: string): Live {
  let e = live.get(tabId)
  if (!e) { e = { session: empty(), socket: null, spec: null, closing: false, retryTimer: null }; live.set(tabId, e) }
  return e
}

function update(tabId: string, change: (s: WsSession) => Partial<WsSession>) {
  const e = entry(tabId)
  e.session = { ...e.session, ...change(e.session) }
  version++
  listeners.forEach(l => l())
}

function push(tabId: string, item: Omit<WsItem, 'id' | 'at'> & { at?: string }) {
  update(tabId, s => {
    const items = [...s.items, { ...item, id: crypto.randomUUID(), at: item.at || new Date().toISOString() }]
    return {
      items: items.length > MAX_ITEMS ? items.slice(items.length - MAX_ITEMS) : items,
      sent: s.sent + (item.dir === 'sent' ? 1 : 0),
      received: s.received + (item.dir === 'received' ? 1 : 0),
    }
  })
}

export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const snapshotVersion = () => version
export const sessionOf = (tabId: string): WsSession => live.get(tabId)?.session || EMPTY
const EMPTY = empty()

/** Hosts only this computer (or its network) can reach: the browser connects to those itself. */
export function isLocalAddress(url: string): boolean {
  try {
    const host = new URL(url.replace(/^ws/i, 'http')).hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1' || host === '0.0.0.0'
      || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  } catch { return false }
}

/** localhost and loopback: the page may open these itself. */
function isThisComputer(url: string): boolean {
  try {
    const host = new URL(url.replace(/^ws/i, 'http')).hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return host === 'localhost' || host === '::1' || /^127\./.test(host)
  } catch { return false }
}

const toBase64 = (buf: ArrayBuffer) => {
  let s = ''
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text.replace(/\s+/g, '')), c => c.charCodeAt(0))
const byteSize = (text: string) => new TextEncoder().encode(text).length

/** Words for a close code, so "1008" means something. */
export function closeMeaning(code: number): string {
  return ({
    1000: 'closed normally', 1001: 'the server is going away', 1002: 'protocol error', 1003: 'message type not accepted',
    1005: 'no close code given', 1006: 'the connection dropped', 1007: 'message data not valid', 1008: 'policy violation (often auth)',
    1009: 'message too big', 1010: 'extension missing', 1011: 'server error', 1012: 'server restarting', 1013: 'try again later', 1015: 'TLS handshake failed',
  } as Record<number, string>)[code] || (code >= 4000 ? 'closed by the app' : 'closed')
}

export async function connect(tabId: string, spec: ConnectSpec, isRetry = false) {
  const e = entry(tabId)
  if (e.socket && (e.session.status === 'open' || e.session.status === 'connecting')) return
  if (e.retryTimer) { clearTimeout(e.retryTimer); e.retryTimer = null }
  e.spec = spec
  e.closing = false
  update(tabId, s => ({ status: 'connecting', via: null, protocol: null, headers: {}, retries: isRetry ? s.retries : 0 }))
  push(tabId, { dir: 'event', level: 'info', data: isRetry ? `Reconnecting to ${spec.url}…` : `Connecting to ${spec.url}…` })

  let resolved = spec.url
  try {
    // checks the request and refreshes the sign-in when it has expired
    resolved = (await wsApi.resolve(spec.request)).url
  } catch (error) {
    update(tabId, () => ({ status: 'closed' }))
    push(tabId, { dir: 'event', level: 'error', data: error instanceof Error ? error.message : 'The request is not valid.' })
    return
  }
  if (entry(tabId).closing) { update(tabId, () => ({ status: 'closed' })); return }

  const local = isLocalAddress(resolved)
  if (local && !isThisComputer(resolved)) {
    update(tabId, () => ({ status: 'closed' }))
    push(tabId, { dir: 'event', level: 'error', data: 'Addresses on your private network (like 192.168.x.x) can\'t be reached from Forge. Use localhost or 127.0.0.1 for a server on this computer, or a public address.' })
    return
  }
  let socket: WebSocket
  try {
    socket = local ? new WebSocket(resolved, spec.protocols.length ? spec.protocols : undefined) : new WebSocket(wsApi.relayUrl())
  } catch (error) {
    update(tabId, () => ({ status: 'closed' }))
    push(tabId, { dir: 'event', level: 'error', data: error instanceof Error ? error.message : 'Could not open the connection.' })
    return
  }
  socket.binaryType = 'arraybuffer'
  e.socket = socket
  let opened = false

  if (local) {
    socket.onopen = () => {
      opened = true
      update(tabId, () => ({ status: 'open', openedAt: Date.now(), via: 'browser', protocol: socket.protocol || null, retries: 0 }))
      push(tabId, { dir: 'event', level: 'ok', data: `Connected from your browser${socket.protocol ? ` · protocol ${socket.protocol}` : ''}` })
      if (spec.hasHeadersOrAuth) push(tabId, { dir: 'event', level: 'info', data: 'Local addresses connect from your browser, which can\'t send headers or auth. Params and the URL are sent.' })
    }
    socket.onmessage = ev => {
      const binary = ev.data instanceof ArrayBuffer
      const data = binary ? toBase64(ev.data as ArrayBuffer) : String(ev.data)
      push(tabId, { dir: 'received', data, binary, size: binary ? (ev.data as ArrayBuffer).byteLength : byteSize(data) })
    }
    socket.onerror = () => {
      if (opened) return
      void accessBlocked().then(blocked => push(tabId, { dir: 'event', level: 'error', data: blocked
        ? 'Your browser blocked Forge from reaching this computer. Click the icon left of the address bar, open Site settings, set Local network access to Allow, then connect again.'
        : `Could not connect to ${resolved}. Check that the server is running. If your browser asks to let this site reach devices on your network, choose Allow.` }))
    }
    socket.onclose = ev => finish(tabId, socket, opened, ev.code, ev.reason, entry(tabId).closing ? 'you' : 'server')
    return
  }

  socket.onopen = () => {
    socket.send(JSON.stringify({ type: 'connect', token: wsApi.token(), workspace_id: currentWorkspaceId(), request: { ...spec.request, protocols: spec.protocols } }))
  }
  let closedInfo: { code: number; reason: string; by: string } | null = null
  socket.onmessage = ev => {
    let msg: Record<string, unknown>
    try { msg = JSON.parse(String(ev.data)) } catch { return }
    const type = msg.type
    if (type === 'open') {
      opened = true
      update(tabId, () => ({ status: 'open', openedAt: Date.now(), via: 'forge', protocol: (msg.protocol as string) || null, headers: (msg.headers as Record<string, string>) || {}, retries: 0 }))
      push(tabId, { dir: 'event', level: 'ok', data: `Connected${msg.protocol ? ` · protocol ${msg.protocol}` : ''}`, at: msg.at as string })
    } else if (type === 'message' || type === 'sent') {
      push(tabId, { dir: type === 'sent' ? 'sent' : 'received', data: String(msg.data ?? ''), binary: !!msg.binary, size: Number(msg.size) || 0, at: msg.at as string })
    } else if (type === 'closed') {
      // the connection is over: show it now rather than when the socket to Forge finishes closing
      closedInfo = { code: Number(msg.code) || 1006, reason: String(msg.reason || ''), by: String(msg.by || 'server') }
      finish(tabId, socket, opened, closedInfo.code, closedInfo.reason, closedInfo.by)
      try { socket.close(1000) } catch { /* already closing */ }
    } else if (type === 'error') {
      push(tabId, { dir: 'event', level: 'error', data: String(msg.message || 'Something went wrong.') })
    }
  }
  socket.onerror = () => { if (!opened && !closedInfo) push(tabId, { dir: 'event', level: 'error', data: 'Could not reach Forge to open the connection. Check your internet connection.' }) }
  socket.onclose = () => {
    const info = closedInfo as { code: number; reason: string; by: string } | null
    finish(tabId, socket, opened, info?.code ?? null, info?.reason ?? '', info?.by || (entry(tabId).closing ? 'you' : 'server'))
  }
}

function finish(tabId: string, socket: WebSocket, opened: boolean, code: number | null, reason: string, by: string) {
  const e = live.get(tabId)
  if (!e || e.socket !== socket) return
  e.socket = null
  update(tabId, () => ({ status: 'closed', openedAt: null }))
  if (!opened) return  // the error was already shown
  const who = by === 'you' ? 'You disconnected' : by === 'limit' ? 'Disconnected after 30 minutes (the session limit)' : 'The server closed the connection'
  const detail = code != null && !(by === 'you' && code === 1000) ? ` · ${code} ${closeMeaning(code)}${reason ? ` · “${reason}”` : ''}` : ''
  push(tabId, { dir: 'event', level: by === 'you' || code === 1000 ? 'info' : 'error', data: who + detail })
  // reconnect automatically when the server dropped it (never after you disconnect)
  if (by !== 'you' && by !== 'limit' && e.spec?.reconnect && !e.closing && e.session.retries < MAX_RETRIES) {
    const wait = Math.min(1000 * 2 ** e.session.retries, 15000)
    update(tabId, s => ({ retries: s.retries + 1 }))
    push(tabId, { dir: 'event', level: 'info', data: `Reconnecting in ${Math.round(wait / 1000)}s (try ${e.session.retries} of ${MAX_RETRIES})…` })
    e.retryTimer = window.setTimeout(() => { e.retryTimer = null; if (e.spec && !e.closing) void connect(tabId, e.spec, true) }, wait)
  }
}

export function disconnect(tabId: string) {
  const e = live.get(tabId)
  if (!e) return
  e.closing = true
  if (e.retryTimer) {
    clearTimeout(e.retryTimer); e.retryTimer = null
    push(tabId, { dir: 'event', level: 'info', data: 'Stopped reconnecting.' })
  }
  const socket = e.socket
  if (!socket) { if (e.session.status !== 'closed' && e.session.status !== 'idle') update(tabId, () => ({ status: 'closed' })); return }
  if (e.session.via === 'forge' && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'close' }))
  else socket.close(1000)
  if (e.session.status === 'connecting') { e.socket = null; update(tabId, () => ({ status: 'closed' })); push(tabId, { dir: 'event', level: 'info', data: 'Stopped connecting.' }) }
}

/** Send a message. Binary is written as base64. Returns an error to show, if any. */
export function send(tabId: string, text: string, format: WsFormat): string | null {
  const e = live.get(tabId)
  if (!e?.socket || e.session.status !== 'open') return 'Connect first.'
  if (format === 'binary') {
    let bytes: Uint8Array
    try { bytes = fromBase64(text) } catch { return 'Binary messages are written as base64.' }
    if (e.session.via === 'forge') e.socket.send(JSON.stringify({ type: 'send', data: text.replace(/\s+/g, ''), binary: true }))
    else { e.socket.send(bytes.buffer as ArrayBuffer); push(tabId, { dir: 'sent', data: text.replace(/\s+/g, ''), binary: true, size: bytes.length }) }
    return null
  }
  if (byteSize(text) > 1024 * 1024) return 'That message is over 1 MB.'
  if (e.session.via === 'forge') e.socket.send(JSON.stringify({ type: 'send', data: text }))
  else { e.socket.send(text); push(tabId, { dir: 'sent', data: text, size: byteSize(text) }) }
  return null
}

export function clear(tabId: string) {
  update(tabId, () => ({ items: [], sent: 0, received: 0 }))
}

/** Close the connections of tabs that are gone. */
export function prune(openTabIds: string[]) {
  const keep = new Set(openTabIds)
  for (const id of [...live.keys()]) {
    if (keep.has(id)) continue
    disconnect(id)
    live.delete(id)
  }
}
