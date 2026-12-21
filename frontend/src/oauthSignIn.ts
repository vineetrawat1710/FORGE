// OAuth 2.0 "Sign in with ..." (authorization code + PKCE), the way most websites do it:
//   1. this page makes a PKCE secret and a random state, and opens the provider's sign-in page in a popup;
//   2. the provider sends the user back to Forge's callback page (/oauth/callback) with ?code=...&state=...;
//   3. the callback page hands code + state to this page (BroadcastChannel; window.opener as a fallback) and closes;
//   4. this page checks the state, and Forge's server swaps the code (+ PKCE secret) for tokens.

import { api } from './api'
import { helperReady, helperSend } from './localHelper'

export const CALLBACK_PATH = '/oauth/callback'
export const callbackUrl = () => `${window.location.origin}${CALLBACK_PATH}`
const CHANNEL = 'forge-oauth'
const WAIT_MS = 5 * 60 * 1000

export type TokenResult = { access_token: string; token_type: string | null; expires_in: number | null; expires_at: number | null; refresh_token: string | null; scope: string | null }
type CallbackMessage = { source: 'forge-oauth'; state: string; code?: string; error?: string; error_description?: string }

function base64url(bytes: Uint8Array): string {
  let text = ''
  bytes.forEach(b => { text += String.fromCharCode(b) })
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const randomText = (size: number) => base64url(crypto.getRandomValues(new Uint8Array(size)))

async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomText(48)  // 64 characters, inside RFC 7636's 43..128
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: base64url(new Uint8Array(digest)) }
}

export type SignInSettings = {
  auth_url: string; token_url: string; client_id: string; client_secret: string; scope: string; audience?: string
  client_auth: 'header' | 'body'; use_pkce: boolean; collection_id: string | null
  builtin?: string | null  // 'github' | 'google': Forge's own app; the server fills in URLs, client id and secret
}

let builtinCache: Promise<Record<string, { label: string; scope: string }>> | null = null
/** Providers Forge has its own app for (asked once per page load). */
export const builtinProviders = () => (builtinCache ??= api.oauth2.builtin().then(r => r.providers).catch(() => { builtinCache = null; return {} }))

/** Opens the sign-in popup and resolves with tokens. `signal` cancels the wait. */
export async function signIn(settings: SignInSettings, signal?: AbortSignal): Promise<TokenResult> {
  // open the window straight from the click, or popup blockers stop it; it gets its address a moment later
  const popup = window.open('about:blank', 'forge-oauth', 'popup,width=520,height=680')
  if (!popup) throw new Error('Your browser blocked the sign-in window. Allow pop-ups for this site and try again.')
  try {
    const state = randomText(24)
    const pkce = settings.use_pkce ? await pkcePair() : null
    const { url } = await api.oauth2.authorizeUrl({
      auth_url: settings.auth_url, client_id: settings.client_id, scope: settings.scope, audience: settings.audience || '',
      redirect_uri: callbackUrl(), state, code_challenge: pkce?.challenge || '', collection_id: settings.collection_id, builtin: settings.builtin || null,
    })
    popup.location.href = url
    const answer = await waitForCallback(state, signal)
    if (answer.error) {
      const why = answer.error === 'access_denied' ? 'You cancelled the sign-in.' : `The sign-in page answered: ${answer.error_description || answer.error}`
      throw new Error(why)
    }
    if (!answer.code) throw new Error('The sign-in page did not send a code back.')
    return await exchange({
      grant_type: 'authorization_code', token_url: settings.token_url, client_id: settings.client_id, client_secret: settings.client_secret,
      client_auth: settings.client_auth, code: answer.code, code_verifier: pkce?.verifier || '', redirect_uri: callbackUrl(),
      collection_id: settings.collection_id, builtin: settings.builtin || null,
    })
  } catch (error) {
    try { popup.close() } catch { /* already closed */ }
    throw error
  }
}

