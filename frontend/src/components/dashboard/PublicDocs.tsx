import { useEffect, useState } from 'react'
import { api } from '../../api'
import type { CollectionDocs } from '../../types/api'
import { DocsView } from './DocsView'

/** /documentation/<id>: published docs, readable without an account. */
export function PublicDocs({ publicId }: { publicId: string }) {
  const [docs, setDocs] = useState<CollectionDocs | null>(null)
  const [error, setError] = useState('')
  const [light, setLight] = useState(() => { try { return JSON.parse(localStorage.getItem('forge_prefs') || '{}').theme !== 'dark' } catch { return true } })
  useEffect(() => {
    api.docs.public(publicId).then(d => { setDocs(d); document.title = `${d.collection.name} · API docs` }, e => setError(e instanceof Error ? e.message : 'These docs are not available.'))
  }, [publicId])
  return (
    <div className={`app-shell workspace-app docs-public ${light ? 'light-theme' : ''}`}>
      <header className="docs-public-top">
        <a className="brand" href="/"><span className="brand-mark">F</span><span>Forge</span></a>
        <span className="docs-public-sep" />
        <span className="docs-public-name">{docs?.collection.name || 'API documentation'}</span>
        <button type="button" className="theme-toggle" aria-label="Toggle theme" onClick={() => setLight(v => !v)}>{light ? '☾' : '☀'}</button>
        <a className="outline-button" href="/">Try it in Forge</a>
      </header>
      {error ? (
        <div className="docs-none"><strong>These docs aren’t available</strong><p>{error} Ask whoever shared the link for a new one.</p></div>
      ) : !docs ? <p className="docs-loading">Loading…</p> : <DocsView docs={docs} />}
    </div>
  )
}
