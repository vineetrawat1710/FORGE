import { useEffect, useRef } from 'react'

type UrlPart = { text: string; className: string }

/** Colours each part of a URL the way API tools do:
 *  https://  host  :port  /  path  /:param  ?  key  =  value  &  #fragment, plus {{variables}} anywhere.
 *  Works with or without a scheme, and with a leading {{base_url}}. */
export function tokenizeUrl(value: string): UrlPart[] {
  const out: UrlPart[] = []
  const push = (text: string, className: string) => { if (text) out.push({ text, className }) }

  let rest = value
  // scheme
  const scheme = rest.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//)
  if (scheme) { push(scheme[0], 'protocol'); rest = rest.slice(scheme[0].length) }

  // fragment and query come off the end first
  const hashAt = rest.indexOf('#')
  const fragment = hashAt >= 0 ? rest.slice(hashAt) : ''
  if (hashAt >= 0) rest = rest.slice(0, hashAt)
  const queryAt = rest.indexOf('?')
  const query = queryAt >= 0 ? rest.slice(queryAt) : ''
  if (queryAt >= 0) rest = rest.slice(0, queryAt)

  // host: a leading {{variable}} stands in for scheme + host; otherwise everything up to the first "/"
  let host = ''
  const leadVar = rest.match(/^\{\{[^}]*\}\}/)
  if (leadVar && !scheme) { host = leadVar[0]; rest = rest.slice(host.length) }
  else if (!rest.startsWith('/')) {
    const slash = rest.indexOf('/')
    host = slash >= 0 ? rest.slice(0, slash) : rest
    rest = slash >= 0 ? rest.slice(slash) : ''
  }
  const port = host.match(/^(.*?)(:\d*)$/)
  if (port && !host.startsWith('{{')) { push(port[1], 'domain'); push(port[2], 'port') }
  else push(host, 'domain')

  // path: "/" separators, ":id" path params, plain segments
  for (const piece of rest.split(/(\/)/)) {
    if (!piece) continue
    if (piece === '/') push(piece, 'punct')
    else if (/^:[A-Za-z_]\w*$/.test(piece)) push(piece, 'param')
    else push(piece, 'path')
  }

  // query: ? & = are punctuation, keys and values get their own colours
  if (query) {
    push('?', 'punct')
    query.slice(1).split(/(&)/).forEach(pair => {
      if (pair === '&') { push(pair, 'punct'); return }
      const eq = pair.indexOf('=')
      if (eq < 0) { push(pair, 'qkey'); return }
      push(pair.slice(0, eq), 'qkey')
      push('=', 'punct')
      push(pair.slice(eq + 1), 'qval')
    })
  }
  push(fragment, 'fragment')

  // {{variables}} win inside any part
  return out.flatMap(part => {
    if (part.className === 'environment' || !part.text.includes('{{')) return [part]
    const pieces: UrlPart[] = []
    const variable = /\{\{[^}]*\}\}/g
    let cursor = 0
    let found: RegExpExecArray | null
    while ((found = variable.exec(part.text))) {
      if (found.index > cursor) pieces.push({ text: part.text.slice(cursor, found.index), className: part.className })
      pieces.push({ text: found[0], className: 'environment' })
      cursor = found.index + found[0].length
    }
    if (cursor < part.text.length) pieces.push({ text: part.text.slice(cursor), className: part.className })
    return pieces
  })
}

export function UrlSyntaxLayer({ value }: { value: string }) {
  const layer = useRef<HTMLDivElement>(null)
  // The real <input> sits on top with transparent text. When a long URL scrolls inside it, scroll the
  // coloured copy by the same amount so the colours stay under the caret.
  useEffect(() => {
    const el = layer.current
    const input = el?.parentElement?.querySelector<HTMLInputElement>('input.url-syntax-input')
    if (!el || !input) return
    let frame = 0
    const sync = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { el.scrollLeft = input.scrollLeft }) }
    const events = ['input', 'keydown', 'keyup', 'click', 'select', 'scroll', 'focus', 'blur', 'mouseup', 'mousemove']
    events.forEach(name => input.addEventListener(name, sync))
    sync()
    return () => { cancelAnimationFrame(frame); events.forEach(name => input.removeEventListener(name, sync)) }
  }, [value])
  if (!value) return null
  return <div className="url-syntax-layer" ref={layer} aria-hidden="true">{tokenizeUrl(value).map((part, index) => <span key={index} className={`url-part ${part.className}`}>{part.text}</span>)}</div>
}