function waitForCallback(state: string, signal?: AbortSignal): Promise<CallbackMessage> {
  return new Promise((resolve, reject) => {
    // Google and others cut the popup's link to this page (Cross-Origin-Opener-Policy), so window.opener may be
    // gone: a BroadcastChannel reaches every Forge tab of this browser, and the state tells which one asked.
    const channel = 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL) : null
    const done = (fn: () => void) => { window.clearTimeout(timer); channel?.close(); window.removeEventListener('message', onWindow); signal?.removeEventListener('abort', onAbort); fn() }
    const accept = (data: unknown) => {
      const msg = data as CallbackMessage
      if (msg && msg.source === 'forge-oauth' && msg.state === state) done(() => resolve(msg))  // other sign-ins' answers are ignored
    }
    const onWindow = (event: MessageEvent) => { if (event.origin === window.location.origin) accept(event.data) }
    const onAbort = () => done(() => reject(new Error('Sign-in cancelled.')))
    const timer = window.setTimeout(() => done(() => reject(new Error('The sign-in took too long. Try again.'))), WAIT_MS)
    if (channel) channel.onmessage = event => accept(event.data)
    window.addEventListener('message', onWindow)
    signal?.addEventListener('abort', onAbort)
  })
}

/** Renews an access token with the refresh token the provider gave at sign-in. */
export const refreshToken = (settings: Omit<SignInSettings, 'auth_url' | 'scope' | 'use_pkce'> & { refresh_token: string }) =>
  exchange({
    grant_type: 'refresh_token', token_url: settings.token_url, client_id: settings.client_id, client_secret: settings.client_secret,
    client_auth: settings.client_auth, refresh_token: settings.refresh_token, collection_id: settings.collection_id, builtin: settings.builtin || null,
  })

type TokenPayload = Parameters<typeof api.oauth2.token>[0]

/** Asks the token server. One on the user's own computer (Keycloak on localhost...) is out of the Forge server's
 *  reach: then the server prepares the request and the local helper sends it, as with any localhost request. */
async function exchange(payload: TokenPayload): Promise<TokenResult> {
  try {
    return await api.oauth2.token(payload)
  } catch (error) {
    if (!(error instanceof Error) || !/not allowed/i.test(error.message)) throw error
    if (!(await helperReady())) throw new Error('The token URL is on your computer, which Forge can only reach through the local helper. Start it (Settings → Local helper) and try again.')
    const prepared = await api.oauth2.prepareLocal(payload)
    const answer = await helperSend({ id: '', method: 'POST', url: prepared.url, headers: Object.entries(prepared.headers), body: btoa(prepared.body), timeout_ms: 30000 })
    if (answer.error || !answer.status) throw new Error(answer.error || 'The local token server did not answer.')
    return api.oauth2.readAnswer({ status: answer.status, body: answer.body || '' })
  }
}

/** The callback page (/oauth/callback): passes what the provider sent to the Forge tab that asked, then closes. */
export function runCallbackPage(root: HTMLElement) {
  const params = new URLSearchParams(window.location.search || window.location.hash.replace(/^#/, ''))
  const message: CallbackMessage = {
    source: 'forge-oauth', state: params.get('state') || '', code: params.get('code') || undefined,
    error: params.get('error') || undefined, error_description: params.get('error_description') || undefined,
  }
  history.replaceState(null, '', CALLBACK_PATH)  // the code is single use and short lived; still, keep it out of history
  try { new BroadcastChannel(CHANNEL).postMessage(message) } catch { /* old browser */ }
  try { window.opener?.postMessage(message, window.location.origin) } catch { /* no opener */ }
  const ok = message.code && !message.error
  root.innerHTML = ''
  const box = document.createElement('div')
  box.setAttribute('style', 'font-family:system-ui,-apple-system,"Segoe UI",sans-serif;max-width:420px;margin:18vh auto 0;padding:0 24px;color:#1f2a24')
  const title = document.createElement('h1')
  title.setAttribute('style', 'font-size:18px;font-weight:600;margin:0 0 8px')
  title.textContent = ok ? 'Signed in' : 'Sign-in did not finish'
  const text = document.createElement('p')
  text.setAttribute('style', 'font-size:14px;line-height:1.5;color:#5b6660;margin:0')
  text.textContent = ok ? 'Forge has your token. This window closes by itself; if it does not, close it and go back to Forge.' : (message.error_description || message.error || 'No code came back.') + ' Close this window and try again in Forge.'
  box.append(title, text)
  root.append(box)
  if (ok) window.setTimeout(() => window.close(), 400)
}
