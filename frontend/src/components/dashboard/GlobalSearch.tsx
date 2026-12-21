import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import type { CollectionSummary, RequestItem } from '../../types/api'
import { getMethodColor } from './AgentAnswer'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/** Top-bar request search. Ctrl+K / ⌘K focuses it; arrows + Enter open a request; Esc closes. */
export function GlobalSearch({ requests, collections, onOpenRequest }: {
  requests: RequestItem[]
  collections: CollectionSummary[]
  onOpenRequest: (request: RequestItem) => void
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
        setOpen(true)
      }
    }
    const onClick = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onClick)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onClick) }
  }, [])

  const collectionName = useMemo(() => new Map(collections.map(c => [c.id, c.name])), [collections])
  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q
      ? requests.filter(r => r.name.toLowerCase().includes(q) || r.url.toLowerCase().includes(q) || (collectionName.get(r.collection_id || '') || '').toLowerCase().includes(q))
      : requests
    return list.slice(0, 8)
  }, [query, requests, collectionName])

  useEffect(() => { setHighlight(0) }, [query])

  const choose = (request: RequestItem) => {
    onOpenRequest(request)
    setQuery('')
    setOpen(false)
    inputRef.current?.blur()
  }

  return (
    <div className="global-search" ref={boxRef}>
      <Search size={13} className="global-search-icon" />
      <input
        ref={inputRef}
        value={query}
        placeholder="Search requests…"
        aria-label="Search requests"
        onFocus={() => setOpen(true)}
        onChange={e => { setQuery(e.target.value); setOpen(true) }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight(h => Math.min(h + 1, results.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight(h => Math.max(h - 1, 0)) }
          else if (e.key === 'Enter' && results[highlight]) { e.preventDefault(); choose(results[highlight]) }
          else if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur() }
        }}
      />
      <kbd>{isMac ? '⌘ K' : 'Ctrl K'}</kbd>
      {open && (
        <div className="global-search-results" role="listbox">
          {results.length === 0 ? (
            <div className="global-search-empty">{requests.length ? `No requests match “${query}”` : 'No saved requests yet'}</div>
          ) : results.map((r, i) => (
            <button
              key={r.id}
              type="button"
              role="option"
              aria-selected={i === highlight}
              className={i === highlight ? 'active' : ''}
              onMouseEnter={() => setHighlight(i)}
              onMouseDown={e => { e.preventDefault(); choose(r) }}
            >
              <strong style={{ color: getMethodColor(r.method) }}>{r.method}</strong>
              <span className="gs-name">{r.name}</span>
              <span className="gs-meta">{collectionName.get(r.collection_id || '') || r.url}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
